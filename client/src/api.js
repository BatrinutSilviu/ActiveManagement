import { t } from './i18n/index.js';

async function request(method, url, body) {
  const res = await fetch(`/api${url}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/auth')) window.dispatchEvent(new Event('am:signed-out'));
  if (!res.ok) throw new Error(t(data.error, data.vars) || t('Request failed ({status})', { status: res.status }));
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body ?? {}),
  put: (url, body) => request('PUT', url, body),
  del: (url) => request('DELETE', url),
};

export const qs = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== '' && v != null) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** Downloads a file from the API (e.g. a PDF) under the name the server gives it; throws the server's error. */
export async function download(url, fallbackName) {
  const res = await fetch(`/api${url}`, { credentials: 'same-origin' });
  if (res.status === 401) window.dispatchEvent(new Event('am:signed-out'));
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(t(d.error, d.vars) || t('Request failed ({status})', { status: res.status })); }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const href = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10000);
}
