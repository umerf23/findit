const sql = require('mssql');
require('dotenv').config();

const config = {
  server:   process.env.DB_SERVER,
  port:     parseInt(process.env.DB_PORT, 10) || 1433,
  database: process.env.DB_NAME,
  user:     process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  options: {
    trustServerCertificate: true,
    enableArithAbort: true,
  },
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000,
  },
};

// ── Singleton pool (promise-based lock prevents startup race) ────────
let poolPromise = null;

const getPool = async () => {
  if (!poolPromise) {
    poolPromise = sql.connect(config).then((p) => {
      console.log('Connected to SQL Server');
      return p;
    });
  }
  return poolPromise;
};

// ── Transaction helper with deadlock retry ───────────────────────────
/**
 * Execute `fn` inside a SQL Server transaction.
 *
 * - Commits on success, rolls back on any error.
 * - Automatically retries on deadlock (SQL error 1205) up to `maxRetries`.
 *
 * @param {number}   isolationLevel  sql.ISOLATION_LEVEL.* constant
 * @param {function} fn              async (txn) => result
 * @param {number}   [maxRetries=3]  max deadlock retry attempts
 * @returns {Promise<*>}             whatever fn returns
 */
const withTransaction = async (isolationLevel, fn, maxRetries = 3) => {
  const pool = await getPool();
  let attempt = 0;

  while (true) {
    const txn = new sql.Transaction(pool);
    try {
      await txn.begin(isolationLevel);
      const result = await fn(txn);
      await txn.commit();
      return result;
    } catch (err) {
      try { await txn.rollback(); } catch (_) { /* already rolled back */ }

      // SQL Server deadlock error code
      if (err.number === 1205 && attempt < maxRetries - 1) {
        attempt++;
        const delay = Math.pow(2, attempt) * 100 + Math.random() * 100;
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue; // retry
      }
      throw err; // non-deadlock error or retries exhausted
    }
  }
};

module.exports = { getPool, sql, withTransaction };