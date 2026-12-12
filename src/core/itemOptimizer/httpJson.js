// JSON over HTTPS for the public data feeds. Requests carry nothing about
// the user or this app.
const USER_AGENT = 'Mozilla/5.0 (compatible; build-data-client)';

export async function fetchJson(url, { timeout = 10_000, maxBytes = 8 * 1024 * 1024 } = {}) {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > maxBytes) throw new Error('Response too large');
  return JSON.parse(text);
}
