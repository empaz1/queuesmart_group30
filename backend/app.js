const express = require('express');
const app = express();
app.use(express.json());
const path = require('path');
const { verifyAdmin, requireUser, requireOwner } = require('./user_roles');

app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (origin && req.method !== 'GET' && req.method !== 'HEAD') {
        try {
            if (new URL(origin).host === req.get('host')) return next();
        } catch {
            // Reject malformed origins along with cross-origin requests.
        }
        return res.status(403).json({ error: 'Cross-origin changes are not allowed.' });
    }
    next();
});

function adminWrites(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    verifyAdmin(req, res, next);
}
app.use(express.static(path.join(__dirname, '../frontend')));

app.get("/", function(req, res) {
    res.sendFile(path.join(__dirname, '../frontend/login_screen.html'));
});

const loginRouter = require('./login_backend');
app.use('/api/auth', loginRouter);

const adminRouter = require('./admin_backend');
app.use('/api/admin', adminRouter);

const reportingRouter = require('./reporting_backend');
app.use('/api/admin/reports', reportingRouter);

const serviceManagementRouter = require('./services_backend');
app.use("/api/services", adminWrites, serviceManagementRouter);

const queueManagerRouter = require('./queues_backend');
app.use("/api/queues", verifyAdmin, queueManagerRouter);

// Join Queue and Queue Status
const joinQueueRouter = require('./join_queue_backend');
app.post('/api/join-queue', requireUser, requireOwner);
app.use('/api/join-queue/:serviceId/users/:userId', requireUser, requireOwner);
app.use('/api/join-queue', joinQueueRouter);
app.use('/api', require('./account_backend'));

app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    if (err.status === 413) return res.status(413).json({ error: 'Request body is too large.' });
    console.error(err);
    res.status(500).json({ error: 'Internal server error.' });
});

module.exports = app;

