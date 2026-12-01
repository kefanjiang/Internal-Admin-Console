const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, parseCsv, ALICE } = require('./helpers');
const { generateBulk } = require('../scripts/seed-bulk');

const COUNT = Number(process.env.A6_COUNT || 100000);
let t;
before(async () => {
  t = await startTestServer();
  generateBulk(t.db, 'EAST', COUNT);
});
after(async () => { await t.close(); });

test(`A6: ${COUNT} East certificates export with search + sort, stable and complete`, { timeout: 180000 }, async () => {
  assert.ok(t.count(`SELECT COUNT(*) n FROM certificates c JOIN tenants t ON t.id=c.tenant_id WHERE t.code='EAST'`) >= COUNT);

  // Search for a repeated name; sort by a field with many equal values.
  const qs = 'q=lee&sort=learner&order=asc';
  const expected = t.db.prepare(
    `SELECT c.learner_name, c.course_title, c.serial, c.local_issue_date FROM certificates c
     JOIN tenants t ON t.id=c.tenant_id
     WHERE t.code='EAST' AND (c.learner_name LIKE '%lee%' OR c.serial LIKE '%lee%')
     ORDER BY c.learner_name COLLATE NOCASE ASC, c.id ASC`).all()
    .map((r) => [r.learner_name, r.course_title, r.serial, r.local_issue_date]);
  assert.ok(expected.length > 1000, 'search should match many rows');
  const distinctNames = new Set(expected.map((r) => r[0]));
  assert.ok(distinctNames.size < expected.length, 'there must be equal sort keys');

  const t0 = Date.now();
  const exportPromise = t.api(ALICE, 'GET', `/api/certificates/export.csv?${qs}`);
  // While the first export is running, the list must still answer.
  const listStart = Date.now();
  const list = await t.api(ALICE, 'GET', `/api/certificates?${qs}&page=2`);
  const listMs = Date.now() - listStart;
  assert.equal(list.status, 200);
  assert.equal(list.json.total, expected.length);
  const first = await exportPromise;
  const firstMs = Date.now() - t0;
  assert.equal(first.status, 200);
  assert.ok(firstMs < 60000, `export took ${firstMs}ms`);

  const t1 = Date.now();
  const second = await t.api(ALICE, 'GET', `/api/certificates/export.csv?${qs}`);
  assert.ok(Date.now() - t1 < 60000);

  const rows1 = parseCsv(first.text);
  const rows2 = parseCsv(second.text);
  assert.deepEqual(rows1[0], ['learner_name', 'course_title', 'serial_number', 'issue_date']);
  assert.equal(rows1.length - 1, expected.length);
  assert.deepEqual(rows1.slice(1), expected);
  assert.deepEqual(rows2, rows1);
  console.log(`  export ${expected.length} rows in ${firstMs}ms; list during export ${listMs}ms`);
});

test('A6: list request succeeds while an export is mid-stream', { timeout: 180000 }, async () => {
  const res = await fetch(`${t.base}/api/certificates/export.csv?sort=learner`, { headers: { 'X-Actor': ALICE } });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const firstChunk = await reader.read(); // export has started streaming, body not yet consumed
  assert.equal(firstChunk.done, false);
  const list = await t.api(ALICE, 'GET', '/api/certificates?sort=learner&page=3');
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 20);
  let bytes = firstChunk.value.length, chunksAfterList = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; chunksAfterList++; }
  assert.ok(chunksAfterList > 0, 'export was still streaming when the list returned');
  console.log(`  list served mid-export; ${chunksAfterList} chunks (${bytes} bytes total) streamed afterwards`);
});

test('A6: full unfiltered export sorted by issue date', { timeout: 180000 }, async () => {
  const start = Date.now();
  const r = await t.api(ALICE, 'GET', '/api/certificates/export.csv?sort=issue_date&order=desc');
  const ms = Date.now() - start;
  assert.ok(ms < 60000);
  const rows = parseCsv(r.text);
  const total = t.count(`SELECT COUNT(*) n FROM certificates c JOIN tenants t ON t.id=c.tenant_id WHERE t.code='EAST'`);
  assert.equal(rows.length - 1, total);
  const dates = rows.slice(1).map((x) => x[3]);
  for (let i = 1; i < dates.length; i++) assert.ok(dates[i - 1] >= dates[i]);
  console.log(`  full export ${total} rows in ${ms}ms`);
});
