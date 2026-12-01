const db = require("./db");

// Overall queue stats
function getReportSummary(filters, callback) {
    const sql = `
        SELECT qe.status, qe.join_time, qe.served_time
        FROM QueueEntry qe
        JOIN Queue q ON qe.queue_id = q.queue_id
        WHERE (? IS NULL OR DATE(qe.join_time) >= DATE(?))
          AND (? IS NULL OR DATE(qe.join_time) <= DATE(?))
          AND (? IS NULL OR q.service_id = ?)
    `;

    // Filter params
    const params = [
        filters.startDate, filters.startDate,
        filters.endDate, filters.endDate,
        filters.serviceId, filters.serviceId
    ];

    db.all(sql, params, (err, rows) => {
        if (err) return callback(err);

        let totalServed = 0;
        let totalWaiting = 0;
        let totalCanceled = 0;
        let totalWaitMinutes = 0;
        let servedWithTime = 0;

        // Count amount of each status and wait times
        rows.forEach((row) => {
            if (row.status === "served") {
                totalServed++;
                if (row.served_time && row.join_time) {
                    const diffMs = new Date(row.served_time) - new Date(row.join_time);
                    totalWaitMinutes += diffMs / 60000;
                    servedWithTime++;
                }
            } else if (row.status === "waiting") {
                totalWaiting++;
            } else if (row.status === "canceled") {
                totalCanceled++;
            }
        });

        // Calculate the average wait time in minutes, rounded to 2 decimal places
        const averageWaitTimeMinutes = servedWithTime > 0
            ? Number((totalWaitMinutes / servedWithTime).toFixed(2))
            : 0;

        callback(null, {
            totalEntries: rows.length,
            totalServed,
            totalWaiting,
            totalCanceled,
            averageWaitTimeMinutes
        });
    });
}

// Service activity breakdown of queues and wait times
function getServiceActivity(filters, callback) {
    const servicesSql = `
        SELECT service_id, service_name, description, expected_duration, priority_level
        FROM Service
        WHERE (? IS NULL OR service_id = ?)
        ORDER BY service_id ASC
    `;

    db.all(servicesSql, [filters.serviceId, filters.serviceId], (err, services) => {
        if (err) return callback(err);

        const entriesSql = `
            SELECT q.service_id, q.queue_id, qe.status, qe.join_time, qe.served_time
            FROM Queue q
            LEFT JOIN QueueEntry qe ON q.queue_id = qe.queue_id
                AND (? IS NULL OR DATE(qe.join_time) >= DATE(?))
                AND (? IS NULL OR DATE(qe.join_time) <= DATE(?))
            WHERE (? IS NULL OR q.service_id = ?)
        `;

        const params = [
            filters.startDate, filters.startDate,
            filters.endDate, filters.endDate,
            filters.serviceId, filters.serviceId
        ];

        db.all(entriesSql, params, (err, rows) => {
            if (err) return callback(err);

            // Group stats per service
            const results = services.map((s) => {
                const serviceRows = rows.filter((r) => r.service_id === s.service_id);
                const uniqueQueues = new Set(serviceRows.map((r) => r.queue_id));

                let totalParticipants = 0;
                let usersServed = 0;
                let usersWaiting = 0;
                let usersCanceled = 0;
                let waitSum = 0;
                let servedCount = 0;

                serviceRows.forEach((r) => {
                    if (!r.status) return;
                    totalParticipants++;
                    if (r.status === "served") {
                        usersServed++;
                        if (r.served_time && r.join_time) {
                            waitSum += (new Date(r.served_time) - new Date(r.join_time)) / 60000;
                            servedCount++;
                        }
                    } else if (r.status === "waiting") {
                        usersWaiting++;
                    } else if (r.status === "canceled") {
                        usersCanceled++;
                    }
                });

                return {
                    serviceId: s.service_id,
                    serviceName: s.service_name,
                    description: s.description,
                    expectedDuration: s.expected_duration,
                    priorityLevel: s.priority_level,
                    totalQueues: uniqueQueues.size,
                    totalParticipants,
                    usersServed,
                    usersWaiting,
                    usersCanceled,
                    averageWaitTimeMinutes: servedCount > 0 ? Number((waitSum / servedCount).toFixed(2)) : 0
                };
            });

            callback(null, results);
        });
    });
}

// User queue history
function getUserParticipationHistory(filters, callback) {
    const sql = `
        SELECT
            qe.entry_id,
            qe.user_id,
            up.full_name,
            uc.email,
            s.service_id,
            s.service_name,
            q.queue_id,
            q.status AS queue_status,
            qe.position,
            qe.status AS participation_status,
            qe.join_time,
            qe.served_time
        FROM QueueEntry qe
        JOIN Queue q ON qe.queue_id = q.queue_id
        JOIN Service s ON q.service_id = s.service_id
        LEFT JOIN UserCredentials uc ON qe.user_id = uc.user_id
        LEFT JOIN UserProfile up ON qe.user_id = up.user_id
        WHERE (? IS NULL OR DATE(qe.join_time) >= DATE(?))
          AND (? IS NULL OR DATE(qe.join_time) <= DATE(?))
          AND (? IS NULL OR s.service_id = ?)
        ORDER BY qe.join_time DESC, qe.entry_id DESC
    `;

    const params = [
        filters.startDate, filters.startDate,
        filters.endDate, filters.endDate,
        filters.serviceId, filters.serviceId
    ];

    db.all(sql, params, (err, rows) => {
        if (err) return callback(err);

        // Format history row data with calculated wait times
        const history = rows.map((row) => {
            let waitTimeMinutes = null;
            if (row.participation_status === "served" && row.served_time && row.join_time) {
                const diffMs = new Date(row.served_time) - new Date(row.join_time);
                waitTimeMinutes = Number((diffMs / 60000).toFixed(2));
            }

            return {
                entryId: row.entry_id,
                userId: row.user_id,
                fullName: row.full_name || row.email || row.user_id,
                email: row.email || "",
                serviceId: row.service_id,
                serviceName: row.service_name,
                queueId: row.queue_id,
                queueStatus: row.queue_status,
                position: row.position,
                participationStatus: row.participation_status,
                joinTime: row.join_time,
                servedTime: row.served_time,
                waitTimeMinutes
            };
        });

        callback(null, history);
    });
}

module.exports = {
    getReportSummary,
    getServiceActivity,
    getUserParticipationHistory
};