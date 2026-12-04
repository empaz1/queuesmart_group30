const express = require('express');
const router = express.Router();
const db = require('./db');
const { finishQueueEntry } = require('./queue_entry_db');
const { getSmartWaitTime } = require('./smart_wait_time');

router.get("/", function(req, res){
    const includeControls = req.query.controls === "1";
    const sql = `
        SELECT
            q.queue_id,
            q.service_id,
            qe.user_id,
            qe.entry_id,
            qe.manual_wait_minutes,
            q.flow_paused,
            q.accepting_arrivals,
            s.expected_duration,
            active.entry_id AS active_entry_id,
            active.user_id AS active_user_id,
            active.service_started_at,
            COALESCE(active_profile.full_name, active.user_id) AS active_name,
            COALESCE(up.full_name, qe.user_id) AS name
        FROM Queue q
        JOIN Service s ON s.service_id = q.service_id
        LEFT JOIN QueueEntry qe
            ON q.queue_id = qe.queue_id
            AND qe.status = 'waiting'
        LEFT JOIN UserProfile up
            ON qe.user_id = up.user_id
        LEFT JOIN QueueEntry active ON active.queue_id = q.queue_id AND active.status = 'in_service'
        LEFT JOIN UserProfile active_profile ON active_profile.user_id = active.user_id
        WHERE q.queue_id = (SELECT MAX(open.queue_id) FROM Queue open
                            WHERE open.service_id = q.service_id AND open.status = 'open')
        ORDER BY q.service_id, qe.position, qe.entry_id
    `;

    db.all(sql, [], function(err, rows) {
        if (err) {
            return res.status(500).json({
                error: "Unable to get queues"
            });
        }

        const queueMap = new Map();

        const estimates = [];
        rows.forEach(row => {
            if (!queueMap.has(row.queue_id)) {
                queueMap.set(row.queue_id, {
                    serviceId: row.service_id,
                    users: [],
                    ...(includeControls && {
                        flowPaused: Boolean(row.flow_paused),
                        acceptingArrivals: Boolean(row.accepting_arrivals),
                        nowServing: row.active_entry_id === null ? null : {
                            entryId: row.active_entry_id,
                            userId: row.active_user_id,
                            name: row.active_name,
                            serviceStartedAt: row.service_started_at
                        }
                    })
                });
            }

            if (row.user_id !== null) {
                const { users } = queueMap.get(row.queue_id);
                const user = { id: row.user_id, name: row.name };
                users.push(user);
                if (includeControls) {
                    Object.assign(user, {
                        entryId: row.entry_id,
                        manualWaitMinutes: row.manual_wait_minutes,
                        waitTime: row.manual_wait_minutes
                    });
                    if (user.waitTime === null) {
                        estimates.push(new Promise((resolve, reject) => {
                            getSmartWaitTime(row.service_id, users.length, row.expected_duration, (err, estimate) => {
                                if (err) return reject(err);
                                user.waitTime = estimate.waitTime;
                                resolve();
                            });
                        }));
                    }
                }
            }
        });

        Promise.all(estimates).then(
            () => res.json(Array.from(queueMap.values())),
            () => res.status(500).json({ error: "Unable to estimate queue waits" })
        );
    });
});

router.patch("/:serviceId/controls", (req, res) => {
    const serviceId = Number(req.params.serviceId);
    const { acceptingArrivals, flowPaused } = req.body || {};
    if (!Number.isSafeInteger(serviceId) || serviceId < 1 ||
        (acceptingArrivals === undefined && flowPaused === undefined) ||
        (acceptingArrivals !== undefined && typeof acceptingArrivals !== "boolean") ||
        (flowPaused !== undefined && typeof flowPaused !== "boolean")) {
        return res.status(400).json({ error: "Invalid queue controls" });
    }

    db.get(`
        UPDATE Queue SET accepting_arrivals = COALESCE(?, accepting_arrivals),
                         flow_paused = COALESCE(?, flow_paused)
        WHERE queue_id = (SELECT MAX(queue_id) FROM Queue WHERE service_id = ? AND status = 'open')
        RETURNING accepting_arrivals, flow_paused
    `, [acceptingArrivals ?? null, flowPaused ?? null, serviceId], (err, row) => {
        if (err) return res.status(500).json({ error: "Unable to update queue controls" });
        if (!row) return res.status(404).json({ error: "Queue not found" });
        res.json({ acceptingArrivals: Boolean(row.accepting_arrivals), flowPaused: Boolean(row.flow_paused) });
    });
});

router.put("/:serviceId/entries/:entryId/wait", (req, res) => {
    const serviceId = Number(req.params.serviceId);
    const entryId = Number(req.params.entryId);
    const { minutes } = req.body || {};
    if (!Number.isSafeInteger(serviceId) || serviceId < 1 || !Number.isSafeInteger(entryId) || entryId < 1 ||
        (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 600))) {
        return res.status(400).json({ error: "Wait must be a whole number from 0 to 600 or null" });
    }

    db.run(`
        UPDATE QueueEntry SET manual_wait_minutes = ?
        WHERE entry_id = ? AND status = 'waiting'
        AND queue_id = (SELECT MAX(queue_id) FROM Queue WHERE service_id = ? AND status = 'open')
    `, [minutes, entryId, serviceId], function(err) {
        if (err) return res.status(500).json({ error: "Unable to update wait time" });
        if (!this.changes) return res.status(404).json({ error: "Waiting entry not found" });
        res.json({ entryId, manualWaitMinutes: minutes });
    });
});

router.delete("/:serviceId/users/:userId", function(req, res) {
    const serviceId = Number(req.params.serviceId);
    const userId = req.params.userId;

    if (!Number.isInteger(serviceId) || serviceId <= 0) {
        return res.status(400).json({ error: "Invalid service ID" });
    }

    const q_sql = `SELECT queue_id FROM Queue WHERE service_id = ? AND status = 'open' ORDER BY queue_id DESC LIMIT 1`;

    if (!userId || !userId.trim()) {
        return res.status(400).json({ error: "Invalid user ID" });
    }

    db.get(q_sql, [serviceId], function(err, queue) {
        if (err) {
            return res.status(500).json({ error: "Error retrieving queue" });
        }

        if (!queue) {
            return res.status(404).json({ error: "Queue not found" });
        }

        db.get(
            `SELECT
                qe.entry_id,
                qe.position,
                qe.user_id AS id,
                COALESCE(up.full_name, qe.user_id) AS name
            FROM QueueEntry qe
            LEFT JOIN UserProfile up
                ON qe.user_id = up.user_id
            WHERE qe.queue_id = ?
                AND qe.user_id = ?
                AND qe.status = 'waiting'`,
            [queue.queue_id, userId],
            function(err, user) {
                if (err) {
                    return res.status(500).json({ error: "Error retrieving user" });
                }

                if (!user) {
                    return res.status(404).json({ error: "User not found in queue" });
                }

                finishQueueEntry(user.entry_id, 'canceled', function(err) {
                    if (err) {
                        return res.status(500).json({ error: "Unable to delete user" });
                    }

                    if (this.changes === 0) {
                        return res.status(404).json({ error: "User not found in queue" });
                    }

                    return res.status(200).json({
                        message: "User removed from queue",
                        user: {
                            id: user.id,
                            name: user.name
                        }
                    });
                });
            }
        );
    }); 
}); 

              
router.post("/:serviceId/serve", function(req, res){
    const serviceId = Number(req.params.serviceId);
    
    if(!Number.isInteger(serviceId) || serviceId <= 0){
        return res.status(400).json({ error: "Invalid service ID"});
    }

    const q_sql = `
        SELECT queue_id, flow_paused, EXISTS (SELECT 1 FROM QueueEntry active
            WHERE active.queue_id = Queue.queue_id AND active.status = 'in_service') AS in_service
        FROM Queue WHERE service_id = ? AND status = 'open' ORDER BY queue_id DESC LIMIT 1
    `;

    db.get(q_sql, [serviceId], function(err, queue){
        if(err){
            return res.status(500).json({error: "Error retrieving queue"});
        }
        if(!queue){
            return res.status(404).json({error: "Queue not found"});
        }

        if (queue.in_service) return res.status(409).json({ error: "Finish the current service first" });
        if (queue.flow_paused) return res.status(409).json({ error: "Queue flow is paused" });

        const u_sql = `
        SELECT
            qe.entry_id,
            qe.position,
            qe.user_id AS id,
            COALESCE(up.full_name, qe.user_id) AS name
        FROM QueueEntry qe
        LEFT JOIN UserProfile up
            ON qe.user_id = up.user_id
        WHERE qe.queue_id = ?
        AND qe.status = 'waiting'
        ORDER BY qe.position ASC, qe.entry_id ASC
        LIMIT 1`;

        db.get(u_sql, [queue.queue_id], function(err, user){
            if(err){
                return res.status(500).json({error: "Error retrieving user"});
            }
            if(!user){
                return res.status(404).json({error: "No users in queue"});
            }
            finishQueueEntry(user.entry_id, 'served', function(err){
                if (err){
                    return res.status(500).json({error: "Unable to serve user"});
                }

                if(this.changes === 0){
                    return res.status(409).json({error: "Conflict Error"});
                }
                
                return res.status(200).json({message: "User served", user:{
                    id: user.id,
                    name: user.name
                }});
            });

        });
    });
})

router.put("/:serviceId/reorder", function(req, res){
    const serviceId = Number(req.params.serviceId);
    const { userIds } = req.body || {};

    if(!Array.isArray(userIds)) {
        return res.status(400).json({ error: "User ID's must be an array"});
    }


    const q_sql = `SELECT queue_id FROM Queue WHERE service_id = ? AND status = 'open' ORDER BY queue_id DESC LIMIT 1`;

    db.get(q_sql, [serviceId], function(err, queue){
        if(err){
            return res.status(500).json({error: "Error retrieving queue"});
        }
        if(!queue){
            return res.status(404).json({error: "Queue not found"});
        }

        db.all(`
            SELECT
                qe.user_id AS id,
                COALESCE(up.full_name, qe.user_id) AS name
            FROM QueueEntry qe
            LEFT JOIN UserProfile up
                ON qe.user_id = up.user_id
            WHERE qe.queue_id = ?
            AND qe.status = 'waiting'
        `, [queue.queue_id], function(err, users){
            if(err){
                return res.status(500).json({error: "Error retrieving users"});
            }

            const current = users.map(u => String(u.id));
            const newOrder = userIds.map(id => String(id));

            if(newOrder.length !== current.length || !newOrder.every(id => current.includes(id)) || new Set(newOrder).size !== newOrder.length) {
                return res.status(400).json({error: "Incorrect User IDs"});
            }

            if(newOrder.length === 0){
                return res.status(200).json({message: "Queue reordered", queue: {serviceId, users: []}});
            }

            const sql = `
                WITH requested AS MATERIALIZED (
                    SELECT CAST(value AS TEXT) AS user_id, key + 1 AS position FROM json_each(?)
                )
                UPDATE QueueEntry AS entry SET position = requested.position
                FROM requested
                WHERE entry.user_id = requested.user_id AND entry.queue_id = ? AND entry.status = 'waiting'
                AND (SELECT COUNT(*) FROM QueueEntry WHERE queue_id = ? AND status = 'waiting') = ?
                AND (SELECT COUNT(*) FROM QueueEntry waiting JOIN requested USING (user_id)
                     WHERE waiting.queue_id = ? AND waiting.status = 'waiting') = ?`;
            const params = [JSON.stringify(newOrder), queue.queue_id, queue.queue_id, newOrder.length,
                queue.queue_id, newOrder.length];

            db.run(sql, params, function(err) {
                if(err){
                    return res.status(500).json({error: "Unable to reorder queue"});
                }

                if (!this.changes) return res.status(409).json({ error: "Queue changed. Try again." });

                const reorderedUsers = newOrder.map(id => users.find(u => String(u.id) === id));
                return res.status(200).json({message: "Queue reordered", queue: {serviceId, users: reorderedUsers}});
            });
        });
    });

})

module.exports = router;
