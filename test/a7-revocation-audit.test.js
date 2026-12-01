const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, certIdBySerialLearner, ALICE } = require('./helpers');

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

test('A7: revoke once writes one audit event; repeats are no-ops', async () => {
  const id = certIdBySerialLearner(t.db, 'EAST', 'Jordan Kim');
  const revokes = () => t.count(`SELECT COUNT(*) n FROM audit_events WHERE certificate_id=? AND action='certificate.revoked'`, id);
  assert.equal(revokes(), 0);

  const r1 = await t.api(ALICE, 'POST', `/api/certificates/${id}/revoke`);
  assert.equal(r1.status, 200);
  assert.equal(r1.json.alreadyRevoked, false);
  assert.equal(r1.json.certificate.status, 'revoked');
  assert.equal(revokes(), 1);

  const r2 = await t.api(ALICE, 'POST', `/api/certificates/${id}/revoke`);
  assert.equal(r2.status, 200);
  assert.equal(r2.json.alreadyRevoked, true);
  assert.equal(r2.json.certificate.status, 'revoked');
  assert.equal(revokes(), 1);

  // Concurrent repeats also don't duplicate
  await Promise.all(Array.from({ length: 5 }, () => t.api(ALICE, 'POST', `/api/certificates/${id}/revoke`)));
  assert.equal(revokes(), 1);

  const detail = await t.api(ALICE, 'GET', `/api/certificates/${id}`);
  assert.equal(detail.json.status, 'revoked');
  assert.equal(detail.json.audit.filter((a) => a.action === 'certificate.revoked').length, 1);
  assert.ok(detail.json.audit[0].actor === ALICE || detail.json.audit.some((a) => a.actor === ALICE));
});

test('A7: revoking a missing certificate is 404', async () => {
  const r = await t.api(ALICE, 'POST', '/api/certificates/999999/revoke');
  assert.equal(r.status, 404);
});
