const { toLocal } = require('./time');

/** Allocate the next per-tenant serial. Must be called inside a write transaction. */
function nextSerial(db, tenant) {
  const { serial_seq: seq } = db
    .prepare('UPDATE tenants SET serial_seq = serial_seq + 1 WHERE id = ? RETURNING serial_seq')
    .get(tenant.id);
  return `${tenant.code}-${String(seq).padStart(6, '0')}`;
}

/** Insert a certificate and its single issuance audit event. Must run inside a transaction. */
function issueCertificate(db, { tenant, actorId, course, learner, operationId = null, issuedAt = new Date().toISOString() }) {
  const local = toLocal(issuedAt, tenant.timezone);
  const serial = nextSerial(db, tenant);
  const { id } = db.prepare(
    `INSERT INTO certificates (tenant_id, serial, course_id, learner_id, learner_name, course_title,
       issued_at, local_issue_date, local_issued_at, status, operation_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'valid', ?) RETURNING id`
  ).get(tenant.id, serial, course.id, learner.id, learner.name, course.title, issuedAt, local.date, local.dateTime, operationId);
  db.prepare(
    `INSERT INTO audit_events (tenant_id, actor_id, action, certificate_id, operation_id, created_at)
     VALUES (?, ?, 'certificate.issued', ?, ?, ?)`
  ).run(tenant.id, actorId, id, operationId, new Date().toISOString());
  return { id, serial };
}

module.exports = { issueCertificate, nextSerial };
