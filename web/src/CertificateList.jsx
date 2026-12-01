import { useEffect, useState } from 'react';
import { api, downloadCsv } from './api.js';

const COLUMNS = [
  { key: 'serial', label: 'Serial' },
  { key: 'learner', label: 'Learner' },
  { key: 'course', label: 'Course' },
  { key: 'issue_date', label: 'Issue date (local)' },
  { key: 'status', label: 'Status' },
];

export default function CertificateList({ actor, refreshKey }) {
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState({ field: 'issue_date', order: 'desc' });
  const [page, setPage] = useState(1);
  const [state, setState] = useState({ status: 'loading' });
  const [reload, setReload] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(null);
  const pageSize = 20;

  // Debounce the search box.
  useEffect(() => {
    const t = setTimeout(() => { setQ(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    const ctrl = new AbortController();
    setState((s) => ({ ...s, status: 'loading' }));
    const params = new URLSearchParams({ q, sort: sort.field, order: sort.order, page, pageSize });
    api(actor, 'GET', `/api/certificates?${params}`, { signal: ctrl.signal })
      .then((data) => setState({ status: 'ok', data }))
      .catch((err) => { if (err.name !== 'AbortError') setState({ status: 'error', error: err.message }); });
    return () => ctrl.abort();
  }, [actor, q, sort, page, refreshKey, reload]);

  const toggleSort = (field) => {
    setSort((s) => ({ field, order: s.field === field && s.order === 'asc' ? 'desc' : 'asc' }));
    setPage(1);
  };

  const doExport = async () => {
    setExporting(true);
    setExportError(null);
    try { await downloadCsv(actor, { q, sort: sort.field, order: sort.order }); }
    catch (e) { setExportError(e.message); }
    finally { setExporting(false); }
  };

  const data = state.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  return (
    <section className="card">
      <div className="toolbar">
        <h2>Certificates</h2>
        <input type="search" placeholder="Search learner name or serial…" value={search}
          onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        <button onClick={doExport} disabled={exporting}>{exporting ? 'Exporting…' : 'Export CSV'}</button>
      </div>
      {exportError && <p className="error">Export failed: {exportError}</p>}

      {state.status === 'error' ? (
        <div className="state error">Could not load certificates: {state.error} <button onClick={() => setReload((r) => r + 1)}>Retry</button></div>
      ) : !data && state.status === 'loading' ? (
        <div className="state">Loading certificates…</div>
      ) : data.total === 0 ? (
        <div className="state">{q ? `No certificates match “${q}”.` : 'No certificates issued yet.'}</div>
      ) : (
        <>
          <table className={state.status === 'loading' ? 'loading' : ''}>
            <thead>
              <tr>{COLUMNS.map((c) => (
                <th key={c.key} onClick={() => toggleSort(c.key)} className="sortable" aria-sort={sort.field === c.key ? (sort.order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  {c.label}{sort.field === c.key ? (sort.order === 'asc' ? ' ▲' : ' ▼') : ''}
                </th>))}</tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id} onClick={() => { window.location.hash = `#/certificates/${c.id}`; }} className="clickable">
                  <td className="mono">{c.serial}</td>
                  <td>{c.learnerName}</td>
                  <td>{c.courseTitle}</td>
                  <td>{c.issuedAtLocal}</td>
                  <td><span className={`badge ${c.status}`}>{c.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="pager">
            <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>‹ Prev</button>
            <span>Page {data.page} of {totalPages} · {data.total.toLocaleString()} certificates</span>
            <button disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next ›</button>
            {state.status === 'loading' && <span className="muted">Loading…</span>}
          </div>
        </>
      )}
    </section>
  );
}
