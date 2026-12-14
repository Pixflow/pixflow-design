import { afterEach, describe, expect, it, vi } from 'vitest';
import { authenticateDirectOwner, redactDirectEvent, directSessionUrl } from '../../src/pixflow/direct-site-session.js';

const session={endpoint:'https://site.example/?rest_route=/pixflow-design/v1/wp-admin/direct/tools',token:'pfdirect_'+'a'.repeat(64),writable:false,expiresAt:9999999999};
afterEach(()=>{ vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe('Direct recovery authorization',()=>{
  it('verifies only the paired installation and requires explicit authorization on a paired worker', async () => {
    vi.stubEnv('PIXFLOW_DESIGN_SITE_URL','https://site.example/blog');
    const request = vi.fn().mockResolvedValue(new Response(null, {status:404}));
    vi.stubGlobal('fetch',request);
    const path = '/?rest_route=/pixflow-design/v1/wp-admin/direct/tools';
    for (const site of ['https://other.example/blog','https://site.example/sibling']) {
      await expect(authenticateDirectOwner({...session,endpoint:site+path},false)).rejects.toThrow('connected WordPress installation');
    }
    expect(request).not.toHaveBeenCalled();
    await expect(authenticateDirectOwner({...session,endpoint:'https://site.example/blog'+path},false)).rejects.toMatchObject({status:403});
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('checks the live owner and history again for each send with the same session', async () => {
    const owner = { identity: { siteId: 'site', userId: 1, blogId: 1 }, writable: false };
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ ...owner, historyCurrent: true }))
      .mockResolvedValueOnce(Response.json({ ...owner, historyCurrent: false }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', request);
    const revision = vi.fn();
    const send = () => authenticateDirectOwner(session, true, undefined, undefined, undefined, undefined, revision);
    await send();
    await send();
    await expect(send()).rejects.toMatchObject({ status: 403 });
    expect(revision.mock.calls).toEqual([[true], [false]]);
    expect(request).toHaveBeenCalledTimes(3);
    for (const [url, init] of request.mock.calls) {
      expect(url.searchParams.get('checkHistory')).toBe('1');
      expect(init.headers.Authorization).toBe('Bearer ' + session.token);
    }
  });
  it('reports unavailable verification separately from rejected credentials and never leaks transport diagnostics', async () => {
    const request = vi.fn().mockRejectedValueOnce(new DOMException('private-network-details', 'TimeoutError'))
      .mockRejectedValueOnce(new DOMException('private-network-details', 'TimeoutError'))
      .mockResolvedValueOnce(new Response('<html>upstream error</html>', { status: 503 }))
      .mockResolvedValueOnce(new Response('<html>upstream error</html>', { status: 503 }))
      .mockResolvedValueOnce(new Response('<html>not JSON</html>', { status: 200 }));
    vi.stubGlobal('fetch', request);
    for (let i = 0; i < 3; i++) {
      await expect(authenticateDirectOwner(session, true)).rejects.toMatchObject({ status: 503, code: 'DIRECT_AUTH_UNAVAILABLE' });
    }
    expect(request).toHaveBeenCalledTimes(5);
  });
  it('never retries a real denial or a caller-aborted verification', async () => {
    const denied = vi.fn().mockResolvedValue(Response.json({}, { status: 403 }));
    vi.stubGlobal('fetch', denied);
    await expect(authenticateDirectOwner(session, true)).rejects.toMatchObject({ status: 403 });
    expect(denied).toHaveBeenCalledOnce();
    const aborted = vi.fn(async () => { throw new DOMException('Stopped', 'AbortError'); });
    vi.stubGlobal('fetch', aborted);
    await expect(authenticateDirectOwner(session, true, AbortSignal.abort())).rejects.toMatchObject({ status: 503 });
    expect(aborted).toHaveBeenCalledOnce();
  });
  it('uses and clears the WordPress-owned Workspace source binding', async () => {
    const workspaceSource = { projectId: 'project', conversationId: 'chat', requestId: 'message' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ identity: { siteId: 'site', userId: 1, blogId: 1 }, writable: false, workspaceSource })).mockResolvedValueOnce(Response.json({ identity: { siteId: 'site', userId: 1, blogId: 1 }, writable: false })));
    const input = { ...session, workspaceSource: { ...workspaceSource, requestId: 'forged' } };
    await authenticateDirectOwner(input, true);
    expect(input.workspaceSource).toEqual(workspaceSource);
    await authenticateDirectOwner(input, true);
    expect(input.workspaceSource).toBeUndefined();
  });
  it('uses the WordPress editor binding rather than a client-supplied tab', async () => {
    const editorTarget = { builder: 'etch' as const, canvasId: 'origin', postId: 42 };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ identity: { siteId: 'site', userId: 1, blogId: 1 }, writable: false, editorTarget })));
    const input = { ...session, editorTarget: { ...editorTarget, canvasId: 'other' } };
    await authenticateDirectOwner(input, true);
    expect(input.editorTarget).toEqual(editorTarget);
  });
  it('uses current WordPress ownership rather than a caller-supplied user and survives token rotation',async()=>{
    let userId=1;
    const request=vi.fn(async(_input:unknown)=>Response.json({identity:{siteId:'actual-site',userId,blogId:1},writable:false}));vi.stubGlobal('fetch',request);
    const first=await authenticateDirectOwner({...session,identity:{siteId:'forged-site',userId:99,blogId:99}},true);
    expect(await authenticateDirectOwner({...session,token:'pfdirect_'+'b'.repeat(64)},true)).toBe(first);
    userId=2;expect(await authenticateDirectOwner(session,true)).not.toBe(first);
    expect(String(request.mock.calls[0]?.[0])).toContain('direct%2Fsession');
  });
  it('refreshes integration availability per site and per request without an extra probe', async () => {
    let active = true;
    const request = vi.fn(async () => Response.json({ identity: { siteId: 'site', userId: 1, blogId: 1 }, writable: false, integrations: { bricks: active } }));
    vi.stubGlobal('fetch', request);
    const received: unknown[] = [];
    await authenticateDirectOwner(session, true, undefined, value => received.push(value));
    active = false;
    await authenticateDirectOwner(session, true, undefined, value => received.push(value));
    expect(received).toEqual([{ bricks: true }, { bricks: false }]);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('rejects revoked sessions, permission changes and outdated recovery contracts',async()=>{
    const request=vi.fn().mockResolvedValueOnce(Response.json({message:'Expired'},{status:403}))
      .mockResolvedValueOnce(Response.json({identity:{siteId:'site',userId:1,blogId:1},writable:true}))
      .mockResolvedValueOnce(Response.json({closed:false}));vi.stubGlobal('fetch',request);
    await expect(authenticateDirectOwner(session,true)).rejects.toThrow('authorize');
    await expect(authenticateDirectOwner(session,true)).rejects.toThrow('permission changed');
    await expect(authenticateDirectOwner(session,true)).rejects.toThrow('Update the Pixflow plugin');
  });
  it('redacts credentials inside fields and diagnostic strings before persistence',()=>{
    expect(redactDirectEvent({type:'error',token:'secret',nested:{authorization:'Bearer private'},message:'failed using private'},['private'])).toEqual({type:'error',token:'[redacted]',nested:{authorization:'[redacted]'},message:'failed using [redacted]'});
    expect(directSessionUrl('https://site.example/wp-json/pixflow-design/v1/wp-admin/direct/tools').pathname).toContain('/direct/session');
  });
  it.each(['codex','claude'])('keeps %s screenshot receipts without persisting image bytes', provider => {
    const image=provider==='codex'?{type:'image',mimeType:'image/png',data:'large-image-payload'}:{type:'image',source:{type:'base64',media_type:'image/png',data:'large-image-payload'}};
    const content=provider==='codex'?JSON.stringify({content:[{type:'text',text:'verified draft'},image]}):'verified draft\n'+JSON.stringify(image);
    const original={type:'tool_result',toolUseId:'capture',content};
    const saved=redactDirectEvent(original,[]);
    expect(saved.content).toContain('verified draft');
    expect(saved.content).toContain('Screenshot supplied to the agent');
    expect(saved.content).not.toContain('large-image-payload');
    expect(original.content).toBe(content);
  });
  it('compacts image blocks inside a Codex MCP result serialized as text', () => {
    const receipt = JSON.stringify({ ok: true, captures: [{ width: 1440, height: 900 }] });
    const inner = JSON.stringify({ content: [
      { type: 'text', text: receipt },
      { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoExampleImagePayload' },
    ], isError: false });
    const content = JSON.stringify({
      content: [{ type: 'text', text: inner }],
      structuredContent: null,
      _meta: null,
    });
    const saved = redactDirectEvent({ type: 'tool_result', toolUseId: 'capture', content }, []);
    const result = JSON.parse(JSON.parse(String(saved.content)).content[0].text);
    expect(result).toEqual({ content: [
      { type: 'text', text: receipt },
      { type: 'text', text: '[Screenshot supplied to the agent]' },
    ], isError: false });
    expect(saved.content).not.toContain('iVBORw0KGgo');
  });
  it('redacts license and provider credentials inside serialized tool output', () => {
    const result = redactDirectEvent({ output: 'Result: {"license_key":"license-private","refresh_token":"refresh-private","tokenCount":7}', nested: { client_secret: 'provider-private' } }, []);
    expect(JSON.stringify(result)).not.toMatch(/license-private|refresh-private|provider-private/);
    expect(String(result.output)).toContain('"tokenCount":7');
  });
});

it.each([
  ['<html>private-token</html>', 'text/html', 'html'],
  ['', 'application/json', 'empty'],
  ['{"identity":', 'application/json', 'invalid-json'],
])('reports safe response diagnostics for %s', async (body, contentType, format) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, {headers:{'Content-Type':contentType}})));
  const error = await authenticateDirectOwner(session, true).catch(e=>e);
  expect(error).toMatchObject({code:'DIRECT_AUTH_UNAVAILABLE', diagnostics:{httpStatus:200,format,receivedBytes:Buffer.byteLength(body)}});
  expect(error.message).toContain('HTTP 200');
  expect(JSON.stringify(error)).not.toContain('private-token');
});

it('bounds access responses and rejects JSON primitives without authorising', async () => {
  for (const body of ['null', '[]', 'true']) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(JSON.parse(body))));
    await expect(authenticateDirectOwner(session,true)).rejects.toMatchObject({code:'DIRECT_AUTH_UNAVAILABLE',diagnostics:{format:'invalid-json'}});
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x'.repeat(70_000))));
  await expect(authenticateDirectOwner(session,true)).rejects.toMatchObject({diagnostics:{format:'too-large'}});
});
