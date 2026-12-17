// The API: GET with no body, POST with a JSON body. Errors read as plain words.
export type ApiError = Error & { status: number };

const fail = (message: string, status: number): ApiError => Object.assign(new Error(message), { status });

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw fail('Mosaic can’t be reached right now. Check your connection, then try again.', 0); }
  const out = await r.json().catch(() => ({}));
  if (!r.ok) {
    // A server error or a page from a proxy says nothing useful: say it plainly instead.
    const msg = r.status >= 500 && (!out.error || out.error === 'something went wrong') ? 'Something went wrong on Mosaic’s side. Try again in a moment.'
      : out.error || (r.status === 429 ? 'Too many tries; wait a moment and try again.' : `Mosaic answered with an error (${r.status}). Try again in a moment.`);
    throw Object.assign(fail(msg, r.status), { detail: out.detail });
  }
  return out as T;
}
export const get = <T = any>(path: string) => api<T>(path);
