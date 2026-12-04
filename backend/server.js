const app = require('./app');
const db = require('./db');
const initializeDatabase = require('./initialize_db');
const port = process.env.PORT || 3000;

initializeDatabase(db).then(() => {
    const server = app.listen(port, () => console.log(`QueueSmart is listening on port ${server.address().port}`));
}).catch(err => {
    console.error('QueueSmart database initialization failed:', err.message);
    process.exitCode = 1;
    db.close();
});
