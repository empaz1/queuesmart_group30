const db = require('./db');
const initializeDatabase = require('./initialize_db');

async function run() {
    await initializeDatabase(db);
    const [command, email] = process.argv.slice(2);
    if (command === undefined) {
        console.log('Database is up to date.');
        return;
    }
    if (command !== '--promote-admin' || !email) {
        throw new Error('Usage: node backend/init-db.js [--promote-admin email]');
    }
    await new Promise((resolve, reject) => {
        db.run("UPDATE UserCredentials SET role = 'Administrator' WHERE email = ?", [email], function(err) {
            if (err) reject(err);
            else if (!this.changes) reject(new Error('No registered account matched that email.'));
            else resolve();
        });
    });
    console.log('Registered account promoted to Administrator.');
}

run().catch(err => {
    console.error(err.message);
    process.exitCode = 1;
}).finally(() => db.close());
