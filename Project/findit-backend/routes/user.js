// routes/user.js
const express = require('express');
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const { getPool, sql, withTransaction } = require('../db');
const router  = express.Router();

// Auth middleware
const auth = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ message: 'No token provided.' });
  const token = header.split(' ')[1];
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ message: 'Invalid or expired token.' });
  }
};

// GET /api/user/me
router.get('/me', auth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('login_id', sql.Int, req.user.login_id)
      .query(`
        SELECT u.user_id, u.first_name, u.last_name,
               u.city, u.is_verified,
               l.email, l.username,
               (SELECT TOP 1 phone_number FROM User_Phone_Numbers WHERE user_id = u.user_id) AS phone
        FROM   Users  u
        JOIN   Logins l ON l.login_id = u.login_id
        WHERE  u.login_id = @login_id
      `);

    if (result.recordset.length === 0)
      return res.status(404).json({ message: 'User not found.' });

    const u = result.recordset[0];
    res.json({
      user_id:     u.user_id,
      name:        (u.first_name + ' ' + u.last_name).trim(),
      email:       u.email,
      username:    u.username,
      city:        u.city    || '',
      phone:       u.phone   || '',
      is_verified: u.is_verified,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error.' });
  }
});

// PATCH /api/user/me — wrapped in transaction to prevent duplicate phone inserts
router.patch('/me', auth, async (req, res) => {
  const { phone, city } = req.body;
  try {
    const pool = await getPool();

    const result = await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      const userRow = await new sql.Request(txn)
        .input('login_id', sql.Int, req.user.login_id)
        .query('SELECT user_id FROM Users WHERE login_id = @login_id');

      if (userRow.recordset.length === 0) {
        const err = new Error('User not found.');
        err.statusCode = 404;
        throw err;
      }

      const userId = userRow.recordset[0].user_id;

      if (city !== undefined) {
        await new sql.Request(txn)
          .input('user_id', sql.Int,     userId)
          .input('city',    sql.VarChar, city || null)
          .query('UPDATE Users SET city = @city WHERE user_id = @user_id');
      }

      if (phone !== undefined) {
        const existingPhone = await new sql.Request(txn)
          .input('user_id', sql.Int, userId)
          .query('SELECT phone_id FROM User_Phone_Numbers WHERE user_id = @user_id');

        if (existingPhone.recordset.length > 0) {
          await new sql.Request(txn)
            .input('user_id',      sql.Int,     userId)
            .input('phone_number', sql.VarChar, phone || null)
            .query('UPDATE User_Phone_Numbers SET phone_number = @phone_number WHERE user_id = @user_id');
        } else if (phone) {
          await new sql.Request(txn)
            .input('user_id',      sql.Int,     userId)
            .input('phone_number', sql.VarChar, phone)
            .query('INSERT INTO User_Phone_Numbers (user_id, phone_number) VALUES (@user_id, @phone_number)');
        }
      }

      const updated = await new sql.Request(txn)
        .input('login_id', sql.Int, req.user.login_id)
        .query(`
          SELECT u.first_name, u.last_name, u.city, l.email,
                 (SELECT TOP 1 phone_number FROM User_Phone_Numbers WHERE user_id = u.user_id) AS phone
          FROM   Users  u
          JOIN   Logins l ON l.login_id = u.login_id
          WHERE  u.login_id = @login_id
        `);

      const u = updated.recordset[0];
      return {
        message: 'Profile updated.',
        profile: {
          name:  (u.first_name + ' ' + u.last_name).trim(),
          email: u.email,
          city:  u.city  || '',
          phone: u.phone || '',
        },
      };
    });

    res.json(result);
  } catch (err) {
    console.error(err);
    const status = err.statusCode || 500;
    res.status(status).json({ message: err.message || 'Server error.' });
  }
});

// POST /api/user/password — wrapped in transaction for atomicity
router.post('/password', auth, async (req, res) => {
  const { oldPassword, newPassword } = req.body;

  if (!oldPassword || !newPassword)
    return res.status(400).json({ message: 'Both old and new password required.' });
  if (newPassword.length < 6)
    return res.status(400).json({ message: 'New password must be at least 6 characters.' });

  try {
    await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      const result = await new sql.Request(txn)
        .input('login_id', sql.Int, req.user.login_id)
        .query('SELECT password FROM Logins WHERE login_id = @login_id');

      if (result.recordset.length === 0) {
        const err = new Error('Account not found.');
        err.statusCode = 404;
        throw err;
      }

      const match = await bcrypt.compare(oldPassword, result.recordset[0].password);
      if (!match) {
        const err = new Error('Current password is incorrect.');
        err.statusCode = 401;
        throw err;
      }

      const newHash = await bcrypt.hash(newPassword, 10);
      await new sql.Request(txn)
        .input('login_id', sql.Int,     req.user.login_id)
        .input('password', sql.VarChar, newHash)
        .query('UPDATE Logins SET password = @password WHERE login_id = @login_id');
    });

    res.json({ message: 'Password updated successfully.' });
  } catch (err) {
    console.error(err);
    const status = err.statusCode || 500;
    res.status(status).json({ message: err.message || 'Server error.' });
  }
});

// GET /api/user/stats
// Uses status_id directly — no join needed, no 'status' column reference.
// status_id values from Item_Statuses:
//   1 = active (lost only)    2 = matched (both)
//   3 = returned (both)       4 = closed (both)
//   5 = unclaimed (found only)
router.get('/stats', auth, async (req, res) => {
  try {
    const pool = await getPool();

    const userRow = await pool.request()
      .input('login_id', sql.Int, req.user.login_id)
      .query('SELECT user_id FROM Users WHERE login_id = @login_id');

    if (userRow.recordset.length === 0)
      return res.status(404).json({ message: 'User not found.' });

    const userId = userRow.recordset[0].user_id;

    const lostStats = await pool.request()
      .input('user_id', sql.Int, userId)
      .query(`
        SELECT
          COUNT(*)                                          AS total,
          SUM(CASE WHEN status_id = 1      THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status_id = 2      THEN 1 ELSE 0 END) AS matched,
          SUM(CASE WHEN status_id IN (3,4) THEN 1 ELSE 0 END) AS closed
        FROM Lost_Items
        WHERE user_id = @user_id
      `);

    const foundStats = await pool.request()
      .input('user_id', sql.Int, userId)
      .query(`
        SELECT
          COUNT(*)                                          AS total,
          SUM(CASE WHEN status_id = 5      THEN 1 ELSE 0 END) AS active
        FROM Found_Items
        WHERE user_id = @user_id
      `);

    const l = lostStats.recordset[0];
    const f = foundStats.recordset[0];

    res.json({
      activeListings: (l.active  || 0) + (f.active || 0),
      matchFound:     l.matched  || 0,
      returnedItems:  l.closed   || 0,
      totalReports:   (l.total   || 0) + (f.total  || 0),
      rating:         null,
    });
  } catch (err) {
    console.error('GET /user/stats error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

// GET /api/user/lookup?email=xxx — Resolve email to user_id (auth required)
router.get('/lookup', auth, async (req, res) => {
  const { email } = req.query;
  if (!email) return res.status(400).json({ message: 'email query parameter is required.' });

  try {
    const pool = await getPool();
    const r = await pool.request()
      .input('email', sql.VarChar, email)
      .query(`SELECT u.user_id, u.first_name + ' ' + u.last_name AS name
              FROM Users u
              JOIN Logins l ON l.login_id = u.login_id
              WHERE l.email = @email`);
    if (r.recordset.length === 0)
      return res.status(404).json({ message: 'No user found with that email address.' });

    res.json({ user_id: r.recordset[0].user_id, name: r.recordset[0].name });
  } catch (err) {
    console.error('GET /user/lookup error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});
// In routes/user.js, add this route:
router.get('/notifications', auth, async (req, res) => {
  try {
    const pool = await getPool();
    const userRow = await pool.request()
      .input('login_id', sql.Int, req.user.login_id)
      .query('SELECT user_id FROM Users WHERE login_id = @login_id');
 
    if (userRow.recordset.length === 0)
      return res.json({ notifications: [] });
 
    const userId = userRow.recordset[0].user_id;
 
    const r = await pool.request()
      .input('uid', sql.Int, userId)
      .query(`
        SELECT TOP 20
          n.notification_id, n.message, n.is_read,
          n.created_at, n.related_entity, n.related_id,
          nt.type_name AS type
        FROM Notifications n
        JOIN Notif_Types nt ON nt.ntype_id = n.ntype_id
        WHERE n.user_id = @uid
        ORDER BY n.created_at DESC
      `);
 
    res.json({ notifications: r.recordset });
  } catch (err) {
    console.error('GET /user/notifications error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});
 
// Also add a mark-as-read route for the user:
router.patch('/notifications/:id/read', auth, async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, parseInt(req.params.id))
      .query('UPDATE Notifications SET is_read = 1 WHERE notification_id = @id');
    res.json({ message: 'Marked as read.' });
  } catch (err) {
    res.status(500).json({ message: 'Server error.' });
  }
});
 
module.exports = router;