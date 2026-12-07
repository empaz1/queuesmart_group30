-- Stores login information
CREATE TABLE IF NOT EXISTS UserCredentials (
    user_id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE CHECK (length(email) BETWEEN 1 AND 255), 
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('User', 'Administrator'))
);

-- Stores user information
CREATE TABLE IF NOT EXISTS UserProfile (
    user_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL CHECK (length(full_name) BETWEEN 1 AND 100),
    email TEXT NOT NULL CHECK (length(email) BETWEEN 1 AND 255),
    phone TEXT CHECK (length(phone) <= 20),
    preferences TEXT NOT NULL DEFAULT '{"emailAlerts":true,"smsAlerts":false}',
    FOREIGN KEY (user_id) REFERENCES UserCredentials(user_id)
);

-- Stores available services
CREATE TABLE IF NOT EXISTS Service (
    service_id INTEGER PRIMARY KEY,
    service_name TEXT NOT NULL CHECK (length(service_name) BETWEEN 1 AND 100),
    description TEXT CHECK (length(description) <= 500),
    expected_duration INTEGER NOT NULL CHECK (expected_duration > 0),
    priority_level INTEGER NOT NULL DEFAULT 0 CHECK (priority_level >= 0)
);

-- Stores queues for each service
CREATE TABLE IF NOT EXISTS Queue (
    queue_id INTEGER PRIMARY KEY,
    service_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'closed')),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    accepting_arrivals INTEGER NOT NULL DEFAULT 1 CHECK (accepting_arrivals IN (0, 1)),
    flow_paused INTEGER NOT NULL DEFAULT 0 CHECK (flow_paused IN (0, 1)),
    FOREIGN KEY (service_id) REFERENCES Service(service_id)
);

-- Stores users joining and leaving queues
CREATE TABLE IF NOT EXISTS QueueEntry (
    entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position > 0),
    join_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    served_time TEXT,
    service_started_at TEXT,
    service_completed_at TEXT,
    manual_wait_minutes INTEGER CHECK (manual_wait_minutes BETWEEN 0 AND 600),
    status TEXT NOT NULL DEFAULT 'waiting'
        CHECK (status IN ('waiting', 'in_service', 'served', 'canceled')),
    FOREIGN KEY (queue_id) REFERENCES Queue(queue_id),
    FOREIGN KEY (user_id) REFERENCES UserCredentials(user_id)
); 

CREATE UNIQUE INDEX IF NOT EXISTS one_in_service_per_queue
ON QueueEntry (queue_id) WHERE status = 'in_service';

-- Stores notifications and activity history
CREATE TABLE IF NOT EXISTS NotificationHistory (
    notification_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
    timestamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status TEXT NOT NULL DEFAULT 'sent'
        CHECK (status IN ('sent', 'viewed')),
    FOREIGN KEY (user_id) REFERENCES UserCredentials(user_id) 
);

-- Provision the queue in the same SQLite statement that creates its service.
CREATE TRIGGER IF NOT EXISTS create_service_queue
AFTER INSERT ON Service
BEGIN
    INSERT INTO Queue (service_id) VALUES (NEW.service_id);
END;

-- Only services whose queues have no participation history can be deleted.
CREATE TRIGGER IF NOT EXISTS delete_unused_service_queues
BEFORE DELETE ON Service
BEGIN
    DELETE FROM Queue
    WHERE service_id = OLD.service_id
      AND NOT EXISTS (SELECT 1 FROM QueueEntry WHERE QueueEntry.queue_id = Queue.queue_id);
END;

CREATE VIEW IF NOT EXISTS ServiceHistoryDeletion AS
SELECT service_id FROM Service;

-- Treat an explicitly confirmed deletion as one atomic SQLite statement.
CREATE TRIGGER IF NOT EXISTS delete_service_with_history
INSTEAD OF DELETE ON ServiceHistoryDeletion
BEGIN
    DELETE FROM QueueEntry
    WHERE queue_id IN (SELECT queue_id FROM Queue WHERE service_id = OLD.service_id);
    DELETE FROM Service WHERE service_id = OLD.service_id;
END;

-- Upgrade services created before automatic queue provisioning.
INSERT INTO Queue (service_id)
SELECT service_id FROM Service
WHERE NOT EXISTS (SELECT 1 FROM Queue WHERE Queue.service_id = Service.service_id);


CREATE TABLE IF NOT EXISTS UserSession (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES UserCredentials(user_id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);

-- Create credentials and the matching profile in one atomic statement.
CREATE VIEW IF NOT EXISTS Registration AS
SELECT uc.user_id, uc.email, uc.password_hash, up.full_name, uc.role
FROM UserCredentials uc JOIN UserProfile up ON up.user_id = uc.user_id;

CREATE TRIGGER IF NOT EXISTS register_user
INSTEAD OF INSERT ON Registration
BEGIN
    INSERT INTO UserCredentials (user_id, email, password_hash, role)
    VALUES (NEW.user_id, NEW.email, NEW.password_hash, COALESCE(NEW.role, 'User'));
    INSERT INTO UserProfile (user_id, full_name, email)
    VALUES (NEW.user_id, NEW.full_name, NEW.email);
END;

CREATE TRIGGER IF NOT EXISTS notify_queue_join
AFTER INSERT ON QueueEntry
WHEN NEW.status = 'waiting'
BEGIN
    INSERT INTO NotificationHistory (user_id, message)
    SELECT NEW.user_id, 'Joined the ' || s.service_name || ' queue. Ticket R-' || NEW.entry_id || '.'
    FROM Queue q JOIN Service s ON s.service_id = q.service_id WHERE q.queue_id = NEW.queue_id;
END;

CREATE TRIGGER IF NOT EXISTS notify_queue_outcome
AFTER UPDATE OF status ON QueueEntry
WHEN (OLD.status = 'waiting' AND NEW.status IN ('served', 'canceled'))
  OR (OLD.status = 'in_service' AND NEW.status = 'served')
BEGIN
    INSERT INTO NotificationHistory (user_id, message)
    SELECT NEW.user_id, 'Ticket R-' || NEW.entry_id || ' for ' || s.service_name ||
        CASE WHEN OLD.status = 'in_service' THEN ' is complete.'
             WHEN NEW.status = 'served' THEN ' was served.' ELSE ' was canceled.' END
    FROM Queue q JOIN Service s ON s.service_id = q.service_id WHERE q.queue_id = NEW.queue_id;
END;

CREATE TRIGGER IF NOT EXISTS notify_service_started
AFTER UPDATE OF status ON QueueEntry
WHEN OLD.status = 'waiting' AND NEW.status = 'in_service'
BEGIN
    INSERT INTO NotificationHistory (user_id, message)
    SELECT NEW.user_id, 'Now serving ticket R-' || NEW.entry_id || ' for ' || s.service_name || '.'
    FROM Queue q JOIN Service s ON s.service_id = q.service_id WHERE q.queue_id = NEW.queue_id;
END;
