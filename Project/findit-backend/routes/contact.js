// routes/contact.js — Public contact form endpoint
const express = require('express');
const jwt     = require('jsonwebtoken');
const { getPool, sql } = require('../db');
const router  = express.Router();

/* ── Optional auth: extracts user if logged in, but doesn't block guests ── */
const optionalAuth = (req, _res, next) => {
  const header = req.headers.authorization;
  if (header) {
    try {
      req.user = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET);
    } catch { /* ignore */ }
  }
  next();
};

/* ═══════════════════════════════════════════════════════════════
   POST /api/contact  — Submit a contact form message
   body: { name, email, subject, message }
   
   Saves to Contact_Messages table. Optionally links to user_id
   if logged in or email matches a registered user.
═══════════════════════════════════════════════════════════════ */
router.post('/', optionalAuth, async (req, res) => {
  const { name, email, subject, message } = req.body;
  if (!name || !email || !message)
    return res.status(400).json({ message: 'Name, email, and message are required.' });

  try {
    const pool = await getPool();
    let userId = null;

    // If user is logged in, use their user_id
    if (req.user) {
      const ur = await pool.request()
        .input('lid', sql.Int, req.user.login_id)
        .query('SELECT user_id FROM Users WHERE login_id = @lid');
      userId = ur.recordset[0]?.user_id || null;
    }

    // If we couldn't get user_id, try to find by email
    if (!userId) {
      const ur = await pool.request()
        .input('email', sql.VarChar, email)
        .query('SELECT u.user_id FROM Users u JOIN Logins l ON l.login_id = u.login_id WHERE l.email = @email');
      userId = ur.recordset[0]?.user_id || null;
    }

    await pool.request()
      .input('name',    sql.VarChar,  name)
      .input('email',   sql.VarChar,  email)
      .input('subject', sql.VarChar,  subject || 'General inquiry')
      .input('msg',     sql.NVarChar, message)
      .input('uid',     sql.Int,      userId)
      .query(`INSERT INTO Contact_Messages (sender_name, sender_email, subject, message, user_id)
              VALUES (@name, @email, @subject, @msg, @uid)`);

    res.json({ message: 'Your message has been sent! We will get back to you shortly.' });
  } catch (err) {
    console.error('POST /contact error:', err);
    res.status(500).json({ message: 'Server error. Please try again.' });
  }
});

module.exports = router;
