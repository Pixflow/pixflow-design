import { beginProviderDiscovery, getProviderDiscoveryState } from './provider-discovery-state';
import type { AgentInfo, AppConfig } from '../types';
import { getPixflowWordPressConfig } from './wordpress-context';
import { fetchWithBridgeAccess } from './browser-access';

type PixflowBridgeConfigSource = {
  bridgeBaseUrl?: string;
  bridgeRequiredVersion?: string;
  siteHash?: string;
  siteLabel?: string;
  siteOrigin?: string;
  siteUrl?: string;
  runtime?: string;
  runtimeMode?: string;
};

declare global {
  interface Window {
    __PIXFLOW_DESIGN_NATIVE_FETCH__?: typeof window.fetch;
  }
}

export type PixflowOptionalBridgeHealth = {
  available: boolean;
  runtimeState?: string;
  version?: string;
  requiredVersion?: string;
  status: 'ready' | 'missing' | 'error' | 'unpaired' | 'restorable' | 'revoked';
  windowsUpdate?: boolean;
  error?: string;
};

type BridgeAppConfigResponse = {
  config?: Partial<AppConfig>;
};

type BridgeAgentsResponse = {
  agents?: AgentInfo[];
};

type PublishedBridgeStatus = {
  checked?: boolean;
  running?: boolean;
  state?: string;
  status?: string;
  updateRequired?: boolean;
  version?: string;
  siteMismatch?: boolean;
};

export const PIXFLOW_OPTIONAL_BRIDGE_UNAVAILABLE_MESSAGE =
  'Pixflow Design Bridge disconnected. Restart Bridge, then rescan Local CLI settings. API and BYOK features can continue without Bridge.';
export const PIXFLOW_OPTIONAL_BRIDGE_LOOPBACK_BLOCKED_MESSAGE =
  'The browser reported that local access to Pixflow Design Bridge is blocked. Allow Apps on device or local network access in this site\'s browser permissions, then rescan Local CLI.';

export class PixflowProviderScanIncompleteError extends Error {}

function isRequestTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

export class PixflowOptionalBridgeUnavailableError extends Error {
  cause?: unknown;

  constructor(message = PIXFLOW_OPTIONAL_BRIDGE_UNAVAILABLE_MESSAGE, cause?: unknown) {
    super(message);
    this.name = 'PixflowOptionalBridgeUnavailableError';
    this.cause = cause;
  }
}

export class PixflowOptionalBridgeLoopbackAccessError extends PixflowOptionalBridgeUnavailableError {
  constructor(message = PIXFLOW_OPTIONAL_BRIDGE_LOOPBACK_BLOCKED_MESSAGE, cause?: unknown) {
    super(message, cause);
    this.name = 'PixflowOptionalBridgeLoopbackAccessError';
  }
}

let cachedHealth: {
  checkedAt: number;
  value: PixflowOptionalBridgeHealth;
} | null = null;

const HEALTH_CACHE_MS = 30_000;
const SITE_HEALTH_TIMEOUT_MS = 5_500;
const BRIDGE_RESTART_GRACE_MS = 12_000;
const BRIDGE_RESTART_POLL_MS = 500;
const HEALTH_FAILURE_CACHE_MS = 2_000;
const AGENTS_CACHE_MS = 60_000;
const PERSISTED_AGENTS_CACHE_TTL_MS = 24 * 60 * 60_000;
const AGENTS_CACHE_STORAGE_PREFIX = 'pixflow-design:bridge-agents:v1:';

let cachedAgents: {
  checkedAt: number;
  value: AgentInfo[];
} | null = null;
let agentsRequest: Promise<AgentInfo[]> | null = null;
const siteContextEnsureRequests = new Map<boolean, Promise<void>>();

const PIXFLOW_RETIRED_AGENT_IDS = new Set(['amr', 'gemini']);

export function isPixflowSupportedCliAgent(agent: Pick<AgentInfo, 'id'>): boolean {
  return !PIXFLOW_RETIRED_AGENT_IDS.has(String(agent.id || '').trim().toLowerCase());
}

function filterPixflowSupportedCliAgents(agents: AgentInfo[]): AgentInfo[] {
  return agents.filter(isPixflowSupportedCliAgent);
}

function readBridgeConfig(): PixflowBridgeConfigSource | null {
  return getPixflowWordPressConfig() ?? null;
}

export function readPublishedBridgeStatus(): PublishedBridgeStatus | null {
  if (typeof window === 'undefined') return null;
  const read = (target: Window): PublishedBridgeStatus | null => {
    try {
      const scopedWindow = target as Window & {
        pixflowDesignBridgeStatus?: unknown;
        pixflowDesignStartupStatus?: unknown;
      };
      const value = scopedWindow.pixflowDesignBridgeStatus;
      const startup = scopedWindow.pixflowDesignStartupStatus;
      const startupBridge = startup && typeof startup === 'object'
        ? (startup as { bridge?: unknown }).bridge
        : null;
      if (startupBridge && typeof startupBridge === 'object') {
        return {
          ...(startupBridge as PublishedBridgeStatus),
          ...(value && typeof value === 'object' ? value as PublishedBridgeStatus : {}),
        };
      }
      return value && typeof value === 'object' ? value as PublishedBridgeStatus : null;
    } catch {
      return null;
    }
  };

  const candidates: Window[] = [];
  const add = (candidate: Window | null | undefined) => {
    if (!candidate || candidates.includes(candidate)) return;
    candidates.push(candidate);
  };
  add(window);
  try { add(window.parent); } catch { /* cross-origin parent */ }
  try { add(window.top); } catch { /* cross-origin top */ }
  for (const candidate of candidates) {
    const value = read(candidate);
    if (value) return value;
  }
  return null;
}

/**
 * Optional Bridge calls stay dormant until the WordPress host has published a
 * connected health state. Explicit user rescans pass `force` and may probe.
 */
export function pixflowOptionalBridgeCanRequest(force = false): boolean {
  if (force || !readBridgeConfig()) return true;
  const status = readPublishedBridgeStatus();
  if (!status) return false;
  return status.siteMismatch !== true
    && (
      status.running === true
      || status.state === 'connected'
      || status.status === 'connected'
      // An outdated Bridge is still reachable. Allowing the probe through is
      // important so Settings can display its installed version and the UI can
      // tell the user to update rather than incorrectly calling it missing.
      || status.state === 'update'
      || status.status === 'update'
      || status.updateRequired === true
    );
}

function agentsCacheStorageKey(): string {
  const siteKey = String(
    readBridgeConfig()?.siteHash
      || (typeof window !== 'undefined' ? window.location.origin : 'site'),
  ).trim() || 'site';
  return `${AGENTS_CACHE_STORAGE_PREFIX}${encodeURIComponent(siteKey)}`;
}

function readPersistedAgentsCache(): { checkedAt: number; value: AgentInfo[] } | null {
  if (typeof window === 'undefined') return null;
  const storages: Storage[] = [];
  try {
    if (window.localStorage) storages.push(window.localStorage);
  } catch {
    // Storage is optional in locked-down admin tabs.
  }
  try {
    if (window.sessionStorage) storages.push(window.sessionStorage);
  } catch {
    // Storage is optional in locked-down admin tabs.
  }

  for (const storage of storages) {
    try {
      const raw = storage.getItem(agentsCacheStorageKey());
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { checkedAt?: unknown; value?: unknown };
      const checkedAt = Number(parsed?.checkedAt || 0);
      if (!checkedAt || Date.now() - checkedAt > PERSISTED_AGENTS_CACHE_TTL_MS) continue;
      if (!Array.isArray(parsed?.value)) continue;
      return { checkedAt, value: filterPixflowSupportedCliAgents(parsed.value as AgentInfo[]) };
    } catch {
      // Ignore malformed or inaccessible cache entries.
    }
  }
  return null;
}

function persistAgentsCache(value: AgentInfo[], checkedAt = Date.now()): void {
  if (typeof window === 'undefined') return;
  const serialized = JSON.stringify({ checkedAt, value });
  try {
    window.localStorage.setItem(agentsCacheStorageKey(), serialized);
  } catch {
    // The in-memory cache remains the source of truth when storage is full.
  }
  try {
    window.sessionStorage.setItem(agentsCacheStorageKey(), serialized);
  } catch {
    // Session storage is only an optional same-tab handoff.
  }
}

function hydratePersistedAgentsCache(): void {
  if (cachedAgents) return;
  const persisted = readPersistedAgentsCache();
  if (persisted) cachedAgents = persisted;
}

export function readCachedPixflowOptionalBridgeAgents(): AgentInfo[] {
  hydratePersistedAgentsCache();
  return cachedAgents?.value ?? [];
}

export function getPixflowOptionalBridgeBaseUrl(): string {
  const configured = readBridgeConfig()?.bridgeBaseUrl;
  return String(configured || 'http://127.0.0.1:7456').replace(/\/+$/, '');
}

export function pixflowOptionalBridgeApiUrl(path: string): string {
  return `${getPixflowOptionalBridgeBaseUrl()}/api/${path.replace(/^\/+/, '')}`;
}

export function isPixflowOptionalBridgeUnavailableError(error: unknown): boolean {
  if (error instanceof PixflowOptionalBridgeUnavailableError) return true;
  if (!(error instanceof Error)) return false;
  const message = String(error.message || '').toLowerCase();
  return error.name === 'AbortError'
    || message.includes('failed to fetch')
    || message.includes('networkerror')
    || message.includes('load failed')
    || message.includes('connection refused')
    || message.includes('bridge disconnected')
    || message.includes('bridge is not running');
}

export function isPixflowIntentionalAbort(error: unknown, signal?: AbortSignal | null): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === 'AbortError');
}

/** Only explicit local-access policy evidence justifies a blocked-permission diagnosis.
 * Fetch deliberately hides network/CORS failure details; a localhost URL alone is not evidence.
 */
export function isPixflowOptionalBridgeLoopbackAccessError(error: unknown): boolean {
  if (error instanceof PixflowOptionalBridgeLoopbackAccessError) return true;
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return error.name === 'PixflowOptionalBridgeLoopbackAccessError'
    || (/(local network|private network|loopback|address space|apps on device)/.test(message)
      && /(blocked|denied|not allowed)/.test(message));
}

export function normalizePixflowOptionalBridgeError(error: unknown): Error {
  if (error instanceof PixflowOptionalBridgeUnavailableError) return error;
  if (isPixflowOptionalBridgeLoopbackAccessError(error)) {
    return new PixflowOptionalBridgeLoopbackAccessError(PIXFLOW_OPTIONAL_BRIDGE_LOOPBACK_BLOCKED_MESSAGE, error);
  }
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return new PixflowOptionalBridgeUnavailableError('The Pixflow Design Bridge request timed out. Check Bridge status and rescan Local CLI. A timeout does not confirm whether an action completed; check the current chat or page before retrying an edit.', error);
    }
    if (/connection[ _]refused/.test(message)) {
      return new PixflowOptionalBridgeUnavailableError('The connection to Pixflow Design Bridge was refused. Open Bridge and check that its address and port match Local CLI settings, then rescan.', error);
    }
    if (/failed to fetch|load failed|networkerror/.test(message)) {
      return new PixflowOptionalBridgeUnavailableError('Pixflow could not reach Design Bridge. The browser cannot determine the cause. Check that Bridge is running and its address and port match Local CLI settings, then rescan. If it remains unreachable, check the local-network permission and browser or security-software restrictions.', error);
    }
  }
  if (isPixflowOptionalBridgeUnavailableError(error)) {
    return new PixflowOptionalBridgeUnavailableError(PIXFLOW_OPTIONAL_BRIDGE_UNAVAILABLE_MESSAGE, error);
  }
  return error instanceof Error ? error : new Error(String(error || 'Pixflow Design Bridge request failed.'));
}

export function notifyPixflowOptionalBridgeDisconnected(error?: unknown): void {
  if (typeof window === 'undefined') return;
  const normalized = error
    ? normalizePixflowOptionalBridgeError(error)
    : new PixflowOptionalBridgeUnavailableError();
  const loopbackBlocked = normalized instanceof PixflowOptionalBridgeLoopbackAccessError;
  window.dispatchEvent(new CustomEvent('pixflow-design:optional-bridge-disconnected', {
    detail: {
      kind: loopbackBlocked ? 'loopback-blocked' : 'unavailable',
      message: normalized.message || PIXFLOW_OPTIONAL_BRIDGE_UNAVAILABLE_MESSAGE,
      error: error instanceof Error ? error.message : error ? String(error) : '',
    },
  }));
}

let connectivityCheck: Promise<PixflowOptionalBridgeHealth> | null = null;

/** Endpoint failure is not a connection-state verdict; health owns that state. */
export async function confirmPixflowOptionalBridgeConnectivity(error: unknown): Promise<void> {
  if (!(normalizePixflowOptionalBridgeError(error) instanceof PixflowOptionalBridgeUnavailableError)) return;
  connectivityCheck ??= probePixflowOptionalBridge({ force: true }).finally(() => { connectivityCheck = null; });
  await connectivityCheck;
}

export function pixflowOptionalBridgeSiteHeaders(initial: HeadersInit = {}): Headers {
  const headers = new Headers(initial);
  const siteKey = String(readBridgeConfig()?.siteHash || '').trim();
  if (siteKey) headers.set('X-Pixflow-Site-Key', siteKey);
  return headers;
}

function requestWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 3_500): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = init.signal;
  const abortFromExternal = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
  }
  const bridgeFetch = window.__PIXFLOW_DESIGN_NATIVE_FETCH__ ?? window.fetch.bind(window);
  const headers = pixflowOptionalBridgeSiteHeaders(init.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return fetchWithBridgeAccess(bridgeFetch, getPixflowWordPressConfig(), url, {
    ...init,
    cache: 'no-store',
    signal: controller.signal,
    targetAddressSpace: 'loopback',
    headers,
  } as RequestInit).catch(async (error) => {
    // Closing a dialog or cancelling a run only cancels that request.
    if (externalSignal?.aborted) throw error;
    const normalized = normalizePixflowOptionalBridgeError(error);
    if (normalized instanceof PixflowOptionalBridgeUnavailableError) {
      if (url === pixflowOptionalBridgeApiUrl('health')) {
        if (!isRequestTimeout(error) || !cachedHealth?.value.available) {
          notifyPixflowOptionalBridgeDisconnected(error);
        }
      } else {
        // A slow endpoint or endpoint-specific CORS failure is not proof that
        // the Bridge is offline. Health owns the shared connection state.
        await confirmPixflowOptionalBridgeConnectivity(error);
      }
    }
    throw normalized;
  }).finally(() => {
    window.clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abortFromExternal);
  });
}

function refreshFailedProvidersAfterReconnect(): void {
  if (getProviderDiscoveryState().phase !== 'error') return;
  // Keep the saved choices visible while a real discovery replaces the stale
  // failure. Discovery publishes 'refreshing' synchronously, coalescing callers.
  void fetchPixflowOptionalBridgeAgents({ force: true }).catch(() => undefined);
}

export async function ensurePixflowOptionalBridgeSiteContext(options?: {
  timeoutMs?: number;
  allowSiteSwitch?: boolean;
}): Promise<void> {
  const allowSiteSwitch=options?.allowSiteSwitch!==false;
  const pending=siteContextEnsureRequests.get(allowSiteSwitch);
  if(pending)return pending;
  const config = readBridgeConfig();
  const siteKey = String(config?.siteHash || '').trim();
  if (!siteKey) return;

  const request = (async () => {
    const defaultTimeoutMs = allowSiteSwitch ? 90_000 : 45_000;
    const timeoutMs = Math.max(5_000, Math.min(defaultTimeoutMs, Number(options?.timeoutMs || defaultTimeoutMs)));
    const startedAt = Date.now();
    type SiteReadiness = { code?: string; canRestoreSite?:boolean; ok?: boolean; state?: string; runtimeState?: string; site?: { key?: string } };
    // Selection can be published before the replacement runtime is listening.
    // Older daemons omit readiness fields; an explicit negative is never ready.
    const isReady = (value: SiteReadiness) => String(value?.site?.key || '') === siteKey
      && value.ok !== false && (!value.state || value.state === 'running')
      && !['sleeping', 'waking', 'releasing', 'unavailable'].includes(value.runtimeState || '');
    const publishRuntime = (state: string) => window.dispatchEvent(new CustomEvent('pixflow-design:bridge-runtime-state', { detail: { state } }));
    const restartDeadline = startedAt + Math.min(timeoutMs, BRIDGE_RESTART_GRACE_MS);
    let health: SiteReadiness;
    for (;;) {
      try {
        health = await pixflowOptionalBridgeJson<SiteReadiness>('health', {}, {
          timeoutMs: Math.max(1, Math.min(SITE_HEALTH_TIMEOUT_MS, restartDeadline - Date.now())),
        });
        break;
      } catch (error) {
        // The first read can reach a stopping process or an unbound port. Wait
        // for the same configured Bridge before authorizing or sending any work.
        const temporary = error instanceof PixflowOptionalBridgeUnavailableError
          && !(error instanceof PixflowOptionalBridgeLoopbackAccessError);
        if (!temporary || Date.now() >= restartDeadline) throw error;
        publishRuntime('waking');
        await new Promise(resolve => window.setTimeout(resolve, Math.min(BRIDGE_RESTART_POLL_MS, restartDeadline - Date.now())));
      }
    }
    publishRuntime(health.runtimeState || 'ready');
    if (isReady(health)) {
      if (health.code !== 'PIXFLOW_PAIRING_REJECTED') refreshFailedProvidersAfterReconnect();
      return;
    }
    if (!allowSiteSwitch && health.runtimeState === 'sleeping') return;
    if(!allowSiteSwitch && health.site?.key!==siteKey && (health.site?.key || health.canRestoreSite === false)) {
      throw new PixflowOptionalBridgeUnavailableError('Bridge is connected to another site. Send a request or choose Reconnect to switch to this site.');
    }

    if (String(health?.site?.key || '') !== siteKey || ['sleeping', 'releasing', 'unavailable'].includes(health.runtimeState || '')) {
    publishRuntime('waking');
    const switched = await pixflowOptionalBridgeJson<{ok?: boolean; error?: string}>('pixflow/site-context/switch', {
      method: 'POST',
      body: JSON.stringify({
        siteKey,
        restoreOnly: !allowSiteSwitch,
        siteUrl: String(config?.siteUrl || ''),
        siteOrigin: String(config?.siteOrigin || ''),
        siteLabel: String(config?.siteLabel || ''),
      }),
    }, { timeoutMs: Math.max(1, timeoutMs - (Date.now() - startedAt)) });
    if (switched?.ok === false) {
      throw new PixflowOptionalBridgeUnavailableError(switched.error || 'Open the Pixflow Bridge extension and choose Connect this site.');
    }
    }

    while (Date.now() - startedAt < timeoutMs) {
      await new Promise((resolve) => window.setTimeout(resolve, 300));
      try {
        const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
        const next = await pixflowOptionalBridgeJson<SiteReadiness>('health', {}, {
          timeoutMs: Math.min(SITE_HEALTH_TIMEOUT_MS, remainingMs),
        });
        if (isReady(next)) {
          publishRuntime('ready');
          cachedHealth = null;
          if (next.code !== 'PIXFLOW_PAIRING_REJECTED') refreshFailedProvidersAfterReconnect();
          return;
        }
      } catch {
        // A packaged site switch restarts the daemon. Temporary connection
        // failures are expected until the target site's instance is healthy.
      }
    }
    throw new PixflowOptionalBridgeUnavailableError(
      'Pixflow Design Bridge could not connect to this WordPress site before the request started.',
    );
  })().catch(error => {
    window.dispatchEvent(new CustomEvent('pixflow-design:bridge-runtime-state', { detail: { state: 'unavailable' } }));
    throw error;
  }).finally(() => {
    siteContextEnsureRequests.delete(allowSiteSwitch);
  });

  siteContextEnsureRequests.set(allowSiteSwitch,request);
  return request;
}

export function pixflowOptionalBridgeFetch(
  path: string,
  init: RequestInit = {},
  options?: { timeoutMs?: number },
): Promise<Response> {
  return requestWithTimeout(pixflowOptionalBridgeApiUrl(path), init, options?.timeoutMs);
}

export class PixflowBridgeLicenseError extends Error {}

// Concurrent panel requests share the same site authorization exchange.
let entitlementRecovery: Promise<void> | null = null;

export async function pixflowOptionalBridgeJson<T>(
  path: string,
  init: RequestInit = {},
  options?: { timeoutMs?: number },
): Promise<T> {
  let response = await requestWithTimeout(
    pixflowOptionalBridgeApiUrl(path),
    init,
    options?.timeoutMs,
  );
  if (!response.ok) {
    if (response.status === 403) {
      const detail = await response.json().catch(() => null) as {message?: string; error?: {code?: string; message?: string} | string} | null;
      if (typeof detail?.error === 'object' && detail.error?.code === 'PIXFLOW_CENTRAL_ENTITLEMENT_REQUIRED') {
        try {
          entitlementRecovery ??= import('./license')
            .then(({ ensurePixflowLicenseEntitlement }) => ensurePixflowLicenseEntitlement({allowSiteSwitch:false}))
            .finally(() => { entitlementRecovery = null; });
          await entitlementRecovery;
          // This rejection occurs before the protected handler runs. Retry
          // exactly once after normal installation-bound authorization.
          response = await requestWithTimeout(pixflowOptionalBridgeApiUrl(path), init, options?.timeoutMs);
          if (response.ok) return response.json() as Promise<T>;
        } catch (error) {
          throw new PixflowBridgeLicenseError(`Pixflow Design license: ${error instanceof Error ? error.message : 'Automatic bridge pairing failed.'}`);
        }
        await response.body?.cancel();
        throw new PixflowBridgeLicenseError('Pixflow Design license authorization failed after automatic bridge pairing. Check License settings.');
      }
      const message = detail?.message || (typeof detail?.error === 'string' ? detail.error : detail?.error?.message);
      throw Object.assign(new Error(message || 'Pixflow Design Bridge returned HTTP 403'), { status: 403 });
    }
    const detail = await response.json().catch(() => null) as {message?:unknown;error?:unknown} | null;
    const nested = detail?.error && typeof detail.error === 'object' ? (detail.error as {message?:unknown}).message : detail?.error;
    const message = typeof detail?.message === 'string' ? detail.message : typeof nested === 'string' ? nested : '';
    // Callers can distinguish an unsupported endpoint from transport or authorization failures.
    throw Object.assign(new Error(message || `Pixflow Design Bridge returned HTTP ${response.status}`), { status: response.status });
  }
  return response.json() as Promise<T>;
}

export async function probePixflowOptionalBridge(options?: {
  force?: boolean;
  timeoutMs?: number;
}): Promise<PixflowOptionalBridgeHealth> {
  if (!options?.force && readPublishedBridgeStatus()?.state === 'revoked') {
    return { available: false, status: 'revoked' };
  }
  if (!pixflowOptionalBridgeCanRequest(options?.force === true)) {
    return cachedHealth?.value ?? {
      available: false,
      requiredVersion: readBridgeConfig()?.bridgeRequiredVersion,
      status: 'missing',
      error: PIXFLOW_OPTIONAL_BRIDGE_UNAVAILABLE_MESSAGE,
    };
  }
  const now = Date.now();
  const healthCacheMs = cachedHealth?.value.available ? HEALTH_CACHE_MS : HEALTH_FAILURE_CACHE_MS;
  if (!options?.force && cachedHealth && now - cachedHealth.checkedAt < healthCacheMs) {
    return cachedHealth.value;
  }

  try {
    const response = await requestWithTimeout(
      pixflowOptionalBridgeApiUrl('health'),
      {},
      options?.timeoutMs ?? SITE_HEALTH_TIMEOUT_MS,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = (await response.json()) as { ok?: boolean; code?: string; error?: string; version?: string; runtimeState?: string; windowsUpdate?: boolean; canRestoreSite?: boolean };
    if (json.code === 'PIXFLOW_PAIRING_REJECTED') {
      const value: PixflowOptionalBridgeHealth = { available: false, status: 'revoked' };
      cachedHealth = { checkedAt: Date.now(), value };
      return value;
    }
    if (json.code === 'PIXFLOW_SITE_NOT_CONNECTED' && json.ok !== false) {
      const value: PixflowOptionalBridgeHealth = { available: false, status: json.canRestoreSite === true ? 'restorable' : 'unpaired', error: json.error };
      cachedHealth = { checkedAt: Date.now(), value };
      return value;
    }
    if (json.ok === false) {
      throw new Error(json.error || PIXFLOW_OPTIONAL_BRIDGE_UNAVAILABLE_MESSAGE);
    }
    if (json.runtimeState) window.dispatchEvent(new CustomEvent('pixflow-design:bridge-runtime-state', { detail: { state: json.runtimeState } }));
    const value: PixflowOptionalBridgeHealth = {
      available: true,
      runtimeState: json.runtimeState,
      version: json.version,
      ...(json.windowsUpdate === true ? { windowsUpdate: true } : {}),
      requiredVersion: readBridgeConfig()?.bridgeRequiredVersion,
      status: 'ready',
    };
    cachedHealth = { checkedAt: Date.now(), value };
    return value;
  } catch (error) {
    if (error instanceof PixflowOptionalBridgeUnavailableError && isRequestTimeout(error.cause)
      && cachedHealth?.value.available) {
      // Cache expiry schedules a fresh check; it is not evidence of a lost
      // connection. Do not renew checkedAt: subsequent checks must still run.
      return cachedHealth.value;
    }
    const value: PixflowOptionalBridgeHealth = {
      available: false,
      requiredVersion: readBridgeConfig()?.bridgeRequiredVersion,
      status: 'missing',
      error: error instanceof Error ? error.message : String(error),
    };
    cachedHealth = { checkedAt: Date.now(), value };
    return value;
  }
}

export async function fetchPixflowOptionalBridgeConfig(): Promise<Partial<AppConfig> | null> {
  if (!pixflowOptionalBridgeCanRequest()) return null;
  try {
    const result = await pixflowOptionalBridgeJson<BridgeAppConfigResponse>('app-config');
    return result.config ?? null;
  } catch {
    return null;
  }
}

export async function persistPixflowOptionalBridgeConfig(
  prefs: Record<string, unknown>,
): Promise<Partial<AppConfig> | null> {
  await ensurePixflowOptionalBridgeSiteContext();
  const result = await pixflowOptionalBridgeJson<BridgeAppConfigResponse>('app-config', {
    method: 'PUT',
    body: JSON.stringify(prefs),
  });
  return result.config ?? null;
}

export async function fetchPixflowOptionalBridgeAgents(options?: {
  signal?: AbortSignal;
  force?: boolean;
}): Promise<AgentInfo[]> {
  hydratePersistedAgentsCache();

  const run = async () => {
    const finishDiscovery = beginProviderDiscovery(Boolean(cachedAgents?.value.length));
    try {
    const force = options?.force === true;
    const health = await probePixflowOptionalBridge({ force });
    if (['sleeping', 'releasing', 'waking'].includes(health.runtimeState || '')) {
      if (force) await ensurePixflowOptionalBridgeSiteContext();
      else { finishDiscovery('sleeping'); return cachedAgents?.value ?? []; }
    }
    if (!health.available) {
      if (force) throw new PixflowOptionalBridgeUnavailableError(health.error || PIXFLOW_OPTIONAL_BRIDGE_UNAVAILABLE_MESSAGE);
      if (health.error && isPixflowOptionalBridgeLoopbackAccessError(new Error(health.error))) {
        throw new PixflowOptionalBridgeLoopbackAccessError(PIXFLOW_OPTIONAL_BRIDGE_LOOPBACK_BLOCKED_MESSAGE);
      }
      finishDiscovery(false);
      return cachedAgents?.value ?? [];
    }
    const result = await pixflowOptionalBridgeJson<BridgeAgentsResponse>(
      force ? 'agents?force=1' : 'agents',
      {
      signal: options?.signal,
      },
      { timeoutMs: force ? 45_000 : 12_000 },
    );
    const value = filterPixflowSupportedCliAgents(result.agents ?? []);
    cachedAgents = { checkedAt: Date.now(), value };
    persistAgentsCache(value, cachedAgents.checkedAt);
    finishDiscovery(true);
    return value;
    } catch (error) { finishDiscovery(false, error instanceof PixflowOptionalBridgeUnavailableError ? error.message : undefined); throw error; }
  };

  const startBackgroundRefresh = (): Promise<AgentInfo[]> => {
    if (!agentsRequest) {
      agentsRequest = run()
        .catch((error) => {
          if (error instanceof PixflowBridgeLicenseError) throw error;
          return cachedAgents?.value ?? [];
        })
        .finally(() => {
          agentsRequest = null;
        });
    }
    return agentsRequest;
  };

  const now = Date.now();
  const cacheAge = cachedAgents ? now - cachedAgents.checkedAt : Infinity;
  if (!options?.force && cachedAgents && cacheAge < AGENTS_CACHE_MS) {
    return cachedAgents.value;
  }
  if (!options?.force && cachedAgents && cacheAge < PERSISTED_AGENTS_CACHE_TTL_MS && !options?.signal) {
    // Callers already render saved providers. Resolve with the fresh list so
    // their state updates when discovery completes instead of retaining stale data.
    return startBackgroundRefresh();
  }
  if (!options?.force && !options?.signal && agentsRequest) {
    return agentsRequest;
  }

  if (options?.force || options?.signal) {
    return run();
  }

  return startBackgroundRefresh();
}

export function clearPixflowOptionalBridgeAgentsCache(): void {
  cachedAgents = null;
  agentsRequest = null;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(agentsCacheStorageKey());
  } catch {
    // Optional storage.
  }
  try {
    window.sessionStorage.removeItem(agentsCacheStorageKey());
  } catch {
    // Optional storage.
  }
}

export async function fetchPixflowOptionalBridgeAgentsStream(args: {
  onAgent: (agent: AgentInfo) => void;
  signal?: AbortSignal;
  force?: boolean;
}): Promise<AgentInfo[]> {
  hydratePersistedAgentsCache();
  if (!args.force && cachedAgents && Date.now() - cachedAgents.checkedAt < AGENTS_CACHE_MS) {
    for (const agent of cachedAgents.value) {
      if (args.signal?.aborted) break;
      args.onAgent(agent);
    }
    return cachedAgents.value;
  }

  const finishDiscovery = beginProviderDiscovery(Boolean(cachedAgents?.value.length));
  try {
  const force = args.force === true;
  const health = await probePixflowOptionalBridge({ force });
  if (['sleeping', 'releasing', 'waking'].includes(health.runtimeState || '')) {
    if (force) await ensurePixflowOptionalBridgeSiteContext();
    else {
      finishDiscovery('sleeping');
      for (const agent of cachedAgents?.value ?? []) args.onAgent(agent);
      return cachedAgents?.value ?? [];
    }
  }
  if (!health.available) {
      if (force) throw new PixflowOptionalBridgeUnavailableError(health.error || PIXFLOW_OPTIONAL_BRIDGE_UNAVAILABLE_MESSAGE);
    if (health.error && isPixflowOptionalBridgeLoopbackAccessError(new Error(health.error))) {
      throw new PixflowOptionalBridgeLoopbackAccessError(PIXFLOW_OPTIONAL_BRIDGE_LOOPBACK_BLOCKED_MESSAGE);
    }
    finishDiscovery(false);
    return cachedAgents?.value ?? [];
  }

  const response = await requestWithTimeout(
    pixflowOptionalBridgeApiUrl(force ? 'agents?stream=1&force=1' : 'agents?stream=1'),
    {
      signal: args.signal,
      headers: { Accept: 'text/event-stream' },
    },
    force ? 20_000 : 12_000,
  );
  if (!response.ok || !response.body) {
    throw new Error(`agents stream ${response.status}`);
  }

  const collected: AgentInfo[] = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;

  const handleEvent = (rawEvent: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of rawEvent.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    const data = dataLines.join('\n');
    if (eventName === 'done') {
      if (data && JSON.parse(data).timedOut) throw new PixflowProviderScanIncompleteError('Provider scan timed out');
      done = true;
      return;
    }
    if (eventName === 'error') {
      throw new Error(data || 'agents stream error');
    }
    if (eventName !== 'agent' || !data) return;
    try {
      const agent = JSON.parse(data) as AgentInfo;
      if (!isPixflowSupportedCliAgent(agent)) return;
      collected.push(agent);
      // Keep the last completed snapshot visible until a replacement scan commits.
      if (!cachedAgents?.value.length) args.onAgent(agent);
    } catch {
      // Ignore malformed records so one bad probe does not break the list.
    }
  };

  try {
    while (!done) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const rawEvent = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        if (rawEvent.trim()) handleEvent(rawEvent);
        if (done) break;
      }
    }
    if (!done && buffer.trim()) handleEvent(buffer);
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Already closed.
    }
  }

  if (!done) throw new PixflowProviderScanIncompleteError('Provider scan ended before completion');
  cachedAgents = { checkedAt: Date.now(), value: collected };
  persistAgentsCache(collected, cachedAgents.checkedAt);
  finishDiscovery(true);
  return collected;
  } catch (error) { finishDiscovery(false, error instanceof PixflowOptionalBridgeUnavailableError ? error.message : undefined); throw error; }
}
