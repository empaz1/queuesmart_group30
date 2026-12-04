const express = require("express");
const router = express.Router();
const { verifyAdmin } = require("./user_roles");
const db = require("./db");
const { finishQueueEntry, startNextService, completeService } = require("./queue_entry_db");

router.get('/dashboard', verifyAdmin, (req, res) => {

    db.get("SELECT COUNT(*) AS count FROM UserCredentials", [], (err, userRow) => {
        if (err) return res.status(500).json({ error: "Database error counting users" });
        const totalUsers = userRow ? userRow.count : 0;

        const servicesQuery = `SELECT service_id as id, service_name as name, description, expected_duration as duration, priority_level as priority FROM Service`;
        
        db.all(servicesQuery, [], (err, services) => {
            if (err) return res.status(500).json({ error: "Database error fetching services" });

            const serviceOverview = services || [];

            serviceOverview.forEach(s => s.waiting = []);
            
            const waitingQuery = `
                SELECT q.service_id, qe.user_id 
                FROM QueueEntry qe 
                JOIN Queue q ON qe.queue_id = q.queue_id 
                WHERE qe.status = 'waiting'
                AND q.queue_id = (SELECT MAX(open.queue_id) FROM Queue open
                    WHERE open.service_id = q.service_id AND open.status = 'open')
                ORDER BY qe.position ASC, qe.entry_id ASC
            `;
            db.all(waitingQuery, [], (err, waitingUsers) => {
                if (err) return res.status(500).json({ error: "Database error fetching queues" });
                
                const totalQueuedUsers = waitingUsers ? waitingUsers.length : 0;

                if (waitingUsers) {
                    waitingUsers.forEach(wu => {
                        const service = serviceOverview.find(s => s.id === wu.service_id);
                        if (service) {
                            service.waiting.push(wu.user_id);
                        }
                    });
                }

                return res.status(200).json({
                    totalUsers,
                    totalServices: serviceOverview.length,
                    totalQueuedUsers,
                    services: serviceOverview
                });
            });
        });
    });
});
router.post('/queues/call-next',verifyAdmin,(req, res) => {
    
    const targetServiceId = Number(req.body?.serviceId);
    if (!Number.isSafeInteger(targetServiceId) || targetServiceId < 1) {
        return res.status(400).json({ error: "Invalid service ID" });
    }

    const findQuery = `
        SELECT qe.entry_id, qe.user_id, q.queue_id, q.flow_paused,
            EXISTS (SELECT 1 FROM QueueEntry active
                WHERE active.queue_id = q.queue_id AND active.status = 'in_service') AS in_service
        FROM Queue q LEFT JOIN QueueEntry qe ON qe.queue_id = q.queue_id AND qe.status = 'waiting'
        WHERE q.queue_id = (SELECT MAX(open.queue_id) FROM Queue open
            WHERE open.service_id = ? AND open.status = 'open')
        ORDER BY qe.position, qe.entry_id LIMIT 1
    `;
    db.get(findQuery, [targetServiceId], (err, nextUser) => {
        if (err) return res.status(500).json({ error: "Database error fetching next user" });

        if (nextUser?.in_service) return res.status(409).json({ error: "Finish the current service first" });
        if (!nextUser?.entry_id) {
            return res.status(404).json({ error: "No customers waiting in the queue" });
        }

        if (nextUser.flow_paused) return res.status(409).json({ error: "Queue flow is paused" });

        finishQueueEntry(nextUser.entry_id, 'served', function(err) {
            if (err) return res.status(500).json({ error: "Database error updating queue" });

            if (!this.changes) return res.status(409).json({ error: "Queue changed. Try again." });

            db.all("SELECT user_id FROM QueueEntry WHERE queue_id = ? AND status = 'waiting' ORDER BY position ASC", [nextUser.queue_id], (err, remaining) => {
                if (err) return res.status(500).json({ error: "Database error fetching remaining queue" });
                
                return res.status(200).json({ 
                    message: "Successfully called the next customer",
                    nextUser: nextUser.user_id,
                    remainingQueue: remaining ? remaining.map(r => r.user_id) : []
                });
            });
        });
    });
});

router.post('/queues/:serviceId/start-service', verifyAdmin, (req, res) => {
    const serviceId = Number(req.params.serviceId);
    if (!Number.isSafeInteger(serviceId) || serviceId < 1) {
        return res.status(400).json({ error: "Invalid service ID" });
    }

    startNextService(serviceId, (err, entry) => {
        if (err) return res.status(500).json({ error: "Unable to start service" });
        if (entry) return res.json(entry);

        db.get(`
            SELECT q.flow_paused, EXISTS (SELECT 1 FROM QueueEntry active
                WHERE active.queue_id = q.queue_id AND active.status = 'in_service') AS in_service
            FROM Queue q WHERE q.service_id = ? AND q.status = 'open'
            ORDER BY q.queue_id DESC LIMIT 1
        `, [serviceId], (err, queue) => {
            if (err) return res.status(500).json({ error: "Unable to read queue state" });
            if (!queue) return res.status(404).json({ error: "Queue not found" });
            if (queue.in_service) return res.status(409).json({ error: "Finish the current service first" });
            if (queue.flow_paused) return res.status(409).json({ error: "Queue flow is paused" });
            res.status(409).json({ error: "No customer could be called. Refresh the queue and try again." });
        });
    });
});

router.post('/queues/:serviceId/entries/:entryId/finish-service', verifyAdmin, (req, res) => {
    const serviceId = Number(req.params.serviceId);
    const entryId = Number(req.params.entryId);
    if (![serviceId, entryId].every(id => Number.isSafeInteger(id) && id > 0)) {
        return res.status(400).json({ error: "Invalid service or entry ID" });
    }
    completeService(serviceId, entryId, (err, entry) => {
        if (err) return res.status(500).json({ error: "Unable to finish service" });
        if (!entry) return res.status(409).json({ error: "The selected customer is no longer in service" });
        res.json(entry);
    });
});

module.exports = router;

        
