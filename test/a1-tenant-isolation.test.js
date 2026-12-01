const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, courseId, certIdBySerialLearner, parseCsv, ALICE, BOB } = require('./helpers');

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

test('A1: unknown or missing actor is rejected', async () => {
  assert.equal((await t.api(null, 'GET', '/api/certificates')).status, 401);
  assert.equal((await t.api('mallory@x.test', 'GET', '/api/certificates')).status, 401);
});

test('A1: Bob only sees West data in list', async () => {
  const r = await t.api(BOB, 'GET', '/api/certificates?pageSize=100');
  assert.equal(r.status, 200);
  assert.ok(r.json.items.length > 0);
  for (const it of r.json.items) assert.match(it.serial, /^WEST-/);
  const courses = await t.api(BOB, 'GET', '/api/courses');
  const westIds = t.db.prepare(`SELECT c.id FROM courses c JOIN tenants t ON t.id=c.tenant_id WHERE t.code='WEST'`).all().map((x) => x.id);
  for (const c of courses.json) assert.ok(westIds.includes(c.id));
});

test('A1: Bob cannot read or revoke an East certificate (404)', async () => {
  const eastCert = certIdBySerialLearner(t.db, 'EAST', 'Jordan Kim');
  const auditBefore = t.count('SELECT COUNT(*) n FROM audit_events');
  const detail = await t.api(BOB, 'GET', `/api/certificates/${eastCert}`);
  assert.equal(detail.status, 404);
  assert.doesNotMatch(detail.text, /EAST|Jordan/);
  const rev = await t.api(BOB, 'POST', `/api/certificates/${eastCert}/revoke`);
  assert.equal(rev.status, 404);
  assert.equal(t.db.prepare('SELECT status FROM certificates WHERE id=?').get(eastCert).status, 'valid');
  assert.equal(t.count('SELECT COUNT(*) n FROM audit_events'), auditBefore);
});

test('A1: Bob cross-tenant bulk issue is rejected and writes nothing', async () => {
  const eastCourse = courseId(t.db, 'EAST', 'Safety 101');
  const certs = t.count('SELECT COUNT(*) n FROM certificates');
  const audits = t.count('SELECT COUNT(*) n FROM audit_events');
  const ops = t.count('SELECT COUNT(*) n FROM bulk_operations');
  const r = await t.api(BOB, 'POST', '/api/bulk-issue', {
    body: { courseId: eastCourse }, headers: { 'Idempotency-Key': 'a1-cross' },
  });
  assert.equal(r.status, 404);
  assert.equal(t.count('SELECT COUNT(*) n FROM certificates'), certs);
  assert.equal(t.count('SELECT COUNT(*) n FROM audit_events'), audits);
  assert.equal(t.count('SELECT COUNT(*) n FROM bulk_operations'), ops);
});

test('A1: Bob export contains only West rows', async () => {
  const r = await t.api(BOB, 'GET', '/api/certificates/export.csv');
  assert.equal(r.status, 200);
  const rows = parseCsv(r.text);
  assert.deepEqual(rows[0], ['learner_name', 'course_title', 'serial_number', 'issue_date']);
  assert.ok(rows.length > 1);
  for (const row of rows.slice(1)) assert.match(row[2], /^WEST-/);
  // Alice's view is East only
  const a = parseCsv((await t.api(ALICE, 'GET', '/api/certificates/export.csv')).text);
  for (const row of a.slice(1)) assert.match(row[2], /^EAST-/);
});
