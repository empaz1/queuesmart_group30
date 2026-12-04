const express = require('express');
const db = require('./db');
const { requireUser, requireOwner } = require('./user_roles');
const { getSmartWaitTime } = require('./smart_wait_time');

const router = express.Router();
const defaultPreferences = { emailAlerts: true, smsAlerts: false };
const ownAccount = [requireUser, requireOwner];

router.get('/profile/:userId', ownAccount, (req, res) => {
    db.get(`
        SELECT user_id AS userId, full_name AS fullName, email, phone, preferences
        FROM UserProfile WHERE user_id = ?
    `, [req.user.user_id], (err, profile) => {
        if (err) return res.status(500).json({ error: 'Database error retrieving profile.' });
        if (!profile) return res.status(404).json({ error: 'User profile not found.' });
        try {
            profile.preferences = JSON.parse(profile.preferences);
        } catch {
            profile.preferences = defaultPreferences;
        }
        res.json(profile);
    });
});

function saveProfile(req, res) {
    const creating = req.method === 'POST';
    const { fullName, phone = null, preferences } = req.body || {};
    if (typeof fullName !== 'string' || !fullName.trim() || fullName.trim().length > 100) {
        return res.status(400).json({ error: 'Full name must be between 1 and 100 characters.' });
    }
    if (phone !== null && (typeof phone !== 'string' || phone.length > 20)) {
        return res.status(400).json({ error: 'Phone must be at most 20 characters.' });
    }
    if (preferences !== undefined && (!preferences || Array.isArray(preferences) || typeof preferences !== 'object')) {
        return res.status(400).json({ error: 'Preferences must be an object.' });
    }

    const serialized = preferences === undefined ? null : JSON.stringify(preferences);
    const sql = creating
        ? `INSERT INTO UserProfile (full_name, phone, preferences, user_id, email)
           SELECT ?, ?, ?, user_id, email FROM UserCredentials WHERE user_id = ?`
        : `UPDATE UserProfile SET full_name = ?, phone = ?, preferences = COALESCE(?, preferences)
           WHERE user_id = ?`;
    const params = [fullName.trim(), phone, serialized ?? (creating ? JSON.stringify(defaultPreferences) : null), req.user.user_id];
    db.run(sql, params, function(err) {
        if (err?.code === 'SQLITE_CONSTRAINT' && creating) {
            return res.status(409).json({ error: 'User profile already exists.' });
        }
        if (err) return res.status(500).json({ error: 'Database error saving profile.' });
        if (!this.changes) return res.status(404).json({ error: 'User profile not found.' });
        res.status(creating ? 201 : 200).json({ message: creating ? 'Profile created successfully.' : 'Profile updated successfully.' });
    });
}

router.post('/profile', ownAccount, saveProfile);
router.put('/profile/:userId', ownAccount, saveProfile);

router.get('/notifications/:userId', ownAccount, (req, res) => {
    db.all(`
        SELECT notification_id AS notificationId, user_id AS userId, message, timestamp, status
        FROM NotificationHistory WHERE user_id = ? ORDER BY notification_id DESC
    `, [req.user.user_id], (err, rows) => {
        if (err) return res.status(500).json({ error: 'Database error retrieving notifications.' });
        res.json(rows);
    });
});

router.post('/notifications', ownAccount, (req, res) => {
    const { message } = req.body || {};
    if (typeof message !== 'string' || !message.trim() || message.trim().length > 500) {
        return res.status(400).json({ error: 'Message must be between 1 and 500 characters.' });
    }
    db.run('INSERT INTO NotificationHistory (user_id, message) VALUES (?, ?)',
        [req.user.user_id, message.trim()], function(err) {
            if (err) return res.status(500).json({ error: 'Database error saving notification.' });
            res.status(201).json({ notificationId: this.lastID, message: 'Notification saved successfully.' });
        });
});

function changeNotification(action) {
    return (req, res) => {
        const notificationId = Number(req.params.notificationId);
        if (!Number.isSafeInteger(notificationId) || notificationId < 1) {
            return res.status(400).json({ error: 'Invalid notification ID.' });
        }
        const sql = action === 'delete'
            ? 'DELETE FROM NotificationHistory WHERE notification_id = ? AND user_id = ?'
            : 'UPDATE NotificationHistory SET status = ? WHERE notification_id = ? AND user_id = ?';
        const params = action === 'delete'
            ? [notificationId, req.user.user_id]
            : [action, notificationId, req.user.user_id];
        db.run(sql, params, function(err) {
            if (err) return res.status(500).json({ error: 'Database error updating notification.' });
            if (!this.changes) return res.status(404).json({ error: 'Notification not found.' });
            res.json({ message: 'Notification updated.' });
        });
    };
}

router.patch('/notifications/:notificationId/read', requireUser, changeNotification('viewed'));
router.patch('/notifications/:notificationId/unread', requireUser, changeNotification('sent'));
router.delete('/notifications/item/:notificationId', requireUser, changeNotification('delete'));
router.delete('/notifications/:userId', ownAccount, (req, res) => {
    db.run('DELETE FROM NotificationHistory WHERE user_id = ?', [req.user.user_id], err => {
        if (err) return res.status(500).json({ error: 'Database error deleting notifications.' });
        res.json({ message: 'Notifications cleared' });
    });
});

router.get('/queue/user/:userId', ownAccount, (req, res) => {
    db.get(`
        SELECT qe.entry_id, qe.status, qe.service_started_at, s.service_id, s.service_name, s.expected_duration, qe.manual_wait_minutes,
            (SELECT COUNT(*) FROM QueueEntry w
             WHERE w.queue_id = qe.queue_id AND w.status = 'waiting'
             AND (w.position < qe.position OR (w.position = qe.position AND w.entry_id <= qe.entry_id))) AS position
        FROM QueueEntry qe
        JOIN Queue q ON q.queue_id = qe.queue_id
        JOIN Service s ON s.service_id = q.service_id
        WHERE qe.user_id = ? AND (qe.status = 'in_service' OR (qe.status = 'waiting' AND q.status = 'open'))
        ORDER BY qe.entry_id DESC LIMIT 1
    `, [req.user.user_id], (err, entry) => {
        if (err) return res.status(500).json({ error: 'Database error retrieving queue.' });
        if (!entry) return res.json({ active: false, ticket: null });
        const sendEstimate = waitTime => res.json({
            active: true, ticket: `R-${entry.entry_id}`, serviceId: entry.service_id,
            service: entry.service_name, position: entry.position, estimatedWaitMinutes: waitTime,
            ...(entry.status === 'in_service' && { status: 'Now Serving', serviceStartedAt: entry.service_started_at })
        });
        if (entry.status === 'in_service') return sendEstimate(0);
        if (entry.manual_wait_minutes !== null) return sendEstimate(entry.manual_wait_minutes);
        getSmartWaitTime(entry.service_id, entry.position, entry.expected_duration, (estimateError, estimate) => {
            if (estimateError) return res.status(500).json({ error: 'Database error estimating wait.' });
            sendEstimate(estimate.waitTime);
        });
    });
});

router.get('/history/:userId', ownAccount, (req, res) => {
    db.all(`
        SELECT 'R-' || qe.entry_id AS ticket, s.service_name AS service,
            DATE(qe.join_time) AS date, qe.served_time AS servedTime,
            qe.service_started_at AS serviceStartedAt, qe.service_completed_at AS serviceCompletedAt,
            CASE qe.status WHEN 'served' THEN 'Completed' ELSE 'Cancelled' END AS status
        FROM QueueEntry qe
        JOIN Queue q ON q.queue_id = qe.queue_id
        JOIN Service s ON s.service_id = q.service_id
        WHERE qe.user_id = ? AND qe.status IN ('served', 'canceled')
        ORDER BY qe.entry_id DESC
    `, [req.user.user_id], (err, history) => {
        if (err) return res.status(500).json({ error: 'Database error retrieving history.' });
        res.json(history);
    });
});

module.exports = router;
