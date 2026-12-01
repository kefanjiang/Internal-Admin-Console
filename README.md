# Certificate Admin Console

Internal admin console for a multi-tenant training platform. Tenant admins review course completions,
bulk-issue certificates, view and revoke them (with audit), and export certificate data to CSV.

Built spec-first: [`SPEC.md`](SPEC.md) is the contract, `test/` holds one test file per acceptance criterion (A1–A7),
and the git history shows spec → tests → implementation.

**Stack:** Node 20+ · Express 5 · SQLite (`better-sqlite3`, WAL, file `data/app.db`) · React 18 + Vite.

## Quick start (one command)

```bash
npm start
```

Installs declared dependencies, builds the UI, **resets the DB to the demo dataset**, and serves the whole app at
<http://localhost:3000>. (`PORT=4000 npm start` to change port; `npm run serve -- --keep-data` restarts without reseeding.)

Verification (second command):

```bash
npm test
```

Runs the A1–A7 acceptance tests on isolated temp databases (A6 generates 100,000 rows; whole suite ≈ 10 s).

## Actor context (no login)

Every API call identifies the admin with a header. The UI has an "Acting as" picker that sets it.

| Actor | Header | Tenant | Timezone |
|---|---|---|---|
| Alice | `X-Actor: alice@east.test` | East | `Australia/Sydney` |
| Bob | `X-Actor: bob@west.test` | West | `Australia/Perth` |

Missing/unknown actor → `401`. The tenant is derived only from the actor; another tenant's resources return `404`.

## Demo data

Both tenants get the same shape: courses **Safety 101** and **Fire Warden**, learner **Alex Lee** and others.

| Safety 101 learner | State | Bulk-issue outcome |
|---|---|---|
| Alex Lee | completed | issued |
| Morgan Diaz | completed | issued |
| Sam Park | incomplete | skipped `not_completed` |
| Jordan Kim | completed, certified at `2026-01-10T13:30:00Z` | skipped `already_certified` |
| Riley Chen | completed, certificate revoked | skipped `previously_certified_revoked` |
| Taylor Ng | completed, learner inactive | failed `learner_inactive` |

## API summary

| Method | Path | Notes |
|---|---|---|
| GET | `/api/actors` | demo actor list for the picker |
| GET | `/api/me` | actor + tenant |
| GET | `/api/courses` | with completed / incomplete / certified counts |
| GET | `/api/certificates?q=&sort=&order=&page=&pageSize=` | `sort` ∈ `issue_date,learner,course,serial,status` |
| GET | `/api/certificates/:id` | detail + audit trail |
| POST | `/api/certificates/:id/revoke` | idempotent: repeat → `200 {alreadyRevoked:true}` |
| POST | `/api/bulk-issue` | header `Idempotency-Key`, body `{"courseId": n}` |
| GET | `/api/certificates/export.csv?q=&sort=&order=` | streamed CSV |

## Reproducing A1–A7 manually

Start the app with `npm start`, then in another terminal:

```bash
A='-H X-Actor:alice@east.test'; B='-H X-Actor:bob@west.test'; U=http://localhost:3000/api
EAST_SAFETY=$(curl -s $A $U/courses | node -pe "JSON.parse(require('fs').readFileSync(0)).find(c=>c.title==='Safety 101').id")
JORDAN_EAST=$(curl -s $A "$U/certificates?q=Jordan" | node -pe "JSON.parse(require('fs').readFileSync(0)).items[0].id")
```

**A1 – Tenant isolation**
```bash
curl -s $B "$U/certificates" | grep -c EAST                    # 0 — only WEST rows
curl -s -o /dev/null -w "%{http_code}\n" $B $U/certificates/$JORDAN_EAST          # 404
curl -s -o /dev/null -w "%{http_code}\n" -X POST $B $U/certificates/$JORDAN_EAST/revoke   # 404
curl -s -X POST $B -H 'Idempotency-Key: x1' -H 'Content-Type: application/json' \
  -d "{\"courseId\":$EAST_SAFETY}" $U/bulk-issue                # 404, nothing written
curl -s $B $U/certificates/export.csv                          # WEST rows only
```
UI: pick `bob@west.test`, open `http://localhost:3000/#/certificates/<east id>` → "Certificate not found."

**A2 – Retry safety**
```bash
issue() { curl -s -X POST $A -H 'Idempotency-Key: demo-1' -H 'Content-Type: application/json' -d "{\"courseId\":$EAST_SAFETY}" $U/bulk-issue; echo; }
issue; issue                                    # same operationId, 2nd has "replayed":true
for i in 1 2 3 4 5; do issue & done; wait       # all identical, no new certificates
```
UI: the Issue button is disabled while a request is in flight, and a retry after a network error reuses the same key.

**A3 – Key misuse**
```bash
FIRE=$(curl -s $A $U/courses | node -pe "JSON.parse(require('fs').readFileSync(0)).find(c=>c.title==='Fire Warden').id")
curl -s -w "\n%{http_code}\n" -X POST $A -H 'Idempotency-Key: demo-1' -H 'Content-Type: application/json' -d "{\"courseId\":$FIRE}" $U/bulk-issue  # 409
```

**A4 – Learner outcomes:** the first `issue` above returns `2 issued · 3 skipped · 1 failed` with a reason for each learner (see the demo data table).
The UI shows the same per-learner outcome table.

**A5 – DST / local date**
```bash
curl -s $A "$U/certificates?q=Jordan"   # issuedAtLocal "2026-01-11 00:30", issueDate "2026-01-11"
curl -s $B "$U/certificates?q=Jordan"   # issuedAtLocal "2026-01-10 21:30", issueDate "2026-01-10"
curl -s $A "$U/certificates/export.csv?q=Jordan"   # ...,2026-01-11
```

**A6 – Export growth:** see the next section, then:
```bash
time curl -s $A "$U/certificates/export.csv?q=lee&sort=learner&order=asc" -o e1.csv &
curl -s -o /dev/null -w "list during export: %{http_code} in %{time_total}s\n" $A "$U/certificates?q=lee&sort=learner"
wait; curl -s $A "$U/certificates/export.csv?q=lee&sort=learner&order=asc" -o e2.csv
cmp e1.csv e2.csv && wc -l e1.csv      # identical order, rows = list total + header
```

**A7 – Revocation audit**
```bash
curl -s -X POST $A $U/certificates/$JORDAN_EAST/revoke   # "alreadyRevoked":false
curl -s -X POST $A $U/certificates/$JORDAN_EAST/revoke   # "alreadyRevoked":true
curl -s $A $U/certificates/$JORDAN_EAST                  # audit has exactly one certificate.revoked
```
UI: open a certificate → "Revoke certificate…" → confirm.

## Generating 100,000 certificate rows

With the app running (or any time after `npm start` has created `data/app.db`):

```bash
npm run seed:bulk -- --tenant east --count 100000        # options: --tenant east|west, --db <path>
```

This appends a new `Load Test <timestamp>` course with 100,000 learners/enrollments/certificates/audit events to the
chosen tenant (≈ 4 s). Names come from a pool of 200 and times are whole hours, so many rows share sort keys. The quick-start
seed is untouched; the next `npm start` resets to it.

## Design notes

- **Tenant isolation:** the tenant comes only from `X-Actor`; every query filters by `tenant_id`; foreign resources look identical to missing ones (404).
- **Idempotency:** `bulk_operations UNIQUE(tenant_id, idempotency_key)` plus a request hash. The key is claimed and the work done in one
  `BEGIN IMMEDIATE` transaction, so concurrent duplicates serialize and then replay the stored result.
- **At most one certificate:** `UNIQUE(tenant_id, course_id, learner_id)` on certificates; `UNIQUE(certificate_id, action)` on audit events.
  Per-learner work runs in a savepoint, so one failure doesn't roll back the others.
- **Local dates:** computed with the tenant's IANA zone at issue time and stored (`local_issue_date`, `local_issued_at`) so sorting and export use an index.
- **Export:** streamed from a separate read-only connection (consistent snapshot), in batches of 2,000 that yield to the event loop and respect
  socket back-pressure. All sorts end with `id ASC` for a deterministic order. Cells starting with `= + - @` are prefixed with `'`.

## Known defects / limitations

- Local dates are stored at issue time; if a tenant's timezone setting changed later, existing rows would keep the old local date (no backfill job).
- Learner name and course title are snapshotted on the certificate; renames don't propagate (intentional for a certificate, but not configurable).
- Search uses `LIKE '%q%'` (full scan within the tenant); fine at 100k rows (< 100 ms), but would need FTS at much larger scale.
  Case-insensitive matching is ASCII-only (SQLite default).
- Pagination is offset-based; very deep pages on huge tenants get slower, and rows can shift between pages if data changes while paging.
- Single-process design: idempotency relies on SQLite's single-writer lock, which holds across processes on one host but not for a network DB cluster.
- The UI CSV download buffers the file in the browser (blob) because the actor is sent as a header; a 100k export is ≈ 6 MB, which is fine.
- `GET /api/actors` is unauthenticated (demo-only convenience for the picker).
- `npm start` always resets the database to the demo data (by design for the quick start).

## Unfinished work

- No UI page for browsing past bulk operations or the tenant-wide audit log (audit is visible per certificate and stored in `audit_events`).
- No frontend unit tests; the UI was verified manually and with a throwaway headless-browser script (not committed).
- No revocation reason field and no un-revoke / re-issue flow (re-issuing after revocation is deliberately skipped, per product decision).
- No async/background export job; a synchronous stream is enough for the 100k / 60 s target.
