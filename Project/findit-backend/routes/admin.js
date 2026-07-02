// routes/admin.js
const express = require('express');
const jwt     = require('jsonwebtoken');
const { getPool, sql, withTransaction } = require('../db');
const { listClaims, updateClaimStatus, countPendingClaims } = require('../lib/claimsDb');
const router  = express.Router();

/* ── Admin auth middleware ─────────────────────────────────────── */
const adminAuth = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ message: 'No token provided.' });
  try {
    const decoded = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET);
    if (decoded.role !== 'admin')
      return res.status(403).json({ message: 'Admin access required.' });
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ message: 'Invalid or expired token.' });
  }
};
router.use(adminAuth);

/* helper: get admin_id from login_id */
async function getAdminId(pool, loginId) {
  const r = await pool.request()
    .input('lid', sql.Int, loginId)
    .query('SELECT admin_id FROM Admins WHERE login_id = @lid');
  return r.recordset[0]?.admin_id ?? null;
}

async function notifyUser(poolOrTxn, { userId, message, typeId = 1, entity = 'match', relatedId = null }, txn) {
  const req = txn ? new sql.Request(txn) : (poolOrTxn.request ? poolOrTxn.request() : new sql.Request(poolOrTxn));
  await req
    .input('uid', sql.Int, userId)
    .input('msg', sql.NVarChar, message)
    .input('ntype', sql.Int, typeId)
    .input('entity', sql.VarChar, entity)
    .input('rel_id', sql.Int, relatedId)
    .query(`INSERT INTO Notifications (user_id, message, ntype_id, is_read, created_at, related_entity, related_id)
            VALUES (@uid, @msg, @ntype, 0, GETDATE(), @entity, @rel_id)`);
}

function clampScore(n) {
  return Math.max(0, Math.min(100, Math.round(n)));
}

function words(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function wordOverlapScore(a, b) {
  const left = new Set(words(a));
  const right = new Set(words(b));
  if (!left.size || !right.size) return 0;
  let common = 0;
  for (const w of left) {
    if (right.has(w)) common += 1;
  }
  return common / Math.max(left.size, right.size);
}

function colorOverlapScore(lostColors, foundColors) {
  const left = new Set(String(lostColors || '').toLowerCase().split(',').map(c => c.trim()).filter(Boolean));
  const right = new Set(String(foundColors || '').toLowerCase().split(',').map(c => c.trim()).filter(Boolean));
  if (!left.size || !right.size) return 0;
  let common = 0;
  for (const c of left) {
    if (right.has(c)) common += 1;
  }
  return common / Math.max(left.size, right.size);
}

function scoreMatch(pair) {
  let score = 0;
  const reasons = [];

  if (pair.lost_category_id === pair.found_category_id) {
    score += 35;
    reasons.push('same category');
  }

  const colorScore = colorOverlapScore(pair.lost_colors, pair.found_colors);
  if (colorScore > 0) {
    score += 25 * colorScore;
    reasons.push('matching color');
  }

  const nameScore = wordOverlapScore(pair.lost_item_name, pair.found_item_name);
  if (nameScore > 0) {
    score += 22 * nameScore;
    reasons.push('similar item name');
  }

  const detailScore = wordOverlapScore(
    [pair.lost_item_name, pair.lost_brand, pair.lost_size, pair.lost_description].join(' '),
    [pair.found_item_name, pair.found_brand, pair.found_size, pair.found_description].join(' ')
  );
  if (detailScore > 0) {
    score += 20 * detailScore;
    reasons.push('similar description');
  }

  if (pair.lost_brand && pair.found_brand && String(pair.lost_brand).toLowerCase() === String(pair.found_brand).toLowerCase()) {
    score += 8;
    reasons.push('same brand');
  }

  if (pair.lost_city && pair.found_city && String(pair.lost_city).toLowerCase() === String(pair.found_city).toLowerCase()) {
    score += 5;
    reasons.push('same city');
  }

  if (pair.lost_area && pair.found_area && String(pair.lost_area).toLowerCase() === String(pair.found_area).toLowerCase()) {
    score += 5;
    reasons.push('same area');
  }

  if (pair.lost_serial_number && pair.found_serial_number &&
      String(pair.lost_serial_number).toLowerCase() === String(pair.found_serial_number).toLowerCase()) {
    score += 30;
    reasons.push('same serial number');
  }

  const lostDate = pair.lost_date ? new Date(pair.lost_date) : null;
  const foundDate = pair.found_date ? new Date(pair.found_date) : null;
  if (lostDate && foundDate && !Number.isNaN(lostDate) && !Number.isNaN(foundDate)) {
    const days = Math.abs(foundDate - lostDate) / 86400000;
    if (days <= 1) {
      score += 7;
      reasons.push('dates are very close');
    } else if (days <= 7) {
      score += 4;
      reasons.push('dates are close');
    }
  }

  return {
    score: clampScore(score),
    reason: reasons.length ? reasons.join(', ') : 'low similarity',
  };
}

async function ensureMatchSchema(pool) {
  const steps = [
    `IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Match_Statuses')
     BEGIN
       CREATE TABLE Match_Statuses (
         mstatus_id INT PRIMARY KEY,
         status_name VARCHAR(20) NOT NULL UNIQUE
       );
       INSERT INTO Match_Statuses (mstatus_id, status_name) VALUES
       (1, 'pending'), (2, 'confirmed'), (3, 'rejected');
     END`,
    `IF COL_LENGTH('Matches', 'mstatus_id') IS NULL
       ALTER TABLE Matches ADD mstatus_id INT NOT NULL DEFAULT 1`,
    `IF COL_LENGTH('Matches', 'match_type') IS NULL
       ALTER TABLE Matches ADD match_type VARCHAR(10) NULL`,
    `IF COL_LENGTH('Matches', 'match_type_id') IS NOT NULL
       UPDATE Matches SET match_type_id = 1 WHERE match_type_id IS NULL`,
    `IF COL_LENGTH('Matches', 'notes') IS NULL
       ALTER TABLE Matches ADD notes NVARCHAR(MAX) NULL`,
    `IF COL_LENGTH('Matches', 'similarity_score') IS NOT NULL
       ALTER TABLE Matches ALTER COLUMN similarity_score DECIMAL(5,2) NULL`,
    `IF EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Match_Statuses')
       AND NOT EXISTS (SELECT 1 FROM Match_Statuses WHERE mstatus_id = 1)
       INSERT INTO Match_Statuses (mstatus_id, status_name) VALUES (1, 'pending')`,
    `IF EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Match_Statuses')
       AND NOT EXISTS (SELECT 1 FROM Match_Statuses WHERE mstatus_id = 2)
       INSERT INTO Match_Statuses (mstatus_id, status_name) VALUES (2, 'confirmed')`,
    `IF EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Match_Statuses')
       AND NOT EXISTS (SELECT 1 FROM Match_Statuses WHERE mstatus_id = 3)
       INSERT INTO Match_Statuses (mstatus_id, status_name) VALUES (3, 'rejected')`,
  ];

  for (const q of steps) {
    try {
      await pool.request().query(q);
    } catch (e) {
      console.warn('ensureMatchSchema:', e.message);
    }
  }
}

async function generateSuggestedMatches(pool) {
  await ensureMatchSchema(pool);

  // Read phase: fetch all candidate pairs (read-only, no transaction needed)
  const rows = await pool.request().query(`
    SELECT
      li.lost_id,
      fi.found_id,
      li.category_id AS lost_category_id,
      fi.category_id AS found_category_id,
      li.item_name AS lost_item_name,
      fi.item_name AS found_item_name,
      li.brand AS lost_brand,
      fi.brand AS found_brand,
      li.size AS lost_size,
      fi.size AS found_size,
      li.serial_number AS lost_serial_number,
      fi.serial_number AS found_serial_number,
      CAST(li.description AS NVARCHAR(MAX)) AS lost_description,
      CAST(fi.description AS NVARCHAR(MAX)) AS found_description,
      li.lost_date,
      fi.found_date,
      lostLoc.city AS lost_city,
      foundLoc.city AS found_city,
      lostLoc.area AS lost_area,
      foundLoc.area AS found_area,
      (SELECT STRING_AGG(color, ',') FROM Lost_Item_Colors WHERE lost_id = li.lost_id) AS lost_colors,
      (SELECT STRING_AGG(color, ',') FROM Found_Item_Colors WHERE found_id = fi.found_id) AS found_colors
    FROM Lost_Items li
    JOIN Found_Items fi ON (fi.status_id IS NULL OR fi.status_id NOT IN (3, 4))
    LEFT JOIN Locations lostLoc ON lostLoc.location_id = li.location_id
    LEFT JOIN Locations foundLoc ON foundLoc.location_id = fi.location_id
    WHERE (li.status_id IS NULL OR li.status_id NOT IN (3, 4))
      AND NOT EXISTS (
        SELECT 1 FROM Matches m
        WHERE m.lost_id = li.lost_id
          AND m.found_id = fi.found_id
          AND m.mstatus_id IN (2, 3)
      )
  `);

  // Score phase: compute scores in memory (no DB)
  const scoredPairs = rows.recordset
    .map((pair) => ({ pair, scored: scoreMatch(pair) }))
    .sort((a, b) => b.scored.score - a.scored.score);

  // Filter to insertable pairs
  const toUpsert = scoredPairs.filter(({ scored }, i) => {
    const isStrongMatch = scored.score >= 30;
    const isBestFallback = i < 25 && scored.score >= 10;
    return isStrongMatch || isBestFallback;
  });

  if (toUpsert.length === 0) {
    return { candidates: rows.recordset.length, suggestions: 0 };
  }

  // Write phase: all upserts in one atomic transaction
  const insertedOrUpdated = await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
    let count = 0;
    for (const { pair, scored } of toUpsert) {
      const reason = scored.score >= 30
        ? scored.reason
        : `${scored.reason}; low-confidence candidate`;
      await new sql.Request(txn)
        .input('lost_id', sql.Int, pair.lost_id)
        .input('found_id', sql.Int, pair.found_id)
        .input('score', sql.Decimal(5, 2), scored.score)
        .input('notes', sql.NVarChar, `Auto suggestion: ${reason}`)
        .query(`
          DECLARE @sql NVARCHAR(MAX);
          DECLARE @params NVARCHAR(MAX) =
            N'@lost_id INT, @found_id INT, @score DECIMAL(5,2), @notes NVARCHAR(MAX)';

          IF COL_LENGTH('Matches', 'match_type_id') IS NOT NULL
            SET @sql = N'
              IF EXISTS (SELECT 1 FROM Matches WHERE lost_id = @lost_id AND found_id = @found_id AND mstatus_id = 1)
                UPDATE Matches
                SET similarity_score = @score,
                    match_type_id = 1,
                    match_type = CASE WHEN COL_LENGTH(''Matches'', ''match_type'') IS NOT NULL THEN ''auto'' ELSE match_type END,
                    notes = @notes,
                    match_date = GETDATE()
                WHERE lost_id = @lost_id AND found_id = @found_id AND mstatus_id = 1
              ELSE
                INSERT INTO Matches (lost_id, found_id, similarity_score, match_type_id, match_type, mstatus_id, notes, match_date)
                VALUES (@lost_id, @found_id, @score, 1, ''auto'', 1, @notes, GETDATE())';
          ELSE
            SET @sql = N'
              IF EXISTS (SELECT 1 FROM Matches WHERE lost_id = @lost_id AND found_id = @found_id AND mstatus_id = 1)
                UPDATE Matches
                SET similarity_score = @score,
                    match_type = ''auto'',
                    notes = @notes,
                    match_date = GETDATE()
                WHERE lost_id = @lost_id AND found_id = @found_id AND mstatus_id = 1
              ELSE
                INSERT INTO Matches (lost_id, found_id, similarity_score, match_type, mstatus_id, notes, match_date)
                VALUES (@lost_id, @found_id, @score, ''auto'', 1, @notes, GETDATE())';

          EXEC sp_executesql @sql, @params, @lost_id, @found_id, @score, @notes;
        `);
      count += 1;
    }
    return count;
  });

  return { candidates: rows.recordset.length, suggestions: insertedOrUpdated };
}

/* ════════════════════════════════════════════════════════════════
   Lookup IDs (actual DB uses int FKs for everything)
   ─────────────────────────────────────────────────────────────
   Report_Entities: 1=lost_item, 2=found_item, 3=claim, 4=user
   Report_Statuses: 1=pending, 2=reviewed, 3=dismissed
   Report_Reasons:  1=fake, 2=spam, 3=inappropriate, 4=duplicate
   Match_Statuses:  1=pending, 2=confirmed, 3=rejected
   Notif_Types:     1=match_found, 2=claim_update, 3=item_returned
════════════════════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════════════════
   GET /api/admin/stats  — Platform-wide counts
═══════════════════════════════════════════════════════════════ */
router.get('/stats', async (_req, res) => {
  try {
    const pool = await getPool();
    const r = await pool.request().query(`
      SELECT
        (SELECT COUNT(*) FROM Users)                                                   AS totalUsers,
        (SELECT COUNT(*) FROM Lost_Items)                                              AS lostListings,
        (SELECT COUNT(*) FROM Found_Items)                                             AS foundListings,
        (SELECT COUNT(*) FROM Matches)                                                 AS totalMatches,
        (SELECT COUNT(*) FROM Reports_Abuse WHERE rstatus_id = 1)                      AS pendingReports,
        (SELECT COUNT(*) FROM Reports_Abuse WHERE rstatus_id = 2
           AND CAST(report_date AS DATE) = CAST(GETDATE() AS DATE))                    AS resolvedToday
    `);
    const s = r.recordset[0];
    let pendingClaims = 0;
    try {
      pendingClaims = await countPendingClaims(pool);
    } catch (e) {
      console.error('pendingClaims count:', e.message);
    }
    res.json({
      totalUsers:     s.totalUsers,
      totalListings:  s.lostListings + s.foundListings,
      lostListings:   s.lostListings,
      foundListings:  s.foundListings,
      totalMatches:   s.totalMatches,
      pendingReports: s.pendingReports,
      pendingClaims,
      resolvedToday:  s.resolvedToday,
    });
  } catch (err) {
    console.error('GET /admin/stats error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   GET /api/admin/users  — List all users
   ?tab=all|suspended|banned  &q=searchterm
═══════════════════════════════════════════════════════════════ */
router.get('/users', async (req, res) => {
  const { tab = 'all', q = '' } = req.query;
  try {
    const pool = await getPool();
    let where = '1=1';
    if (tab === 'suspended' || tab === 'banned') where = 'u.is_active = 0';

    const result = await pool.request()
      .input('q', sql.NVarChar, `%${q}%`)
      .query(`
        SELECT u.user_id, u.first_name + ' ' + u.last_name AS name,
               l.email, u.city, u.is_active,
               FORMAT(u.created_at, 'yyyy-MM-dd') AS joined,
               (SELECT COUNT(*) FROM Reports_Abuse
                WHERE entity_id = 4 AND reported_entity_id = u.user_id) AS reports_against
        FROM Users u
        JOIN Logins l ON l.login_id = u.login_id
        WHERE ${where}
          AND (u.first_name + ' ' + u.last_name LIKE @q
               OR l.email LIKE @q
               OR ISNULL(u.city, '') LIKE @q)
        ORDER BY u.created_at DESC
      `);

    const users = result.recordset.map(u => ({
      ...u,
      status: u.is_active ? 'Active' : 'Suspended',
    }));
    res.json({ users });
  } catch (err) {
    console.error('GET /admin/users error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   PATCH /api/admin/users/:userId/status
   body: { action: 'suspend' | 'ban' | 'activate' }
═══════════════════════════════════════════════════════════════ */
router.patch('/users/:userId/status', async (req, res) => {
  const { action } = req.body;
  const userId = parseInt(req.params.userId);
  if (!['suspend', 'ban', 'activate'].includes(action))
    return res.status(400).json({ message: 'action must be suspend, ban, or activate.' });

  try {
    const pool = await getPool();
    const active = action === 'activate' ? 1 : 0;
    await pool.request()
      .input('uid', sql.Int, userId)
      .input('active', sql.Bit, active)
      .query('UPDATE Users SET is_active = @active WHERE user_id = @uid');
    res.json({ message: `User ${action}d.` });
  } catch (err) {
    console.error('PATCH /admin/users/status error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   DELETE /api/admin/users/:userId
═══════════════════════════════════════════════════════════════ */
router.delete('/users/:userId', async (req, res) => {
  const userId = parseInt(req.params.userId);
  try {
    const pool = await getPool();
    const lr = await pool.request()
      .input('uid', sql.Int, userId)
      .query('SELECT login_id FROM Users WHERE user_id = @uid');
    if (lr.recordset.length === 0)
      return res.status(404).json({ message: 'User not found.' });
    const loginId = lr.recordset[0].login_id;

    // All cascade deletes in one atomic transaction
    await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      // ── 1. Claims (must go first) ──────────────────────────
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Claim_Proof_Images WHERE claim_id IN 
                (SELECT claim_id FROM Claims WHERE claimant_user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Verification_Questions WHERE claim_id IN 
                (SELECT claim_id FROM Claims WHERE claimant_user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query('DELETE FROM Claims WHERE claimant_user_id = @uid');

      // ── 2. Notifications & reports ─────────────────────────
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query('DELETE FROM Notifications WHERE user_id = @uid');
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query('DELETE FROM Reports_Abuse WHERE reported_by = @uid');
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query('DELETE FROM Contact_Messages WHERE user_id = @uid');

      // ── 3. Lost items ──────────────────────────────────────
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Claim_Proof_Images WHERE claim_id IN
                (SELECT claim_id FROM Claims WHERE lost_id IN
                (SELECT lost_id FROM Lost_Items WHERE user_id = @uid))`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Claims WHERE lost_id IN 
                (SELECT lost_id FROM Lost_Items WHERE user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Matches WHERE lost_id IN 
                (SELECT lost_id FROM Lost_Items WHERE user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Lost_Item_Colors WHERE lost_id IN 
                (SELECT lost_id FROM Lost_Items WHERE user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Item_Images WHERE item_type_id = 1 AND item_id IN 
                (SELECT lost_id FROM Lost_Items WHERE user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query('DELETE FROM Lost_Items WHERE user_id = @uid');

      // ── 4. Found items ─────────────────────────────────────
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Claim_Proof_Images WHERE claim_id IN
                (SELECT claim_id FROM Claims WHERE found_id IN
                (SELECT found_id FROM Found_Items WHERE user_id = @uid))`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Claims WHERE found_id IN 
                (SELECT found_id FROM Found_Items WHERE user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Matches WHERE found_id IN 
                (SELECT found_id FROM Found_Items WHERE user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Found_Item_Colors WHERE found_id IN 
                (SELECT found_id FROM Found_Items WHERE user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query(`DELETE FROM Item_Images WHERE item_type_id = 2 AND item_id IN 
                (SELECT found_id FROM Found_Items WHERE user_id = @uid)`);
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query('DELETE FROM Found_Items WHERE user_id = @uid');

      // ── 5. Phone numbers ───────────────────────────────────
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query('DELETE FROM User_Phone_Numbers WHERE user_id = @uid');

      // ── 6. Finally user + login ────────────────────────────
      await new sql.Request(txn).input('uid', sql.Int, userId)
        .query('DELETE FROM Users WHERE user_id = @uid');
      await new sql.Request(txn).input('lid', sql.Int, loginId)
        .query('DELETE FROM Logins WHERE login_id = @lid');
    });

    res.json({ message: 'User deleted.' });
  } catch (err) {
    console.error('DELETE /admin/users error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   GET /api/admin/listings   ?type=lost|found  &q=searchterm
═══════════════════════════════════════════════════════════════ */
router.get('/listings', async (req, res) => {
  const { type = 'lost', q = '' } = req.query;
  try {
    const pool = await getPool();

    if (type === 'lost') {
      const r = await pool.request()
        .input('q', sql.NVarChar, `%${q}%`)
        .query(`
          SELECT li.lost_id AS id, 'lost' AS type, li.item_name,
                 c.category_name AS category,
                 u.first_name + ' ' + u.last_name AS user_name,
                 loc.city,
                 FORMAT(li.lost_date, 'yyyy-MM-dd') AS date,
                 ISNULL(s.status_name, 'active') AS status
          FROM Lost_Items li
          JOIN Categories c ON c.category_id = li.category_id
          JOIN Users u ON u.user_id = li.user_id
          LEFT JOIN Locations loc ON loc.location_id = li.location_id
          LEFT JOIN Item_Statuses s ON s.status_id = li.status_id
          WHERE li.item_name LIKE @q
             OR ISNULL(c.category_name,'') LIKE @q
          ORDER BY li.created_at DESC
        `);
      return res.json({ listings: r.recordset });
    }

    const r = await pool.request()
      .input('q', sql.NVarChar, `%${q}%`)
      .query(`
        SELECT fi.found_id AS id, 'found' AS type, fi.item_name,
               c.category_name AS category,
               u.first_name + ' ' + u.last_name AS user_name,
               loc.city,
               FORMAT(fi.found_date, 'yyyy-MM-dd') AS date,
               ISNULL(s.status_name, 'unclaimed') AS status
        FROM Found_Items fi
        JOIN Categories c ON c.category_id = fi.category_id
        JOIN Users u ON u.user_id = fi.user_id
        LEFT JOIN Locations loc ON loc.location_id = fi.location_id
        LEFT JOIN Item_Statuses s ON s.status_id = fi.status_id
        WHERE fi.item_name LIKE @q
           OR ISNULL(c.category_name,'') LIKE @q
        ORDER BY fi.created_at DESC
      `);
    res.json({ listings: r.recordset });
  } catch (err) {
    console.error('GET /admin/listings error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   DELETE /api/admin/listings/:type/:id
═══════════════════════════════════════════════════════════════ */
router.delete('/listings/:type/:id', async (req, res) => {
  const { type, id } = req.params;
  if (!['lost','found'].includes(type))
    return res.status(400).json({ message: 'type must be lost or found.' });

  try {
    const pool      = await getPool();
    const itemId    = parseInt(id);
    const imgTypeId = type === 'lost' ? 1 : 2;
    const colorTable = type === 'lost' ? 'Lost_Item_Colors' : 'Found_Item_Colors';
    const colorFk   = type === 'lost' ? 'lost_id' : 'found_id';
    const idCol     = type === 'lost' ? 'lost_id' : 'found_id';
    const table     = type === 'lost' ? 'Lost_Items' : 'Found_Items';
    const matchCol  = type === 'lost' ? 'lost_id' : 'found_id';

    // All cascade deletes in one atomic transaction
    await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      // Claims first
      await new sql.Request(txn).input('iid', sql.Int, itemId)
        .query(`DELETE FROM Claim_Proof_Images WHERE claim_id IN
                (SELECT claim_id FROM Claims WHERE ${idCol} = @iid)`);
      await new sql.Request(txn).input('iid', sql.Int, itemId)
        .query(`DELETE FROM Claims WHERE ${idCol} = @iid`);

      // Then matches
      await new sql.Request(txn).input('iid', sql.Int, itemId)
        .query(`DELETE FROM Matches WHERE ${matchCol} = @iid`);

      // Then colors, images, tags
      await new sql.Request(txn).input('iid', sql.Int, itemId)
        .query(`DELETE FROM ${colorTable} WHERE ${colorFk} = @iid`);
      await new sql.Request(txn).input('iid', sql.Int, itemId)
        .input('itid', sql.Int, imgTypeId)
        .query('DELETE FROM Item_Images WHERE item_id = @iid AND item_type_id = @itid');

      // Finally the item
      await new sql.Request(txn).input('iid', sql.Int, itemId)
        .query(`DELETE FROM ${table} WHERE ${idCol} = @iid`);
    });

    res.json({ message: 'Listing removed.' });
  } catch (err) {
    console.error('DELETE /admin/listings error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   PATCH /api/admin/listings/:type/:id   — change status
   body: { status: 'active'|'matched'|'returned'|'closed'|'unclaimed' }
═══════════════════════════════════════════════════════════════ */
router.patch('/listings/:type/:id', async (req, res) => {
  const { type, id } = req.params;
  const { status }   = req.body;
  const STATUS_MAP = { active:1, matched:2, returned:3, closed:4, unclaimed:5 };
  const sid = STATUS_MAP[(status || '').toLowerCase()];
  if (!sid) return res.status(400).json({ message: 'Invalid status.' });

  try {
    const pool  = await getPool();
    const table = type === 'lost' ? 'Lost_Items' : 'Found_Items';
    const idCol = type === 'lost' ? 'lost_id'    : 'found_id';
    await pool.request()
      .input('id', sql.Int, parseInt(id))
      .input('sid', sql.Int, sid)
      .query(`UPDATE ${table} SET status_id = @sid WHERE ${idCol} = @id`);
    res.json({ message: 'Status updated.' });
  } catch (err) {
    console.error('PATCH /admin/listings error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   GET /api/admin/reports   ?tab=listings|users
═══════════════════════════════════════════════════════════════ */
router.get('/reports', async (req, res) => {
  const { tab = 'listings' } = req.query;
  try {
    const pool = await getPool();
    // entity_id: 1=lost_item, 2=found_item, 4=user
    const entityFilter = tab === 'users'
      ? 'ra.entity_id = 4'
      : 'ra.entity_id IN (1, 2)';

    const r = await pool.request().query(`
      SELECT ra.report_id, re.entity_name AS reported_entity, ra.reported_entity_id,
             rr.reason_name AS reason, ra.description,
             rs.status_name AS status, ra.action_taken,
             FORMAT(ra.report_date, 'yyyy-MM-dd') AS date,
             u.first_name + ' ' + u.last_name AS reporter_name
      FROM Reports_Abuse ra
      JOIN Users u ON u.user_id = ra.reported_by
      JOIN Report_Entities re ON re.entity_id = ra.entity_id
      JOIN Report_Reasons rr ON rr.reason_id = ra.reason_id
      JOIN Report_Statuses rs ON rs.rstatus_id = ra.rstatus_id
      WHERE ${entityFilter}
      ORDER BY ra.report_date DESC
    `);

    // Resolve target names
    const reports = [];
    for (const row of r.recordset) {
      let target_name = '—';
      if (row.reported_entity === 'user') {
        const t = await pool.request()
          .input('tid', sql.Int, row.reported_entity_id)
          .query("SELECT first_name + ' ' + last_name AS n FROM Users WHERE user_id = @tid");
        target_name = t.recordset[0]?.n || '—';
      } else if (row.reported_entity === 'lost_item') {
        const t = await pool.request()
          .input('tid', sql.Int, row.reported_entity_id)
          .query('SELECT item_name AS n FROM Lost_Items WHERE lost_id = @tid');
        target_name = t.recordset[0]?.n || '—';
      } else if (row.reported_entity === 'found_item') {
        const t = await pool.request()
          .input('tid', sql.Int, row.reported_entity_id)
          .query('SELECT item_name AS n FROM Found_Items WHERE found_id = @tid');
        target_name = t.recordset[0]?.n || '—';
      }
      reports.push({ ...row, target_name });
    }

    res.json({ reports });
  } catch (err) {
    console.error('GET /admin/reports error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   PATCH /api/admin/reports/:id
   body: { status: 'reviewed'|'dismissed', action_taken: '...' }
═══════════════════════════════════════════════════════════════ */
router.patch('/reports/:id', async (req, res) => {
  const { status, action_taken = '' } = req.body;
  // Map status name → rstatus_id
  const STATUS_MAP = { reviewed: 2, dismissed: 3 };
  const rstatusId = STATUS_MAP[(status || '').toLowerCase()];
  if (!rstatusId) return res.status(400).json({ message: 'status must be reviewed or dismissed.' });

  try {
    const pool    = await getPool();
    const adminId = await getAdminId(pool, req.user.login_id);
    await pool.request()
      .input('id',       sql.Int,      parseInt(req.params.id))
      .input('rstatus',  sql.Int,      rstatusId)
      .input('action',   sql.VarChar,  action_taken)
      .input('admin',    sql.Int,      adminId)
      .query(`UPDATE Reports_Abuse SET rstatus_id = @rstatus, action_taken = @action,
              reviewed_by = @admin WHERE report_id = @id`);
    res.json({ message: 'Report updated.' });
  } catch (err) {
    console.error('PATCH /admin/reports error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   GET /api/admin/matches   ?tab=suggested|accepted|flagged
═══════════════════════════════════════════════════════════════ */
router.get('/matches', async (req, res) => {
  const { tab = 'suggested' } = req.query;
  // mstatus_id: 1=pending, 2=confirmed, 3=rejected
  const statusMap = { suggested: 1, accepted: 2, flagged: 3 };
  const mstatusId = statusMap[tab] || 1;

  try {
    const pool = await getPool();
    const generated = await generateSuggestedMatches(pool);

    const r = await pool.request()
      .input('ms', sql.Int, mstatusId)
      .query(`
        SELECT m.match_id, m.similarity_score AS score,
               ms.status_name AS status,
               FORMAT(m.match_date, 'yyyy-MM-dd') AS date,
               m.notes,
               m.match_type,
               li.item_name AS lost_item_name,
               fi.item_name AS found_item_name,
               lc.category_name AS lost_category,
               fc.category_name AS found_category,
               lostLoc.city AS lost_city,
               foundLoc.city AS found_city,
               lostLoc.area AS lost_area,
               foundLoc.area AS found_area,
               FORMAT(li.lost_date, 'yyyy-MM-dd') AS lost_date,
               FORMAT(fi.found_date, 'yyyy-MM-dd') AS found_date,
               li.brand AS lost_brand,
               fi.brand AS found_brand,
               li.description AS lost_description,
               fi.description AS found_description,
               (SELECT STRING_AGG(color, ', ') FROM Lost_Item_Colors WHERE lost_id = li.lost_id) AS lost_colors,
               (SELECT STRING_AGG(color, ', ') FROM Found_Item_Colors WHERE found_id = fi.found_id) AS found_colors
        FROM Matches m
        JOIN Lost_Items li  ON li.lost_id  = m.lost_id
        JOIN Found_Items fi ON fi.found_id = m.found_id
        JOIN Match_Statuses ms ON ms.mstatus_id = m.mstatus_id
        JOIN Categories lc ON lc.category_id = li.category_id
        JOIN Categories fc ON fc.category_id = fi.category_id
        LEFT JOIN Locations lostLoc ON lostLoc.location_id = li.location_id
        LEFT JOIN Locations foundLoc ON foundLoc.location_id = fi.location_id
        WHERE m.mstatus_id = @ms
        ORDER BY m.similarity_score DESC, m.match_date DESC
      `);
    res.json({ matches: r.recordset, generated });
  } catch (err) {
    console.error('GET /admin/matches error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   PATCH /api/admin/matches/:id
   body: { action: 'accept' | 'reject' | 'flag' }
═══════════════════════════════════════════════════════════════ */
router.patch('/matches/:id', async (req, res) => {
  const { action } = req.body;
  // Map action → mstatus_id: accept=2(confirmed), reject=3(rejected), flag=3(rejected)
  const map = { accept: 2, reject: 3, flag: 3 };
  const mstatusId = map[action];
  if (!mstatusId) return res.status(400).json({ message: 'action must be accept, reject, or flag.' });

  try {
    const pool = await getPool();
    await ensureMatchSchema(pool);
    const notes = action === 'flag'
      ? 'Flagged by admin'
      : action === 'reject'
        ? 'Rejected by admin'
        : 'Accepted by admin';

    // Wrap in SERIALIZABLE transaction: match status + item statuses + notifications are atomic
    await withTransaction(sql.ISOLATION_LEVEL.SERIALIZABLE, async (txn) => {
      // Idempotency guard: check current status
      const currentMatch = await new sql.Request(txn)
        .input('id', sql.Int, parseInt(req.params.id))
        .query('SELECT mstatus_id FROM Matches WHERE match_id = @id');
      if (currentMatch.recordset.length === 0) {
        const err = new Error('Match not found.');
        err.statusCode = 404;
        throw err;
      }
      const currentStatus = currentMatch.recordset[0].mstatus_id;
      if (currentStatus === mstatusId) return; // Already in target state — idempotent

      await new sql.Request(txn)
        .input('id',      sql.Int, parseInt(req.params.id))
        .input('mstatus', sql.Int, mstatusId)
        .input('notes',   sql.NVarChar, notes)
        .query('UPDATE Matches SET mstatus_id = @mstatus, notes = ISNULL(@notes, notes) WHERE match_id = @id');

      if (action === 'accept') {
        const matchInfo = await new sql.Request(txn)
          .input('id', sql.Int, parseInt(req.params.id))
          .query(`
            SELECT
              m.match_id,
              li.lost_id,
              fi.found_id,
              li.item_name AS lost_item_name,
              fi.item_name AS found_item_name,
              lostUser.user_id AS lost_user_id,
              foundUser.user_id AS found_user_id,
              lostUser.first_name + ' ' + lostUser.last_name AS lost_user_name,
              foundUser.first_name + ' ' + foundUser.last_name AS found_user_name,
              lostLogin.email AS lost_user_email,
              foundLogin.email AS found_user_email
            FROM Matches m
            JOIN Lost_Items li ON li.lost_id = m.lost_id
            JOIN Found_Items fi ON fi.found_id = m.found_id
            JOIN Users lostUser ON lostUser.user_id = li.user_id
            JOIN Users foundUser ON foundUser.user_id = fi.user_id
            JOIN Logins lostLogin ON lostLogin.login_id = lostUser.login_id
            JOIN Logins foundLogin ON foundLogin.login_id = foundUser.login_id
            WHERE m.match_id = @id
          `);

        if (matchInfo.recordset.length > 0) {
          const info = matchInfo.recordset[0];
          await new sql.Request(txn)
            .input('lost_id', sql.Int, info.lost_id)
            .query('UPDATE Lost_Items SET status_id = 3 WHERE lost_id = @lost_id');
          await new sql.Request(txn)
            .input('found_id', sql.Int, info.found_id)
            .query('UPDATE Found_Items SET status_id = 8 WHERE found_id = @found_id');

          const lostMsg =
            `Match confirmed for your lost item "${info.lost_item_name}". ` +
            `The finder is ${info.found_user_name}. Contact email: ${info.found_user_email}.`;
          const foundMsg =
            `Match confirmed for the found item "${info.found_item_name}". ` +
            `The owner is ${info.lost_user_name}. Contact email: ${info.lost_user_email}.`;

          await notifyUser(pool, {
            userId: info.lost_user_id,
            message: lostMsg,
            typeId: 1,
            entity: 'match',
            relatedId: info.match_id,
          }, txn);
          await notifyUser(pool, {
            userId: info.found_user_id,
            message: foundMsg,
            typeId: 1,
            entity: 'match',
            relatedId: info.match_id,
          }, txn);
        }
      }
    });

    res.json({ message: `Match ${action}ed.` });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    console.error('PATCH /admin/matches error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   GET /api/admin/notifications
═══════════════════════════════════════════════════════════════ */
router.get('/notifications', async (req, res) => {
  try {
    const pool = await getPool();
    // Admins table has login_id but NO user_id column.
    // Notifications FK references Users.user_id.
    // So get the admin's user_id via: login_id → Users.login_id → Users.user_id
    const ur = await pool.request()
      .input('lid', sql.Int, req.user.login_id)
      .query('SELECT user_id FROM Users WHERE login_id = @lid');
    const uid = ur.recordset[0]?.user_id;
    if (!uid) return res.json({ notifications: [] });

    const r = await pool.request()
      .input('uid', sql.Int, uid)
      .query(`
        SELECT n.notification_id, n.message, nt.type_name AS type,
               n.is_read, n.created_at,
               n.related_entity, n.related_id
        FROM Notifications n
        JOIN Notif_Types nt ON nt.ntype_id = n.ntype_id
        WHERE n.user_id = @uid
        ORDER BY n.created_at DESC
      `);
    res.json({ notifications: r.recordset });
  } catch (err) {
    console.error('GET /admin/notifications error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   PATCH /api/admin/notifications/:id/read
═══════════════════════════════════════════════════════════════ */
router.patch('/notifications/:id/read', async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, parseInt(req.params.id))
      .query('UPDATE Notifications SET is_read = 1 WHERE notification_id = @id');
    res.json({ message: 'Marked as read.' });
  } catch (err) {
    console.error('PATCH /admin/notifications error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   GET /api/admin/claims   ?tab=pending|approved|rejected
   Claim_Statuses: 1=pending, 2=approved, 3=rejected
═══════════════════════════════════════════════════════════════ */
router.get('/claims', async (req, res) => {
  const { tab = 'pending' } = req.query;

  try {
    const pool = await getPool();
    const claims = await listClaims(pool, sql, tab);
    res.json({ claims });
  } catch (err) {
    console.error('GET /admin/claims error:', err);
    res.status(500).json({
      message: err.message || 'Server error.',
      claims: [],
    });
  }
});

/* ═══════════════════════════════════════════════════════════════
   PATCH /api/admin/claims/:id
   body: { action: 'approve'|'reject', rejection_reason?: '...' }
═══════════════════════════════════════════════════════════════ */
router.patch('/claims/:id', async (req, res) => {
  const { action, rejection_reason = '' } = req.body;
  if (!['approve', 'reject'].includes(action))
    return res.status(400).json({ message: 'action must be approve or reject.' });

  try {
    const pool = await getPool();
    const adminId = await getAdminId(pool, req.user.login_id);

    // Wrap claim status update + notification in a transaction
    await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      // Idempotency guard: check current claim status
      const current = await new sql.Request(txn)
        .input('id', sql.Int, parseInt(req.params.id))
        .query('SELECT cstatus_id FROM Claims WHERE claim_id = @id');
      if (current.recordset.length === 0) {
        const err = new Error('Claim not found.');
        err.statusCode = 404;
        throw err;
      }
      if (current.recordset[0].cstatus_id !== 1) {
        const err = new Error('This claim has already been processed.');
        err.statusCode = 409;
        throw err;
      }

      await updateClaimStatus(pool, sql, {
        claimId: parseInt(req.params.id),
        action,
        rejectionReason: rejection_reason,
        adminId,
      }, txn);

      // Notify the claimant (inside transaction)
      const claimInfo = await new sql.Request(txn)
        .input('id', sql.Int, parseInt(req.params.id))
        .query(`SELECT c.claimant_user_id, ISNULL(fi.item_name, li.item_name) AS item_name
                FROM Claims c
                LEFT JOIN Found_Items fi ON fi.found_id = c.found_id
                LEFT JOIN Lost_Items li ON li.lost_id = c.lost_id
                WHERE c.claim_id = @id`);
      if (claimInfo.recordset.length > 0) {
        const { claimant_user_id, item_name } = claimInfo.recordset[0];
        const msg = action === 'approve'
          ? `\u2705 Your claim for "${item_name}" has been approved! Please check your dashboard for next steps.`
          : `\u274C Your claim for "${item_name}" was rejected. Reason: ${rejection_reason || 'N/A'}`;
        await new sql.Request(txn)
          .input('uid',   sql.Int,      claimant_user_id)
          .input('msg',   sql.NVarChar, msg)
          .input('ntype', sql.Int,      2) // claim_update
          .input('rel',   sql.Int,      parseInt(req.params.id))
          .query(`INSERT INTO Notifications (user_id, message, ntype_id, is_read, created_at, related_entity, related_id)
                  VALUES (@uid, @msg, @ntype, 0, GETDATE(), 'claim', @rel)`);
      }
    });

    res.json({ message: `Claim ${action}d.` });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    console.error('PATCH /admin/claims error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   GET /api/admin/messages  — Contact form messages
   Uses the Contact_Messages table
═══════════════════════════════════════════════════════════════ */
router.get('/messages', async (req, res) => {
  try {
    const pool = await getPool();
    const r = await pool.request().query(`
      SELECT cm.message_id, cm.sender_name, cm.sender_email,
             cm.subject, cm.message, cm.is_read,
             FORMAT(cm.created_at, 'yyyy-MM-dd HH:mm') AS date,
             cm.created_at
      FROM Contact_Messages cm
      ORDER BY cm.created_at DESC
    `);
    res.json({ messages: r.recordset });
  } catch (err) {
    console.error('GET /admin/messages error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   PATCH /api/admin/messages/:id/read  — Mark message as read
═══════════════════════════════════════════════════════════════ */
router.patch('/messages/:id/read', async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, parseInt(req.params.id))
      .query('UPDATE Contact_Messages SET is_read = 1 WHERE message_id = @id');
    res.json({ message: 'Marked as read.' });
  } catch (err) {
    console.error('PATCH /admin/messages/read error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   DELETE /api/admin/messages/:id  — Delete a contact message
═══════════════════════════════════════════════════════════════ */
router.delete('/messages/:id', async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, parseInt(req.params.id))
      .query('DELETE FROM Contact_Messages WHERE message_id = @id');
    res.json({ message: 'Message deleted.' });
  } catch (err) {
    console.error('DELETE /admin/messages error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});
/* ═══════════════════════════════════════════════════════════
   ADMIN NOTIFICATION DISMISS
   Add these two routes to routes/admin.js
═══════════════════════════════════════════════════════════ */

/* GET /api/admin/notifications — fetch all admin notifications */
router.get('/notifications', adminAuth, async (req, res) => {
  try {
    const pool = await getPool();

    // Get all admin user_ids
    const admins = await pool.request().query(`
      SELECT u.user_id FROM Admins a
      JOIN Users u ON u.login_id = a.login_id
      WHERE a.is_active = 1
    `);
    const adminUserIds = admins.recordset.map(a => a.user_id);
    if (adminUserIds.length === 0) return res.json({ notifications: [] });

    const idList = adminUserIds.join(',');

    const r = await pool.request().query(`
      SELECT TOP 50
        n.notification_id, n.message, n.is_read,
        n.created_at, n.related_entity, n.related_id,
        nt.type_name AS type
      FROM Notifications n
      JOIN Notif_Types nt ON nt.ntype_id = n.ntype_id
      WHERE n.user_id IN (${idList})
      ORDER BY n.created_at DESC
    `);

    res.json({ notifications: r.recordset });
  } catch (err) {
    console.error('GET /admin/notifications error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* DELETE /api/admin/notifications/:id — dismiss a notification */
router.delete('/notifications/:id', adminAuth, async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, parseInt(req.params.id))
      .query('DELETE FROM Notifications WHERE notification_id = @id');
    res.json({ message: 'Notification dismissed.' });
  } catch (err) {
    console.error('DELETE /admin/notifications error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* PATCH /api/admin/notifications/:id/read — mark as read */
router.patch('/notifications/:id/read', adminAuth, async (req, res) => {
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
