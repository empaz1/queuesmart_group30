const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('node:crypto');
const db = require('./db');
const {
    sessionCookie, sessionLifetime, cookieOptions, hashSession, getSessionToken, requireUser
} = require('./user_roles');

const router = express.Router();

router.post('/register', async (req, res) => {
    const body = req.body || {};
    const identifier = body.email || body.username;
    const { password, full_name = 'New User' } = body;
    if (typeof identifier !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier) || identifier.length > 255) {
        return res.status(400).json({ error: 'Invalid email format' });
    }
    if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
        return res.status(400).json({ error: 'Password must be at least 8 characters and at most 72 bytes' });
    }
    if (typeof full_name !== 'string' || !full_name.trim() || full_name.trim().length > 100) {
        return res.status(400).json({ error: 'Full name must be between 1 and 100 characters' });
    }

    const role = body.role === 'Administrator' ? 'Administrator' : 'User';
    const userId = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(password, 10);
    db.run(`
        INSERT INTO Registration (user_id, email, password_hash, full_name, role)
        VALUES (?, ?, ?, ?, ?)
    `, [userId, identifier, passwordHash, full_name.trim(), role], err => {
        if (err?.message.includes('UserCredentials.email')) {
            return res.status(409).json({ error: 'Email already in use' });
        }
        if (err) return res.status(500).json({ error: 'Database error during registration.' });
        res.status(201).json({ message: 'Account created.', userId, role });
    });
});

router.post('/login', (req, res) => {
    const body = req.body || {};
    const identifier = body.email || body.username;
    const { password } = body;
    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier || !password) {
        return res.status(400).json({ error: 'Email/username and password are required' });
    }

    db.get('SELECT user_id, password_hash, role FROM UserCredentials WHERE email = ?', [identifier], async (err, user) => {
        if (err) return res.status(500).json({ error: 'Database error during login.' });
        try {
            if (!user || !(await bcrypt.compare(password, user.password_hash))) {
                return res.status(401).json({ error: 'Invalid email/ password' });
            }
            const token = crypto.randomBytes(32).toString('hex');
            const now = Date.now();
            db.run(`
                INSERT INTO UserSession (token_hash, user_id, expires_at) VALUES (?, ?, ?)
            `, [hashSession(token), user.user_id, now + sessionLifetime], sessionError => {
                if (sessionError) return res.status(500).json({ error: 'Could not create session.' });
                db.run('DELETE FROM UserSession WHERE expires_at <= ?', [now], cleanupError => {
                    if (cleanupError) console.error('Session cleanup failed:', cleanupError.message);
                });
                res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionLifetime });
                res.json({ message: 'Login successful', userId: user.user_id, role: user.role });
            });
        } catch {
            res.status(500).json({ error: 'Internal server error' });
        }
    });
});

router.get('/session', requireUser, (req, res) => {
    res.json({ userId: req.user.user_id, role: req.user.role });
});

router.post('/logout', (req, res) => {
    const finish = () => res.clearCookie(sessionCookie, cookieOptions).sendStatus(204);
    const token = getSessionToken(req);
    if (!token) return finish();
    db.run('DELETE FROM UserSession WHERE token_hash = ?', [hashSession(token)], err => {
        if (err) return res.status(500).json({ error: 'Could not end session.' });
        finish();
    });
});

module.exports = router;
