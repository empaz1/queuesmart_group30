
const db = require('./db');

// Calculate estimated wait time
function getSmartWaitTime(serviceId, position, expectedDuration, callback) {
    const defaultWait = Math.max(0, position - 1) * expectedDuration;

    if (position <= 1) {
        return callback(null, {
            waitTime: 0,
            estimateSource: "queue-position"
        });
    }

    // Get recent wait times for the service
    const sql = `
        SELECT
            (julianday(COALESCE(qe.service_started_at, qe.served_time)) - julianday(qe.join_time)) * 1440 AS wait_minutes
        FROM QueueEntry qe
        JOIN Queue q ON qe.queue_id = q.queue_id
        WHERE q.service_id = ?
            AND qe.status = 'served'
            AND COALESCE(qe.service_started_at, qe.served_time) IS NOT NULL
            AND julianday(COALESCE(qe.service_started_at, qe.served_time)) >= julianday(qe.join_time)
        ORDER BY COALESCE(qe.service_started_at, qe.served_time) DESC
        LIMIT 20
    `;

    db.all(sql, [serviceId], function(err, rows) {
        if (err) {
            return callback(err);
        }

        // Use default wait time if there is not enough history
        if (rows.length < 3) {
            return callback(null, {
                waitTime: defaultWait,
                estimateSource: "default"
            });
        }

        let totalWait = 0;

        rows.forEach(function(row) {
            totalWait += row.wait_minutes;
        });

        const averageWait = totalWait / rows.length;

        // Combine current and historical wait times
        const waitTime = Math.round(defaultWait * 0.7 + averageWait * 0.3);

        return callback(null, {
            waitTime: waitTime,
            estimateSource: "historical"
        });
    });
}

module.exports = {
    getSmartWaitTime
};

