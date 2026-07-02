// routes/matches.js
const express = require('express');
const jwt     = require('jsonwebtoken');
const { getPool, sql, withTransaction } = require('../db');
const router  = express.Router();

/* ── Auth middleware ─────────────────────────────────────── */
const auth = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ message: 'No token provided.' });
  try {
    req.user = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ message: 'Invalid or expired token.' });
  }
};

/* ── Helper: get user_id from login_id ───────────────────── */
async function getUserId(pool, loginId) {
  const r = await pool.request()
    .input('login_id', sql.Int, loginId)
    .query('SELECT user_id FROM Users WHERE login_id = @login_id');
  return r.recordset[0]?.user_id ?? null;
}

/* ═══════════════════════════════════════════════════════════
   GET /api/matches/mine
   Returns all confirmed matches (mstatus_id = 2) where the
   logged-in user is either the lost-item owner or the finder.
   Includes the other person's email so they can contact each other.
═══════════════════════════════════════════════════════════ */
router.get('/mine', auth, async (req, res) => {
  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);
    if (!userId) return res.status(404).json({ message: 'User not found.' });

    const result = await pool.request()
      .input('uid', sql.Int, userId)
      .query(`
        SELECT
          m.match_id,
          m.match_date,
          m.similarity_score,
          m.notes,

          -- Lost item info
          li.lost_id,
          li.item_name   AS lost_item_name,
          li.lost_date,
          li.status_id   AS lost_status_id,
          lostLoc.city   AS lost_city,
          lostLoc.area   AS lost_area,

          -- Found item info
          fi.found_id,
          fi.item_name   AS found_item_name,
          fi.found_date,
          fi.status_id   AS found_status_id,
          foundLoc.city  AS found_city,
          foundLoc.area  AS found_area,

          -- Lost item owner
          lu.user_id     AS lost_user_id,
          lu.first_name + ' ' + lu.last_name AS lost_user_name,
          ll.email       AS lost_user_email,

          -- Found item owner (finder)
          fu.user_id     AS found_user_id,
          fu.first_name + ' ' + fu.last_name AS found_user_name,
          fl.email       AS found_user_email,

          -- Which side is the logged-in user?
          CASE WHEN li.user_id = @uid THEN 'lost_owner'
               WHEN fi.user_id = @uid THEN 'finder'
               ELSE 'unknown' END AS my_role,

          -- Primary image (lost item preferred)
          (SELECT TOP 1 image_url FROM Item_Images
           WHERE item_type_id = 1 AND item_id = li.lost_id AND is_primary = 1) AS lost_image,
          (SELECT TOP 1 image_url FROM Item_Images
           WHERE item_type_id = 2 AND item_id = fi.found_id AND is_primary = 1) AS found_image,

          -- Handover already done?
          CASE WHEN EXISTS (
            SELECT 1 FROM Notifications
            WHERE related_id = m.match_id
              AND related_entity = 'handover'
              AND user_id IN (
                SELECT user_id FROM Users u2
                JOIN Logins l2 ON l2.login_id = u2.login_id
                JOIN Roles r2 ON r2.role_id = l2.role_id
                WHERE r2.role_name = 'admin'
              )
          ) THEN 1 ELSE 0 END AS handover_notified

        FROM Matches m
        JOIN Lost_Items  li ON li.lost_id  = m.lost_id
        JOIN Found_Items fi ON fi.found_id = m.found_id
        JOIN Users lu ON lu.user_id = li.user_id
        JOIN Logins ll ON ll.login_id = lu.login_id
        JOIN Users fu ON fu.user_id = fi.user_id
        JOIN Logins fl ON fl.login_id = fu.login_id
        LEFT JOIN Locations lostLoc  ON lostLoc.location_id  = li.location_id
        LEFT JOIN Locations foundLoc ON foundLoc.location_id = fi.location_id
        WHERE m.mstatus_id = 2
          AND (li.user_id = @uid OR fi.user_id = @uid)
        ORDER BY m.match_date DESC
      `);

    res.json({ matches: result.recordset });
  } catch (err) {
    console.error('GET /matches/mine error:', err);
    res.status(500).json({ message: 'Server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════
   POST /api/matches/:matchId/handover
   User clicks "Handover Complete" — notifies all admins.
   Wrapped in a transaction to prevent duplicate handover notifications.
═══════════════════════════════════════════════════════════ */
router.post('/:matchId/handover', auth, async (req, res) => {
  const matchId = parseInt(req.params.matchId);
  if (!matchId) return res.status(400).json({ message: 'Invalid match ID.' });

  try {
    const pool   = await getPool();
    const userId = await getUserId(pool, req.user.login_id);
    if (!userId) return res.status(404).json({ message: 'User not found.' });

    await withTransaction(sql.ISOLATION_LEVEL.READ_COMMITTED, async (txn) => {
      // Verify the match exists and user is involved
      const matchRow = await new sql.Request(txn)
        .input('mid', sql.Int, matchId)
        .input('uid', sql.Int, userId)
        .query(`
          SELECT m.match_id,
                 li.item_name AS lost_item_name,
                 fi.item_name AS found_item_name,
                 lu.first_name + ' ' + lu.last_name AS lost_user_name,
                 fu.first_name + ' ' + fu.last_name AS found_user_name
          FROM Matches m
          JOIN Lost_Items  li ON li.lost_id  = m.lost_id
          JOIN Found_Items fi ON fi.found_id = m.found_id
          JOIN Users lu ON lu.user_id = li.user_id
          JOIN Users fu ON fu.user_id = fi.user_id
          WHERE m.match_id = @mid
            AND m.mstatus_id = 2
            AND (li.user_id = @uid OR fi.user_id = @uid)
        `);

      if (matchRow.recordset.length === 0) {
        const err = new Error('Match not found or you are not involved.');
        err.statusCode = 404;
        throw err;
      }

      // Duplicate handover check — prevent concurrent clicks from sending duplicate notifications
      const existingHandover = await new sql.Request(txn)
        .input('mid', sql.Int, matchId)
        .query(`
          SELECT 1 FROM Notifications
          WHERE related_id = @mid AND related_entity = 'handover'
        `);

      if (existingHandover.recordset.length > 0) {
        // Already notified — return success without duplicating
        return;
      }

      const info = matchRow.recordset[0];

      // Get user's name for the notification
      const userRow = await new sql.Request(txn)
        .input('uid', sql.Int, userId)
        .query("SELECT first_name + ' ' + last_name AS name FROM Users WHERE user_id = @uid");
      const userName = userRow.recordset[0]?.name || 'A user';

      const notifMsg = `✅ Handover complete! "${userName}" confirmed the item "${info.lost_item_name}" has been returned. Match ID: #${matchId}. Please verify and close this match.`;

      // Find all admin user_ids
      const admins = await new sql.Request(txn).query(`
        SELECT u.user_id FROM Users u
        JOIN Logins l ON l.login_id = u.login_id
        JOIN Roles r ON r.role_id = l.role_id
        WHERE r.role_name = 'admin'
      `);
      const admins2 = await new sql.Request(txn).query(`
        SELECT u.user_id FROM Admins a
        JOIN Users u ON u.login_id = a.login_id
        WHERE a.is_active = 1
      `);
      const adminUserIds = [...new Set([
        ...admins.recordset.map(a => a.user_id),
        ...admins2.recordset.map(a => a.user_id),
      ])];

      for (const adminUid of adminUserIds) {
        await new sql.Request(txn)
          .input('uid',    sql.Int,      adminUid)
          .input('msg',    sql.NVarChar, notifMsg)
          .input('ntype',  sql.Int,      3)  // 3 = item_returned
          .input('rel_id', sql.Int,      matchId)
          .query(`INSERT INTO Notifications (user_id, message, ntype_id, is_read, created_at, related_entity, related_id)
                  VALUES (@uid, @msg, @ntype, 0, GETDATE(), 'handover', @rel_id)`);
      }
    });

    res.json({ message: 'Handover confirmed. Admin has been notified.' });
  } catch (err) {
    console.error('POST /matches/handover error:', err);
    const status = err.statusCode || 500;
    res.status(status).json({ message: err.message || 'Server error.' });
  }
});

module.exports = router;