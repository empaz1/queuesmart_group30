const express = require('express');
const app = express();
app.use(express.json());
const path = require('path');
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
app.use("/api/services", serviceManagementRouter);

const queueManagerRouter = require('./queues_backend');
app.use("/api/queues", queueManagerRouter);

// Join Queue and Queue Status
const joinQueueRouter = require('./join_queue_backend');
app.use('/api/join-queue', joinQueueRouter);

// Login and Registration
const loginApp = require('./server_backend');
app.use(loginApp);

module.exports = app;

