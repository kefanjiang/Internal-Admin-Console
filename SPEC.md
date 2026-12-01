# SPEC — Certificate Admin Console

Spec-first: this document is the contract. Tests in `test/` map 1:1 to the acceptance criteria (A1–A7) below.

## 1. Scope
Internal admin console for a multi-tenant training platform. Tenant admins review course completions,
bulk-issue certificates, view/revoke certificates, and export certificate data as CSV.

Out of scope: production auth/login UI, deployment, notifications, user management, course authoring.

## 2. Stack
- Backend: Node 22, Express 4, SQLite via `better-sqlite3` (WAL mode, file DB `data/app.db`).
- Frontend: React 18 + Vite, served by the Express app from `web/dist`.
- Tests: `node:test` against a real HTTP server on a temporary DB file.

## 3. Actor context
- Every `/api/*` request must carry `X-Actor: <admin email>`.
- Unknown / missing actor → `401`.
- The actor's tenant is the **only** tenant scope used by every query. Request input never selects a tenant.
- Resources from another tenant are indistinguishable from non-existent ones (`404 {"error":"not_found"}`).

## 4. Data model
| Table | Key columns |
|---|---|
| tenants | id, code (`EAST`), name, timezone (IANA), serial_seq |
| admins | id, tenant_id, email (unique) |
| courses | id, tenant_id, title |
| learners | id, tenant_id, name, active |
| enrollments | id, tenant_id, course_id, learner_id, status `completed`/`incomplete`, completed_at; unique(course_id, learner_id) |
| certificates | id, tenant_id, serial, course_id, learner_id, learner_name, course_title, issued_at (UTC ISO), local_issue_date (`YYYY-MM-DD`, tenant tz), local_issued_at (`YYYY-MM-DD HH:mm`), status `valid`/`revoked`, revoked_at, operation_id |
| bulk_operations | id, tenant_id, idempotency_key, request_hash, course_id, actor_id, result_json, created_at; unique(tenant_id, idempotency_key) |
| audit_events | id, tenant_id, actor_id, action `certificate.issued`/`certificate.revoked`, certificate_id, operation_id, created_at; unique(certificate_id, action) |

Invariants enforced by the DB:
- `unique(tenant_id, course_id, learner_id)` on certificates → a learner has at most one certificate per course, ever
  (a revoked certificate is **not** re-issued — product decision).
- `unique(tenant_id, serial)`.
- `unique(certificate_id, action)` on audit_events → never two issue or two revoke events for a certificate.

`learner_name`/`course_title` are snapshotted onto the certificate at issuance (what was printed on it), which
also lets search/sort/export run on indexed columns of a single table.

Serial format: `<TENANT_CODE>-<6-digit per-tenant sequence>`, e.g. `EAST-000001`.

Local dates are computed with the tenant's IANA timezone (`Intl.DateTimeFormat`), so DST is handled by the tz database.

## 5. API
All responses JSON unless noted. Errors: `{ "error": code, "message"?: string }`.

### GET /api/actors
Lists demo actors (email + tenant name) for the actor picker. No header required (demo convenience only).

### GET /api/me
`{ email, tenant: { id, code, name, timezone } }`

### GET /api/courses
Courses of the actor's tenant with enrollment counts: `[{ id, title, completed, incomplete, certified }]`.

### GET /api/certificates
Query: `q` (case-insensitive substring of learner name **or** serial), `sort` ∈ `issue_date|learner|course|serial|status`
(default `issue_date`), `order` ∈ `asc|desc` (default `desc`), `page` (≥1, default 1), `pageSize` (1–100, default 20).
- `issue_date` sorts by **tenant-local calendar date** (`local_issue_date`).
- Every sort has a final tie-breaker `id ASC` → deterministic order for equal keys.
- Response: `{ items: [{ id, serial, learnerName, courseTitle, issueDate, issuedAtLocal, status }], page, pageSize, total }`.
- Invalid sort/order/page → `400`.

### GET /api/certificates/:id
`{ id, serial, learnerName, courseTitle, issuedAt (UTC), issuedAtLocal, issueDate, timezone, status, revokedAt, audit: [...] }`.
Other tenant / missing → `404`.

### POST /api/certificates/:id/revoke
- `valid` → set `revoked`, write exactly one `certificate.revoked` audit event, `200 { certificate, alreadyRevoked: false }`.
- already `revoked` → no change, no audit event, `200 { certificate, alreadyRevoked: true }`.
- Implemented as atomic `UPDATE … WHERE status='valid'`; audit row only when `changes === 1`.
- Other tenant / missing → `404`, no audit event.

### POST /api/bulk-issue
Headers: `Idempotency-Key` (required, 1–200 chars). Body: `{ "courseId": number }`.
1. Missing key → `400`. Invalid body → `400`.
2. Course not in actor's tenant → `404`; nothing written (no operation, certificate or audit row).
3. In one `BEGIN IMMEDIATE` transaction:
   - Look up `(tenant, key)`. If found and `request_hash` differs → `409 idempotency_key_reused`, nothing changes.
     If found and hash matches → return the stored result with `replayed: true` (no writes).
   - Otherwise insert the operation, then evaluate every enrollment of the course:
     - learner inactive → `failed` (reason `learner_inactive`)
     - enrollment incomplete → `skipped` (`not_completed`)
     - certificate exists & valid → `skipped` (`already_certified`)
     - certificate exists & revoked → `skipped` (`previously_certified_revoked`)
     - else issue certificate + one `certificate.issued` audit event → `issued`.
       Each learner runs in a savepoint; an unexpected error rolls back only that learner → `failed` (`error`).
   - Store result JSON on the operation.
4. Response `200 { operationId, courseId, replayed, summary: {issued, skipped, failed}, outcomes: [{ learnerId, learnerName, outcome, reason?, certificateId?, serial? }] }`.

Concurrency: SQLite serializes writers, and the operation row is claimed inside the same write transaction that does
the work, so concurrent requests with one key observe either nothing (and wait for the lock) or the completed operation.
Request hash = sha256 of canonical `{courseId}`; idempotency keys are scoped per tenant.

### GET /api/certificates/export.csv
Same `q`, `sort`, `order` as the list (no paging). `text/csv` attachment, header row
`learner_name,course_title,serial_number,issue_date` where `issue_date` is the tenant-local `YYYY-MM-DD`.
- Streamed from a dedicated read-only connection (consistent WAL snapshot), in batches, yielding to the event loop
  and honoring socket back-pressure, so other requests are served during the export.
- RFC 4180 quoting; cells starting with `= + - @` are prefixed with `'` (CSV injection guard).

## 6. UI
- Actor picker (sets `X-Actor` for all calls; persisted in localStorage).
- Certificates list: search box (debounced), sortable column headers, pagination, loading / empty / error states.
- Bulk issue panel: course select (with completion counts), "Issue" button disabled while in flight;
  one idempotency key per user submission (reused on retry); shows status + per-learner outcome table.
- Detail page: serial, course, learner, tenant-local issue date, status, audit trail; revoke with confirm dialog.
- Export CSV button using current search + sort.

## 7. Demo data (quick start)
- Tenant **East** (`Australia/Sydney`), admin `alice@east.test`; tenant **West** (`Australia/Perth`), admin `bob@west.test`.
- Each tenant: courses `Safety 101`, `Fire Warden`; learners incl. `Alex Lee`.
- Safety 101 enrollments per tenant:
  - Alex Lee — completed, not certified (eligible)
  - Morgan Diaz — completed, not certified (eligible)
  - Sam Park — incomplete
  - Jordan Kim — completed, already certified, issued `2026-01-10T13:30:00Z` (A5)
  - Riley Chen — completed, certificate revoked
  - Taylor Ng — completed, learner inactive (→ `failed`)
- `npm run seed:bulk -- --tenant east --count 100000` appends generated rows (new learners/enrollments/certificates/audit
  events in a `Load Test` course, with heavily repeated names and dates) to the running DB. The quick-start seed is unchanged.

## 8. Acceptance criteria → tests
| ID | Test file | Assertions |
|---|---|---|
| A1 | `test/a1-tenant-isolation.test.js` | Bob's list/export contain only West rows; Bob GET/revoke East cert → 404; Bob bulk-issue East course → 404 and certificate + audit counts unchanged |
| A2 | `test/a2-retry-safety.test.js` | Same key sequential ×2 + concurrent ×5 → identical operationId/outcomes; each eligible learner has 1 cert; audit issued events == certs issued |
| A3 | `test/a3-key-misuse.test.js` | Same key, different course → 409; no new operation/certs/audit; original replay still returns first result |
| A4 | `test/a4-learner-outcomes.test.js` | issued: Alex Lee, Morgan Diaz; skipped with reasons: Sam Park, Jordan Kim, Riley Chen; failed: Taylor Ng |
| A5 | `test/a5-local-date.test.js` | East shows `2026-01-11 00:30`, West `2026-01-10 21:30`; CSV dates `2026-01-11` / `2026-01-10`; sort by local date |
| A6 | `test/a6-export-growth.test.js` | 100k East rows; search+sort export ×2 < 60s each, exact matching row set & order, identical across runs; list request during export succeeds |
| A7 | `test/a7-revocation-audit.test.js` | revoke → status revoked + 1 revoke event; repeat → 200 alreadyRevoked, still 1 event |
