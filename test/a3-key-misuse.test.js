const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, courseId, ALICE } = require('./helpers');

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

test('A3: reusing a key with a different payload returns 409 and changes nothing', async () => {
  const safety = courseId(t.db, 'EAST', 'Safety 101');
  const fire = courseId(t.db, 'EAST', 'Fire Warden');
  const headers = { 'Idempotency-Key': 'a3-key' };

  const first = await t.api(ALICE, 'POST', '/api/bulk-issue', { body: { courseId: safety }, headers });
  assert.equal(first.status, 200);

  const certs = t.count('SELECT COUNT(*) n FROM certificates');
  const audits = t.count('SELECT COUNT(*) n FROM audit_events');
  const storedBefore = t.db.prepare('SELECT * FROM bulk_operations WHERE idempotency_key=?').get('a3-key');

  const misuse = await t.api(ALICE, 'POST', '/api/bulk-issue', { body: { courseId: fire }, headers });
  assert.equal(misuse.status, 409);
  assert.equal(misuse.json.error, 'idempotency_key_reused');

  assert.equal(t.count('SELECT COUNT(*) n FROM certificates'), certs);
  assert.equal(t.count('SELECT COUNT(*) n FROM audit_events'), audits);
  assert.deepEqual(t.db.prepare('SELECT * FROM bulk_operations WHERE idempotency_key=?').get('a3-key'), storedBefore);
  assert.equal(t.count(`SELECT COUNT(*) n FROM certificates WHERE course_id=?`, fire),
    t.count(`SELECT COUNT(*) n FROM certificates WHERE course_id=? AND operation_id IS NULL`, fire));

  // Original request still replays the first result
  const replay = await t.api(ALICE, 'POST', '/api/bulk-issue', { body: { courseId: safety }, headers });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.operationId, first.json.operationId);
  assert.deepEqual(replay.json.outcomes, first.json.outcomes);
});
