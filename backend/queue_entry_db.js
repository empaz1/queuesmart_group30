
const db = require('./db');

// Get open queue
function findOpenQueue(serviceId, callback) {
    db.get(
        "SELECT * FROM Queue WHERE service_id = ? AND status = 'open' ORDER BY queue_id DESC LIMIT 1",
        [serviceId],
        callback
    );
}

// Add user to queue
function addQueueEntry(queueId, userId, callback) {
    db.get(`
        INSERT INTO QueueEntry (queue_id, user_id, position)
        SELECT ?, ?, COALESCE(MAX(position), 0) + 1
        FROM QueueEntry WHERE queue_id = ? AND status = 'waiting'
        HAVING EXISTS (SELECT 1 FROM Queue WHERE queue_id = ? AND status = 'open' AND accepting_arrivals = 1)
        AND NOT EXISTS (SELECT 1 FROM QueueEntry WHERE user_id = ? AND status IN ('waiting', 'in_service'))
        RETURNING entry_id, position
    `, [queueId, userId, queueId, queueId, userId], callback);
}

function findUserEntry(userId, callback) {
    db.get(
        "SELECT * FROM QueueEntry WHERE user_id = ? AND status IN ('waiting', 'in_service')",
        [userId],
        callback
    );
}

// Find user's queue entry
function findQueueEntry(queueId, userId, callback) {
    db.get(
        'SELECT * FROM QueueEntry WHERE queue_id = ? AND user_id = ? ORDER BY entry_id DESC LIMIT 1',
        [queueId, userId],
        callback
    );
}

// Get current position
function getQueuePosition(queueId, position, entryId, callback) {
    db.get(
        "SELECT COUNT(*) AS position FROM QueueEntry WHERE queue_id = ? AND status = 'waiting' AND (position < ? OR (position = ? AND entry_id <= ?))",
        [queueId, position, position, entryId],
        callback
    );
}

// Update the selected entry and advance the queue using its current position.
function finishQueueEntry(entryId, status, callback) {
    db.run(`
        WITH target AS MATERIALIZED (
            SELECT entry_id, queue_id, position FROM QueueEntry
            WHERE entry_id = ? AND status = 'waiting'
            AND (? <> 'served' OR EXISTS (
                SELECT 1 FROM Queue q WHERE q.queue_id = QueueEntry.queue_id
                AND q.status = 'open' AND q.flow_paused = 0
                AND NOT EXISTS (SELECT 1 FROM QueueEntry active
                    WHERE active.queue_id = q.queue_id AND active.status = 'in_service')
            ))
        )
        UPDATE QueueEntry AS entry
        SET status = CASE WHEN entry.entry_id = target.entry_id THEN ? ELSE entry.status END,
            served_time = CASE
                WHEN entry.entry_id = target.entry_id AND ? = 'served' THEN CURRENT_TIMESTAMP
                ELSE entry.served_time END,
            service_started_at = CASE
                WHEN entry.entry_id = target.entry_id AND ? = 'served' THEN CURRENT_TIMESTAMP
                ELSE entry.service_started_at END,
            service_completed_at = CASE
                WHEN entry.entry_id = target.entry_id AND ? = 'served' THEN CURRENT_TIMESTAMP
                ELSE entry.service_completed_at END,
            position = CASE WHEN entry.entry_id = target.entry_id THEN entry.position ELSE entry.position - 1 END
        FROM target
        WHERE entry.queue_id = target.queue_id AND entry.status = 'waiting'
        AND (entry.entry_id = target.entry_id OR entry.position > target.position)
    `, [entryId, status, status, status, status, status], callback);
}

function startNextService(serviceId, callback) {
    db.all(`
        WITH target AS MATERIALIZED (
            SELECT entry.entry_id, entry.queue_id, entry.position
            FROM QueueEntry entry JOIN Queue q ON q.queue_id = entry.queue_id
            WHERE entry.queue_id = (
                SELECT MAX(queue_id) FROM Queue WHERE service_id = ? AND status = 'open'
            )
            AND entry.status = 'waiting' AND q.flow_paused = 0
            AND NOT EXISTS (SELECT 1 FROM QueueEntry active
                WHERE active.queue_id = q.queue_id AND active.status = 'in_service')
            ORDER BY entry.position, entry.entry_id LIMIT 1
        )
        UPDATE QueueEntry AS entry
        SET status = CASE WHEN entry.entry_id = target.entry_id THEN 'in_service' ELSE entry.status END,
            service_started_at = CASE WHEN entry.entry_id = target.entry_id THEN CURRENT_TIMESTAMP
                                      ELSE entry.service_started_at END,
            position = CASE WHEN entry.entry_id = target.entry_id THEN entry.position
                            ELSE MAX(1, entry.position - 1) END
        FROM target
        WHERE entry.queue_id = target.queue_id AND entry.status = 'waiting'
        AND (entry.entry_id = target.entry_id OR entry.position > target.position
            OR (entry.position = target.position AND entry.entry_id > target.entry_id))
        RETURNING entry_id AS entryId, user_id AS userId, status, service_started_at AS serviceStartedAt
    `, [serviceId], (err, rows) => {
        if (err) return callback(err);
        callback(null, rows.find(row => row.status === 'in_service'));
    });
}

function completeService(serviceId, entryId, callback) {
    db.get(`
        UPDATE QueueEntry
        SET status = 'served', served_time = CURRENT_TIMESTAMP, service_completed_at = CURRENT_TIMESTAMP
        WHERE entry_id = ? AND status = 'in_service'
        AND queue_id IN (SELECT queue_id FROM Queue WHERE service_id = ?)
        RETURNING entry_id AS entryId, user_id AS userId, status,
                  service_started_at AS serviceStartedAt, service_completed_at AS serviceCompletedAt
    `, [entryId, serviceId], callback);
}

module.exports = {
    findOpenQueue,
    addQueueEntry,
    findUserEntry,
    findQueueEntry,
    getQueuePosition,
    finishQueueEntry,
    startNextService,
    completeService
};
