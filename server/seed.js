const { issueCertificate } = require('./certs');

const TENANTS = [
  { code: 'EAST', name: 'East', timezone: 'Australia/Sydney', admin: 'alice@east.test' },
  { code: 'WEST', name: 'West', timezone: 'Australia/Perth', admin: 'bob@west.test' },
];

/** Quick-start demo dataset (identical shape for both tenants). */
function seedDemo(db) {
  db.transaction(() => {
    for (const t of TENANTS) {
      const tenantId = db.prepare('INSERT INTO tenants (code, name, timezone) VALUES (?, ?, ?) RETURNING id')
        .get(t.code, t.name, t.timezone).id;
      const tenant = { id: tenantId, code: t.code, timezone: t.timezone };
      const actorId = db.prepare('INSERT INTO admins (tenant_id, email) VALUES (?, ?) RETURNING id').get(tenantId, t.admin).id;
      const course = (title) => ({ id: db.prepare('INSERT INTO courses (tenant_id, title) VALUES (?, ?) RETURNING id').get(tenantId, title).id, title });
      const learner = (name, active = 1) => ({ id: db.prepare('INSERT INTO learners (tenant_id, name, active) VALUES (?, ?, ?) RETURNING id').get(tenantId, name, active).id, name });
      const enroll = (c, l, status) => db.prepare(
        'INSERT INTO enrollments (tenant_id, course_id, learner_id, status, completed_at) VALUES (?, ?, ?, ?, ?)'
      ).run(tenantId, c.id, l.id, status, status === 'completed' ? '2026-01-05T00:00:00.000Z' : null);

      const safety = course('Safety 101');
      const fire = course('Fire Warden');
      const alex = learner('Alex Lee');
      const morgan = learner('Morgan Diaz');
      const sam = learner('Sam Park');
      const jordan = learner('Jordan Kim');
      const riley = learner('Riley Chen');
      const taylor = learner('Taylor Ng', 0);
      const casey = learner('Casey Wong');

      // Safety 101: eligible, eligible, incomplete, certified (A5 timestamp), revoked, inactive
      enroll(safety, alex, 'completed');
      enroll(safety, morgan, 'completed');
      enroll(safety, sam, 'incomplete');
      enroll(safety, jordan, 'completed');
      enroll(safety, riley, 'completed');
      enroll(safety, taylor, 'completed');
      issueCertificate(db, { tenant, actorId, course: safety, learner: jordan, issuedAt: '2026-01-10T13:30:00.000Z' });
      const rileyCert = issueCertificate(db, { tenant, actorId, course: safety, learner: riley, issuedAt: '2025-12-01T02:00:00.000Z' });
      db.prepare(`UPDATE certificates SET status='revoked', revoked_at=? WHERE id=?`).run('2025-12-15T03:00:00.000Z', rileyCert.id);
      db.prepare(`INSERT INTO audit_events (tenant_id, actor_id, action, certificate_id, created_at) VALUES (?, ?, 'certificate.revoked', ?, ?)`)
        .run(tenantId, actorId, rileyCert.id, '2025-12-15T03:00:00.000Z');

      // Fire Warden: one certified, one eligible, one incomplete
      enroll(fire, casey, 'completed');
      enroll(fire, alex, 'completed');
      enroll(fire, sam, 'incomplete');
      issueCertificate(db, { tenant, actorId, course: fire, learner: casey, issuedAt: '2025-11-20T23:15:00.000Z' });
    }
  })();
}

module.exports = { seedDemo, TENANTS };
