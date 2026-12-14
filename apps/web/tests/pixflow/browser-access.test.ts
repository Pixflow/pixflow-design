import { afterEach, expect, it, vi } from 'vitest';
import { fetchWithBridgeAccess } from '../../src/pixflow/browser-access';

const wp = 'https://wp.test';
const bridge = 'http://127.0.0.1:7456';
const config = { siteUrl: wp + '/sub', bridgeBaseUrl: bridge, siteHash: 'site', restNonce: 'cookie-nonce' };
afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  [wp + '/wordpress/rest/pixflow-design/v1', '/wordpress/rest/pixflow-design/v1/bridge/browser-access', null],
  [wp + '/wordpress/index.php?rest_route=/pixflow-design/v1', '/wordpress/index.php', '/pixflow-design/v1/bridge/browser-access'],
])('uses the installation-provided REST base %s for a split-address site', async (restBaseUrl, path, route) => {
  vi.stubGlobal('window', { location: new URL(wp + '/wordpress/wp-admin/') });
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const target = new URL(String(input));
    if (target.origin !== wp) return Response.json({});
    expect(target.pathname).toBe(path);
    expect(target.searchParams.get('rest_route')).toBe(route);
    return Response.json({ credential: 'fixture', expiresAt: Math.floor(Date.now() / 1000) + 120 });
  });
  await fetchWithBridgeAccess(fetcher, { ...config, siteUrl: wp, restBaseUrl: restBaseUrl! }, bridge + '/api/agents');
  expect(fetcher).toHaveBeenCalledTimes(2);
  await expect(fetchWithBridgeAccess(fetcher, { ...config, restBaseUrl: 'https://other.test/wp-json/pixflow-design/v1' }, bridge + '/api/agents')).rejects.toThrow('this site');
});

it('acquires access once for concurrent requests and sends it only to the configured local destination', async () => {
  vi.stubGlobal('window', { location: new URL(wp + '/wp-admin/') });
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.origin === wp) {
      expect(url.searchParams.get('rest_route')).toBe('/pixflow-design/v1/bridge/browser-access');
      expect(url.pathname).toBe('/sub/');
      expect(init?.credentials).toBe('same-origin');
      expect(headers.get('X-WP-Nonce')).toBe('cookie-nonce');
      return Response.json({ credential: 'synthetic-browser-ticket', expiresAt: Math.floor(Date.now() / 1000) + 120 });
    }
    if (url.origin === bridge && url.pathname !== '/api/health') {
      expect(headers.get('X-Pixflow-Browser-Access')).toBe('synthetic-browser-ticket');
      expect(headers.get('X-WP-Nonce')).toBeNull();
      expect(init?.redirect).toBe('error');
    } else expect(headers.get('X-Pixflow-Browser-Access')).toBeNull();
    return Response.json({});
  });
  await Promise.all(['/api/projects', '/api/agents', '/api/health'].map(path => fetchWithBridgeAccess(fetcher, config, bridge + path)));
  await fetchWithBridgeAccess(fetcher, config, 'https://other.test/api/test');
  expect(fetcher.mock.calls.filter(([input]) => String(input).startsWith(wp))).toHaveLength(1);
});

it('offers the normal pairing flow before sending a protected operation', async () => {
  vi.stubGlobal('window', { location: new URL(wp) });
  const fetcher = vi.fn(async () => Response.json({ code: 'bridge_pairing_required' }, { status: 403 }));
  const response = await fetchWithBridgeAccess(fetcher, { ...config, userId: 19 }, bridge + '/api/projects', { method: 'POST' });
  expect(response.status).toBe(403);
  expect((await response.json()).error.code).toBe('PIXFLOW_CENTRAL_ENTITLEMENT_REQUIRED');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
