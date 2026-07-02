// lib/claimsDb.js — Claims table helpers (product page → admin dashboard)
// All functions accept an optional `txn` (transaction) parameter for concurrency control.
// When txn is provided, queries run inside the caller's transaction.
// When omitted, behaviour is identical to the original (uses pool.request()).

const sql = require('mssql');

let schemaCache = null;

async function getClaimsSchema(pool) {
  if (schemaCache) return schemaCache;

  const r = await pool.request().query(`
    SELECT COLUMN_NAME
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME = 'Claims'
  `);
  const cols = new Set(r.recordset.map((row) => row.COLUMN_NAME.toLowerCase()));

  schemaCache = {
    hasCstatus:     cols.has('cstatus_id'),
    hasClaimStatus: cols.has('claim_status'),
    hasLostId:      cols.has('lost_id'),
    hasFoundId:     cols.has('found_id'),
  };
  return schemaCache;
}

function resetClaimsSchemaCache() {
  schemaCache = null;
}

/**
 * Ensures Claims can store a single lost OR found item (required for product-page claims).
 * Safe to run on every server start.
 */
async function ensureClaimsSchema(pool) {
  const steps = [
    `IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Claim_Statuses')
     BEGIN
       CREATE TABLE Claim_Statuses (
         cstatus_id INT PRIMARY KEY,
         status_name VARCHAR(20) NOT NULL UNIQUE
       );
       INSERT INTO Claim_Statuses (cstatus_id, status_name) VALUES
       (1, 'pending'), (2, 'approved'), (3, 'rejected');
     END`,
    `IF COL_LENGTH('Claims', 'cstatus_id') IS NULL
       ALTER TABLE Claims ADD cstatus_id INT NOT NULL DEFAULT 1`,
    `IF EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Claims')
       AND COL_LENGTH('Claims', 'cstatus_id') IS NOT NULL
       UPDATE Claims SET cstatus_id = 1 WHERE cstatus_id IS NULL`,
    `IF EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Claims')
       AND COL_LENGTH('Claims', 'lost_id') IS NOT NULL
       ALTER TABLE Claims ALTER COLUMN lost_id INT NULL`,
    `IF EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Claims')
       AND COL_LENGTH('Claims', 'found_id') IS NOT NULL
       ALTER TABLE Claims ALTER COLUMN found_id INT NULL`,
  ];

  for (const q of steps) {
    try {
      await pool.request().query(q);
    } catch (e) {
      console.warn('ensureClaimsSchema:', e.message);
    }
  }
  resetClaimsSchemaCache();
}

// ── Helper: create a request bound to the transaction if one is provided ──
function _req(pool, txn) {
  return txn ? new sql.Request(txn) : pool.request();
}

/** Pending duplicate check for same user + same item */
async function hasPendingClaim(pool, _sql, { type, itemId, userId }, txn) {
  const schema = await getClaimsSchema(pool);

  if (schema.hasCstatus) {
    const q = type === 'found'
      ? `SELECT claim_id FROM Claims
         WHERE claimant_user_id = @uid AND found_id = @iid AND cstatus_id = 1`
      : `SELECT claim_id FROM Claims
         WHERE claimant_user_id = @uid AND lost_id = @iid AND cstatus_id = 1`;
    const r = await _req(pool, txn)
      .input('uid', sql.Int, userId)
      .input('iid', sql.Int, itemId)
      .query(q);
    return r.recordset.length > 0;
  }

  if (schema.hasClaimStatus) {
    const col = type === 'found' ? 'found_id' : 'lost_id';
    const r = await _req(pool, txn)
      .input('uid', sql.Int, userId)
      .input('iid', sql.Int, itemId)
      .query(`SELECT claim_id FROM Claims
              WHERE claimant_user_id = @uid AND ${col} = @iid
              AND LOWER(ISNULL(claim_status, 'pending')) = 'pending'`);
    return r.recordset.length > 0;
  }

  return false;
}

async function insertClaimNormalized(pool, _sql, { type, itemId, userId, proof }, txn) {
  if (type === 'found') {
    const r = await _req(pool, txn)
      .input('found_id', sql.Int, itemId)
      .input('claimant', sql.Int, userId)
      .input('proof',    sql.NVarChar, proof)
      .query(`INSERT INTO Claims (found_id, lost_id, claimant_user_id, claim_date, proof_description, cstatus_id)
              OUTPUT INSERTED.claim_id
              VALUES (@found_id, NULL, @claimant, GETDATE(), @proof, 1)`);
    return { claim_id: r.recordset[0].claim_id };
  }
  const r = await _req(pool, txn)
    .input('lost_id',  sql.Int, itemId)
    .input('claimant', sql.Int, userId)
    .input('proof',    sql.NVarChar, proof)
    .query(`INSERT INTO Claims (lost_id, found_id, claimant_user_id, claim_date, proof_description, cstatus_id)
            OUTPUT INSERTED.claim_id
            VALUES (@lost_id, NULL, @claimant, GETDATE(), @proof, 1)`);
  return { claim_id: r.recordset[0].claim_id };
}

/** Insert claim from product page — returns { claim_id } */
async function insertClaim(pool, _sql, { type, itemId, userId, proof }, txn) {
  await ensureClaimsSchema(pool);
  const schema = await getClaimsSchema(pool);

  if (schema.hasCstatus) {
    try {
      return await insertClaimNormalized(pool, _sql, { type, itemId, userId, proof }, txn);
    } catch (e) {
      if (!/NULL|cannot insert/i.test(String(e.message))) throw e;
      await ensureClaimsSchema(pool);
      resetClaimsSchemaCache();
      return await insertClaimNormalized(pool, _sql, { type, itemId, userId, proof }, txn);
    }
  }

  if (schema.hasClaimStatus) {
    const col = type === 'found' ? 'found_id' : 'lost_id';
    const r = await _req(pool, txn)
      .input('iid',      sql.Int, itemId)
      .input('claimant', sql.Int, userId)
      .input('proof',    sql.NVarChar, proof)
      .query(`INSERT INTO Claims (${col}, claimant_user_id, claim_date, proof_description, claim_status)
              OUTPUT INSERTED.claim_id
              VALUES (@iid, @claimant, GETDATE(), @proof, 'pending')`);
    return { claim_id: r.recordset[0].claim_id };
  }

  throw new Error(
    'Claims table is missing required columns. Run findit-database/claims_schema_migration.sql'
  );
}

/** List claims for admin Claims Management */
async function listClaims(pool, _sql, tab, txn) {
  await ensureClaimsSchema(pool);
  const statusMap = { pending: 1, approved: 2, rejected: 3 };
  const cstatusId = statusMap[tab] || 1;
  const schema = await getClaimsSchema(pool);

  if (schema.hasCstatus) {
    const r = await _req(pool, txn)
      .input('cs', sql.Int, cstatusId)
      .query(`
        SELECT c.claim_id, c.claim_date, c.proof_description,
               c.cstatus_id, ISNULL(cs.status_name, 'pending') AS status,
               c.review_date, c.rejection_reason,
               u.first_name + ' ' + u.last_name AS claimant_name,
               u.user_id AS claimant_id,
               ISNULL(fi.item_name, li.item_name) AS item_name,
               CASE
                 WHEN c.found_id IS NOT NULL THEN 'found'
                 WHEN c.lost_id IS NOT NULL THEN 'lost'
                 ELSE 'unknown'
               END AS item_type,
               ISNULL(c.found_id, c.lost_id) AS item_id,
               FORMAT(c.claim_date, 'yyyy-MM-dd HH:mm') AS date
        FROM Claims c
        INNER JOIN Users u ON u.user_id = c.claimant_user_id
        LEFT JOIN Claim_Statuses cs ON cs.cstatus_id = c.cstatus_id
        LEFT JOIN Found_Items fi ON fi.found_id = c.found_id
        LEFT JOIN Lost_Items li ON li.lost_id = c.lost_id
        WHERE c.cstatus_id = @cs
        ORDER BY c.claim_date DESC
      `);
    return r.recordset;
  }

  if (schema.hasClaimStatus) {
    const statusName = tab === 'approved' ? 'approved' : tab === 'rejected' ? 'rejected' : 'pending';
    const r = await _req(pool, txn)
      .input('st', sql.VarChar, statusName)
      .query(`
        SELECT c.claim_id, c.claim_date, c.proof_description,
               LOWER(ISNULL(c.claim_status, 'pending')) AS status,
               c.review_date, c.rejection_reason,
               u.first_name + ' ' + u.last_name AS claimant_name,
               u.user_id AS claimant_id,
               ISNULL(fi.item_name, li.item_name) AS item_name,
               CASE
                 WHEN c.found_id IS NOT NULL THEN 'found'
                 WHEN c.lost_id IS NOT NULL THEN 'lost'
                 ELSE 'unknown'
               END AS item_type,
               ISNULL(c.found_id, c.lost_id) AS item_id,
               FORMAT(c.claim_date, 'yyyy-MM-dd HH:mm') AS date
        FROM Claims c
        JOIN Users u ON u.user_id = c.claimant_user_id
        LEFT JOIN Found_Items fi ON fi.found_id = c.found_id
        LEFT JOIN Lost_Items li ON li.lost_id = c.lost_id
        WHERE LOWER(ISNULL(c.claim_status, 'pending')) = @st
        ORDER BY c.claim_date DESC
      `);
    return r.recordset;
  }

  throw new Error(
    'Claims table is not set up. Run findit-database/claims_schema_migration.sql'
  );
}

async function updateClaimStatus(pool, _sql, { claimId, action, rejectionReason, adminId }, txn) {
  const map = { approve: 2, reject: 3 };
  const cstatusId = map[action];
  const schema = await getClaimsSchema(pool);

  if (schema.hasCstatus) {
    await _req(pool, txn)
      .input('id',     sql.Int,      claimId)
      .input('cstatus', sql.Int,     cstatusId)
      .input('admin',  sql.Int,      adminId)
      .input('reason', sql.NVarChar, rejectionReason)
      .query(`UPDATE Claims SET cstatus_id = @cstatus, reviewed_by = @admin,
              review_date = GETDATE(),
              rejection_reason = CASE WHEN @cstatus = 3 THEN @reason ELSE rejection_reason END
              WHERE claim_id = @id`);
    return;
  }

  if (schema.hasClaimStatus) {
    const st = action === 'approve' ? 'approved' : 'rejected';
    await _req(pool, txn)
      .input('id',     sql.Int,      claimId)
      .input('st',     sql.VarChar,  st)
      .input('admin',  sql.Int,      adminId)
      .input('reason', sql.NVarChar, rejectionReason)
      .query(`UPDATE Claims SET claim_status = @st, reviewed_by = @admin,
              review_date = GETDATE(),
              rejection_reason = CASE WHEN @st = 'rejected' THEN @reason ELSE rejection_reason END
              WHERE claim_id = @id`);
    return;
  }

  throw new Error('Claims table is not set up.');
}

async function countPendingClaims(pool, txn) {
  const schema = await getClaimsSchema(pool);
  if (schema.hasCstatus) {
    const r = await _req(pool, txn).query(
      'SELECT COUNT(*) AS n FROM Claims WHERE cstatus_id = 1'
    );
    return r.recordset[0].n;
  }
  if (schema.hasClaimStatus) {
    const r = await _req(pool, txn).query(
      `SELECT COUNT(*) AS n FROM Claims WHERE LOWER(ISNULL(claim_status,'pending')) = 'pending'`
    );
    return r.recordset[0].n;
  }
  return 0;
}

module.exports = {
  resetClaimsSchemaCache,
  ensureClaimsSchema,
  hasPendingClaim,
  insertClaim,
  listClaims,
  updateClaimStatus,
  countPendingClaims,
};
