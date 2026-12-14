import { appendApiPath } from './bridge-url';

type BrowserConfig = { bridgeBaseUrl?: string; siteHash?: string; restBaseUrl?: string; siteUrl?: string; restNonce?: string; userId?: number | string };
type Ticket = { credential: string; expiresAt: number };
let cached: { identity: string; result: Promise<Ticket>; expiresAt: number } | undefined;
class PairingRequired extends Error {}

/** Attach a short-lived site credential to only the configured loopback destination. */
export async function fetchWithBridgeAccess(transport: typeof fetch, config: BrowserConfig | undefined, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!config?.bridgeBaseUrl || !config.siteUrl || !config.restNonce) return transport(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
  const target = new URL(config.bridgeBaseUrl);
  if (url.origin !== target.origin || !['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname)
    || !['https:', 'http:'].includes(target.protocol)) return transport(input, init);
  const bootstrap = /^\/api\/(?:health|ready|version|pixflow\/(?:site-context(?:\/switch)?|pairing\/(?:start|complete)|central-entitlement(?:\/challenge)?|license-entitlement))\/?$/u;
  if (bootstrap.test(url.pathname)) return transport(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (!headers.has('X-Pixflow-Browser-Access')) {
    const issuer = config.restBaseUrl
      ? new URL(appendApiPath(config.restBaseUrl, 'bridge/browser-access'))
      : new URL(config.siteUrl);
    if (issuer.origin !== window.location.origin || issuer.username || issuer.password) throw new Error('WordPress access must be requested from this site.');
    issuer.hash = '';
    if (!config.restBaseUrl) {
      issuer.pathname = issuer.pathname.replace(/\/*$/u, '/');
      issuer.search = '';
      issuer.searchParams.set('rest_route', '/pixflow-design/v1/bridge/browser-access');
    }
    const identity = JSON.stringify([issuer.href, config.siteHash, config.userId, config.restNonce]);
    if (!cached || cached.identity !== identity || cached.expiresAt <= Date.now() + 10000) {
      const result = transport(issuer.href, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', headers: { 'X-WP-Nonce': config.restNonce }, signal: AbortSignal.timeout(10000) }).then(async response => {
        if (!response.ok) {
          if (response.status === 403 && (await response.json().catch(() => null))?.code === 'bridge_pairing_required') throw new PairingRequired();
          throw new Error('WordPress could not authorize this Bridge request. Check your login and Bridge pairing.');
        }
        const ticket: Ticket = await response.json();
        if (typeof ticket.credential !== 'string' || ticket.credential.length > 4096 || !Number.isSafeInteger(ticket.expiresAt)) throw new Error('Invalid Bridge access response.');
        entry.expiresAt = ticket.expiresAt * 1000;
        return ticket;
      }).catch(error => { if (cached === entry) cached = undefined; throw error; });
      const entry = { identity, expiresAt: Date.now() + 120000, result };
      cached = entry;
    }
    try { headers.set('X-Pixflow-Browser-Access', (await cached.result).credential); }
    catch (error) {
      if (error instanceof PairingRequired) return Response.json({ error: { code: 'PIXFLOW_CENTRAL_ENTITLEMENT_REQUIRED',
        message: 'Pair this WordPress site with the local Bridge.' } }, { status: 403 });
      throw error;
    }
  }
  if (config.siteHash) headers.set('X-Pixflow-Site-Key', config.siteHash);
  return transport(input, { ...init, headers, redirect: 'error' });
}
