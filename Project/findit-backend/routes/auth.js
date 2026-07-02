// routes/auth.js
const express = require('express');
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const { getPool, sql, withTransaction } = require('../db');
const router  = express.Router();

// ── SIGN UP ──────────────────────────────────────────────────────
router.post('/signup', async (req, res) => {
  const { name, email, password, phone, city } = req.body;

  if (!name || !email || !password)
    return res.status(400).json({ message: 'Name, email and password are required.' });

  const parts     = name.trim().split(' ');
  const firstName = parts[0];
  const lastName  = parts.slice(1).join(' ') || parts[0];

  try {
    // Hash password BEFORE the transaction (CPU-intensive work, no need to hold locks)
    const hashed = await bcrypt.hash(password, 10);

    await withTransaction(sql.ISOLATION_LEVEL.SERIALIZABLE, async (txn) => {
      // Check duplicate email (SERIALIZABLE prevents concurrent signups with same email)
      const existing = await new sql.Request(txn)
        .input('email', sql.VarChar, email)
        .query('SELECT login_id FROM Logins WHERE email = @email');

      if (existing.recordset.length > 0) {
        const err = new Error('Email already registered.');
        err.statusCode = 409;
        throw err;
      }

      // Get role_id for 'user' from Roles table
      const roleResult = await new sql.Request(txn)
        .query("SELECT role_id FROM Roles WHERE role_name = 'user'");

      if (roleResult.recordset.length === 0) {
        const err = new Error('User role not configured in database.');
        err.statusCode = 500;
        throw err;
      }

      const roleId = roleResult.recordset[0].role_id;

      // Insert into Logins
      const loginResult = await new sql.Request(txn)
        .input('email',    sql.VarChar, email)
        .input('username', sql.VarChar, email)   // use email as username by default
        .input('password', sql.VarChar, hashed)
        .input('role_id',  sql.Int,     roleId)
        .query(`
          INSERT INTO Logins (email, username, password, role_id)
          OUTPUT INSERTED.login_id
          VALUES (@email, @username, @password, @role_id)
        `);

      const loginId = loginResult.recordset[0].login_id;

      // Insert into Users
      const userResult = await new sql.Request(txn)
        .input('login_id',   sql.Int,     loginId)
        .input('first_name', sql.VarChar, firstName)
        .input('last_name',  sql.VarChar, lastName)
        .input('city',       sql.VarChar, city || null)
        .query(`
          INSERT INTO Users (login_id, first_name, last_name, city)
          OUTPUT INSERTED.user_id
          VALUES (@login_id, @first_name, @last_name, @city)
        `);

      const userId = userResult.recordset[0].user_id;

      // Insert phone if provided
      if (phone) {
        await new sql.Request(txn)
          .input('user_id',      sql.Int,     userId)
          .input('phone_number', sql.VarChar, phone)
          .query(`INSERT INTO User_Phone_Numbers (user_id, phone_number) VALUES (@user_id, @phone_number)`);
      }
    });

    res.status(201).json({ message: 'Account created successfully.' });

  } catch (err) {
    console.error('Signup error:', err);
    const status = err.statusCode || 500;
    res.status(status).json({ message: err.message || 'Server error during signup.' });
  }
});

// ── LOGIN ─────────────────────────────────────────────────────────
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password)
    return res.status(400).json({ message: 'Email and password are required.' });

  try {
    const pool = await getPool();

    // Get login row + role name in one query
    const result = await pool.request()
      .input('email', sql.VarChar, email)
      .query(`
        SELECT l.login_id, l.email, l.username, l.password,
               l.role_id, r.role_name
        FROM   Logins l
        JOIN   Roles  r ON r.role_id = l.role_id
        WHERE  l.email = @email
      `);

    if (result.recordset.length === 0)
      return res.status(401).json({ message: 'Invalid email or password.' });

    const login = result.recordset[0];

    // Verify password
    const match = await bcrypt.compare(password, login.password);
    if (!match)
      return res.status(401).json({ message: 'Invalid email or password.' });

    // Update last_login
    await pool.request()
      .input('login_id', sql.Int, login.login_id)
      .query(`UPDATE Logins SET last_login = GETDATE() WHERE login_id = @login_id`);

    let profile = {};

    if (login.role_name === 'admin') {
      // Get admin profile
      const a = await pool.request()
        .input('login_id', sql.Int, login.login_id)
        .query(`
          SELECT a.admin_id, a.first_name, a.last_name,
                 a.department, a.is_active
          FROM   Admins a
          WHERE  a.login_id = @login_id
        `);

      if (a.recordset.length > 0) {
        const ad = a.recordset[0];
        profile = {
          name:       `${ad.first_name} ${ad.last_name}`.trim(),
          department: ad.department || '',
        };

        // Check admin is active
        if (!ad.is_active)
          return res.status(403).json({ message: 'Admin account is suspended.' });
      }

    } else {
      // Get user profile
      const u = await pool.request()
        .input('login_id', sql.Int, login.login_id)
        .query(`
          SELECT u.user_id, u.first_name, u.last_name,
                 u.city, u.is_active,
                 (SELECT TOP 1 phone_number FROM User_Phone_Numbers WHERE user_id = u.user_id) AS phone
          FROM   Users u
          WHERE  u.login_id = @login_id
        `);

      if (u.recordset.length > 0) {
        const usr = u.recordset[0];

        if (!usr.is_active)
          return res.status(403).json({ message: 'Account has been suspended.' });

        profile = {
          user_id: usr.user_id,
          name:    `${usr.first_name} ${usr.last_name}`.trim(),
          city:    usr.city  || '',
          phone:   usr.phone || '',
        };
      }
    }

    // Sign JWT
    const token = jwt.sign(
      { login_id: login.login_id, role: login.role_name },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      token,
      role:    login.role_name,   // 'user' or 'admin'
      email:   login.email,
      profile,
    });

  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ message: 'Server error during login.' });
  }
});

module.exports = router;