const fs = require('fs');
const path = require('path');
const db = require('./db');

const schema = fs.readFileSync(
    path.join(__dirname, 'schema.sql'),
    'utf8'
);

db.exec(schema, (err) => {
    if (err) {
        console.log('Error creating tables:', err.message);
        db.close();
        return;
    }

    console.log('Database tables created successfully!');

    // Check if the existing database has served_time
    db.all('PRAGMA table_info(QueueEntry)', (err, rows) => {
        if (err) {
            console.log('Error checking table:', err.message);
            db.close();
            return;
        }

        const hasServedTime = rows.some(function(row) {
            return row.name === 'served_time';
        });

        if (!hasServedTime) {
            db.run('ALTER TABLE QueueEntry ADD COLUMN served_time TEXT', (err) => {
                if (err) {
                    console.log('Error updating table:', err.message);
                } else {
                    console.log('Database updated successfully!');
                }

                db.close();
            });
        } else {
            console.log('Database is up to date!');
            db.close();
        }
    });
});

