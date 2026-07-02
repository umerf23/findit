/**
 * One-time fix: allow claims on a single lost OR found item (nullable FKs).
 * Run: node scripts/fix-claims-schema.js
 */
const { getPool } = require('../db');
const { resetClaimsSchemaCache } = require('../lib/claimsDb');

(async () => {
  const pool = await getPool();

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
    `UPDATE Claims SET cstatus_id = 1 WHERE cstatus_id IS NULL`,
    `ALTER TABLE Claims ALTER COLUMN lost_id INT NULL`,
    `ALTER TABLE Claims ALTER COLUMN found_id INT NULL`,
  ];

  for (const q of steps) {
    try {
      await pool.request().query(q);
      console.log('OK:', q.slice(0, 60).replace(/\s+/g, ' ') + '...');
    } catch (e) {
      console.log('Skip/fail:', e.message);
    }
  }

  resetClaimsSchemaCache();

  const cols = await pool.request().query(`
    SELECT COLUMN_NAME, IS_NULLABLE
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME = 'Claims' AND COLUMN_NAME IN ('lost_id', 'found_id', 'cstatus_id')
  `);
  console.log('\nClaims FK columns:', cols.recordset);

  const n = await pool.request().query('SELECT COUNT(*) AS n FROM Claims');
  console.log('Claims count:', n.recordset[0].n);
  console.log('\nDone. Restart backend and submit a claim from a product page.');
  process.exit(0);
})();
