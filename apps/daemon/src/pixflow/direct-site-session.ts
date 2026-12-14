import type { PixflowDirectSiteSession, PixflowDirectSiteAuthorization, PixflowSiteIntegrations, PixflowAccessCheckDiagnostics } from '@open-design/contracts';
import { directDigest } from './direct-site-store.js';

/** Distinguish a denied credential from a service that could not verify it. */
export class DirectSessionAuthorizationError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly diagnostics?: PixflowAccessCheckDiagnostics) { super(message); }
}

/** Reject malformed access evidence with bounded, non-sensitive diagnostics. */
export async function readDirectAuthorizationResponse(response: Response): Promise<PixflowDirectSiteAuthorization> {
  let receivedBytes = 0;
  let text = '';
  let format: PixflowAccessCheckDiagnostics['format'] = 'unreadable';
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  try {
    if (reader) {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        receivedBytes += value.byteLength;
        if (receivedBytes > 65_536) { format = 'too-large'; await reader.cancel(); throw new Error(); }
        text += decoder.decode(value, {stream:true});
      }
      text += decoder.decode();
    }
    const trimmed = text.trim();
    format = !trimmed ? 'empty' : /^</.test(trimmed) || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'text/html' ? 'html' : 'invalid-json';
    const value: unknown = JSON.parse(trimmed);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as PixflowDirectSiteAuthorization;
  } catch {
    const description = {html:'HTML instead of access data',empty:'an empty access response','invalid-json':'invalid access JSON',unreadable:'an interrupted access response','too-large':'an oversized access response'}[format];
    throw new DirectSessionAuthorizationError(503, 'DIRECT_AUTH_UNAVAILABLE',
      `WordPress returned ${description} (HTTP ${response.status}). This request could not be authorised. Check the site's server or security logs, then retry.`,
      {httpStatus:response.status,format,receivedBytes});
  } finally { reader?.releaseLock(); }
}

export function directSessionUrl(endpoint: string): URL {
  const url = new URL(endpoint);
  const active = process.env.PIXFLOW_DESIGN_SITE_URL;
  if (active) {
    const site = new URL(active);
    const root = site.pathname.replace(/\/+$/u, '');
    const tools = '/pixflow-design/v1/wp-admin/direct/tools';
    const query = [...url.searchParams.entries()];
    const queryRoute = url.pathname.replace(/\/+$/u, '') === root && query.length === 1
      && query[0]?.[0] === 'rest_route' && query[0]?.[1] === tools;
    const prettyRoute = url.pathname.replace(/\/+$/u, '') === root + '/wp-json' + tools && !url.search;
    if (url.origin !== site.origin || url.username || url.password || url.hash || (!queryRoute && !prettyRoute)) {
      throw new Error('The Direct endpoint does not belong to the connected WordPress installation.');
    }
  }
  if (url.searchParams.has('rest_route')) url.searchParams.set('rest_route', '/pixflow-design/v1/wp-admin/direct/session');
  else url.pathname = url.pathname.replace(/\/tools\/?$/, '/session');
  return url;
}

/** Verification is a read-only GET. Retry one transient failure, never a denial;
 * the caller's cancellation/deadline still bounds both attempts. No result is
 * cached and no operation is authorized until WordPress returns valid access. */
async function verifyDirectSession(session: PixflowDirectSiteSession, signal?: AbortSignal, checkHistory = false): Promise<Response> {
  const lifetime = signal ? AbortSignal.any([signal, AbortSignal.timeout(16_000)]) : AbortSignal.timeout(16_000);
  const url = directSessionUrl(session.endpoint);
  if (checkHistory) url.searchParams.set('checkHistory', '1');
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {method:'GET',redirect:'error',
        headers:{Authorization:`Bearer ${session.token}`},signal:AbortSignal.any([lifetime,AbortSignal.timeout(8000)])});
      if (attempt === 0 && !lifetime.aborted && (response.status >= 500 || [408, 429].includes(response.status))) {
        await response.body?.cancel().catch(() => undefined);
        continue;
      }
      return response;
    } catch {
      if (attempt === 0 && !lifetime.aborted) continue;
      throw new DirectSessionAuthorizationError(503, 'DIRECT_AUTH_UNAVAILABLE', 'WordPress could not be reached to verify access. Keep your message queued and try again when the site responds.');
    }
  }
}

/** Verify ownership with WordPress, never trust identity fields in client JSON. */
export async function authenticateDirectOwner(session: PixflowDirectSiteSession, requireIdentity: boolean, signal?: AbortSignal, onIntegrations?: (value: PixflowSiteIntegrations) => void, requiredFeature?: 'audio' | 'external-mcp', onFeatures?: (value: NonNullable<PixflowDirectSiteAuthorization['features']>) => void, onHistory?: (current: boolean) => void): Promise<string> {
  const endpoint = new URL(session?.endpoint);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || !/^pfdirect_[a-f0-9]{64}$/.test(session?.token ?? ''))
    throw new Error('A valid WordPress direct session is required.');
  const response = await verifyDirectSession(session, signal, Boolean(onHistory));
  if (response.status === 404 && !process.env.PIXFLOW_DESIGN_SITE_URL && !requireIdentity && !requiredFeature) return 'legacy:'+directDigest(endpoint.toString());
  if (!response.ok) throw new DirectSessionAuthorizationError(response.status >= 500 || [408, 429].includes(response.status) ? 503 : 403,
    response.status >= 500 || [408, 429].includes(response.status) ? 'DIRECT_AUTH_UNAVAILABLE' : 'DIRECT_SESSION_REJECTED',
    response.status >= 500 || [408, 429].includes(response.status) ? 'WordPress could not verify access right now. Keep your message queued and try again when the site responds.' : 'WordPress did not authorize this Direct session.');
  const value = await readDirectAuthorizationResponse(response);
  if (requiredFeature && value?.features?.[requiredFeature] !== true) throw new DirectSessionAuthorizationError(403, 'DIRECT_FEATURE_REQUIRED', requiredFeature === 'audio' ? 'Dictation and Codex Voice require Pixflow Design Pro on this WordPress site.' : 'External MCP requires Pixflow Design Pro on this WordPress site.');
  if (!value.identity?.siteId || !Number.isInteger(value.identity.userId) || value.identity.userId! <= 0 || !Number.isInteger(value.identity.blogId) || value.identity.blogId! <= 0)
    throw new Error('Update the Pixflow plugin to enable authenticated conversation recovery.');
  if (value.writable !== session.writable) throw new Error('This Direct session permission changed. Reconnect to WordPress.');
  // WordPress owns the binding; client-supplied context cannot reassign a run.
  if (value.editorTarget) session.editorTarget = value.editorTarget;
  else delete session.editorTarget;
  if (value.workspaceSource) session.workspaceSource = value.workspaceSource;
  else delete session.workspaceSource;
  onIntegrations?.(typeof value.integrations?.bricks === 'boolean' ? { bricks: value.integrations.bricks } : {});
  onHistory?.(value.historyCurrent !== false);
  onFeatures?.(value.features ?? {});
  return 'wp:'+directDigest([endpoint.origin,endpoint.pathname,value.identity.siteId,value.identity.blogId,value.identity.userId]);
}

export async function revokeDirectSession(session: PixflowDirectSiteSession): Promise<void> {
  try {
    await fetch(directSessionUrl(session.endpoint), { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${session.token}` } });
  } catch { /* A denied destination or offline site cannot receive cleanup credentials. */ }
}

/** Renewed credentials must never leak into durable event records. */
export function redactDirectEvent(event: Record<string, unknown>, secrets: string[]): Record<string, unknown> {
  if (event.type === 'tool_result' && typeof event.content === 'string') {
    // The provider already received these images over MCP. Persist the receipt,
    // not another base64 copy in every streamed/reloaded chat event.
    const compact = (text: string, depth = 0): string => {
      try {
        let changed = false;
        const value = JSON.parse(text, (_key, value) => {
          if (value && typeof value === 'object' && value.type === 'image' && (typeof value.data === 'string' || value.source?.type === 'base64')) {
            changed = true;
            return {type:'text',text:'[Screenshot supplied to the agent]'};
          }
          // Codex may wrap the entire MCP result in a text content block.
          // Follow only structured text blocks and bound nested JSON decoding.
          if (depth < 8 && value?.type === 'text' && typeof value.text === 'string' && /^[\s]*[\[{]/.test(value.text)) {
            const nested = compact(value.text, depth + 1);
            if (nested !== value.text) {
              changed = true;
              return { ...value, text: nested };
            }
          }
          return value;
        });
        return changed ? JSON.stringify(value) : text;
      } catch { return text; }
    };
    const whole = compact(event.content);
    event = {...event,content:whole === event.content ? event.content.split('\n').map(line => compact(line)).join('\n') : whole};
  }
  const sensitive = (key: string) => /(?:authorization|cookie|password|token|secret|apikey|accesskey|licensekey|privatekey|pairingcode|recoverycode)$/.test(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
  let json = JSON.stringify(event, (key,value:unknown) => {
    if (sensitive(key)) return '[redacted]';
    // CLI tool results frequently arrive as JSON embedded in a text field.
    if (typeof value === 'string') return value.replace(/("([^"\\]+)"\s*:\s*)"(?:\\.|[^"\\])*"/g,
      (match, prefix: string, field: string) => sensitive(field) ? `${prefix}"[redacted]"` : match);
    return value;
  });
  for (const secret of secrets) if (secret) json = json.replaceAll(secret,'[redacted]');
  return JSON.parse(json) as Record<string,unknown>;
}
