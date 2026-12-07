const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const request = require('supertest');

const initializeDatabase = require('./initialize_db');
const password = 'integration-password';
let directory;
let dbPath;
let db;
let api;
let app;
let adminApi;
const customerApis = new Map();

beforeAll(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'queuesmart-integration-'));
    dbPath = path.join(directory, 'test.db');
    const previousPath = process.env.QUEUESMART_TEST_DB;
    process.env.QUEUESMART_TEST_DB = dbPath;
    try {
        db = require('./db');
        app = require('./app');
        api = request(app);
    } finally {
        if (previousPath === undefined) delete process.env.QUEUESMART_TEST_DB;
        else process.env.QUEUESMART_TEST_DB = previousPath;
    }
    await initializeDatabase(db);
    adminApi = customerApis.get(await registerAndLogin('admin@example.test', 'Queue Admin', 'Administrator'));
});

afterAll(async () => {
    try {
        if (db) {
            await new Promise((resolve, reject) => {
                db.close(err => err ? reject(err) : resolve());
            });
        }
    } finally {
        if (directory) fs.rmSync(directory, { recursive: true, force: true });
    }
});

async function registerAndLogin(email, full_name, role = 'User') {
    const registration = await api.post('/api/auth/register')
        .send({ email, password, full_name, role }).expect(201);
    expect(registration.body.role).toBe(role);
    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ email, password }).expect(200);
    expect(login.body).toMatchObject({ userId: registration.body.userId, role });
    customerApis.set(login.body.userId, agent);
    return login.body.userId;
}

test('registered users join a new service, advance when served, and appear in the admin report', async () => {
    const first = await registerAndLogin('first@example.test', 'First Customer');
    const second = await registerAndLogin('second@example.test', 'Second Customer');
    await api.post('/api/auth/login')
        .send({ email: 'first@example.test', password: 'incorrect-password' }).expect(401);

    const service = { name: 'Integration Advising', duration: 15, priority: 'High' };
    const { body: { id: serviceId } } = await adminApi.post('/api/services').send(service).expect(201);
    const { body: services } = await api.get('/api/services').expect(200);
    expect(services).toContainEqual(expect.objectContaining({ id: serviceId, ...service }));

    const join = (userId, name) => customerApis.get(userId).post('/api/join-queue').send({ userId, serviceId, name });
    const queueEntry = userId => `/api/join-queue/${serviceId}/users/${userId}`;
    const status = userId => customerApis.get(userId).get(`${queueEntry(userId)}/status`);
    const report = (client = api) => client.get('/api/admin/reports').query({ serviceId });

    await api.get(`/api/join-queue/${serviceId}/estimate`).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ waiting: 0, waitTime: 0 }));
    await join(first, 'First Customer').expect(201)
        .expect(({ body }) => expect(body).toMatchObject({ position: 1, status: 'Almost Ready' }));
    await join(first, 'First Customer').expect(400);
    await join(second, 'Second Customer').expect(201)
        .expect(({ body }) => expect(body).toMatchObject({ position: 2, waitTime: 15, status: 'Waiting' }));
    const { body: queues } = await adminApi.get('/api/queues').expect(200);
    expect(queues).toContainEqual({
        serviceId,
        users: [{ id: first, name: 'First Customer' }, { id: second, name: 'Second Customer' }]
    });

    await adminApi.post(`/api/queues/${serviceId}/serve`).expect(200)
        .expect(({ body }) => expect(body.user.id).toBe(first));
    await status(first).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ position: 0, status: 'Served' }));
    await status(second).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ position: 1, waitTime: 0, status: 'Almost Ready' }));
    await customerApis.get(second).delete(queueEntry(second)).expect(200);
    await status(second).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ position: 0, status: 'Not in Queue' }));

    await report().expect(401);
    await report(customerApis.get(first)).expect(403);
    const { body } = await report(adminApi).expect(200);
    expect(body.summary).toMatchObject({
        totalEntries: 2, totalServed: 1, totalWaiting: 0, totalCanceled: 1
    });
    expect(body.serviceActivity).toEqual([expect.objectContaining({
        serviceId, totalQueues: 1, usersServed: 1, usersCanceled: 1
    })]);
    const served = body.userHistory.find(entry => entry.userId === first);
    expect(served).toMatchObject({
        email: 'first@example.test', fullName: 'First Customer',
        participationStatus: 'served', servedTime: expect.any(String)
    });
    expect(body.userHistory).toContainEqual(expect.objectContaining({
        userId: second, participationStatus: 'canceled', servedTime: null
    }));
    await adminApi.delete(`/api/services/${serviceId}`).expect(400, {
        error: "Cannot delete a service with queue history."
    });

    const persisted = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
        const entries = persisted.prepare(`
            SELECT qe.user_id, qe.status, qe.served_time
            FROM QueueEntry qe JOIN Queue q ON q.queue_id = qe.queue_id
            WHERE q.service_id = ?
            ORDER BY qe.entry_id
        `).all(serviceId);
        expect(entries).toEqual([
            { user_id: first, status: 'served', served_time: served.servedTime },
            { user_id: second, status: 'canceled', served_time: null }
        ]);
    } finally {
        persisted.close();
    }

    const deletePath = `/api/services/${serviceId}?eraseHistory=true`;
    await api.delete(deletePath).expect(401);
    await customerApis.get(first).delete(deletePath).expect(403);
    await adminApi.delete(deletePath).expect(200);
    await adminApi.delete(deletePath).expect(404);
    await report(adminApi).expect(200).expect(({ body }) => {
        expect(body.summary.totalEntries).toBe(0);
        expect(body.serviceActivity).toEqual([]);
        expect(body.userHistory).toEqual([]);
    });
    await customerApis.get(first).get(`/api/history/${first}`).expect(200, []);
    await customerApis.get(second).get(`/api/history/${second}`).expect(200, []);
});

test('deleting an unused service removes its automatically provisioned queue', async () => {
    const { body: { id } } = await adminApi.post('/api/services')
        .send({ name: 'Unused Service', duration: 10, priority: 'Low' }).expect(201);
    const { body: before } = await adminApi.get('/api/queues').expect(200);
    expect(before).toContainEqual({ serviceId: id, users: [] });

    await adminApi.delete(`/api/services/${id}`).expect(200);
    const { body: after } = await adminApi.get('/api/queues').expect(200);
    expect(after.some(queue => queue.serviceId === id)).toBe(false);
});

test('authenticated staff reorder, call and cancel entries across live queue and reporting routes', async () => {
    const first = await registerAndLogin('reorder-first@example.test', 'First Before Reorder');
    const next = await registerAndLogin('reorder-next@example.test', 'Next After Reorder');
    const firstApi = customerApis.get(first);
    const nextApi = customerApis.get(next);
    const { body: { id } } = await adminApi.post('/api/services')
        .send({ name: 'Queue Order', duration: 12, priority: 'Medium' }).expect(201);
    await adminApi.put(`/api/services/${id}`)
        .send({ name: 'Queue Order Updated', duration: 7, priority: 'Medium' }).expect(200);
    const join = (client, userId) => client.post('/api/join-queue')
        .send({ userId, serviceId: id, name: 'Customer' });
    await join(firstApi, first).expect(201);
    await join(nextApi, next).expect(201);
    const reorder = client => client.put(`/api/queues/${id}/reorder`).send({ userIds: [next, first] });
    await reorder(firstApi).expect(403);
    await reorder(adminApi).expect(200);
    await adminApi.get('/api/admin/dashboard').expect(200).expect(({ body }) => {
        expect(body.services.find(service => service.id === id).waiting).toEqual([next, first]);
    });
    await firstApi.get(`/api/queue/user/${first}`).expect(200).expect(({ body }) => {
        expect(body).toMatchObject({ serviceId: id, position: 2, estimatedWaitMinutes: 7 });
    });
    await nextApi.get(`/api/join-queue/${id}/users/${next}/status`).expect(200).expect(({ body }) => {
        expect(body).toMatchObject({ position: 1, status: 'Almost Ready' });
    });
    await adminApi.post('/api/admin/queues/call-next').send({ serviceId: id }).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ nextUser: next, remainingQueue: [first] }));
    await adminApi.delete(`/api/queues/${id}/users/${first}`).expect(200);
    await firstApi.get(`/api/history/${first}`).expect(200)
        .expect(({ body }) => expect(body[0]).toMatchObject({ service: 'Queue Order Updated', status: 'Cancelled' }));
    await nextApi.get(`/api/history/${next}`).expect(200)
        .expect(({ body }) => expect(body[0]).toMatchObject({ status: 'Completed', servedTime: expect.any(String) }));
    await adminApi.get('/api/admin/reports').query({ serviceId: id }).expect(200).expect(({ body }) => {
        expect(body.summary).toMatchObject({ totalEntries: 2, totalServed: 1, totalCanceled: 1 });
    });
});

test('concurrent joins keep a single active ticket and distinct positions', async () => {
    const first = await registerAndLogin('race-first@example.test', 'First Concurrent');
    const next = await registerAndLogin('race-next@example.test', 'Second Concurrent');
    const { body: { id } } = await adminApi.post('/api/services')
        .send({ name: 'Concurrent Queue', duration: 4, priority: 'Low' }).expect(201);
    const join = userId => customerApis.get(userId).post('/api/join-queue')
        .send({ userId, serviceId: id, name: 'Customer' });
    const results = await Promise.all([join(first), join(first), join(next)]);
    expect(results.map(result => result.status).sort()).toEqual([201, 201, 400]);
    expect(results.filter(result => result.status === 201).map(result => result.body.position).sort()).toEqual([1, 2]);

    const serves = await Promise.all([
        adminApi.post(`/api/queues/${id}/serve`),
        adminApi.post('/api/admin/queues/call-next').send({ serviceId: id })
    ]);
    const servedIds = serves.filter(result => result.ok).map(result => result.body.user?.id ?? result.body.nextUser);
    expect(new Set(servedIds).size).toBe(servedIds.length);
    const persisted = new Database(dbPath, { readonly: true });
    try {
        const waiting = persisted.prepare(`
            SELECT qe.position FROM QueueEntry qe JOIN Queue q USING (queue_id)
            WHERE q.service_id = ? AND qe.status = 'waiting'
        `).all(id);
        expect(waiting).toEqual(servedIds.length === 1 ? [{ position: 1 }] : []);
    } finally {
        persisted.close();
    }
});

test('profiles, notifications and sessions use the same account and enforce ownership', async () => {
    const userId = await registerAndLogin('account@example.test', 'Profile Customer');
    const client = customerApis.get(userId);
    const otherId = await registerAndLogin('other-account@example.test', 'Other Customer');
    const other = customerApis.get(otherId);

    await client.get('/api/auth/session').expect(200)
        .expect(({ body }) => expect(body).toEqual({ userId, role: 'User' }));
    await api.get('/api/admin/dashboard').set('x-user-id', userId).expect(401);
    await client.post('/api/auth/logout').set('Origin', 'https://unrelated.example.test').expect(403);
    await client.post('/api/services').send({ name: 'Forbidden' }).expect(403);
    await client.get('/api/queues').expect(403);
    await other.post('/api/join-queue').send({ userId, serviceId: 1, name: 'Wrong User' }).expect(403);
    await other.get(`/api/profile/${userId}`).expect(403);
    await other.get(`/api/history/${userId}`).expect(403);

    await client.get(`/api/profile/${userId}`).expect(200).expect(({ body }) => {
        expect(body).toMatchObject({ userId, fullName: 'Profile Customer', email: 'account@example.test' });
    });
    await client.post('/api/profile').send({ userId, fullName: 'Duplicate' }).expect(409);
    await client.put(`/api/profile/${userId}`).send({ fullName: 'Invalid preferences', preferences: [] }).expect(400);
    await client.put(`/api/profile/${userId}`).send({
        fullName: 'Updated Customer', phone: '555-0101', preferences: { emailAlerts: false, smsAlerts: true }
    }).expect(200);
    await client.get(`/api/profile/${userId}`).expect(200).expect(({ body }) => {
        expect(body).toMatchObject({
            fullName: 'Updated Customer', phone: '555-0101',
            preferences: { emailAlerts: false, smsAlerts: true }
        });
    });

    const { body: { notificationId } } = await client.post('/api/notifications')
        .send({ userId, message: 'Account integration notice' }).expect(201);
    await other.get(`/api/notifications/${userId}`).expect(403);
    await other.patch(`/api/notifications/${notificationId}/read`).expect(404);
    await other.delete(`/api/notifications/item/${notificationId}`).expect(404);
    await client.patch(`/api/notifications/${notificationId}/read`).expect(200);
    const notifications = () => client.get(`/api/notifications/${userId}`);
    await notifications().expect(200).expect(({ body }) => {
        expect(body).toContainEqual(expect.objectContaining({ notificationId, userId, status: 'viewed' }));
    });
    await client.patch(`/api/notifications/${notificationId}/unread`).expect(200);
    const persisted = new Database(dbPath, { readonly: true });
    try {
        expect(persisted.prepare('SELECT status FROM NotificationHistory WHERE notification_id = ?').get(notificationId))
            .toEqual({ status: 'sent' });
        expect(persisted.prepare('SELECT full_name FROM UserProfile WHERE user_id = ?').get(userId))
            .toEqual({ full_name: 'Updated Customer' });
    } finally {
        persisted.close();
    }

    await client.delete(`/api/notifications/item/${notificationId}`).expect(200);
    await client.delete(`/api/notifications/${userId}`).expect(200);
    await notifications().expect(200, []);
    await client.post('/api/auth/logout').expect(204);
    await client.get('/api/auth/session').expect(401);
    const { headers } = await api.post('/api/auth/login').send({ email: 'account@example.test', password }).expect(200);
    const sessionCookie = headers['set-cookie'][0];
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Strict');
    await new Promise((resolve, reject) => {
        db.run('UPDATE UserSession SET expires_at = 1 WHERE user_id = ?', [userId],
            err => err ? reject(err) : resolve());
    });
    await api.get('/api/auth/session').set('Cookie', sessionCookie.split(';')[0]).expect(401);
});

test('bad requests are rejected without partial registration or leaked database errors', async () => {
    await api.post('/api/auth/register').set('Content-Type', 'application/json').send('{').expect(400);
    await api.post('/api/auth/register').send({
        email: 'atomic@example.test', password, full_name: 'x'.repeat(101), role: 'Administrator'
    }).expect(400);
    await api.post('/api/auth/login').send({ email: 'atomic@example.test', password }).expect(401);
    await registerAndLogin('atomic@example.test', 'Valid Registration');
    await api.get('/api/unknown').expect(404, { error: 'API endpoint not found.' });
    await api.get('/login_screen.html').expect(200).expect('Content-Type', /html/);
    await adminApi.get('/api/admin/reports?startDate=2026-02-30').expect(400);
    await adminApi.get('/api/admin/reports?serviceId=-1').expect(400);
});

test('initialization upgrades a prior canonical database and rejects the incompatible schema without changing it', async () => {
    const sqlite3 = require('sqlite3');
    const { promisify } = require('node:util');
    const oldSchema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8')
        .split('-- Provision the queue')[0]
        .replace(/CREATE UNIQUE INDEX IF NOT EXISTS one_in_service_per_queue[\s\S]*?;\n/, '')
        .replace("'waiting', 'in_service', 'served', 'canceled'", "'waiting', 'served', 'canceled'")
        .replace(/^    service_(started|completed)_at TEXT,\n/gm, '')
        .replace(/^    preferences .*\n/m, '')
        .replace(/^    served_time TEXT,\n/m, '')
        .replace(/^    (accepting_arrivals|flow_paused|manual_wait_minutes) .*\n/gm, '');

    const old = new sqlite3.Database(path.join(directory, 'old-canonical.db'));
    const legacy = new sqlite3.Database(path.join(directory, 'legacy.db'));
    try {
        const exec = promisify(old.exec.bind(old));
        const all = promisify(old.all.bind(old));
        await exec(`PRAGMA foreign_keys = ON;
            ${oldSchema}
            CREATE VIEW Registration AS SELECT user_id, email, password_hash, 'New User' AS full_name
                FROM UserCredentials;
            INSERT INTO UserCredentials VALUES ('prior', 'prior@example.test', 'existing-hash', 'User');
            INSERT INTO UserCredentials VALUES ('partial', 'partial@example.test', 'existing-hash', 'User');
            INSERT INTO UserProfile (user_id, full_name, email) VALUES ('prior', 'Prior User', 'prior@example.test');
            INSERT INTO Service (service_id, service_name, expected_duration) VALUES (1, 'Missing queue', 1), (2, 'Closed queue', 1);
            INSERT INTO Queue (queue_id, service_id, status) VALUES (7, 2, 'closed');
            INSERT INTO QueueEntry (queue_id, user_id, position, status) VALUES (7, 'prior', 1, 'served');
            INSERT INTO QueueEntry (entry_id, queue_id, user_id, position, status)
            VALUES (500, 7, 'prior', 1, 'canceled');
            DELETE FROM QueueEntry WHERE entry_id = 500;
        `);
        await initializeDatabase(old);
        await initializeDatabase(old);
        expect(await all('SELECT service_id, status FROM Queue ORDER BY service_id')).toEqual([
            { service_id: 1, status: 'open' }, { service_id: 2, status: 'closed' }
        ]);
        expect(await all('SELECT accepting_arrivals, flow_paused FROM Queue ORDER BY service_id')).toEqual([
            { accepting_arrivals: 1, flow_paused: 0 }, { accepting_arrivals: 1, flow_paused: 0 }
        ]);
        expect(await all('SELECT manual_wait_minutes FROM QueueEntry')).toEqual([{ manual_wait_minutes: null }]);
        expect(await all("SELECT full_name, preferences FROM UserProfile WHERE user_id = 'prior'")).toEqual([
            { full_name: 'Prior User', preferences: '{"emailAlerts":true,"smsAlerts":false}' }
        ]);
        expect(await all("SELECT email FROM UserProfile WHERE user_id = 'partial'"))
            .toEqual([{ email: 'partial@example.test' }]);
        expect(await all('SELECT status, served_time FROM QueueEntry')).toEqual([{ status: 'served', served_time: null }]);
        await exec("INSERT INTO QueueEntry (queue_id, user_id, position, status) VALUES (7, 'prior', 1, 'canceled')");
        expect(await all("SELECT entry_id FROM QueueEntry WHERE status = 'canceled'")).toEqual([{ entry_id: 501 }]);
        expect((await all('PRAGMA table_info(Registration)')).map(column => column.name)).toContain('role');
        expect(await all('PRAGMA foreign_key_check')).toEqual([]);
        await expect(exec("INSERT INTO NotificationHistory (user_id, message) VALUES ('absent', 'invalid')"))
            .rejects.toThrow('FOREIGN KEY');

        const legacyExec = promisify(legacy.exec.bind(legacy));
        const legacyAll = promisify(legacy.all.bind(legacy));
        await legacyExec("CREATE TABLE UserCredentials (userId TEXT PRIMARY KEY); INSERT INTO UserCredentials VALUES ('legacy')");
        await expect(initializeDatabase(legacy)).rejects.toThrow('Legacy camelCase');
        expect(await legacyAll('SELECT * FROM UserCredentials')).toEqual([{ userId: 'legacy' }]);
        expect(await legacyAll("SELECT name FROM sqlite_master WHERE name = 'Service'")).toEqual([]);
    } finally {
        await Promise.all([old, legacy].map(connection => promisify(connection.close.bind(connection))()));
    }
});

test('arrival admission and flow are independent, authorized and safe under concurrent updates', async () => {
    const first = await registerAndLogin('controls-first@example.test', 'Controls First');
    const second = await registerAndLogin('controls-second@example.test', 'Controls Second');
    const firstApi = customerApis.get(first);
    const secondApi = customerApis.get(second);
    const { body: { id } } = await adminApi.post('/api/services')
        .send({ name: 'Queue Controls', duration: 8, priority: 'Low' }).expect(201);
    const controls = (client, changes) => client.patch(`/api/queues/${id}/controls`).send(changes);
    const join = (client, userId) => client.post('/api/join-queue').send({ userId, serviceId: id, name: 'Customer' });
    const serve = () => adminApi.post(`/api/queues/${id}/serve`);
    const call = () => adminApi.post('/api/admin/queues/call-next').send({ serviceId: id });
    await controls(api, { flowPaused: true }).expect(401);
    await controls(firstApi, { flowPaused: true }).expect(403);
    await controls(adminApi, { flowPaused: 'true' }).expect(400);

    await join(firstApi, first).expect(201);
    await Promise.all([
        controls(adminApi, { flowPaused: true }).expect(200),
        controls(adminApi, { acceptingArrivals: false }).expect(200)
    ]);
    await adminApi.get('/api/queues?controls=1').expect(200).expect(({ body }) => {
        expect(body.find(queue => queue.serviceId === id)).toMatchObject({
            acceptingArrivals: false, flowPaused: true, users: [{ id: first }]
        });
    });
    await api.get(`/api/join-queue/${id}/estimate`).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ acceptingArrivals: false, waiting: 1 }));
    await join(secondApi, second).expect(409, { error: 'Queue is closed to arrivals' });
    await Promise.all([serve().expect(409), call().expect(409)]);
    await firstApi.get(`/api/join-queue/${id}/users/${first}/status`).expect(200)
        .expect(({ body }) => expect(body.position).toBe(1));

    // The write guards still apply if a caller selected the queue or entry before the controls changed.
    const { addQueueEntry, finishQueueEntry } = require('./queue_entry_db');
    const queue = await new Promise((resolve, reject) => {
        db.get('SELECT queue_id FROM Queue WHERE service_id = ?', [id],
            (err, row) => err ? reject(err) : resolve(row));
    });
    expect(await new Promise((resolve, reject) => addQueueEntry(queue.queue_id, second,
        (err, entry) => err ? reject(err) : resolve(entry)))).toBeUndefined();
    const { body: staffQueues } = await adminApi.get('/api/queues?controls=1').expect(200);
    const [{ entryId }] = staffQueues.find(item => item.serviceId === id).users;
    expect(await new Promise((resolve, reject) => finishQueueEntry(entryId, 'served', function(err) {
        if (err) reject(err);
        else resolve(this.changes);
    }))).toBe(0);

    await controls(adminApi, { acceptingArrivals: true }).expect(200);
    await join(secondApi, second).expect(201);
    await serve().expect(409);
    await secondApi.delete(`/api/join-queue/${id}/users/${second}`).expect(200);
    await join(secondApi, second).expect(201);
    await controls(adminApi, { acceptingArrivals: false }).expect(200);
    await controls(adminApi, { flowPaused: false }).expect(200);
    await call().expect(200).expect(({ body }) => expect(body.nextUser).toBe(first));
    await serve().expect(200).expect(({ body }) => expect(body.user.id).toBe(second));
});

async function withRestartedServer(check) {
    const { spawn } = require('node:child_process');
    const { once } = require('node:events');
    const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
        env: { ...process.env, NODE_ENV: 'test', QUEUESMART_TEST_DB: dbPath, PORT: '0' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    const exited = once(server, 'exit');
    try {
        const port = await new Promise((resolve, reject) => {
            let output = '';
            server.once('error', reject);
            server.once('exit', code => reject(new Error(`QueueSmart exited before listening (${code}): ${output}`)));
            server.stderr.on('data', chunk => { output += chunk; });
            server.stdout.on('data', chunk => {
                output += chunk;
                const match = output.match(/listening on port (\d+)/);
                if (match) resolve(Number(match[1]));
            });
        });
        await check(request(`http://127.0.0.1:${port}`));
    } finally {
        server.kill();
        await exited;
    }
}

test('manual wait survives a new server process and does not change positions or actual wait history', async () => {
    const userId = await registerAndLogin('manual-wait@example.test', 'Manual Wait Customer');
    const client = customerApis.get(userId);
    const { body: { id } } = await adminApi.post('/api/services')
        .send({ name: 'Persistent Controls', duration: 9, priority: 'Low' }).expect(201);
    await client.post('/api/join-queue').send({ userId, serviceId: id, name: 'Customer' }).expect(201);
    const { body: queues } = await adminApi.get('/api/queues?controls=1').expect(200);
    const [{ entryId }] = queues.find(queue => queue.serviceId === id).users;
    const updateWait = (agent, minutes) => agent.put(`/api/queues/${id}/entries/${entryId}/wait`).send({ minutes });
    const statusPath = `/api/join-queue/${id}/users/${userId}/status`;

    await updateWait(api, 20).expect(401);
    await updateWait(client, 20).expect(403);
    await updateWait(adminApi, 601).expect(400);
    await updateWait(adminApi, 0).expect(200);
    await client.get(statusPath).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ position: 1, waitTime: 0, estimateSource: 'manual' }));
    await updateWait(adminApi, null).expect(200);
    await client.get(statusPath).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ position: 1, waitTime: 0, estimateSource: 'queue-position' }));
    await Promise.all([
        updateWait(adminApi, 42).expect(200),
        adminApi.patch(`/api/queues/${id}/controls`).send({ acceptingArrivals: false, flowPaused: true }).expect(200)
    ]);
    await client.get(`/api/queue/user/${userId}`).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ position: 1, estimatedWaitMinutes: 42 }));
    const { headers } = await api.post('/api/auth/login')
        .send({ email: 'admin@example.test', password }).expect(200);
    const cookie = headers['set-cookie'][0].split(';')[0];

    await withRestartedServer(async restarted => {
        await restarted.get('/api/queues?controls=1').set('Cookie', cookie).expect(200)
            .expect(({ body }) => expect(body.find(queue => queue.serviceId === id)).toMatchObject({
                acceptingArrivals: false, flowPaused: true,
                users: [{ entryId, manualWaitMinutes: 42, waitTime: 42 }]
            }));
    });
    await adminApi.patch(`/api/queues/${id}/controls`).send({ flowPaused: false }).expect(200);
    const outcome = await Promise.all([
        updateWait(adminApi, 43),
        adminApi.post(`/api/queues/${id}/serve`).expect(200)
    ]);
    expect([200, 404]).toContain(outcome[0].status);
    await updateWait(adminApi, 44).expect(404);
    await client.get(statusPath).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ status: 'Served', waitTime: 0 }));
    await adminApi.get('/api/admin/reports').query({ serviceId: id }).expect(200).expect(({ body }) => {
        expect(body.summary.totalServed).toBe(1);
        expect(body.userHistory[0].waitTimeMinutes).toBeLessThan(42);
    });
});

test('two-step serving is exclusive, restart-safe and compatible with one-step serving', async () => {
    const first = await registerAndLogin('two-step-first@example.test', 'First Two Step');
    const second = await registerAndLogin('two-step-second@example.test', 'Second Two Step');
    const third = await registerAndLogin('two-step-third@example.test', 'Third Two Step');
    const staff = customerApis.get(await registerAndLogin('other-staff@example.test', 'Other Staff', 'Administrator'));
    const firstApi = customerApis.get(first);
    const secondApi = customerApis.get(second);
    const thirdApi = customerApis.get(third);
    const { body: { id } } = await adminApi.post('/api/services')
        .send({ name: 'Two Step Service', duration: 10, priority: 'Low' }).expect(201);
    const startPath = `/api/admin/queues/${id}/start-service`;
    const start = client => client.post(startPath);
    const join = (client, userId, serviceId = id) => client.post('/api/join-queue')
        .send({ userId, serviceId, name: 'Customer' });
    const statusPath = userId => `/api/join-queue/${id}/users/${userId}/status`;
    const report = () => adminApi.get('/api/admin/reports').query({ serviceId: id });
    const updateControls = state => adminApi.patch(`/api/queues/${id}/controls`).send(state).expect(200);

    await start(api).expect(401);
    await start(firstApi).expect(403);
    await join(firstApi, first).expect(201);
    await join(secondApi, second).expect(201);
    await updateControls({ flowPaused: true });
    await start(adminApi).expect(409);
    await updateControls({ flowPaused: false, acceptingArrivals: false });
    await join(thirdApi, third).expect(409);
    const starts = await Promise.all([start(adminApi), start(staff)]);
    expect(starts.map(response => response.status).sort()).toEqual([200, 409]);
    const { entryId, serviceStartedAt } = starts.find(response => response.ok).body;
    const finishPath = `/api/admin/queues/${id}/entries/${entryId}/finish-service`;
    expect(starts.find(response => response.ok).body).toMatchObject({ userId: first, status: 'in_service' });
    await api.post(finishPath).expect(401);
    await firstApi.post(finishPath).expect(403);
    await adminApi.post(`/api/queues/${id}/serve`).expect(409);
    await staff.post('/api/admin/queues/call-next').send({ serviceId: id }).expect(409);
    await firstApi.delete(statusPath(first).replace('/status', '')).expect(409);

    await firstApi.get(statusPath(first)).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ position: 0, status: 'Now Serving', serviceStartedAt }));
    await secondApi.get(statusPath(second)).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ position: 1, status: 'Almost Ready' }));
    await expect(new Promise((resolve, reject) => {
        db.run("UPDATE QueueEntry SET status = 'in_service' WHERE user_id = ? AND status = 'waiting'",
            [second], err => err ? reject(err) : resolve());
    })).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT' });
    await firstApi.get(`/api/queue/user/${first}`).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ active: true, status: 'Now Serving' }));
    await firstApi.get(`/api/history/${first}`).expect(200, []);
    const { body: { id: otherService } } = await adminApi.post('/api/services')
        .send({ name: 'Other Service During Call', duration: 10, priority: 'Low' }).expect(201);
    await join(firstApi, first, otherService).expect(409);
    await staff.post(`/api/admin/queues/${otherService}/entries/${entryId}/finish-service`).expect(409);
    await report().expect(200).expect(({ body }) => {
        expect(body.summary).toMatchObject({ totalWaiting: 1, totalInService: 1, totalServed: 0 });
        expect(body.serviceActivity[0]).toMatchObject({ usersInService: 1, usersServed: 0 });
        expect(body.userHistory.find(entry => entry.userId === first)).toMatchObject({
            participationStatus: 'in_service', serviceStartedAt, serviceCompletedAt: null, servedTime: null
        });
    });

    const { headers } = await api.post('/api/auth/login')
        .send({ email: 'admin@example.test', password }).expect(200);
    await withRestartedServer(async restarted => {
        await restarted.get('/api/queues?controls=1').set('Cookie', headers['set-cookie'][0].split(';')[0])
            .expect(200).expect(({ body }) => {
                expect(body.find(queue => queue.serviceId === id).nowServing).toMatchObject({
                    entryId, userId: first, name: 'First Two Step', serviceStartedAt
                });
            });
    });

    // Make both intervals different so a report using completion to measure wait would fail.
    await new Promise((resolve, reject) => db.run(`
        UPDATE QueueEntry SET join_time = datetime('now', '-12 minutes'),
            service_started_at = datetime('now', '-7 minutes') WHERE entry_id = ?
    `, [entryId], err => err ? reject(err) : resolve()));
    await updateControls({ flowPaused: true });
    const completions = await Promise.all([adminApi.post(finishPath), staff.post(finishPath)]);
    expect(completions.map(response => response.status).sort()).toEqual([200, 409]);
    const completed = completions.find(response => response.ok).body;
    expect(completed).toMatchObject({ status: 'served', entryId, serviceCompletedAt: expect.any(String) });
    expect(completed.serviceCompletedAt > completed.serviceStartedAt).toBe(true);
    await start(adminApi).expect(409);
    await firstApi.get(statusPath(first)).expect(200)
        .expect(({ body }) => expect(body.status).toBe('Served'));
    await firstApi.get(`/api/history/${first}`).expect(200)
        .expect(({ body }) => expect(body[0]).toMatchObject({
            status: 'Completed', serviceCompletedAt: completed.serviceCompletedAt
        }));
    await firstApi.get(`/api/notifications/${first}`).expect(200).expect(({ body }) => {
        expect(body.map(item => item.message)).toEqual([
            expect.stringContaining('is complete'), expect.stringContaining('Now serving'), expect.stringContaining('Joined')
        ]);
    });
    await report().expect(200).expect(({ body }) => {
        expect(body.summary).toMatchObject({ totalServed: 1, totalInService: 0, averageWaitTimeMinutes: 5 });
        expect(body.serviceActivity[0].averageWaitTimeMinutes).toBe(5);
        expect(body.userHistory.find(entry => entry.userId === first).waitTimeMinutes).toBe(5);
    });
    await updateControls({ flowPaused: false });
    await staff.post('/api/admin/queues/call-next').send({ serviceId: id }).expect(200)
        .expect(({ body }) => expect(body.nextUser).toBe(second));
    await secondApi.get(statusPath(second)).expect(200)
        .expect(({ body }) => expect(body.status).toBe('Served'));

    await updateControls({ acceptingArrivals: true });
    await join(firstApi, first).expect(201);
    await join(secondApi, second).expect(201);
    const [twoStep, oneStep] = await Promise.all([
        start(adminApi).expect(200),
        staff.post(`/api/queues/${id}/serve`)
    ]);
    expect([200, 409]).toContain(oneStep.status);
    if (oneStep.ok) expect(oneStep.body.user.id).not.toBe(twoStep.body.userId);
    await adminApi.get('/api/queues?controls=1').expect(200).expect(({ body }) => {
        expect(body.find(queue => queue.serviceId === id).nowServing.entryId).toBe(twoStep.body.entryId);
    });
});


test('registering as an administrator grants access after login', async () => {
    const payload = { email: 'signup-admin@example.test', password, role: 'Administrator' };
    await api.post('/api/auth/register').send(payload).expect(201).expect(({ body }) => {
        expect(body.role).toBe('Administrator');
    });
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: payload.email, password }).expect(200);
    await client.get('/api/admin/dashboard').expect(200);
});
