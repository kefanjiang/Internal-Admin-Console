const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/app');
const { openDb, resetSchema } = require('../server/db');
const { seedDemo } = require('../server/seed');

const ALICE = 'alice@east.test';
const BOB = 'bob@west.test';

/** Start a fresh app on a temp DB seeded with the quick-start dataset. */
async function startTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certs-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDb(dbPath);
  resetSchema(db);
  seedDemo(db);
  const app = createApp({ db, dbPath });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function api(actor, method, url, { body, headers = {} } = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(actor ? { 'X-Actor': actor } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, json, text, headers: res.headers };
  }

  const count = (sql, ...args) => db.prepare(sql).get(...args).n;

  async function close() {
    await new Promise((r) => server.close(r));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { base, db, dbPath, api, count, close };
}

function courseId(db, tenantCode, title) {
  return db.prepare(
    `SELECT c.id FROM courses c JOIN tenants t ON t.id = c.tenant_id WHERE t.code = ? AND c.title = ?`
  ).get(tenantCode, title).id;
}

function certIdBySerialLearner(db, tenantCode, learnerName) {
  return db.prepare(
    `SELECT c.id FROM certificates c JOIN tenants t ON t.id = c.tenant_id
     WHERE t.code = ? AND c.learner_name = ? AND c.status = 'valid' ORDER BY c.id LIMIT 1`
  ).get(tenantCode, learnerName).id;
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

module.exports = { startTestServer, courseId, certIdBySerialLearner, parseCsv, ALICE, BOB };
