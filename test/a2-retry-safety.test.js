const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, courseId, ALICE } = require('./helpers');

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

const strip = (j) => ({ operationId: j.operationId, summary: j.summary, outcomes: j.outcomes });

test('A2: same key sequentially and concurrently is one logical operation', async () => {
  const course = courseId(t.db, 'EAST', 'Safety 101');
  const certsBefore = t.count('SELECT COUNT(*) n FROM certificates');
  const auditBefore = t.count(`SELECT COUNT(*) n FROM audit_events WHERE action='certificate.issued'`);
  const send = () => t.api(ALICE, 'POST', '/api/bulk-issue', {
    body: { courseId: course }, headers: { 'Idempotency-Key': 'a2-key' },
  });

  const first = await send();
  const second = await send();
  const concurrent = await Promise.all(Array.from({ length: 5 }, send));
  const all = [first, second, ...concurrent];

  for (const r of all) assert.equal(r.status, 200, r.text);
  assert.equal(first.json.replayed, false);
  for (const r of all.slice(1)) assert.equal(r.json.replayed, true);
  for (const r of all) assert.deepEqual(strip(r.json), strip(first.json));

  const issued = first.json.summary.issued;
  assert.ok(issued >= 1);
  assert.equal(t.count('SELECT COUNT(*) n FROM bulk_operations WHERE idempotency_key=?', 'a2-key'), 1);
  assert.equal(t.count('SELECT COUNT(*) n FROM certificates') - certsBefore, issued);
  assert.equal(
    t.count(`SELECT COUNT(*) n FROM audit_events WHERE action='certificate.issued'`) - auditBefore, issued);
  // Every learner has at most one certificate for the course
  const dupes = t.db.prepare(
    `SELECT learner_id, COUNT(*) c FROM certificates WHERE course_id=? GROUP BY learner_id HAVING c > 1`).all(course);
  assert.deepEqual(dupes, []);
  // Each issued certificate has exactly one issue audit event
  const bad = t.db.prepare(
    `SELECT c.id FROM certificates c LEFT JOIN audit_events a ON a.certificate_id=c.id AND a.action='certificate.issued'
     WHERE c.operation_id=? GROUP BY c.id HAVING COUNT(a.id) <> 1`).all(first.json.operationId);
  assert.deepEqual(bad, []);
});

test('A2: concurrent-first burst with a fresh key also yields one operation', async () => {
  const course = courseId(t.db, 'EAST', 'Fire Warden');
  const certsBefore = t.count('SELECT COUNT(*) n FROM certificates');
  const rs = await Promise.all(Array.from({ length: 8 }, () => t.api(ALICE, 'POST', '/api/bulk-issue', {
    body: { courseId: course }, headers: { 'Idempotency-Key': 'a2-burst' },
  })));
  for (const r of rs) assert.equal(r.status, 200);
  const ids = new Set(rs.map((r) => r.json.operationId));
  assert.equal(ids.size, 1);
  assert.equal(rs.filter((r) => r.json.replayed === false).length, 1);
  assert.equal(t.count('SELECT COUNT(*) n FROM certificates') - certsBefore, rs[0].json.summary.issued);
});

test('A2: missing idempotency key is rejected', async () => {
  const course = courseId(t.db, 'EAST', 'Safety 101');
  const r = await t.api(ALICE, 'POST', '/api/bulk-issue', { body: { courseId: course } });
  assert.equal(r.status, 400);
});
