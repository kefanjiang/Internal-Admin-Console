import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const REASONS = {
  not_completed: 'Course not completed',
  already_certified: 'Already certified',
  previously_certified_revoked: 'Previously certified (revoked)',
  learner_inactive: 'Learner inactive',
  error: 'Unexpected error',
};

export default function BulkIssue({ actor, onIssued }) {
  const [courses, setCourses] = useState(null);
  const [courseId, setCourseId] = useState('');
  const [op, setOp] = useState({ status: 'idle' });
  const pending = useRef(null); // { courseId, key } of the last unfinished submission, reused on retry

  const loadCourses = () => api(actor, 'GET', '/api/courses').then((list) => {
    setCourses(list);
    setCourseId((id) => id || String(list[0]?.id ?? ''));
  }).catch(() => setCourses([]));
  useEffect(() => { loadCourses(); }, [actor]); // eslint-disable-line react-hooks/exhaustive-deps

  const inFlight = useRef(false); // synchronous guard against double clicks before re-render

  const submit = async () => {
    if (inFlight.current || !courseId) return;
    inFlight.current = true;
    const cid = Number(courseId);
    // Same key for a retry of the same unfinished submission; a new key for a new submission.
    if (!pending.current || pending.current.courseId !== cid) {
      pending.current = { courseId: cid, key: crypto.randomUUID() };
    }
    const { key } = pending.current;
    setOp({ status: 'running', key });
    try {
      const result = await api(actor, 'POST', '/api/bulk-issue', { body: { courseId: cid }, headers: { 'Idempotency-Key': key } });
      pending.current = null;
      setOp({ status: 'done', result });
      loadCourses();
      onIssued();
    } catch (e) {
      // 4xx other than transient: the submission is finished (don't retry with the same key)
      if (e.status && e.status < 500) pending.current = null;
      setOp({ status: 'error', error: e.message, retryable: !!pending.current });
    } finally {
      inFlight.current = false;
    }
  };

  const selected = courses?.find((c) => String(c.id) === courseId);

  return (
    <section className="card">
      <h2>Bulk issue certificates</h2>
      <div className="toolbar">
        <select value={courseId} onChange={(e) => setCourseId(e.target.value)} disabled={op.status === 'running' || !courses} aria-label="Course">
          {!courses && <option>Loading courses…</option>}
          {courses?.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        {selected && <span className="muted">{selected.completed} completed · {selected.incomplete} incomplete · {selected.certified} certified</span>}
        <button className="primary" onClick={submit} disabled={op.status === 'running' || !courseId}>
          {op.status === 'running' ? 'Issuing…' : op.status === 'error' && op.retryable ? 'Retry issue' : 'Issue to all eligible'}
        </button>
      </div>

      {op.status === 'running' && <p className="state">Issuing certificates… (operation key {op.key.slice(0, 8)})</p>}
      {op.status === 'error' && <p className="error">Bulk issue failed: {op.error}{op.retryable ? ' — retrying is safe, it reuses the same operation key.' : ''}</p>}
      {op.status === 'done' && (
        <div className="result">
          <p className="ok">
            Operation #{op.result.operationId} for <b>{op.result.courseTitle}</b>{op.result.replayed ? ' (replayed)' : ''}:{' '}
            {op.result.summary.issued} issued · {op.result.summary.skipped} skipped · {op.result.summary.failed} failed
          </p>
          <table>
            <thead><tr><th>Learner</th><th>Outcome</th><th>Detail</th></tr></thead>
            <tbody>
              {op.result.outcomes.map((o) => (
                <tr key={o.learnerId}>
                  <td>{o.learnerName}</td>
                  <td><span className={`badge ${o.outcome}`}>{o.outcome}</span></td>
                  <td>{o.outcome === 'issued'
                    ? <a href={`#/certificates/${o.certificateId}`} className="mono">{o.serial}</a>
                    : REASONS[o.reason] || o.reason}</td>
                </tr>
              ))}
              {op.result.outcomes.length === 0 && <tr><td colSpan={3} className="muted">No enrollments in this course.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
