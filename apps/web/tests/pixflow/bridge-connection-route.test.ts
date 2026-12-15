import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import { bridgeConnectionRoute } from '../../src/pixflow/bridge-connection-route';

it('only labels a confirmed route, never cached presence, failures or pending connections', () => {
  for (const state of ['checking','missing','error','switching']) expect(bridgeConnectionRoute({state,running:true,connectionRoute:'chrome-extension'})).toBeNull();
  expect(bridgeConnectionRoute({state:'connected',running:true})).toBeNull();
  expect(bridgeConnectionRoute({state:'connected',running:true,error:'denied',connectionRoute:'direct'})).toBeNull();
  for (const connectionRoute of ['direct','chrome-extension'] as const) expect(bridgeConnectionRoute({state:'connected',running:true,connectionRoute})).toBe(connectionRoute);
});

it('distinguishes first pairing from a different active site and an offline Bridge without requesting a switch', async () => {
  for (const [payload, state] of [
    [{ok:true,site:null,code:'PIXFLOW_SITE_NOT_CONNECTED',canRestoreSite:false},'unpaired'],
    [{ok:true,site:{key:'another'}},'error'],
    [{ok:false,site:null,code:'PIXFLOW_SITE_NOT_CONNECTED'},'missing'],
  ] as const) {
    const dom = new JSDOM('<body/>',{url:'https://site.test',runScripts:'outside-only'});
    try {
      const win = dom.window as any;
      Object.defineProperty(win.document,'readyState',{value:'complete'});
      win.pixflowDesignAdminBridge={bridgeBaseUrl:'http://127.0.0.1:7456',siteHash:'site'};
      const calls: string[] = [];
      win.fetch=async (url:string) => {
        calls.push(url);
        return {ok:true, headers:{get:()=>null}, json:async()=>payload};
      };
      win.eval(readFileSync(resolve(import.meta.dirname,'../../../../wordpress/assets/admin/bridge-status.js'),'utf8'));
      win.dispatchEvent(new win.Event('pageshow'));
      await new Promise(r=>setTimeout(r,20));
      expect(win.pixflowDesignBridgeStatus).toMatchObject({state,running:false});
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every(url=>url.includes('/api/health'))).toBe(true);
      if (state==='unpaired') expect(win.pixflowDesignBridgeStatus.error).toMatch(/connect this site/i);
    } finally {dom.window.close();}
  }
});

it('publishes route changes even when health/version are unchanged and clears failed routes', async () => {
  const dom = new JSDOM('<body/>',{url:'https://site.test',runScripts:'outside-only'});
  try {
    const win = dom.window as any;
    Object.defineProperty(win.document,'readyState',{value:'complete'});
    win.pixflowDesignAdminBridge={bridgeBaseUrl:'http://127.0.0.1:7456',siteHash:'site'};
    let route='direct', failed=false;
    win.fetch=async()=>{if(failed)throw new Error('offline');return {ok:true,headers:{get:()=>route==='chrome-extension'?route:null},json:async()=>({ok:true,version:'2.1.1',site:{key:'site'}})};};
    win.eval(readFileSync(resolve(import.meta.dirname,'../../../../wordpress/assets/admin/bridge-status.js'),'utf8'));
    const probe=async()=>{win.dispatchEvent(new win.CustomEvent('pixflow-design:bridge-reconnect-request'));await new Promise(r=>setTimeout(r,20));};
    await probe();expect(win.pixflowDesignBridgeStatus.connectionRoute).toBe('direct');
    route='chrome-extension';await probe();expect(win.pixflowDesignBridgeStatus.connectionRoute).toBe('chrome-extension');
    route='unknown';win.__PIXFLOW_NATIVE_PROTOTYPE__=true;await probe();expect(win.pixflowDesignBridgeStatus.connectionRoute).toBe('');
    failed=true;await probe();expect(win.pixflowDesignBridgeStatus.connectionRoute).toBe('');
  } finally {dom.window.close();}
});

it('keeps the open Bridge popover in sync without duplicating the route or retaining a stale label', () => {
  const dom=new JSDOM('<body/>',{url:'https://site.test',runScripts:'outside-only',pretendToBeVisual:true});
  try {
    const win=dom.window as any;
    win.eval(readFileSync(resolve(import.meta.dirname,'../../../../wordpress/assets/pixflow-design-floating-panel.js'),'utf8'));
    const status={state:'connected',running:true,connectionRoute:'direct'};
    win.pixflowDesignBridgeStatus=status;
    const control=win.PixflowDesignFloatingPanel.createBridgeStatusControl({initialStatus:status});
    win.document.body.appendChild(control);
    control.querySelector('button').click();
    const route=win.document.querySelector('[data-bridge-route]');
    expect(route.textContent).toBe('Connected directly');
    win.dispatchEvent(new win.CustomEvent('pixflow-design:bridge-status',{detail:{...status,connectionRoute:'chrome-extension'}}));
    expect(route.textContent).toBe('Connected via Chrome extension');
    expect(win.document.querySelectorAll('[data-bridge-route]')).toHaveLength(1);
    win.dispatchEvent(new win.CustomEvent('pixflow-design:bridge-status',{detail:{state:'unpaired',running:true}}));
    expect(route.hidden).toBe(true);
    expect(control.textContent).toContain('Connect this site');
    expect(control.dataset.state).toBe('disconnected');
    win.dispatchEvent(new win.CustomEvent('pixflow-design:bridge-status',{detail:{state:'missing',running:false}}));
    expect(route.hidden).toBe(true);
    control.destroy();
  } finally {dom.window.close();}
});

it('preserves entitlement synchronization when connecting after a site switch', async () => {
  const dom = new JSDOM('<body/>', { url: 'https://site.test', runScripts: 'outside-only' });
  try {
    const win = dom.window as any;
    Object.defineProperty(win.document, 'readyState', { value: 'complete' });
    win.pixflowDesignAdminBridge = { bridgeBaseUrl: 'http://127.0.0.1:7456', siteHash: 'site', restBaseUrl: 'https://site.test/wp-json/pixflow', siteOrigin: 'https://site.test' };
    let switched = false, entitlementSynced = false;
    win.fetch = async (url: string) => {
      let payload: unknown;
      if (url.endsWith('/pixflow/site-context/switch')) { switched = true; payload = { ok: true, status: 'claimed' }; }
      else if (url.endsWith('/license/status')) payload = { license: { valid: true }, bridge_entitlement: { token: 'synthetic-test-token' } };
      else if (url.endsWith('/pixflow/license-entitlement')) { entitlementSynced = true; payload = { ok: true }; }
      else payload = { ok: true, version: '2.1.1', site: { key: switched ? 'site' : 'other' } };
      return { ok: true, headers: { get: () => null }, json: async () => payload };
    };
    win.eval(readFileSync(resolve(import.meta.dirname, '../../../../wordpress/assets/admin/bridge-status.js'), 'utf8'));
    await new Promise(r => setTimeout(r, 60));
    win.dispatchEvent(new win.CustomEvent('pixflow-design:bridge-reconnect-request'));
    await new Promise(r => setTimeout(r, 60));
    expect(entitlementSynced).toBe(true);
    expect(win.pixflowDesignBridgeStatus.state).toBe('connected');
    expect(win.pixflowDesignBridgeStatus.connectionRoute).toBe('direct');
  } finally { dom.window.close(); }
});

it('separates cached and detected Bridge updates from background reconnects and queued probes', async () => {
  const dom = new JSDOM('<body/>', { url: 'https://site.test', runScripts: 'outside-only' });
  try {
    const win = dom.window as any;
    Object.defineProperty(win.document, 'readyState', { value: 'complete' });
    Object.defineProperty(win.navigator, 'platform', { value: 'Win32' });
    const download = 'https://site.test/wp-admin/admin-post.php?action=pixflow_download_windows_bridge';
    win.pixflowDesignAdminBridge = { siteHash: 'site', bridgeRequiredVersion: '2.3.3', bridgeBaseUrl: 'http://127.0.0.1:7456', bridgeInstallWindowsUrl: download };
    win.localStorage.setItem('pixflow-design:bridge-preconnect:site', JSON.stringify({ checkedAt: Date.now(), state: 'update', version: '2.2.0' }));
    const opened: string[] = [];
    win.open = (url: string) => opened.push(url);
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    win.fetch = async () => {
      await gate;
      return { ok: true, headers: { get: () => null }, json: async () => ({ ok: true, version: '2.2.0', site: { key: 'site' } }) };
    };
    for (const asset of ['pixflow-design-floating-panel.js', 'admin/bridge-status.js']) {
      win.eval(readFileSync(resolve(import.meta.dirname, '../../../../wordpress/assets', asset), 'utf8'));
    }
    expect(win.pixflowDesignBridgeStatus.state).toBe('update');
    for (const source of ['native-extension', 'license-pairing', 'native-extension']) {
      win.dispatchEvent(new win.CustomEvent('pixflow-design:bridge-reconnect-request', { detail: { source } }));
    }
    finish();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(win.pixflowDesignBridgeStatus.state).toBe('update');
    expect(opened).toEqual([]);
    const control = win.PixflowDesignFloatingPanel.createBridgeStatusControl({ initialStatus: win.pixflowDesignBridgeStatus });
    control.querySelector('.pixflow-agent-bridge-status__reconnect').click();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toBe(download);
    control.destroy();
  } finally { dom.window.close(); }
});

it('drops the connected label on rejection and keeps the revoked state on reload', async () => {
  const dom = new JSDOM('<body/>', { url: 'https://site.test', runScripts: 'outside-only', pretendToBeVisual: true });
  try {
    const win = dom.window as any;
    Object.defineProperty(win.document, 'readyState', { value: 'complete' });
    win.pixflowDesignAdminBridge = { bridgeBaseUrl: 'http://127.0.0.1:7456', siteHash: 'site' };
    const cache = 'pixflow-design:bridge-preconnect:site';
    win.localStorage.setItem(cache, JSON.stringify({ state: 'connected', checkedAt: Date.now() }));
    win.fetch = async () => Response.json({ ok: true, site: { key: 'site' }, code: 'PIXFLOW_PAIRING_REJECTED' });
    const source = readFileSync(resolve(import.meta.dirname, '../../../../wordpress/assets/admin/bridge-status.js'), 'utf8');
    win.eval(source);
    expect(win.pixflowDesignBridgeStatus.state).not.toBe('connected');
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(win.pixflowDesignBridgeStatus).toMatchObject({ state: 'revoked', running: false, connectionRoute: '' });
    expect(JSON.parse(win.localStorage.getItem(cache)).state).toBe('revoked');
    win.eval(source);
    expect(win.pixflowDesignBridgeStatus.state).toBe('revoked');
  } finally { dom.window.close(); }
});

it('keeps current-site access separate from worker readiness across revocation and reconnect', async () => {
  const dom = new JSDOM('<body/>', { url: 'https://site.test', runScripts: 'outside-only', pretendToBeVisual: true });
  try {
    const win = dom.window as any;
    win.pixflowDesignAdminBridge = { siteHash: 'site' };
    win.pixflowDesignBridgeStatus = { state: 'revoked' };
    win.fetch = async () => Response.json({ sites: ['site', 'other'].map(key => ({ key, state: 'ready', url: 'https://' + key + '.test' })) });
    win.eval(readFileSync(resolve(import.meta.dirname, '../../../../wordpress/assets/pixflow-design-floating-panel.js'), 'utf8'));
    const control = win.PixflowDesignFloatingPanel.createBridgeStatusControl({});
    win.document.body.append(control);
    control.querySelector('.pixflow-agent-bridge-status__identity').click();
    await new Promise(resolve => setTimeout(resolve, 40));
    const [own, other] = win.document.querySelectorAll('.pixflow-bridge-sites__site');
    const change = (state: string) => {
      win.pixflowDesignBridgeStatus = { state };
      win.dispatchEvent(new win.CustomEvent('pixflow-design:bridge-status', { detail: { state } }));
    };
    expect(own.querySelector('.pixflow-bridge-sites__state').textContent).toBe('Bridge disconnected');
    expect(own.querySelector('button').hidden).toBe(true);
    expect(other.querySelector('.pixflow-bridge-sites__state').textContent).toBe('Connected');
    change('connected');
    expect(own.querySelector('button').hidden).toBe(false);
    expect(own.querySelector('.pixflow-bridge-sites__state').textContent).toBe('Connected');
    change('revoked');
    expect(own.querySelector('button').hidden).toBe(true);
    expect(other.querySelector('button').hidden).toBe(false);
    control.destroy();
  } finally { dom.window.close(); }
});
