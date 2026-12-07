const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

async function upgradeQueueEntry(exec, all) {
    const columns = (await all('PRAGMA table_info(QueueEntry)')).map(column => column.name);
    if (!columns.length || columns.includes('service_started_at')) return;

    // Rebuild the table to expand its status constraint while preserving row IDs and foreign keys.
    const tableDefinition = schema.match(/CREATE TABLE IF NOT EXISTS QueueEntry \([\s\S]*?\n\);/)[0];
    const [sequence] = await all("SELECT seq FROM sqlite_sequence WHERE name = 'QueueEntry'");
    const optionalColumn = name => columns.includes(name) ? name : 'NULL';
    await exec(`
        DROP TRIGGER IF EXISTS delete_unused_service_queues;
        DROP TRIGGER IF EXISTS delete_service_with_history;
        DROP TRIGGER IF EXISTS notify_queue_join;
        DROP TRIGGER IF EXISTS notify_queue_outcome;
        ALTER TABLE QueueEntry RENAME TO QueueEntry_previous;
        ${tableDefinition}
        INSERT INTO QueueEntry (
            entry_id, queue_id, user_id, position, join_time, served_time, manual_wait_minutes, status
        )
        SELECT entry_id, queue_id, user_id, position, join_time, ${optionalColumn('served_time')},
               ${optionalColumn('manual_wait_minutes')}, status
        FROM QueueEntry_previous;
        DROP TABLE QueueEntry_previous;
    `);
    // AUTOINCREMENT IDs can exceed the current maximum when entries have been deleted.
    if (sequence && Number.isSafeInteger(sequence.seq)) {
        await exec(`
            UPDATE sqlite_sequence SET seq = MAX(seq, ${sequence.seq}) WHERE name = 'QueueEntry';
            INSERT INTO sqlite_sequence (name, seq)
            SELECT 'QueueEntry', ${sequence.seq} WHERE NOT EXISTS (
                SELECT 1 FROM sqlite_sequence WHERE name = 'QueueEntry'
            );
        `);
    }
}

async function initializeDatabase(db) {
    const exec = promisify(db.exec.bind(db));
    const all = promisify(db.all.bind(db));
    await exec('BEGIN IMMEDIATE');
    try {
        const credentials = await all('PRAGMA table_info(UserCredentials)');
        if (credentials.length && !credentials.some(column => column.name === 'user_id')) {
            throw new Error('Legacy camelCase database detected. Use a canonical database or migrate a copy before starting QueueSmart.');
        }
        const profiles = await all('PRAGMA table_info(UserProfile)');
        if (profiles.length && !profiles.some(column => column.name === 'preferences')) {
            await exec(`ALTER TABLE UserProfile ADD COLUMN preferences TEXT NOT NULL
                DEFAULT '{"emailAlerts":true,"smsAlerts":false}'`);
        }
        const queues = await all('PRAGMA table_info(Queue)');
        if (queues.length && !queues.some(column => column.name === 'accepting_arrivals')) {
            await exec('ALTER TABLE Queue ADD COLUMN accepting_arrivals INTEGER NOT NULL DEFAULT 1 CHECK (accepting_arrivals IN (0, 1))');
        }
        if (queues.length && !queues.some(column => column.name === 'flow_paused')) {
            await exec('ALTER TABLE Queue ADD COLUMN flow_paused INTEGER NOT NULL DEFAULT 0 CHECK (flow_paused IN (0, 1))');
        }
        await upgradeQueueEntry(exec, all);
        const registration = await all('PRAGMA table_info(Registration)');
        if (registration.length && !registration.some(column => column.name === 'role')) {
            await exec('DROP VIEW Registration');
        }
        await exec(schema);
        await exec(`
            INSERT INTO UserProfile (user_id, full_name, email)
            SELECT user_id, 'New User', email FROM UserCredentials AS credential
            WHERE NOT EXISTS (SELECT 1 FROM UserProfile WHERE user_id = credential.user_id)
        `);
        const violations = await all('PRAGMA foreign_key_check');
        if (violations.length) throw new Error('Database contains invalid foreign key references.');
        await exec('COMMIT');
    } catch (err) {
        await exec('ROLLBACK');
        throw err;
    }
}

module.exports = initializeDatabase;
