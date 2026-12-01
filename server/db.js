const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function openDb(dbPath, opts = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, opts);
  if (!opts.readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  db.pragma('busy_timeout = 10000');
  db.pragma('foreign_keys = ON');
  return db;
}

const SCHEMA = `
CREATE TABLE tenants (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  timezone TEXT NOT NULL, serial_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE admins (
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id), email TEXT NOT NULL UNIQUE
);
CREATE TABLE courses (
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id), title TEXT NOT NULL
);
CREATE TABLE learners (
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id), name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE enrollments (
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  course_id INTEGER NOT NULL REFERENCES courses(id), learner_id INTEGER NOT NULL REFERENCES learners(id),
  status TEXT NOT NULL CHECK (status IN ('completed','incomplete')), completed_at TEXT,
  UNIQUE (course_id, learner_id)
);
CREATE INDEX enrollments_course ON enrollments(tenant_id, course_id);
CREATE TABLE bulk_operations (
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL, course_id INTEGER NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES admins(id), result_json TEXT, created_at TEXT NOT NULL,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE TABLE certificates (
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id), serial TEXT NOT NULL,
  course_id INTEGER NOT NULL REFERENCES courses(id), learner_id INTEGER NOT NULL REFERENCES learners(id),
  learner_name TEXT NOT NULL, course_title TEXT NOT NULL,
  issued_at TEXT NOT NULL, local_issue_date TEXT NOT NULL, local_issued_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('valid','revoked')), revoked_at TEXT,
  operation_id INTEGER REFERENCES bulk_operations(id),
  UNIQUE (tenant_id, serial),
  UNIQUE (tenant_id, course_id, learner_id)
);
CREATE INDEX certs_date ON certificates(tenant_id, local_issue_date, id);
CREATE INDEX certs_learner ON certificates(tenant_id, learner_name COLLATE NOCASE, id);
CREATE INDEX certs_course ON certificates(tenant_id, course_title COLLATE NOCASE, id);
CREATE INDEX certs_status ON certificates(tenant_id, status, id);
CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  actor_id INTEGER NOT NULL REFERENCES admins(id),
  action TEXT NOT NULL CHECK (action IN ('certificate.issued','certificate.revoked')),
  certificate_id INTEGER NOT NULL REFERENCES certificates(id), operation_id INTEGER REFERENCES bulk_operations(id),
  created_at TEXT NOT NULL,
  UNIQUE (certificate_id, action)
);
`;

function resetSchema(db) {
  db.pragma('foreign_keys = OFF');
  const tables = ['audit_events', 'certificates', 'bulk_operations', 'enrollments', 'learners', 'courses', 'admins', 'tenants'];
  db.transaction(() => {
    for (const t of tables) db.exec(`DROP TABLE IF EXISTS ${t}`);
    db.exec(SCHEMA);
  })();
  db.pragma('foreign_keys = ON');
}

module.exports = { openDb, resetSchema };
