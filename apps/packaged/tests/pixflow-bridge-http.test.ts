import { createServer, request, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  proxyTimeoutForPath,
  matchesBrowserSite,
  startPixflowBridgeHttpGateway,
  type PixflowBridgeGatewayHandle,
} from '../src/pixflow-bridge-http.js';

const handles: PixflowBridgeGatewayHandle[] = [];
const servers: Server[] = [];

it('binds a browser site directory to the full WordPress home address', () => {
  const siteOrigin = 'https://site.test';
  const siteUrl = siteOrigin + '/wordpress';
  const site = { siteUrl, siteOrigin, siteKey: createHash('sha256').update(siteUrl).digest('hex') };
  expect(matchesBrowserSite(site, siteOrigin)).toBe(true);
  expect(matchesBrowserSite({ ...site, siteUrl: siteUrl + '/' }, siteOrigin)).toBe(true);
  expect(matchesBrowserSite({ ...site, siteUrl: siteOrigin + '/other' }, siteOrigin)).toBe(false);
  expect(matchesBrowserSite({ ...site, siteOrigin: 'https://other.test' }, 'https://other.test')).toBe(false);
  expect(matchesBrowserSite({ ...site, siteKey: 'some-directory' }, siteOrigin)).toBe(false);
});

it('forwards a validated browser connection to desktop consent and preserves local clients', async () => {
  const switchSite = vi.fn(async () => ({ ok: false, error: 'Connection declined on this computer.' }));
  const base = await startGateway({ version: 'test', getState: () => 'running', getDaemonUrl: () => null, getWebUrl: () => null, switchSite });
  const origin = 'https://site.test';
  const url = origin + '/wordpress';
  const site = { siteKey: createHash('sha256').update(url).digest('hex'), siteOrigin: origin, siteUrl: url, siteLabel: 'Site' };
  const connect = (headers: Record<string, string>) => fetch(base + '/api/pixflow/site-context/switch', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(site),
  });
  expect((await connect({ Origin: 'https://other.test' })).status).toBe(403);
  expect((await connect({ 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
  expect(switchSite).not.toHaveBeenCalled();
  const response = await connect({ Origin: origin });
  expect(await response.json()).toEqual({ ok: false, error: 'Connection declined on this computer.' });
  expect(switchSite).toHaveBeenLastCalledWith(site, origin);
  await connect({});
  expect(switchSite).toHaveBeenLastCalledWith(site, undefined);
});

it('binds native enrollment to the exact installation and keeps browser calls on the consent path', async () => {
  const switchSite = vi.fn(async () => ({ ok:true }));
  const base = await startGateway({ version:'test',getState:()=>'running',getDaemonUrl:()=>null,getWebUrl:()=>null,switchSite });
  const origin='https://customer.test', url=origin+'/shop';
  const site={siteKey:createHash('sha256').update(url).digest('hex'),siteUrl:url,siteOrigin:origin,siteLabel:'Shop'};
  async function native(consent:string,extra:Record<string,string>={},siteUrl=url){
    return new Promise<number>((resolve,reject)=>{
      const req=request(base+'/api/pixflow/site-context/native-enroll',{method:'POST',headers:{'content-type':'application/json','x-pixflow-native-enrollment':'1',...extra}},res=>{
        res.resume();resolve(res.statusCode??0);
      });req.on('error',reject);req.end(JSON.stringify({...site,siteUrl,consent}));
    });
  }
  expect(await native('approve',{Origin:origin})).toBe(403);
  expect(await native('approve',{'Sec-Fetch-Mode':'cors'})).toBe(403);
  expect(await native('approve',{},origin+'/other')).toBe(400);
  expect(switchSite).not.toHaveBeenCalled();
  for(const mode of ['restore','approve']){
    expect(await native(mode)).toBe(200);
    expect(switchSite).toHaveBeenLastCalledWith(site,origin,mode);
  }
});

it('binds a browser site directory to the full WordPress home address', () => {
  const siteOrigin = 'https://site.test';
  const siteUrl = siteOrigin + '/wordpress';
  const site = { siteUrl, siteOrigin, siteKey: createHash('sha256').update(siteUrl).digest('hex') };
  expect(matchesBrowserSite(site, siteOrigin)).toBe(true);
  expect(matchesBrowserSite({ ...site, siteUrl: siteUrl + '/' }, siteOrigin)).toBe(true);
  expect(matchesBrowserSite({ ...site, siteUrl: siteOrigin + '/other' }, siteOrigin)).toBe(false);
  expect(matchesBrowserSite({ ...site, siteOrigin: 'https://other.test' }, 'https://other.test')).toBe(false);
  expect(matchesBrowserSite({ ...site, siteKey: 'some-directory' }, siteOrigin)).toBe(false);
});

it('rejects rebinding hosts before proxying, switching or preflight while retaining loopback clients', async () => {
  const switchSite = vi.fn(async () => ({}));
  const gateway = await startGateway({ version: 'test', getState: () => 'running', getDaemonUrl: () => null, getWebUrl: () => null, switchSite });
  for (const [method, path] of [['GET', '/api/projects/private/files'], ['POST', '/api/pixflow/site-context/switch'], ['OPTIONS', '/api/projects']] as const) {
    const result = await new Promise<{ status: number | undefined; origin: unknown }>((resolve, reject) => {
      const req = request(`${gateway}${path}`, { method, headers: { Host: 'attacker.test' } }, res => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, origin: res.headers['access-control-allow-origin'] }));
      });
      req.on('error', reject);
      req.end();
    });
    expect(result.status).toBe(403);
    expect(result.origin).toBeUndefined();
  }
  expect(switchSite).not.toHaveBeenCalled();
  expect((await fetch(`${gateway}/api/health`)).status).toBe(200);
});

it('keeps sleeping health online, never wakes for polls, and restricts site disclosure', async () => {
  const site = { key: 'site-one', label: 'One', url: 'https://one.test', origin: 'https://one.test', dataDir: '', syncRoot: '' };
  const acquire = vi.fn(async () => () => {});
  const wakeSite = vi.fn(async () => {});
  const gateway = await startGateway({
    version: 'test', getState: () => 'running', getDaemonUrl: () => null, getWebUrl: () => null,
    getSite: () => site, getRuntimeState: () => 'sleeping', acquire, wakeSite,
    resolveSite: (key, origin) => key === site.key && origin === site.origin ? {
      getState: () => 'running', getDaemonUrl: () => null, getWebUrl: () => null, getSite: () => site,
      getRuntimeState: () => 'sleeping', acquire,
    } : null,
    listSites: async () => ({ warmIdleLimit: 5, idleGraceMs: 300000, sites: [
      { key: site.key, label: 'One', url: site.url, state: 'sleeping', lastUsedAt: 1 },
      { key: 'site-two', label: 'Private other site', url: 'https://two.test', state: 'ready', lastUsedAt: 1 },
    ] }),
  });
  const headers = { Origin: site.origin, 'X-Pixflow-Site-Key': site.key };
  expect(await (await fetch(`${gateway}/api/health`, { headers })).json()).toMatchObject({ ok: true, runtimeState: 'sleeping', site: { key: site.key } });
  expect((await fetch(`${gateway}/api/agents`, { headers })).status).toBe(409);
  expect((await fetch(`${gateway}/api/pixflow/central-entitlement`, { method: 'POST', headers })).status).toBe(409);
  expect(acquire).not.toHaveBeenCalled();
  expect((await (await fetch(`${gateway}/api/pixflow/sites`, { headers })).json()).sites).toHaveLength(1);
  expect((await fetch(`${gateway}/api/pixflow/sites/site-two/wake`, { method: 'POST', headers })).status).toBe(403);
  expect((await fetch(`${gateway}/api/pixflow/sites/site-one/wake`, { method: 'POST', headers })).status).toBe(200);
  expect(wakeSite).toHaveBeenCalledExactlyOnceWith('site-one');
  expect((await fetch(`${gateway}/api/pixflow/runtime-idle`, { method: 'POST' })).status).toBe(403);
});

it('keeps a verified connection directory live while its caller sleeps, without retaining management authority', async () => {
  let sleeping = false;
  let valid = true;
  let otherState: 'ready' | 'working' = 'ready';
  const proof = createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ valid,
    browserAdminUntil: req.headers['x-pixflow-browser-access'] === 'fixture-user-proof' ? Math.floor(Date.now() / 1000) + 100 : 0 })); });
  servers.push(proof);
  await new Promise<void>(resolve => proof.listen(0, '127.0.0.1', resolve));
  const upstream = `http://127.0.0.1:${(proof.address() as import('node:net').AddressInfo).port}`;
  const site = { key: 'one', origin: 'https://one.test', url: 'https://one.test', label: 'One', dataDir: '', syncRoot: '' };
  const gateway = await startGateway({ version: 'test', getState: () => 'running', getWebUrl: () => null,
    getDaemonUrl: () => sleeping ? null : upstream, getSite: () => site,
    getRuntimeState: () => sleeping ? 'sleeping' : 'ready',
    resolveSite: (key, origin) => key === site.key && origin === site.origin ? {
      getState: () => 'running', getDaemonUrl: () => sleeping ? null : upstream, getWebUrl: () => null,
    } : null,
    listSites: async () => ({ warmIdleLimit: 5, idleGraceMs: 300000, sites: [
      { key: 'one', label: 'One', url: site.url, state: sleeping ? 'sleeping' : 'ready', lastUsedAt: 1 },
      { key: 'two', label: 'Two', url: 'https://two.test', state: otherState, lastUsedAt: 1 },
    ] }),
  });
  const headers = { Origin: site.origin, 'X-Pixflow-Site-Key': site.key, 'X-Pixflow-Browser-Access': 'fixture-user-proof' };
  const list = async () => (await (await fetch(`${gateway}/api/pixflow/sites`, { headers })).json()).sites;
  expect(await list()).toHaveLength(2);
  sleeping = true; otherState = 'working';
  expect(await list()).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'two', state: 'working' })]));
  expect((await fetch(`${gateway}/api/pixflow/sites/two/sleep`, { method: 'POST', headers })).status).toBe(403);
  sleeping = false; valid = false;
  expect(await list()).toHaveLength(1);
  sleeping = true;
  expect(await list()).toHaveLength(1);
});

it('disconnects an upstream Direct stream when the browser stops after sending its request', async () => {
  let closed = false;
  let response: import('node:http').ServerResponse | undefined;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      response = res;
      res.on('close', () => { closed = true; });
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write('{"type":"text_delta","delta":"started"}\n');
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const upstream = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  const gateway = await startGateway({ version: 'test', getState: () => 'running', getDaemonUrl: () => upstream, getWebUrl: () => upstream });
  const controller = new AbortController();
  try {
    const result = await fetch(`${gateway}/api/pixflow/direct-site/run-stream`, { method: 'POST', body: '{}', signal: controller.signal });
    const reader = result.body!.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel().catch(() => undefined);
    await vi.waitFor(() => expect(closed).toBe(true), { timeout: 1500 });
  } finally { response?.end(); server.closeAllConnections(); }
});

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function listenJsonServer(payload: unknown): Promise<string> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(`${JSON.stringify(payload)}\n`);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind to a TCP port');
  return `http://127.0.0.1:${address.port}`;
}

async function listenLegacyBridgeServer(): Promise<{ baseUrl: string; port: number; shutdownRequests: number }> {
  let shutdownRequests = 0;
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(`${JSON.stringify({
        ok: true,
        product: 'pixflow-design-bridge',
        runtimeVersion: '0.10.1',
        instanceId: 'legacy-instance',
      })}\n`);
      return;
    }
    if (req.method === 'POST' && req.url === '/api/daemon/shutdown') {
      shutdownRequests += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}\n', () => server.close());
      return;
    }
    res.writeHead(404).end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('legacy server did not bind to a TCP port');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    get shutdownRequests() { return shutdownRequests; },
  };
}

async function startGateway(options: Parameters<typeof startPixflowBridgeHttpGateway>[0]): Promise<string> {
  const handle = await startPixflowBridgeHttpGateway({
    port: 0,
    ...options,
  });
  handles.push(handle);
  const port = (handle as unknown as { port: number }).port;
  return `http://127.0.0.1:${port}`;
}

describe('Pixflow bridge HTTP gateway', () => {
  it('keeps site A streaming while site B is connected', async () => {
    let stream: import('node:http').ServerResponse | undefined;
    const server = createServer((_req, res) => {
      stream = res;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write('{"site":"a","part":1}\n');
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const a = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const b = await listenJsonServer({ ok: true, site: { key: 'site-b' } });
    let selected = a;
    const baseUrl = await startGateway({
      version: 'test', getState: () => 'running', getDaemonUrl: () => selected, getWebUrl: () => selected,
      switchSite: async () => { selected = b; return { ok: true }; },
      resolveSite: key => ({ getState: () => 'running', getDaemonUrl: () => key === 'site-a' ? a : b, getWebUrl: () => a }),
    });
    const response = await fetch(`${baseUrl}/api/pixflow/direct-site/run-stream`, { headers: { 'X-Pixflow-Site-Key': 'site-a' } });
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"part":1');
    await fetch(`${baseUrl}/api/pixflow/site-context/switch`, { method: 'POST', body: JSON.stringify({ siteKey: 'site-b' }) });
    stream!.end('{"site":"a","part":2}\n');
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"part":2');
    expect((await reader.read()).done).toBe(true);
  });

  it('routes overlapping site requests independently without changing their selected runtime', async () => {
    const a = await listenJsonServer({ ok: true, site: { key: 'site-a', origin: 'https://site-a.test' }, answer: 'a' });
    const b = await listenJsonServer({ ok: true, site: { key: 'site-b', origin: 'https://site-b.test' }, answer: 'b' });
    const targets = { 'site-a': a, 'site-b': b };
    const baseUrl = await startGateway({
      version: 'test', getState: () => 'running', getDaemonUrl: () => a, getWebUrl: () => a,
      resolveSite: (key: string, origin: string) => {
        if (origin && origin !== `https://${key}.test`) return null;
        const target = targets[key as keyof typeof targets];
        return target ? { getState: () => 'running' as const, getDaemonUrl: () => target, getWebUrl: () => target } : null;
      },
    });
    const request = (key: string, path: string) => fetch(`${baseUrl}${path}`, {
      headers: { 'X-Pixflow-Site-Key': key, Origin: `https://${key}.test` },
    }).then(response => response.json());
    const [first, second, healthA, healthB] = await Promise.all([
      request('site-a', '/api/agents'), request('site-b', '/api/agents'),
      request('site-a', '/api/health'), request('site-b', '/api/health'),
    ]);
    expect(first.answer).toBe('a');
    expect(second.answer).toBe('b');
    expect(healthA.site.key).toBe('site-a');
    expect(healthB.site.key).toBe('site-b');
    const denied = await fetch(`${baseUrl}/api/agents`, { headers: { 'X-Pixflow-Site-Key': 'site-b', Origin: 'https://site-a.test' } });
    expect(denied.status).toBe(409);
  });

  it('does not report a ready bridge when its runtime is unavailable', async () => {
    const baseUrl = await startGateway({
      version: 'test', getState: () => 'running',
      getDaemonUrl: () => null, getWebUrl: () => null,
    });
    expect(await (await fetch(`${baseUrl}/api/health`)).json()).toMatchObject({ ok: false });
  });

  it('keeps a paired site healthy while its worker is slow and detects a stopped worker', async () => {
    const site = { key: 'slow', origin: 'https://staging.test', label: 'Staging', dataDir: '', syncRoot: '', url: 'https://staging.test' };
    const worker = createServer((_req, res) => {
      setTimeout(() => res.end(JSON.stringify({ ok: true, site })), 2000);
    });
    servers.push(worker);
    await new Promise<void>(resolve => worker.listen(0, '127.0.0.1', resolve));
    const workerUrl = `http://127.0.0.1:${(worker.address() as import('node:net').AddressInfo).port}`;
    const siteOptions = { getState: () => 'running' as const, getDaemonUrl: () => workerUrl, getWebUrl: () => null, getSite: () => site };
    const base = await startGateway({ ...siteOptions, version: 'test', resolveSite: () => siteOptions });
    const read = () => fetch(base + '/api/health', { headers: { Origin: site.origin, 'X-Pixflow-Site-Key': site.key } }).then(r => r.json());
    const status = await read();
    expect(status).toMatchObject({ ok: true, site: { key: site.key, url: site.url, origin: site.origin, label: site.label } });
    expect(status.site).not.toHaveProperty('dataDir');
    expect(status.site).not.toHaveProperty('syncRoot');
    worker.closeAllConnections();
    await new Promise<void>(resolve => worker.close(() => resolve()));
    expect(await read()).toMatchObject({ ok: false });
  });

  it('reports runtime failure and then recovers without restarting the gateway', async () => {
    const failed = await listenJsonServer({ ok: false });
    const healthy = await listenJsonServer({ ok: true, site: { key: 'recovered' } });
    let daemon = failed;
    const baseUrl = await startGateway({
      version: 'test', getState: () => 'running',
      getDaemonUrl: () => daemon, getWebUrl: () => null,
    });
    expect(await (await fetch(`${baseUrl}/api/health`)).json()).toMatchObject({ ok: false });
    daemon = healthy;
    expect(await (await fetch(`${baseUrl}/api/health`)).json()).toMatchObject({ ok: true, site: { key: 'recovered' } });
  });

  it('discards a health result from a runtime replaced during the request', async () => {
    let respond: (() => void) | undefined;
    const server = createServer((_req, res) => {
      respond = () => res.end(JSON.stringify({ ok: true, site: { key: 'old-site' } }));
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    let daemon: string | null = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const baseUrl = await startGateway({ version: 'test', getState: () => 'running', getDaemonUrl: () => daemon, getWebUrl: () => null });
    const pending = fetch(`${baseUrl}/api/health`);
    await vi.waitFor(() => expect(respond).toBeDefined());
    daemon = null;
    respond!();
    expect(await (await pending).json()).toMatchObject({ ok: false, site: null });
  });

  it('admits an explicit run after a concurrent idle release, without waking passive polling', async () => {
    const upstream = await listenJsonServer({ accepted: true });
    let sleeping = true;
    const acquire = vi.fn(async () => { sleeping = false; return () => {}; });
    const baseUrl = await startGateway({ version: 'test', getState: () => 'running',
      getDaemonUrl: () => upstream, getWebUrl: () => upstream,
      getRuntimeState: () => sleeping ? 'sleeping' : 'ready', acquire });
    expect((await fetch(`${baseUrl}/api/agents`)).status).toBe(409);
    expect(acquire).not.toHaveBeenCalled();
    const response = await fetch(`${baseUrl}/api/pixflow/direct-site/run-stream`, { method: 'POST', body: '{}' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: true });
    expect(acquire).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('closes active streams when the owned gateway shuts down', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: connected\n\n');
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const upstream = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const handle = await startPixflowBridgeHttpGateway({
      port: 0, version: 'test', getState: () => 'running',
      getDaemonUrl: () => upstream, getWebUrl: () => upstream,
    });
    const controller = new AbortController();
    let closed = false;
    try {
      const response = await fetch(`http://127.0.0.1:${handle.port}/api/events/stream`, { signal: controller.signal });
      await response.body!.getReader().read();
      void handle.close().then(() => { closed = true; });
      await vi.waitFor(() => expect(closed).toBe(true), { timeout: 600 });
    } finally {
      controller.abort();
      server.closeAllConnections();
      await handle.close();
    }
  });

  it('allows the six-viewport visual acceptance capture to outlive the ordinary API timeout', () => {
    expect(proxyTimeoutForPath(new URL('http://127.0.0.1/api/pixflow/visual-capture'))).toBeGreaterThanOrEqual(5 * 60_000);
    expect(proxyTimeoutForPath(new URL('http://127.0.0.1/api/pixflow/website-clone-source'))).toBeGreaterThanOrEqual(5 * 60_000);
  });

  it('lets bounded translation generation finish without extending ordinary API deadlines', () => {
    expect(proxyTimeoutForPath(new URL('http://127.0.0.1/api/agents/text'))).toBeGreaterThan(120_000);
    expect(proxyTimeoutForPath(new URL('http://127.0.0.1/api/projects'))).toBe(25_000);
  });

  it('replaces a verified legacy Pixflow daemon that still owns the gateway port', async () => {
    const legacy = await listenLegacyBridgeServer();

    const handle = await startPixflowBridgeHttpGateway({
      port: legacy.port,
      version: '1.0.12',
      getState: () => 'running',
      getDaemonUrl: () => null,
      getWebUrl: () => null,
    });
    handles.push(handle);

    const response = await fetch(`${legacy.baseUrl}/api/health`);
    const json = await response.json() as { product?: string; transport?: string };
    expect(legacy.shutdownRequests).toBe(1);
    expect(json).toMatchObject({
      product: 'pixflow-design-bridge',
      transport: 'tray-gateway',
    });
  });

  it('does not replace an unrelated service that owns the gateway port', async () => {
    const baseUrl = await listenJsonServer({ ok: true, product: 'unrelated-service' });
    const port = Number(new URL(baseUrl).port);

    await expect(startPixflowBridgeHttpGateway({
      port,
      version: '1.0.12',
      getState: () => 'running',
      getDaemonUrl: () => null,
      getWebUrl: () => null,
    })).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('reports the active tray site in health responses', async () => {
    const site = {
      dataDir: '/tmp/site',
      key: 'site-key-123',
      origin: 'https://example.test',
      syncRoot: '/tmp/site/sync',
      url: 'https://example.test',
      label: 'Example',
    };
    const baseUrl = await startGateway({
      version: '1.0.0',
      getState: () => 'running',
      getDaemonUrl: () => null,
      getWebUrl: () => null,
      getSite: () => site,
    });

    const response = await fetch(`${baseUrl}/api/health`);
    const json = await response.json() as { site?: { key?: string } | null };

    expect(json.site?.key).toBe(site.key);
  });

  it('prefers the daemon-confirmed site in health responses', async () => {
    const daemonUrl = await listenJsonServer({
      ok: true,
      site: {
        dataDir: '/tmp/daemon-site',
        key: 'daemon-site-123',
        origin: 'https://daemon.test',
        syncRoot: '/tmp/daemon-site/sync',
        url: 'https://daemon.test',
        label: 'Daemon',
      },
    });
    const baseUrl = await startGateway({
      version: '1.0.0',
      getState: () => 'running',
      getDaemonUrl: () => daemonUrl,
      getWebUrl: () => null,
      getSite: () => ({
        dataDir: '/tmp/tray-site',
        key: 'tray-site-123',
        origin: 'https://tray.test',
        syncRoot: '/tmp/tray-site/sync',
        url: 'https://tray.test',
        label: 'Tray',
      }),
    });

    const response = await fetch(`${baseUrl}/api/health`);
    const json = await response.json() as { site?: { key?: string } | null };

    expect(json.site?.key).toBe('daemon-site-123');
  });
});

it('allows authenticated steering to wait for a reply boundary', () => { expect(proxyTimeoutForPath(new URL('http://127.0.0.1/api/pixflow/direct-site/steer'))).toBe(240_000); });
it('uses the same steering budget in Workspace without widening unrelated routes', () => { expect(proxyTimeoutForPath(new URL('http://127.0.0.1/api/runs/test-run/steer'))).toBe(240_000); expect(proxyTimeoutForPath(new URL('http://127.0.0.1/api/runs/test-run/cancel'))).toBe(25_000); });

it.each(['ready','working','unavailable'] as const)('answers paired health from the managed process state (%s)', async state => {
  const site = { key: 'paired', origin: 'https://hosted.test', label: 'Staging', url: 'https://hosted.test', dataDir: '', syncRoot: '' };
  const worker = vi.fn(() => null);
  const options = { getState: () => 'running' as const, getSite: () => site, getDaemonUrl: worker, getWebUrl: () => null, getRuntimeState: () => state };
  const base = await startGateway({ ...options, version: 'test', resolveSite: () => options });
  const response = await fetch(base + '/api/health', { headers: { Origin: site.origin, 'X-Pixflow-Site-Key': site.key } });
  expect(await response.json()).toMatchObject({ ok: state !== 'unavailable', runtimeState: state, site: { key: site.key } });
  expect(worker).not.toHaveBeenCalled();
});

it('starts a Windows update only with a ticket from the paired WordPress origin or from the local CLI', async () => {
  const token = 'pfdirect_' + 'a'.repeat(64);
  const verify = vi.fn();
  let authorized = true;
  const wp = createServer((req, res) => {
    verify(req.method, new URL(req.url!, 'http://localhost').searchParams.get('rest_route'));
    expect(req.headers.authorization).toBe(`Bearer ${token}`);
    res.writeHead(authorized ? 200 : 403, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ authorized }));
    authorized = false;
  });
  servers.push(wp);
  await new Promise<void>(resolve => wp.listen(0, '127.0.0.1', resolve));
  const address = wp.address();
  if (!address || typeof address === 'string') throw new Error('No fixture address');
  const origin = `http://127.0.0.1:${address.port}`;
  const site = { key: 'site-one', origin, url: `${origin}/wordpress`, label: 'WordPress', dataDir: '', syncRoot: '' };
  const start = vi.fn(() => ({ state: 'checking' as const }));
  const baseOptions = { version: 'test', getState: () => 'running' as const, getDaemonUrl: () => null, getWebUrl: () => null };
  const gateway = await startGateway({
    ...baseOptions,
    resolveSite: (key, caller) => key === site.key && caller === origin ? { ...baseOptions, getSite: () => site } : null,
    windowsUpdate: { start, status: () => ({ state: 'idle' }), isInstalling: () => false },
  });
  const url = `${gateway}/api/pixflow/bridge-update`;
  const headers = { Origin: origin, 'X-Pixflow-Site-Key': site.key };
  const post = (initial: Record<string, string>) => fetch(url, { method: 'POST', headers: initial });
  expect((await post(headers)).status).toBe(403);
  expect((await post({ ...headers, Origin: 'https://other.test', Authorization: `Bearer ${token}` })).status).toBe(403);
  expect((await post({ ...headers, 'X-Pixflow-Local-Update': '1' })).status).toBe(403);
  expect(await (await fetch(url, { headers })).json()).toEqual({ state: 'idle' });
  expect(start).not.toHaveBeenCalled();
  const request = { ...headers, Authorization: `Bearer ${token}` };
  expect((await post(request)).status).toBe(202);
  expect((await post(request)).status).toBe(403);
  expect(verify).toHaveBeenCalledWith('POST', '/pixflow-design/v1/wp-admin/direct/bridge-update');
  expect((await post({ 'X-Pixflow-Local-Update': '1', 'Sec-Fetch-Site': 'same-origin' })).status).toBe(403);
  expect((await post({ 'X-Pixflow-Local-Update': '1' })).status).toBe(202);
  expect(start).toHaveBeenCalledTimes(2);
});

it('reports rejected access only to its site and preserves it across worker sleep until reauthorised', async () => {
  let rejected = true;
  let sleeping = false;
  const site = { key: 'one', origin: 'https://one.test', url: 'https://one.test', label: 'One', dataDir: '', syncRoot: '' };
  const proof = createServer((req, res) => {
    if (req.headers.origin !== site.origin || req.url !== '/api/pixflow/central-entitlement?observe=1') res.statusCode = 400;
    res.end(JSON.stringify({ valid: !rejected, pairingRejected: rejected, browserAdminUntil: 1000 }));
  });
  servers.push(proof);
  await new Promise<void>(resolve => proof.listen(0, '127.0.0.1', resolve));
  const upstream = 'http://127.0.0.1:' + (proof.address() as import('node:net').AddressInfo).port;
  const options = { getState: () => 'running' as const, getWebUrl: () => null,
    getDaemonUrl: () => sleeping ? null : upstream, getSite: () => site,
    getRuntimeState: () => sleeping ? 'sleeping' as const : 'ready' as const };
  const gateway = await startGateway({ ...options, version: 'test',
    resolveSite: (key, origin) => (!key || key === site.key) && origin === site.origin ? options : null });
  const read = async (origin = site.origin) => (await fetch(gateway + '/api/health?access=1',
    { headers: { Origin: origin, 'X-Pixflow-Site-Key': site.key } })).json();
  expect(await read()).toMatchObject({ ok: true, code: 'PIXFLOW_PAIRING_REJECTED' });
  const popup = () => fetch(gateway + '/api/health', { headers: { Origin: site.origin } });
  expect((await popup()).status).toBe(403);
  expect(await read()).not.toHaveProperty('browserAdminUntil');
  expect(await read('https://other.test')).toMatchObject({ code: 'PIXFLOW_SITE_NOT_CONNECTED' });
  sleeping = true;
  expect(await read()).toMatchObject({ code: 'PIXFLOW_PAIRING_REJECTED' });
  sleeping = false;
  rejected = false;
  expect(await read()).not.toHaveProperty('code');
  expect((await popup()).status).toBe(200);
});
