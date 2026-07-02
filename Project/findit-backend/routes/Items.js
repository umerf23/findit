// routes/items.js
const express = require('express');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');
const jwt     = require('jsonwebtoken');
const { getPool, sql, withTransaction } = require('../db');
const { hasPendingClaim, insertClaim } = require('../lib/claimsDb');
const router  = express.Router();

// Uploads folder
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Multer storage
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename:    (_req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, unique + path.extname(file.originalname));
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files allowed'));
  },
});

// Auth middleware - optional (guests can browse)
const auth = (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header) { req.user = null; return next(); }
  try { req.user = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET); }
  catch { req.user = null; }
  next();
};

// Auth middleware - required
const requireAuth = (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Login required.' });
  next();
};

// Helper: get user_id from login_id
async function getUserId(pool, loginId) {
  const r = await pool.request()
    .input('login_id', sql.Int, loginId)
    .query('SELECT user_id FROM Users WHERE login_id = @login_id');
  return r.recordset[0] ? r.recordset[0].user_id : null;
}

// Helper: get or create category_id (transaction-aware)
async function getCategoryId(pool, categoryName, txn) {
  const req1 = txn ? new sql.Request(txn) : pool.request();
  const r = await req1
    .input('name', sql.VarChar, categoryName)
    .query('SELECT category_id FROM Categories WHERE category_name = @name');
  if (r.recordset.length > 0) return r.recordset[0].category_id;
  const req2 = txn ? new sql.Request(txn) : pool.request();
  const ins = await req2
    .input('name', sql.VarChar, categoryName)
    .query('INSERT INTO Categories (category_name) OUTPUT INSERTED.category_id VALUES (@name)');
  return ins.recordset[0].category_id;
}

// Helper: create location row (transaction-aware)
async function createLocation(pool, locationStr, city, txn) {
  if (!locationStr && !city) return null;
  const req = txn ? new sql.Request(txn) : pool.request();
  const r = await req
    .input('area', sql.VarChar, locationStr || null)
    .input('city', sql.VarChar, city        || null)
    .query('INSERT INTO Locations (area, city) OUTPUT INSERTED.location_id VALUES (@area, @city)');
  return r.recordset[0].location_id;
}


// POST /api/items/lost
router.post('/lost', auth, requireAuth, upload.array('images', 10), async (req, res) => {
  const { item_name, category, brand, size, serial_number,
          lost_date, lost_time, location, description, reward_offered, city } = req.body;

  let colors = [];
  try { colors = JSON.parse(req.body.colors || '[]'); } catch { colors = []; }

  if (!item_name || !category || !lost_date || !location)
    return res.status(400).json({ message: 'item_name, category, lost_date and location are required.' });

  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);

    // All inserts in one transaction — if any fails, everything rolls back
    const lostId = await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      const categoryId = await getCategoryId(pool, category, txn);
      const locationId = await createLocation(pool, location, city || null, txn);

      const itemResult = await new sql.Request(txn)
        .input('user_id',         sql.Int,     userId)
        .input('category_id',     sql.Int,     categoryId)
        .input('location_id',     sql.Int,     locationId)
        .input('item_name',       sql.VarChar, item_name)
        .input('brand',           sql.VarChar, brand          || null)
        .input('size',            sql.VarChar, size           || null)
        .input('serial_number',   sql.VarChar, serial_number  || null)
        .input('lost_date',       sql.Date,    lost_date)
        .input('lost_time',       sql.VarChar, lost_time      || null)
        .input('description',     sql.Text,    description    || null)
        .input('reward_offered',  sql.VarChar, reward_offered || null)
        .input('status_id',       sql.Int,     1)
        .query(`
          INSERT INTO Lost_Items
            (user_id, category_id, location_id, item_name, brand, size,
             serial_number, lost_date, lost_time, description, reward_offered, status_id)
          OUTPUT INSERTED.lost_id
          VALUES
            (@user_id, @category_id, @location_id, @item_name, @brand, @size,
             @serial_number, @lost_date, @lost_time, @description, @reward_offered, @status_id)
        `);

      const id = itemResult.recordset[0].lost_id;

      for (const color of colors) {
        await new sql.Request(txn)
          .input('lost_id', sql.Int,     id)
          .input('color',   sql.VarChar, color)
          .query('INSERT INTO Lost_Item_Colors (lost_id, color) VALUES (@lost_id, @color)');
      }

      const files = req.files || [];
      for (let i = 0; i < files.length; i++) {
        await new sql.Request(txn)
          .input('item_type_id', sql.Int,     1)
          .input('item_id',      sql.Int,     id)
          .input('image_url',    sql.VarChar, '/uploads/' + files[i].filename)
          .input('is_primary',   sql.Bit,     i === 0 ? 1 : 0)
          .query('INSERT INTO Item_Images (item_type_id, item_id, image_url, is_primary) VALUES (@item_type_id, @item_id, @image_url, @is_primary)');
      }

      return id;
    });

    res.status(201).json({ message: 'Lost item report submitted.', lost_id: lostId });
  } catch (err) {
    console.error('POST /lost error:', err);
    res.status(500).json({ message: 'Server error submitting lost item.' });
  }
});


// POST /api/items/found
router.post('/found', auth, requireAuth, upload.array('images', 10), async (req, res) => {
  const { item_name, category, brand, size, serial_number,
          found_date, found_time, location, current_storage_location, description, city } = req.body;

  let colors = [];
  try { colors = JSON.parse(req.body.colors || '[]'); } catch { colors = []; }

  if (!item_name || !category || !found_date || !location)
    return res.status(400).json({ message: 'item_name, category, found_date and location are required.' });

  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);

    // All inserts in one transaction — if any fails, everything rolls back
    const foundId = await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      const categoryId = await getCategoryId(pool, category, txn);
      const locationId = await createLocation(pool, location, city || null, txn);

      const itemResult = await new sql.Request(txn)
        .input('user_id',                   sql.Int,     userId)
        .input('category_id',               sql.Int,     categoryId)
        .input('location_id',               sql.Int,     locationId)
        .input('item_name',                 sql.VarChar, item_name)
        .input('brand',                     sql.VarChar, brand                     || null)
        .input('size',                      sql.VarChar, size                      || null)
        .input('serial_number',             sql.VarChar, serial_number             || null)
        .input('found_date',                sql.Date,    found_date)
        .input('found_time',                sql.VarChar, found_time                || null)
        .input('current_storage_location',  sql.VarChar, current_storage_location  || null)
        .input('description',               sql.Text,    description               || null)
        .input('status_id',                 sql.Int,     5)
        .query(`
          INSERT INTO Found_Items
            (user_id, category_id, location_id, item_name, brand, size,
             serial_number, found_date, found_time, current_storage_location, description, status_id)
          OUTPUT INSERTED.found_id
          VALUES
            (@user_id, @category_id, @location_id, @item_name, @brand, @size,
             @serial_number, @found_date, @found_time, @current_storage_location, @description, @status_id)
        `);

      const id = itemResult.recordset[0].found_id;

      for (const color of colors) {
        await new sql.Request(txn)
          .input('found_id', sql.Int,     id)
          .input('color',    sql.VarChar, color)
          .query('INSERT INTO Found_Item_Colors (found_id, color) VALUES (@found_id, @color)');
      }

      const files = req.files || [];
      for (let i = 0; i < files.length; i++) {
        await new sql.Request(txn)
          .input('item_type_id', sql.Int,     2)
          .input('item_id',      sql.Int,     id)
          .input('image_url',    sql.VarChar, '/uploads/' + files[i].filename)
          .input('is_primary',   sql.Bit,     i === 0 ? 1 : 0)
          .query('INSERT INTO Item_Images (item_type_id, item_id, image_url, is_primary) VALUES (@item_type_id, @item_id, @image_url, @is_primary)');
      }

      return id;
    });

    res.status(201).json({ message: 'Found item report submitted.', found_id: foundId });
  } catch (err) {
    console.error('POST /found error:', err);
    res.status(500).json({ message: 'Server error submitting found item.' });
  }
});


// GET /api/items  (public browse with filters + pagination)
// FIX: removed li.status / fi.status - only status_id exists; joined Item_Statuses instead
router.get('/', auth, async (req, res) => {
  const { type = 'all', category = '', city = '', q = '', page = 1, limit = 24 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);

  try {
    const pool = await getPool();

    const lostQ = `
      SELECT
        li.lost_id        AS id,
        'lost'            AS type,
        li.item_name,
        li.brand,
        li.description,
        li.lost_date      AS date,
        li.reward_offered,
        ISNULL(s.status_name, 'active') AS status,
        li.created_at,
        c.category_name   AS category,
        loc.city,
        loc.area,
        (SELECT TOP 1 image_url FROM Item_Images ii
         WHERE ii.item_type_id = 1 AND ii.item_id = li.lost_id AND ii.is_primary = 1) AS primary_image,
        (SELECT STRING_AGG(color, ', ') FROM Lost_Item_Colors WHERE lost_id = li.lost_id) AS colors,
        u.first_name + ' ' + u.last_name AS reporter_name
      FROM Lost_Items li
      JOIN Categories c       ON c.category_id  = li.category_id
      LEFT JOIN Locations loc ON loc.location_id = li.location_id
      JOIN Users u            ON u.user_id       = li.user_id
      LEFT JOIN Item_Statuses s ON s.status_id   = li.status_id AND s.applies_to IN ('lost', 'both')
      WHERE li.status_id NOT IN (4)
        AND (@category = '' OR c.category_name = @category)
        AND (@city     = '' OR loc.city LIKE '%' + @city + '%')
        AND (@q        = '' OR li.item_name  LIKE '%' + @q + '%'
                           OR li.description LIKE '%' + @q + '%'
                           OR li.brand       LIKE '%' + @q + '%')
    `;

    const foundQ = `
      SELECT
        fi.found_id       AS id,
        'found'           AS type,
        fi.item_name,
        fi.brand,
        fi.description,
        fi.found_date     AS date,
        NULL              AS reward_offered,
        ISNULL(s.status_name, 'unclaimed') AS status,
        fi.created_at,
        c.category_name   AS category,
        loc.city,
        loc.area,
        (SELECT TOP 1 image_url FROM Item_Images ii
         WHERE ii.item_type_id = 2 AND ii.item_id = fi.found_id AND ii.is_primary = 1) AS primary_image,
        (SELECT STRING_AGG(color, ', ') FROM Found_Item_Colors WHERE found_id = fi.found_id) AS colors,
        u.first_name + ' ' + u.last_name AS reporter_name
      FROM Found_Items fi
      JOIN Categories c       ON c.category_id  = fi.category_id
      LEFT JOIN Locations loc ON loc.location_id = fi.location_id
      JOIN Users u            ON u.user_id       = fi.user_id
      LEFT JOIN Item_Statuses s ON s.status_id   = fi.status_id AND s.applies_to IN ('found', 'both')
      WHERE fi.status_id NOT IN (4)
        AND (@category = '' OR c.category_name = @category)
        AND (@city     = '' OR loc.city LIKE '%' + @city + '%')
        AND (@q        = '' OR fi.item_name  LIKE '%' + @q + '%'
                           OR fi.description LIKE '%' + @q + '%'
                           OR fi.brand       LIKE '%' + @q + '%')
    `;

    let fullQuery;
    if (type === 'lost')       fullQuery = lostQ;
    else if (type === 'found') fullQuery = foundQ;
    else                       fullQuery = lostQ + ' UNION ALL ' + foundQ;

    const pagedQuery = `
      SELECT * FROM (${fullQuery}) AS combined
      ORDER BY created_at DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `;

    const result = await pool.request()
      .input('category', sql.VarChar, category)
      .input('city',     sql.VarChar, city)
      .input('q',        sql.VarChar, q)
      .input('offset',   sql.Int,     offset)
      .input('limit',    sql.Int,     parseInt(limit))
      .query(pagedQuery);

    const countResult = await pool.request()
      .input('category', sql.VarChar, category)
      .input('city',     sql.VarChar, city)
      .input('q',        sql.VarChar, q)
      .query('SELECT COUNT(*) AS total FROM (' + fullQuery + ') AS combined');

    res.json({
      items: result.recordset,
      total: countResult.recordset[0].total,
      page:  parseInt(page),
      limit: parseInt(limit),
    });
  } catch (err) {
    console.error('GET /items error:', err);
    res.status(500).json({ message: 'Server error fetching items.' });
  }
});


// GET /api/items/categories
router.get('/categories', async (_req, res) => {
  try {
    const pool = await getPool();
    const r = await pool.request().query('SELECT category_id, category_name FROM Categories ORDER BY category_name');
    res.json(r.recordset);
  } catch (err) {
    res.status(500).json({ message: 'Server error.' });
  }
});


// GET /api/items/mine  - returns the logged-in user's own items + monthly activity
// NOTE: userId is injected as a safe integer literal to avoid SQL Server's
//       "duplicate parameter name" error that occurs with UNION ALL + @params
router.get('/mine', auth, requireAuth, async (req, res) => {
  const { type = 'all' } = req.query;
  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);
    if (!userId) return res.status(404).json({ message: 'User not found.' });

    // Safe: parseInt guarantees this is always a plain integer, never a string
    const uid = parseInt(userId, 10);

    const lostQ = `
      SELECT
        li.lost_id          AS id,
        'lost'              AS type,
        li.item_name        AS title,
        li.brand,
        li.description,
        li.lost_date        AS date,
        li.reward_offered,
        li.created_at,
        c.category_name     AS category,
        loc.city,
        loc.area,
        ISNULL(s.status_name, 'active') AS status,
        (SELECT TOP 1 image_url FROM Item_Images ii
         WHERE ii.item_type_id = 1 AND ii.item_id = li.lost_id AND ii.is_primary = 1) AS primary_image
      FROM Lost_Items li
      JOIN Categories c         ON c.category_id  = li.category_id
      LEFT JOIN Locations loc   ON loc.location_id = li.location_id
      LEFT JOIN Item_Statuses s ON s.status_id = li.status_id AND s.applies_to IN ('lost', 'both')
      WHERE li.user_id = ${uid}
    `;

    const foundQ = `
      SELECT
        fi.found_id         AS id,
        'found'             AS type,
        fi.item_name        AS title,
        fi.brand,
        fi.description,
        fi.found_date       AS date,
        NULL                AS reward_offered,
        fi.created_at,
        c.category_name     AS category,
        loc.city,
        loc.area,
        ISNULL(s.status_name, 'unclaimed') AS status,
        (SELECT TOP 1 image_url FROM Item_Images ii
         WHERE ii.item_type_id = 2 AND ii.item_id = fi.found_id AND ii.is_primary = 1) AS primary_image
      FROM Found_Items fi
      JOIN Categories c         ON c.category_id  = fi.category_id
      LEFT JOIN Locations loc   ON loc.location_id = fi.location_id
      LEFT JOIN Item_Statuses s ON s.status_id = fi.status_id AND s.applies_to IN ('found', 'both')
      WHERE fi.user_id = ${uid}
    `;

    let baseQuery;
    if (type === 'lost')       baseQuery = lostQ;
    else if (type === 'found') baseQuery = foundQ;
    else                       baseQuery = lostQ + ' UNION ALL ' + foundQ;

    const rows = await pool.request().query(
      'SELECT * FROM (' + baseQuery + ') AS mine ORDER BY created_at DESC'
    );

    // Monthly activity for bar chart (current year)
    const actRows = await pool.request().query(`
      SELECT MONTH(created_at) AS m, COUNT(*) AS cnt
      FROM (
        SELECT created_at FROM Lost_Items  WHERE user_id = ${uid} AND YEAR(created_at) = YEAR(GETDATE())
        UNION ALL
        SELECT created_at FROM Found_Items WHERE user_id = ${uid} AND YEAR(created_at) = YEAR(GETDATE())
      ) AS combined
      GROUP BY MONTH(created_at)
    `);

    const monthly = Array(12).fill(0);
    actRows.recordset.forEach(r => { monthly[r.m - 1] = r.cnt; });

    res.json({ items: rows.recordset, monthly });
  } catch (err) {
    console.error('GET /items/mine error:', err);
    res.status(500).json({ message: 'Server error fetching your items.' });
  }
});


/* ═══════════════════════════════════════════════════════════════
   GET /api/items/detail/:type/:id  — Full item detail
═══════════════════════════════════════════════════════════════ */
router.get('/detail/:type/:id', auth, async (req, res) => {
  const { type, id } = req.params;
  if (!['lost', 'found'].includes(type))
    return res.status(400).json({ message: 'type must be lost or found.' });

  try {
    const pool      = await getPool();
    const table     = type === 'lost' ? 'Lost_Items' : 'Found_Items';
    const idCol     = type === 'lost' ? 'lost_id'    : 'found_id';
    const dateCol   = type === 'lost' ? 'lost_date'  : 'found_date';
    const timeCol   = type === 'lost' ? 'lost_time'  : 'found_time';
    const imgTypeId = type === 'lost' ? 1 : 2;
    const colorTbl  = type === 'lost' ? 'Lost_Item_Colors' : 'Found_Item_Colors';
    const colorFk   = type === 'lost' ? 'lost_id' : 'found_id';

    const extra = type === 'lost' ? 'i.reward_offered,' : 'i.current_storage_location,';

    const result = await pool.request()
      .input('id', sql.Int, parseInt(id))
      .query(`
        SELECT i.${idCol} AS id, '${type}' AS type, i.item_name, i.brand, i.size,
               i.serial_number, i.description,
               i.${dateCol} AS date, i.${timeCol} AS time,
               ${extra}
               i.status_id, i.created_at,
               ISNULL(s.status_name, '${type === 'lost' ? 'active' : 'unclaimed'}') AS status,
               c.category_name AS category,
               loc.city, loc.area,
               u.first_name + ' ' + u.last_name AS reporter_name,
               u.user_id AS reporter_id
        FROM ${table} i
        JOIN Categories c   ON c.category_id  = i.category_id
        LEFT JOIN Locations loc ON loc.location_id = i.location_id
        JOIN Users u        ON u.user_id      = i.user_id
        LEFT JOIN Item_Statuses s ON s.status_id = i.status_id
        WHERE i.${idCol} = @id
      `);

    if (result.recordset.length === 0)
      return res.status(404).json({ message: 'Item not found.' });

    const item = result.recordset[0];

    // all images
    const images = await pool.request()
      .input('item_id', sql.Int, parseInt(id))
      .input('item_type_id', sql.Int, imgTypeId)
      .query('SELECT image_url, is_primary FROM Item_Images WHERE item_id = @item_id AND item_type_id = @item_type_id ORDER BY is_primary DESC');

    // colors
    const colors = await pool.request()
      .input('fk_id', sql.Int, parseInt(id))
      .query(`SELECT color FROM ${colorTbl} WHERE ${colorFk} = @fk_id`);

    item.images = images.recordset;
    item.colors = colors.recordset.map(c => c.color);

    res.json({ item });
  } catch (err) {
    console.error('GET /items/detail error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   POST /api/items/detail/:type/:id/claim  — "This is mine"
   DB schema: Notifications uses ntype_id (int FK → Notif_Types)
   ntype_id: 1=match_found, 2=claim_update, 3=item_returned
═══════════════════════════════════════════════════════════════ */
router.post('/detail/:type/:id/claim', auth, requireAuth, async (req, res) => {
  const { type, id } = req.params;
  const { message }  = req.body;
  if (!message || !message.trim())
    return res.status(400).json({ message: 'Please provide a description.' });

  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);

    // get item info + check ownership (outside transaction — read-only)
    const tbl   = type === 'lost' ? 'Lost_Items' : 'Found_Items';
    const idCol = type === 'lost' ? 'lost_id'    : 'found_id';
    const ir = await pool.request().input('iid', sql.Int, parseInt(id))
      .query(`SELECT item_name, user_id FROM ${tbl} WHERE ${idCol} = @iid`);
    if (ir.recordset.length === 0)
      return res.status(404).json({ message: 'Item not found.' });
    const itemRow = ir.recordset[0];
    const itemName = itemRow.item_name || 'an item';

    // Self-protection: can't claim your own item
    if (itemRow.user_id === userId)
      return res.status(400).json({ message: 'You cannot claim your own item.' });

    // get user name
    const un = await pool.request().input('uid', sql.Int, userId)
      .query("SELECT first_name + ' ' + last_name AS n FROM Users WHERE user_id = @uid");
    const userName = un.recordset[0]?.n || 'A user';

    const itemId = parseInt(id);
    const proof  = message.trim();

    // SERIALIZABLE transaction: the hasPendingClaim SELECT acquires a range lock,
    // preventing concurrent claims from slipping through between check and insert
    const claim_id = await withTransaction(sql.ISOLATION_LEVEL.SERIALIZABLE, async (txn) => {
      if (await hasPendingClaim(pool, sql, { type, itemId, userId }, txn)) {
        const err = new Error('You already have a pending claim for this item.');
        err.statusCode = 400;
        throw err;
      }

      // Save to Claims table → Admin → Claims Management (Pending Claims)
      const { claim_id: cid } = await insertClaim(pool, sql, { type, itemId, userId, proof }, txn);

      // Find admin user_ids: Notifications FK requires Users.user_id
      // Admins may or may not have a Users row, so find via Logins+Roles
      const admins = await new sql.Request(txn).query(`
        SELECT u.user_id FROM Users u
        JOIN Logins l ON l.login_id = u.login_id
        JOIN Roles r ON r.role_id = l.role_id
        WHERE r.role_name = 'admin'
      `);
      // Also try: admins who have login_id that maps to a Users row
      const admins2 = await new sql.Request(txn).query(`
        SELECT u.user_id FROM Admins a
        JOIN Users u ON u.login_id = a.login_id
        WHERE a.is_active = 1
      `);
      const adminUserIds = [...new Set([
        ...admins.recordset.map(a => a.user_id),
        ...admins2.recordset.map(a => a.user_id),
      ])];

      const notifMsg = `\u{1F514} "${userName}" claims "${itemName}" is theirs: "${message.trim()}"`;

      for (const adminUid of adminUserIds) {
        await new sql.Request(txn)
          .input('uid',     sql.Int,      adminUid)
          .input('msg',     sql.NVarChar, notifMsg)
          .input('ntype',   sql.Int,      2)  // 2 = claim_update
          .input('entity',  sql.VarChar,  type === 'lost' ? 'lost_item' : 'found_item')
          .input('rel_id',  sql.Int,      parseInt(id))
          .query(`INSERT INTO Notifications (user_id, message, ntype_id, is_read, created_at, related_entity, related_id)
                  VALUES (@uid, @msg, @ntype, 0, GETDATE(), @entity, @rel_id)`);
      }

      return cid;
    });

    res.json({
      message: 'Your claim has been submitted. It will appear in Admin → Claims Management under Pending Claims.',
      claim_id,
    });
  } catch (err) {
    if (err.statusCode === 400)
      return res.status(400).json({ message: err.message });
    console.error('POST /items/detail/claim error:', err);
    const hint = /Claims table|claims_schema_migration|Invalid column/i.test(String(err.message))
      ? ' Run findit-database/claims_schema_migration.sql on your database.'
      : '';
    res.status(500).json({ message: `${err.message || 'Could not save claim.'}${hint}` });
  }
});

/* ═══════════════════════════════════════════════════════════════
   POST /api/items/detail/:type/:id/sighting  — "I saw this"
   ntype_id: 1=match_found, 2=claim_update, 3=item_returned
═══════════════════════════════════════════════════════════════ */
/* ═══════════════════════════════════════════════════════════
   SIGHTING ROUTE FIX
   Replace the existing POST /api/items/detail/:type/:id/sighting
   handler in Items.js with this one.

   Changes from original:
   - If the sighted item is a LOST item, also send a notification
     to the lost item's owner (not just admins).
═══════════════════════════════════════════════════════════ */

router.post('/detail/:type/:id/sighting', auth, requireAuth, async (req, res) => {
  const { type, id } = req.params;
  const { message, sighting_location = '' } = req.body;
  if (!message || !message.trim())
    return res.status(400).json({ message: 'Please provide sighting details.' });

  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);

    const tbl   = type === 'lost' ? 'Lost_Items' : 'Found_Items';
    const idCol = type === 'lost' ? 'lost_id'    : 'found_id';
    const ir = await pool.request().input('iid', sql.Int, parseInt(id))
      .query(`SELECT item_name, user_id FROM ${tbl} WHERE ${idCol} = @iid`);
    if (ir.recordset.length === 0)
      return res.status(404).json({ message: 'Item not found.' });

    const itemRow  = ir.recordset[0];
    const itemName = itemRow.item_name || 'an item';

    if (itemRow.user_id === userId)
      return res.status(400).json({ message: 'You cannot report a sighting on your own item.' });

    const un = await pool.request().input('uid', sql.Int, userId)
      .query("SELECT first_name + ' ' + last_name AS n FROM Users WHERE user_id = @uid");
    const userName = un.recordset[0]?.n || 'A user';

    // Find admin user_ids
    const admins  = await pool.request().query(`
      SELECT u.user_id FROM Users u
      JOIN Logins l ON l.login_id = u.login_id
      JOIN Roles r ON r.role_id = l.role_id
      WHERE r.role_name = 'admin'
    `);
    const admins2 = await pool.request().query(`
      SELECT u.user_id FROM Admins a
      JOIN Users u ON u.login_id = a.login_id
      WHERE a.is_active = 1
    `);
    const adminUserIds = [...new Set([
      ...admins.recordset.map(a => a.user_id),
      ...admins2.recordset.map(a => a.user_id),
    ])];

    const loc        = sighting_location ? ` at "${sighting_location}"` : '';
    const adminMsg   = `👁️ "${userName}" saw "${itemName}"${loc}: "${message.trim()}"`;
    const ownerMsg   = `👁️ Someone spotted your lost item "${itemName}"${loc}! They said: "${message.trim()}"`;

    // Notify admins
    for (const adminUid of adminUserIds) {
      try {
        await pool.request()
          .input('uid',    sql.Int,      adminUid)
          .input('msg',    sql.NVarChar, adminMsg)
          .input('ntype',  sql.Int,      1)
          .input('entity', sql.VarChar,  type === 'lost' ? 'lost_item' : 'found_item')
          .input('rel_id', sql.Int,      parseInt(id))
          .query(`INSERT INTO Notifications (user_id, message, ntype_id, is_read, created_at, related_entity, related_id)
                  VALUES (@uid, @msg, @ntype, 0, GETDATE(), @entity, @rel_id)`);
      } catch (nErr) { console.error('Notif insert skip:', nErr.message); }
    }

    // ── NEW: Also notify the lost item owner ──────────────────
    if (type === 'lost') {
      try {
        await pool.request()
          .input('uid',    sql.Int,      itemRow.user_id)
          .input('msg',    sql.NVarChar, ownerMsg)
          .input('ntype',  sql.Int,      1)
          .input('rel_id', sql.Int,      parseInt(id))
          .query(`INSERT INTO Notifications (user_id, message, ntype_id, is_read, created_at, related_entity, related_id)
                  VALUES (@uid, @msg, @ntype, 0, GETDATE(), 'lost_item', @rel_id)`);
      } catch (nErr) { console.error('Owner sighting notif skip:', nErr.message); }
    }

    res.json({ message: 'Sighting reported. The admin has been notified.' });
  } catch (err) {
    console.error('POST /items/detail/sighting error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

// PATCH /api/items/:itemType/:id  - update status
router.patch('/:itemType/:id', auth, requireAuth, async (req, res) => {
  const { itemType, id } = req.params;
  const { status }       = req.body;

  if (!['lost', 'found'].includes(itemType))
    return res.status(400).json({ message: 'itemType must be lost or found.' });

  const STATUS_MAP = { active: 1, matched: 2, returned: 3, closed: 4, unclaimed: 5 };
  const statusId   = STATUS_MAP[status ? status.toLowerCase() : ''];
  if (!statusId)
    return res.status(400).json({ message: 'Invalid status. Use: active, unclaimed, matched, returned, closed.' });

  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);
    const table  = itemType === 'lost' ? 'Lost_Items'  : 'Found_Items';
    const idCol  = itemType === 'lost' ? 'lost_id'     : 'found_id';

    const result = await pool.request()
      .input('id',        sql.Int, parseInt(id))
      .input('user_id',   sql.Int, userId)
      .input('status_id', sql.Int, statusId)
      .query('UPDATE ' + table + ' SET status_id = @status_id WHERE ' + idCol + ' = @id AND user_id = @user_id');

    if (result.rowsAffected[0] === 0)
      return res.status(404).json({ message: 'Item not found or not yours.' });

    res.json({ message: 'Status updated.' });
  } catch (err) {
    console.error('PATCH /items error:', err);
    res.status(500).json({ message: 'Server error updating item.' });
  }
});


// DELETE /api/items/:itemType/:id
router.delete('/:itemType/:id', auth, requireAuth, async (req, res) => {
  const { itemType, id } = req.params;

  if (!['lost', 'found'].includes(itemType))
    return res.status(400).json({ message: 'itemType must be lost or found.' });

  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);
    const table      = itemType === 'lost' ? 'Lost_Items'        : 'Found_Items';
    const idCol      = itemType === 'lost' ? 'lost_id'           : 'found_id';
    const imgTypeId  = itemType === 'lost' ? 1                   : 2;
    const colorTable = itemType === 'lost' ? 'Lost_Item_Colors'  : 'Found_Item_Colors';
    const colorIdCol = itemType === 'lost' ? 'lost_id'           : 'found_id';

    // Verify ownership (outside transaction — quick read)
    const check = await pool.request()
      .input('id',      sql.Int, parseInt(id))
      .input('user_id', sql.Int, userId)
      .query('SELECT ' + idCol + ' FROM ' + table + ' WHERE ' + idCol + ' = @id AND user_id = @user_id');

    if (check.recordset.length === 0)
      return res.status(404).json({ message: 'Item not found or not yours.' });

    // Transaction: all DB deletes are atomic. File deletes happen AFTER commit.
    const filesToDelete = await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      // Get image paths to delete from disk
      const imgRows = await new sql.Request(txn)
        .input('item_id',      sql.Int, parseInt(id))
        .input('item_type_id', sql.Int, imgTypeId)
        .query('SELECT image_url FROM Item_Images WHERE item_id = @item_id AND item_type_id = @item_type_id');

      const paths = imgRows.recordset.map(row =>
        path.join(UPLOADS_DIR, path.basename(row.image_url))
      );

      // Delete: images -> colors -> item
      await new sql.Request(txn)
        .input('item_id',      sql.Int, parseInt(id))
        .input('item_type_id', sql.Int, imgTypeId)
        .query('DELETE FROM Item_Images WHERE item_id = @item_id AND item_type_id = @item_type_id');

      await new sql.Request(txn)
        .input('id', sql.Int, parseInt(id))
        .query('DELETE FROM ' + colorTable + ' WHERE ' + colorIdCol + ' = @id');

      await new sql.Request(txn)
        .input('id',      sql.Int, parseInt(id))
        .input('user_id', sql.Int, userId)
        .query('DELETE FROM ' + table + ' WHERE ' + idCol + ' = @id AND user_id = @user_id');

      return paths;
    });

    // Physical file deletes AFTER successful DB commit (irreversible)
    for (const filePath of filesToDelete) {
      try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) { /* best-effort */ }
    }

    res.json({ message: 'Item deleted.' });
  } catch (err) {
    console.error('DELETE /items error:', err);
    res.status(500).json({ message: 'Server error deleting item.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   POST /api/items/report  — Report a user or listing
   body: { entity_type: 'user'|'lost_item'|'found_item',
           entity_id: number, reason: string, description: string }
   Report_Entities: 1=lost_item, 2=found_item, 3=claim, 4=user
   Report_Reasons:  1=fake, 2=spam, 3=inappropriate, 4=duplicate
═══════════════════════════════════════════════════════════════ */
router.post('/report', auth, requireAuth, async (req, res) => {
  const { entity_type, entity_id, reason, description = '' } = req.body;
  if (!entity_type || !entity_id || !reason)
    return res.status(400).json({ message: 'entity_type, entity_id, and reason are required.' });

  const ENTITY_MAP = { lost_item: 1, found_item: 2, claim: 3, user: 4 };
  const REASON_MAP = { fake: 1, spam: 2, inappropriate: 3, duplicate: 4 };
  const entityIdVal = ENTITY_MAP[entity_type];
  const reasonIdVal = REASON_MAP[reason];
  if (!entityIdVal) return res.status(400).json({ message: 'entity_type must be user, lost_item, or found_item.' });
  if (!reasonIdVal) return res.status(400).json({ message: 'reason must be fake, spam, inappropriate, or duplicate.' });

  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);

    // Self-protection: can't report yourself
    if (entity_type === 'user' && parseInt(entity_id) === userId)
      return res.status(400).json({ message: 'You cannot report yourself.' });

    // Self-protection: can't report your own items
    if (entity_type === 'lost_item' || entity_type === 'found_item') {
      const tbl   = entity_type === 'lost_item' ? 'Lost_Items' : 'Found_Items';
      const idCol = entity_type === 'lost_item' ? 'lost_id'    : 'found_id';
      const ownerCheck = await pool.request()
        .input('eid', sql.Int, parseInt(entity_id))
        .query(`SELECT user_id FROM ${tbl} WHERE ${idCol} = @eid`);
      if (ownerCheck.recordset.length > 0 && ownerCheck.recordset[0].user_id === userId)
        return res.status(400).json({ message: 'You cannot report your own listing.' });
    }

    await pool.request()
      .input('reporter',   sql.Int,      userId)
      .input('entity',     sql.Int,      entityIdVal)
      .input('target_id',  sql.Int,      parseInt(entity_id))
      .input('reason',     sql.Int,      reasonIdVal)
      .input('desc',       sql.NVarChar, description)
      .query(`INSERT INTO Reports_Abuse (reported_by, entity_id, reported_entity_id, reason_id, description, report_date, rstatus_id)
              VALUES (@reporter, @entity, @target_id, @reason, @desc, GETDATE(), 1)`);

    res.json({ message: 'Report submitted. An admin will review it shortly.' });
  } catch (err) {
    console.error('POST /items/report error:', err);
    const hint = /entity_id|reason_id|rstatus_id|Report_Entities|Invalid column/i.test(String(err.message))
      ? ' Run findit-database/reports_schema_migration.sql on your database.'
      : '';
    res.status(500).json({ message: `Could not save report.${hint}` });
  }
});

module.exports = router;