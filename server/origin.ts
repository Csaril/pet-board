/**
 * Accepts only plain http(s) origins: no credentials, query, fragment or path.
 * Used for `PUBLIC_ORIGIN` parsing and for HTTP/WebSocket Origin checks.
 */
export function normalizeOrigin(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return undefined;
    return url.origin.toLowerCase();
  } catch {
    return undefined;
  }
}
