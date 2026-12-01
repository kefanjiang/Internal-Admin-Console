const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, courseId, ALICE } = require('./helpers');

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

test('A4: only eligible learners get certificates; others skipped/failed with reasons', async () => {
  const course = courseId(t.db, 'EAST', 'Safety 101');
  const r = await t.api(ALICE, 'POST', '/api/bulk-issue', {
    body: { courseId: course }, headers: { 'Idempotency-Key': 'a4' },
  });
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.json.outcomes.map((o) => [o.learnerName, o]));

  assert.equal(by['Alex Lee'].outcome, 'issued');
  assert.match(by['Alex Lee'].serial, /^EAST-\d{6}$/);
  assert.equal(by['Morgan Diaz'].outcome, 'issued');
  assert.deepEqual([by['Sam Park'].outcome, by['Sam Park'].reason], ['skipped', 'not_completed']);
  assert.deepEqual([by['Jordan Kim'].outcome, by['Jordan Kim'].reason], ['skipped', 'already_certified']);
  assert.deepEqual([by['Riley Chen'].outcome, by['Riley Chen'].reason], ['skipped', 'previously_certified_revoked']);
  assert.deepEqual([by['Taylor Ng'].outcome, by['Taylor Ng'].reason], ['failed', 'learner_inactive']);
  assert.deepEqual(r.json.summary, { issued: 2, skipped: 3, failed: 1 });

  // No certificate for incomplete / inactive learners; still exactly one for Jordan
  const n = (name) => t.count(`SELECT COUNT(*) n FROM certificates WHERE course_id=? AND learner_name=?`, course, name);
  assert.equal(n('Sam Park'), 0);
  assert.equal(n('Taylor Ng'), 0);
  assert.equal(n('Jordan Kim'), 1);
  assert.equal(n('Alex Lee'), 1);

  // A second operation (new key) issues nothing new: everyone is now certified or ineligible
  const again = await t.api(ALICE, 'POST', '/api/bulk-issue', {
    body: { courseId: course }, headers: { 'Idempotency-Key': 'a4-second' },
  });
  assert.equal(again.json.summary.issued, 0);
  assert.equal(again.json.outcomes.find((o) => o.learnerName === 'Alex Lee').reason, 'already_certified');
});
