const express = require('express');
const router = express.Router();
const db = require('./db');
const { getSmartWaitTime } = require('./smart_wait_time');

const {
    findOpenQueue,
    addQueueEntry,
    findUserEntry,
    findQueueEntry,
    getQueuePosition,
    finishQueueEntry
} = require('./queue_entry_db');

function validId(value) {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) {
        return null;
    }
    return id;
}

function validUserId(value) {
    if (typeof value === 'string') {
        if (/^u[1-9]\d*$/.test(value)) {
            return value;
        }

        // Accept UUIDs from the login system
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
            return value;
        }
    }

    const id = validId(value);
    return id === null ? null : String(id);
}

function getWaitTime(position, duration) {
    return Math.max(0, position - 1) * duration;
}

function getStatus(position, served) {
    if (position === 0) {
        return served ? "Served" : "Not in Queue";
    }
    if (position === 1) {
        return "Almost Ready";
    }
    return "Waiting";
}

// Get smart wait time or use default
function getEstimate(serviceId, position, duration, callback) {
    getSmartWaitTime(serviceId, position, duration, function(err, result) {
        if (err) {
            return callback({
                waitTime: getWaitTime(position, duration),
                estimateSource: "default"
            });
        }

        return callback(result);
    });
}


// Get estimated wait time before joining
router.get('/:serviceId/estimate', function(req, res) {
    const serviceId = validId(req.params.serviceId);

    if (!serviceId) {
        return res.status(400).json({ error: "Invalid ID" });
    }

    db.get(
        'SELECT * FROM Service WHERE service_id = ?',
        [serviceId],
        function(err, service) {
            if (err) {
                return res.status(500).json({ error: "Database error" });
            }
            if (!service) {
                return res.status(404).json({ error: "Service not found" });
            }

            findOpenQueue(serviceId, function(err, queue) {
                if (err) {
                    return res.status(500).json({ error: "Database error" });
                }
                if (!queue) {
                    return res.status(404).json({ error: "Queue not found" });
                }

                db.get(
                    "SELECT COUNT(*) AS waiting FROM QueueEntry WHERE queue_id = ? AND status = 'waiting'",
                    [queue.queue_id],
                    function(err, result) {
                        if (err) {
                            return res.status(500).json({ error: "Database error" });
                        }

                        const position = result.waiting + 1;

                        getEstimate(serviceId, position, service.expected_duration, function(estimate) {
                            return res.status(200).json({
                                service: service.service_name,
                                waiting: result.waiting,
                                acceptingArrivals: Boolean(queue.accepting_arrivals),
                                waitTime: estimate.waitTime,
                                estimateSource: estimate.estimateSource
                            });
                        });
                    }
                );
            });
        }
    );
});


// Join queue
router.post('/', function(req, res) {
    const userId = validUserId(req.body.userId);
    const serviceId = validId(req.body.serviceId);
    const name = req.body.name;

    if (!userId || !serviceId) {
        return res.status(400).json({ error: "Invalid ID" });
    }

    if (typeof name !== 'string' || name.trim() === '') {
        return res.status(400).json({ error: "Name is required" });
    }

    db.get(
        'SELECT * FROM Service WHERE service_id = ?',
        [serviceId],
        function(err, service) {
            if (err) {
                return res.status(500).json({ error: "Database error" });
            }
            if (!service) {
                return res.status(404).json({ error: "Service not found" });
            }

            db.get(
                'SELECT user_id FROM UserCredentials WHERE user_id = ?',
                [userId],
                function(err, user) {
                    if (err) {
                        return res.status(500).json({ error: "Database error" });
                    }
                    if (!user) {
                        return res.status(404).json({ error: "User not found" });
                    }

                    findOpenQueue(serviceId, function(err, queue) {
                        if (err) {
                            return res.status(500).json({ error: "Database error" });
                        }
                        if (!queue) {
                            return res.status(404).json({ error: "Queue not found" });
                        }

                        if (!queue.accepting_arrivals) {
                            return res.status(409).json({ error: "Queue is closed to arrivals" });
                        }
                        addQueueEntry(queue.queue_id, userId, function(err, inserted) {
                            if (err) return res.status(500).json({ error: "Database error" });
                            if (!inserted) {
                                return findUserEntry(userId, function(err, entry) {
                                    if (err) return res.status(500).json({ error: "Database error" });
                                    if (!entry) return res.status(409).json({ error: "Queue changed. Try again." });
                                    if (entry.status === 'in_service') {
                                        return res.status(409).json({ error: "User is currently being served" });
                                    }
                                    const message = entry.queue_id === queue.queue_id
                                        ? "User is already in this queue"
                                        : "User is already in another queue";
                                    res.status(400).json({ error: message });
                                });
                            }

                            getQueuePosition(queue.queue_id, inserted.position, inserted.entry_id, function(err, count) {
                                if (err) return res.status(500).json({ error: "Database error" });
                                const position = count.position;
                                getEstimate(serviceId, position, service.expected_duration, function(estimate) {
                                    res.status(201).json({
                                        message: "Successfully joined!",
                                        service: service.service_name,
                                        position,
                                        waitTime: estimate.waitTime,
                                        estimateSource: estimate.estimateSource,
                                        status: getStatus(position, false)
                                    });
                                });
                            });
                        });
                    });
                }
            );
        }
    );
});

// Leave queue
router.delete('/:serviceId/users/:userId', function(req, res) {
    const serviceId = validId(req.params.serviceId);
    const userId = validUserId(req.params.userId);

    if (!serviceId || !userId) {
        return res.status(400).json({ error: "Invalid ID" });
    }

    findOpenQueue(serviceId, function(err, queue) {
        if (err) {
            return res.status(500).json({ error: "Database error" });
        }
        if (!queue) {
            return res.status(404).json({ error: "Queue not found" });
        }

        findQueueEntry(queue.queue_id, userId, function(err, entry) {
            if (err) {
                return res.status(500).json({ error: "Database error" });
            }

            if (entry?.status === 'in_service') {
                return res.status(409).json({ error: "User is currently being served" });
            }
            if (!entry || entry.status !== 'waiting') {
                return res.status(404).json({ error: "User is not in this queue" });
            }

            finishQueueEntry(entry.entry_id, 'canceled', function(err) {
                if (err) {
                    return res.status(500).json({ error: "Database error" });
                }

                if (!this.changes) return res.status(409).json({ error: "Queue entry changed" });
                return res.status(200).json({ message: "You left the queue." });
            });
        });
    });
});

// Queue status
router.get('/:serviceId/users/:userId/status', function(req, res) {
    const serviceId = validId(req.params.serviceId);
    const userId = validUserId(req.params.userId);

    if (!serviceId || !userId) {
        return res.status(400).json({ error: "Invalid ID" });
    }

    db.get(
        'SELECT * FROM Service WHERE service_id = ?',
        [serviceId],
        function(err, service) {
            if (err) {
                return res.status(500).json({ error: "Database error" });
            }
            if (!service) {
                return res.status(404).json({ error: "Queue not found" });
            }

            findOpenQueue(serviceId, function(err, queue) {
                if (err) {
                    return res.status(500).json({ error: "Database error" });
                }
                if (!queue) {
                    return res.status(404).json({ error: "Queue not found" });
                }

                findQueueEntry(queue.queue_id, userId, function(err, entry) {
                    if (err) {
                        return res.status(500).json({ error: "Database error" });
                    }

                    if (entry?.status === 'in_service') {
                        return res.json({
                            service: service.service_name,
                            position: 0,
                            waitTime: 0,
                            status: "Now Serving",
                            serviceStartedAt: entry.service_started_at
                        });
                    }

                    if (!entry || entry.status !== 'waiting') {
                        return res.status(200).json({
                            service: service.service_name,
                            position: 0,
                            waitTime: 0,
                            status: getStatus(0, entry && entry.status === 'served')
                        });
                    }

                    getQueuePosition(queue.queue_id, entry.position, entry.entry_id, function(err, result) {
                        if (err) {
                            return res.status(500).json({ error: "Database error" });
                        }

                        const position = result.position;
                        const sendEstimate = estimate => res.status(200).json({
                            service: service.service_name,
                            position,
                            waitTime: estimate.waitTime,
                            estimateSource: estimate.estimateSource,
                            status: getStatus(position, false)
                        });
                        if (entry.manual_wait_minutes !== null) {
                            return sendEstimate({ waitTime: entry.manual_wait_minutes, estimateSource: "manual" });
                        }
                        getEstimate(serviceId, position, service.expected_duration, sendEstimate);
                    });
                });
            });
        }
    );
});

module.exports = router;

