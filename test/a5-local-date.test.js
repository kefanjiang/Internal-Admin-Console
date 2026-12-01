const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, parseCsv, ALICE, BOB } = require('./helpers');
const { toLocal } = require('../server/time');

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

test('A5: toLocal handles Sydney DST and Perth (no DST)', () => {
  assert.deepEqual(toLocal('2026-01-10T13:30:00Z', 'Australia/Sydney'), { date: '2026-01-11', dateTime: '2026-01-11 00:30' });
  assert.deepEqual(toLocal('2026-01-10T13:30:00Z', 'Australia/Perth'), { date: '2026-01-10', dateTime: '2026-01-10 21:30' });
  // Sydney winter (AEST, +10)
  assert.equal(toLocal('2026-07-10T13:30:00Z', 'Australia/Sydney').dateTime, '2026-07-10 23:30');
});

async function jordan(actor) {
  const list = await t.api(actor, 'GET', '/api/certificates?q=Jordan');
  assert.equal(list.json.items.length, 1);
  const detail = await t.api(actor, 'GET', `/api/certificates/${list.json.items[0].id}`);
  return { item: list.json.items[0], detail: detail.json };
}

test('A5: East displays 2026-01-11 00:30, West 2026-01-10 21:30 for the same UTC instant', async () => {
  const east = await jordan(ALICE);
  const west = await jordan(BOB);
  assert.equal(east.detail.issuedAt, '2026-01-10T13:30:00.000Z');
  assert.equal(west.detail.issuedAt, '2026-01-10T13:30:00.000Z');
  assert.equal(east.detail.issuedAtLocal, '2026-01-11 00:30');
  assert.equal(west.detail.issuedAtLocal, '2026-01-10 21:30');
  assert.equal(east.item.issueDate, '2026-01-11');
  assert.equal(west.item.issueDate, '2026-01-10');
});

test('A5: CSV and list sorting use the tenant-local calendar date', async () => {
  const csvE = parseCsv((await t.api(ALICE, 'GET', '/api/certificates/export.csv?q=Jordan')).text);
  const csvW = parseCsv((await t.api(BOB, 'GET', '/api/certificates/export.csv?q=Jordan')).text);
  assert.equal(csvE[1][3], '2026-01-11');
  assert.equal(csvW[1][3], '2026-01-10');

  // Sorting: list order by issue_date equals order by local date then id
  for (const actor of [ALICE, BOB]) {
    const r = await t.api(actor, 'GET', '/api/certificates?sort=issue_date&order=asc&pageSize=100');
    const dates = r.json.items.map((i) => i.issueDate);
    assert.deepEqual(dates, [...dates].sort());
  }
});
