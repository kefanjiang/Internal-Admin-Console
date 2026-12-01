import { useEffect, useState } from 'react';
import { api } from './api.js';
import CertificateList from './CertificateList.jsx';
import BulkIssue from './BulkIssue.jsx';
import CertificateDetail from './CertificateDetail.jsx';

function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const m = /^#\/certificates\/(\d+)$/.exec(hash);
  return m ? { name: 'detail', id: Number(m[1]) } : { name: 'list' };
}

export default function App() {
  const [actors, setActors] = useState([]);
  const [actor, setActor] = useState(() => localStorage.getItem('actor') || '');
  const [me, setMe] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const route = useHashRoute();

  useEffect(() => {
    api(null, 'GET', '/api/actors').then((list) => {
      setActors(list);
      if (!list.some((a) => a.email === actor)) setActor(list[0]?.email || '');
    }).catch(() => setActors([]));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!actor) return;
    localStorage.setItem('actor', actor);
    setMe(null);
    api(actor, 'GET', '/api/me').then(setMe).catch(() => setMe(null));
  }, [actor]);

  const switchActor = (email) => {
    window.location.hash = '';
    setActor(email);
  };

  return (
    <div className="app">
      <header>
        <h1>Certificate Admin</h1>
        <label className="actor">
          Acting as
          <select value={actor} onChange={(e) => switchActor(e.target.value)} aria-label="Actor">
            {actors.map((a) => <option key={a.email} value={a.email}>{a.email} ({a.tenant})</option>)}
          </select>
        </label>
        {me && <span className="tenant">Tenant <b>{me.tenant.name}</b> · {me.tenant.timezone}</span>}
      </header>
      {!actor ? <p className="state">Loading actors…</p> : route.name === 'detail' ? (
        <CertificateDetail key={`${actor}-${route.id}`} actor={actor} id={route.id} />
      ) : (
        <main key={actor}>
          <BulkIssue actor={actor} onIssued={() => setRefreshKey((k) => k + 1)} />
          <CertificateList actor={actor} refreshKey={refreshKey} />
        </main>
      )}
    </div>
  );
}
