import { useEffect, useState } from 'react';
import { api } from './api.js';

export default function CertificateDetail({ actor, id }) {
  const [state, setState] = useState({ status: 'loading' });
  const [confirming, setConfirming] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    api(actor, 'GET', `/api/certificates/${id}`)
      .then((cert) => setState({ status: 'ok', cert }))
      .catch((e) => setState({ status: 'error', error: e.status === 404 ? 'Certificate not found.' : e.message }));
  }, [actor, id]);

  const revoke = async () => {
    setRevoking(true);
    setMessage(null);
    try {
      const r = await api(actor, 'POST', `/api/certificates/${id}/revoke`);
      setState({ status: 'ok', cert: r.certificate });
      setMessage(r.alreadyRevoked ? 'Certificate was already revoked. No change made.' : 'Certificate revoked.');
    } catch (e) {
      setMessage(`Revocation failed: ${e.message}`);
    } finally {
      setRevoking(false);
      setConfirming(false);
    }
  };

  return (
    <main>
      <p><a href="#/">‹ Back to certificates</a></p>
      <section className="card">
        {state.status === 'loading' && <div className="state">Loading certificate…</div>}
        {state.status === 'error' && <div className="state error">{state.error}</div>}
        {state.status === 'ok' && (() => {
          const c = state.cert;
          return (
            <>
              <h2 className="mono">{c.serial} <span className={`badge ${c.status}`}>{c.status}</span></h2>
              <dl>
                <dt>Serial number</dt><dd className="mono">{c.serial}</dd>
                <dt>Course</dt><dd>{c.courseTitle}</dd>
                <dt>Learner</dt><dd>{c.learnerName}</dd>
                <dt>Issue date</dt><dd>{c.issuedAtLocal} <span className="muted">({c.timezone}; UTC {c.issuedAt})</span></dd>
                <dt>Status</dt><dd>{c.status}{c.revokedAt ? ` (revoked ${c.revokedAt})` : ''}</dd>
              </dl>
              {message && <p className={message.startsWith('Revocation failed') ? 'error' : 'ok'}>{message}</p>}
              {c.status === 'valid' && !confirming && <button className="danger" onClick={() => setConfirming(true)}>Revoke certificate…</button>}
              {confirming && (
                <div className="confirm" role="alertdialog" aria-label="Confirm revocation">
                  <p>Revoke <b>{c.serial}</b> for {c.learnerName}? This cannot be undone.</p>
                  <button className="danger" onClick={revoke} disabled={revoking}>{revoking ? 'Revoking…' : 'Yes, revoke'}</button>
                  <button onClick={() => setConfirming(false)} disabled={revoking}>Cancel</button>
                </div>
              )}
              <h3>Audit trail</h3>
              <table>
                <thead><tr><th>When (UTC)</th><th>Action</th><th>Actor</th><th>Operation</th></tr></thead>
                <tbody>
                  {c.audit.map((a) => (
                    <tr key={a.id}><td>{a.createdAt}</td><td>{a.action}</td><td>{a.actor}</td><td>{a.operationId ?? '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          );
        })()}
      </section>
    </main>
  );
}
