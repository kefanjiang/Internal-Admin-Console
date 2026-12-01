#!/usr/bin/env node
// Append N generated certificates to one tenant of an existing DB (does not touch the quick-start seed).
// Usage: npm run seed:bulk -- --tenant east --count 100000 [--db data/app.db]
const path = require('node:path');
const { toLocal } = require('../server/time');

const FIRST = ['Alex', 'Sam', 'Jordan', 'Riley', 'Taylor', 'Morgan', 'Casey', 'Jamie', 'Avery', 'Quinn',
  'Harper', 'Reese', 'Drew', 'Skyler', 'Rowan', 'Emerson', 'Parker', 'Hayden', 'Kai', 'Logan'];
const LAST = ['Lee', 'Park', 'Kim', 'Chen', 'Ng', 'Diaz', 'Wong', 'Smith', 'Nguyen', 'Brown'];

function generateBulk(db, tenantCode, count, { seed = 42 } = {}) {
  const tenant = db.prepare('SELECT * FROM tenants WHERE code = ?').get(tenantCode.toUpperCase());
  if (!tenant) throw new Error(`Unknown tenant ${tenantCode}`);
  const actor = db.prepare('SELECT id FROM admins WHERE tenant_id = ? ORDER BY id LIMIT 1').get(tenant.id);
  let s = seed;
  const rand = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const start = Date.parse('2025-01-01T00:00:00Z');
  const span = Date.parse('2026-11-30T00:00:00Z') - start;

  db.transaction(() => {
    const courseTitle = `Load Test ${new Date().toISOString().slice(0, 19)}`;
    const courseId = db.prepare('INSERT INTO courses (tenant_id, title) VALUES (?, ?) RETURNING id').get(tenant.id, courseTitle).id;
    const insLearner = db.prepare('INSERT INTO learners (tenant_id, name) VALUES (?, ?) RETURNING id');
    const insEnroll = db.prepare(`INSERT INTO enrollments (tenant_id, course_id, learner_id, status, completed_at) VALUES (?, ?, ?, 'completed', ?)`);
    const insCert = db.prepare(
      `INSERT INTO certificates (tenant_id, serial, course_id, learner_id, learner_name, course_title, issued_at,
         local_issue_date, local_issued_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`);
    const insAudit = db.prepare(`INSERT INTO audit_events (tenant_id, actor_id, action, certificate_id, created_at) VALUES (?, ?, ?, ?, ?)`);
    let seq = tenant.serial_seq;
    for (let i = 0; i < count; i++) {
      const name = `${FIRST[Math.floor(rand() * FIRST.length)]} ${LAST[Math.floor(rand() * LAST.length)]}`;
      // Times rounded to whole hours over ~23 months → many equal issue dates.
      const issuedAt = new Date(start + Math.floor(rand() * span / 3600000) * 3600000).toISOString();
      const local = toLocal(issuedAt, tenant.timezone);
      const learnerId = insLearner.get(tenant.id, name).id;
      insEnroll.run(tenant.id, courseId, learnerId, issuedAt);
      seq++;
      const status = rand() < 0.05 ? 'revoked' : 'valid';
      const certId = insCert.get(tenant.id, `${tenant.code}-${String(seq).padStart(6, '0')}`, courseId, learnerId,
        name, courseTitle, issuedAt, local.date, local.dateTime, status).id;
      insAudit.run(tenant.id, actor.id, 'certificate.issued', certId, issuedAt);
      if (status === 'revoked') insAudit.run(tenant.id, actor.id, 'certificate.revoked', certId, issuedAt);
    }
    db.prepare('UPDATE tenants SET serial_seq = ? WHERE id = ?').run(seq, tenant.id);
  })();
}

if (require.main === module) {
  const { openDb } = require('../server/db');
  const args = process.argv.slice(2);
  const arg = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
  const tenant = arg('tenant', 'east');
  const count = Number(arg('count', 100000));
  const dbPath = path.resolve(arg('db', process.env.DB_PATH || path.join(__dirname, '..', 'data', 'app.db')));
  const db = openDb(dbPath);
  const t0 = Date.now();
  generateBulk(db, tenant, count);
  console.log(`Inserted ${count} certificates for ${tenant.toUpperCase()} into ${dbPath} in ${Date.now() - t0}ms`);
  db.close();
}

module.exports = { generateBulk };
