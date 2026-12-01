export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || body?.error || `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

export async function api(actor, method, url, { body, headers = {}, signal } = {}) {
  const res = await fetch(url, {
    method,
    signal,
    headers: { ...(actor ? { 'X-Actor': actor } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

/** Download the CSV with the actor header (a plain link can't send headers). */
export async function downloadCsv(actor, params) {
  const res = await fetch(`/api/certificates/export.csv?${new URLSearchParams(params)}`, { headers: { 'X-Actor': actor } });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => undefined));
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'certificates.csv';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
