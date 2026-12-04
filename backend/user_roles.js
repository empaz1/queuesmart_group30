const crypto = require('node:crypto');
const db = require('./db');

const sessionCookie = 'queuesmart_session';
const sessionLifetime = 8 * 60 * 60 * 1000;
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production' };

function hashSession(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function getSessionToken(req) {
    const cookie = (req.headers.cookie || '').split(';').map(value => value.trim())
        .find(value => value.startsWith(sessionCookie + '='));
    const token = cookie?.slice(sessionCookie.length + 1);
    return /^[a-f0-9]{64}$/.test(token || '') ? token : null;
}

function requireUser(req, res, next) {
    const token = getSessionToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });

    db.get(`
        SELECT u.user_id, u.role FROM UserSession s
        JOIN UserCredentials u ON u.user_id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?
    `, [hashSession(token), Date.now()], (err, user) => {
        if (err) return res.status(500).json({ error: 'Database error verifying session.' });
        if (!user) return res.status(401).json({ error: 'Authentication required.' });
        req.user = user;
        next();
    });
}

function verifyAdmin(req, res, next) {
    requireUser(req, res, () => {
        if (req.user.role !== 'Administrator') {
            return res.status(403).json({ error: 'Administrator access required.' });
        }
        next();
    });
}

function requireOwner(req, res, next) {
    if (String(req.params.userId ?? req.body?.userId) !== req.user.user_id) {
        return res.status(403).json({ error: 'Account access denied.' });
    }
    next();
}

module.exports = {
    requireUser, verifyAdmin, requireOwner, sessionCookie, sessionLifetime,
    cookieOptions, hashSession, getSessionToken
};
