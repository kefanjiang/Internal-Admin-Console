const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const Database = require('better-sqlite3');
const { issueCertificate } = require('./certs');

const SORTS = {
  issue_date: 'c.local_issue_date',
  learner: 'c.learner_name COLLATE NOCASE',
  course: 'c.course_title COLLATE NOCASE',
  serial: 'c.serial',
  status: 'c.status',
};

class HttpError extends Error {
  constructor(status, error, message) { super(message || error); this.status = status; this.error = error; }
}

/** Build WHERE/ORDER BY for list + export from validated query params. */
function listQuery(tenantId, query) {
  const sort = query.sort ?? 'issue_date';
  const order = (query.order ?? 'desc').toLowerCase();
  if (!SORTS[sort]) throw new HttpError(400, 'invalid_sort', `sort must be one of ${Object.keys(SORTS).join(', ')}`);
  if (order !== 'asc' && order !== 'desc') throw new HttpError(400, 'invalid_order', 'order must be asc or desc');
  const params = [tenantId];
  let where = 'c.tenant_id = ?';
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    where += ` AND (c.learner_name LIKE ? ESCAPE '\\' OR c.serial LIKE ? ESCAPE '\\')`;
    params.push(like, like);
  }
  const dir = order.toUpperCase();
  return { where, params, orderBy: `${SORTS[sort]} ${dir}, c.id ASC` };
}

function toItem(r) {
  return {
    id: r.id, serial: r.serial, learnerName: r.learner_name, courseTitle: r.course_title,
    issueDate: r.local_issue_date, issuedAtLocal: r.local_issued_at, status: r.status,
  };
}

function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function createApp({ db, dbPath, staticDir }) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  const stmts = {
    actor: db.prepare(
      `SELECT a.id, a.email, t.id AS tenant_id, t.code, t.name, t.timezone
       FROM admins a JOIN tenants t ON t.id = a.tenant_id WHERE a.email = ?`),
    cert: db.prepare(`SELECT * FROM certificates WHERE id = ? AND tenant_id = ?`),
    course: db.prepare(`SELECT id, title FROM courses WHERE id = ? AND tenant_id = ?`),
    op: db.prepare(`SELECT * FROM bulk_operations WHERE tenant_id = ? AND idempotency_key = ?`),
  };

  app.get('/api/actors', (req, res) => {
    res.json(db.prepare(
      `SELECT a.email, t.name AS tenant, t.timezone FROM admins a JOIN tenants t ON t.id=a.tenant_id ORDER BY t.name`).all());
  });

  // Actor context: every other /api route is scoped to the actor's tenant.
  app.use('/api', (req, res, next) => {
    const email = req.get('X-Actor');
    const row = email && stmts.actor.get(email.trim().toLowerCase());
    if (!row) return res.status(401).json({ error: 'unauthorized', message: 'Unknown or missing X-Actor header' });
    req.actor = { id: row.id, email: row.email };
    req.tenant = { id: row.tenant_id, code: row.code, name: row.name, timezone: row.timezone };
    next();
  });

  app.get('/api/me', (req, res) => res.json({ email: req.actor.email, tenant: req.tenant }));

  app.get('/api/courses', (req, res) => {
    res.json(db.prepare(
      `SELECT c.id, c.title,
         (SELECT COUNT(*) FROM enrollments e WHERE e.course_id=c.id AND e.status='completed') AS completed,
         (SELECT COUNT(*) FROM enrollments e WHERE e.course_id=c.id AND e.status='incomplete') AS incomplete,
         (SELECT COUNT(*) FROM certificates x WHERE x.course_id=c.id AND x.status='valid') AS certified
       FROM courses c WHERE c.tenant_id = ? ORDER BY c.title`).all(req.tenant.id));
  });

  app.get('/api/certificates', (req, res) => {
    const { where, params, orderBy } = listQuery(req.tenant.id, req.query);
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    const pageSize = req.query.pageSize === undefined ? 20 : Number(req.query.pageSize);
    if (!Number.isInteger(page) || page < 1) throw new HttpError(400, 'invalid_page');
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new HttpError(400, 'invalid_page_size');
    const total = db.prepare(`SELECT COUNT(*) n FROM certificates c WHERE ${where}`).get(...params).n;
    const rows = db.prepare(`SELECT c.* FROM certificates c WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize);
    res.json({ items: rows.map(toItem), page, pageSize, total });
  });

  // Streamed CSV export on its own read-only connection (consistent snapshot, doesn't block the main connection).
  app.get('/api/certificates/export.csv', async (req, res, next) => {
    let ro;
    let iter;
    try {
      const { where, params, orderBy } = listQuery(req.tenant.id, req.query);
      ro = new Database(dbPath, { readonly: true });
      ro.pragma('busy_timeout = 10000');
      iter = ro.prepare(
        `SELECT c.learner_name, c.course_title, c.serial, c.local_issue_date FROM certificates c
         WHERE ${where} ORDER BY ${orderBy}`).raw().iterate(...params);
      let aborted = false;
      res.on('close', () => { aborted = true; });
      res.status(200);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="certificates-${req.tenant.code.toLowerCase()}.csv"`);
      res.write('learner_name,course_title,serial_number,issue_date\n');
      const BATCH = 2000;
      for (;;) {
        let chunk = '';
        let n = 0;
        let done = false;
        while (n < BATCH) {
          const r = iter.next();
          if (r.done) { done = true; break; }
          chunk += r.value.map(csvCell).join(',') + '\n';
          n++;
        }
        if (chunk && !res.write(chunk)) {
          await new Promise((resolve) => {
            const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
            res.on('drain', done); res.on('close', done);
          });
        }
        if (done || aborted) break;
        await new Promise((resolve) => setImmediate(resolve)); // let other requests run
      }
      res.end();
    } catch (err) {
      if (res.headersSent) res.destroy(err); else next(err);
    } finally {
      try { iter?.return(); } catch {}
      ro?.close();
    }
  });

  app.get('/api/certificates/:id', (req, res) => {
    const c = stmts.cert.get(Number(req.params.id), req.tenant.id);
    if (!c) throw new HttpError(404, 'not_found');
    res.json(certDetail(c, req.tenant));
  });

  function certDetail(c, tenant) {
    const audit = db.prepare(
      `SELECT e.id, e.action, e.created_at AS createdAt, a.email AS actor, e.operation_id AS operationId
       FROM audit_events e JOIN admins a ON a.id=e.actor_id WHERE e.certificate_id=? AND e.tenant_id=? ORDER BY e.id`
    ).all(c.id, tenant.id);
    return {
      ...toItem(c), issuedAt: c.issued_at, timezone: tenant.timezone, revokedAt: c.revoked_at, audit,
    };
  }

  app.post('/api/certificates/:id/revoke', (req, res) => {
    const id = Number(req.params.id);
    const result = db.transaction(() => {
      const c = stmts.cert.get(id, req.tenant.id);
      if (!c) throw new HttpError(404, 'not_found');
      const now = new Date().toISOString();
      const changed = db.prepare(
        `UPDATE certificates SET status='revoked', revoked_at=? WHERE id=? AND tenant_id=? AND status='valid'`
      ).run(now, id, req.tenant.id).changes;
      if (changed === 1) {
        db.prepare(`INSERT INTO audit_events (tenant_id, actor_id, action, certificate_id, created_at)
                    VALUES (?, ?, 'certificate.revoked', ?, ?)`).run(req.tenant.id, req.actor.id, id, now);
      }
      return { certificate: certDetail(stmts.cert.get(id, req.tenant.id), req.tenant), alreadyRevoked: changed === 0 };
    }).immediate();
    res.json(result);
  });

  app.post('/api/bulk-issue', (req, res) => {
    const key = req.get('Idempotency-Key');
    if (!key || key.length > 200) throw new HttpError(400, 'idempotency_key_required', 'Idempotency-Key header is required (1-200 chars)');
    const courseId = req.body?.courseId;
    if (!Number.isInteger(courseId)) throw new HttpError(400, 'invalid_body', 'courseId (integer) is required');
    const course = stmts.course.get(courseId, req.tenant.id);
    if (!course) throw new HttpError(404, 'not_found', 'Course not found');
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({ courseId })).digest('hex');

    const result = db.transaction(() => {
      const existing = stmts.op.get(req.tenant.id, key);
      if (existing) {
        if (existing.request_hash !== requestHash) {
          throw new HttpError(409, 'idempotency_key_reused', 'This Idempotency-Key was already used with a different request');
        }
        return { ...JSON.parse(existing.result_json), replayed: true };
      }
      const now = new Date().toISOString();
      const opId = db.prepare(
        `INSERT INTO bulk_operations (tenant_id, idempotency_key, request_hash, course_id, actor_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING id`).get(req.tenant.id, key, requestHash, course.id, req.actor.id, now).id;

      const enrollments = db.prepare(
        `SELECT e.status, l.id AS learner_id, l.name, l.active, x.status AS cert_status
         FROM enrollments e JOIN learners l ON l.id = e.learner_id
         LEFT JOIN certificates x ON x.course_id = e.course_id AND x.learner_id = e.learner_id AND x.tenant_id = e.tenant_id
         WHERE e.tenant_id = ? AND e.course_id = ? ORDER BY l.name, l.id`).all(req.tenant.id, course.id);

      const outcomes = [];
      for (const e of enrollments) {
        const base = { learnerId: e.learner_id, learnerName: e.name };
        if (!e.active) { outcomes.push({ ...base, outcome: 'failed', reason: 'learner_inactive' }); continue; }
        if (e.status !== 'completed') { outcomes.push({ ...base, outcome: 'skipped', reason: 'not_completed' }); continue; }
        if (e.cert_status === 'valid') { outcomes.push({ ...base, outcome: 'skipped', reason: 'already_certified' }); continue; }
        if (e.cert_status === 'revoked') { outcomes.push({ ...base, outcome: 'skipped', reason: 'previously_certified_revoked' }); continue; }
        try {
          // Nested transaction = SAVEPOINT: a failure rolls back only this learner.
          const cert = db.transaction(() => issueCertificate(db, {
            tenant: req.tenant, actorId: req.actor.id, course, learner: { id: e.learner_id, name: e.name }, operationId: opId,
          }))();
          outcomes.push({ ...base, outcome: 'issued', certificateId: cert.id, serial: cert.serial });
        } catch (err) {
          outcomes.push({ ...base, outcome: 'failed', reason: 'error', message: err.message });
        }
      }
      const summary = { issued: 0, skipped: 0, failed: 0 };
      for (const o of outcomes) summary[o.outcome]++;
      const body = { operationId: opId, courseId: course.id, courseTitle: course.title, createdAt: now, summary, outcomes };
      db.prepare('UPDATE bulk_operations SET result_json = ? WHERE id = ?').run(JSON.stringify(body), opId);
      return { ...body, replayed: false };
    }).immediate();
    res.json(result);
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(path.join(staticDir, 'index.html')) : next()));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.error, message: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    console.error(err);
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

module.exports = { createApp };
