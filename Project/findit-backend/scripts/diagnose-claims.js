const { getPool } = require('../db');
const { listClaims, insertClaim, getClaimsSchema } = require('../lib/claimsDb');

(async () => {
  try {
    const pool = await getPool();
    const sql = require('mssql');

    const tables = await pool.request().query(`
      SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_NAME IN ('Claims','Claim_Statuses')
    `);
    console.log('Tables:', tables.recordset.map((r) => r.TABLE_NAME).join(', ') || 'NONE');

    const cols = await pool.request().query(`
      SELECT COLUMN_NAME, IS_NULLABLE
      FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'Claims'
    `);
    console.log('Claims columns:', cols.recordset);

    const count = await pool.request().query('SELECT COUNT(*) AS n FROM Claims');
    console.log('Total claims:', count.recordset[0].n);

    const schema = await require('../lib/claimsDb');
    // listClaims test
    try {
      const claims = await listClaims(pool, sql, 'pending');
      console.log('listClaims(pending) returned:', claims.length, 'rows');
      if (claims[0]) console.log('First:', claims[0]);
    } catch (e) {
      console.error('listClaims ERROR:', e.message);
    }
  } catch (e) {
    console.error('Fatal:', e.message);
  }
  process.exit(0);
})();
