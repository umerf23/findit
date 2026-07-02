const { getPool, sql } = require('../db');
const { insertClaim, listClaims, resetClaimsSchemaCache } = require('../lib/claimsDb');

(async () => {
  resetClaimsSchemaCache();
  const pool = await getPool();

  const found = await pool.request().query('SELECT TOP 1 found_id, user_id FROM Found_Items');
  const users = await pool.request().query('SELECT TOP 2 user_id FROM Users');
  if (!found.recordset.length) {
    console.log('No found items in DB');
    process.exit(1);
  }
  const foundId = found.recordset[0].found_id;
  const ownerId = found.recordset[0].user_id;
  const claimantId = users.recordset.find((u) => u.user_id !== ownerId)?.user_id
    || users.recordset[0]?.user_id;
  if (!claimantId) {
    console.log('Need at least one user');
    process.exit(1);
  }

  console.log('Test insert: found_id', foundId, 'claimant', claimantId);
  const { claim_id } = await insertClaim(pool, sql, {
    type: 'found',
    itemId: foundId,
    userId: claimantId,
    proof: 'Test claim from diagnose script',
  });
  console.log('Inserted claim_id:', claim_id);

  const pending = await listClaims(pool, sql, 'pending');
  console.log('Admin listClaims pending:', pending.length, pending[0] || '');

  process.exit(0);
})().catch((e) => {
  console.error('FAIL:', e.message);
  process.exit(1);
});
