import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const imageFallback = vi.hoisted(() => vi.fn());
vi.mock('../../src/pixflow/codex-image-fallback.js', () => ({generateCodexFallback:imageFallback}));

const runner = vi.hoisted(() => ({ script: '', imageGeneration: false, imagePaths: [] as string[], contexts: [] as Record<string, unknown>[], prompts: [] as string[], writable: true, userId:1, siteId:'fixture-site', authorized:true, parser:'codex', streamInput:false, filePrompt:false, failArgs:false }));
vi.mock('../../src/agents.js', () => ({
  getAgentDef: () => ({ id: 'fixture-cli', name: 'Fixture CLI', streamFormat: runner.parser==='grok-build'?grokBuildAgentDef.streamFormat:runner.parser==='claude'?'claude-stream-json':'json-event-stream', eventParser: runner.parser, promptInputFormat:runner.streamInput?'stream-json':'text', promptViaStdin: !runner.filePrompt, promptViaFile: runner.filePrompt, resumesSessionViaCli: true, capturesSessionIdFromStream: true, buildArgs: (prompt: string, images: string[], _dirs: string[], _options: unknown, context: Record<string, unknown>) => {
    runner.imagePaths = images; runner.contexts.push(context); runner.prompts.push(prompt);
    if (runner.filePrompt) (runner.parser==='grok-build'?grokBuildAgentDef:antigravityAgentDef).buildArgs(prompt, images, [], {}, context);
    if (runner.failArgs) throw new Error('Fixture argument failure');
    return ['--input-type=module', '-e', `const resumed=${JSON.stringify(context.resumeSessionId)};const promptFile=${JSON.stringify(context.promptFilePath)};`+runner.script];
  } }),
  resolveAgentLaunch: () => ({ launchPath: process.execPath, childPathPrepend: [] }),
  applyAgentLaunchEnv: (env: NodeJS.ProcessEnv) => env,
  spawnEnvForAgent: () => process.env,
}));
vi.mock('../../src/app-config.js', () => ({ readAppConfig: async () => ({}), agentCliEnvForAgent: () => ({ PIXFLOW_TEST_STALE_CREDENTIAL: 'must-stay-removed' }) }));
import { DIRECT_SITE_TOOL_SOURCE, directSitePrompt, directSkillContext, registerDirectSiteRunRoutes } from '../../src/pixflow/direct-site-run.js';
import { directWorkspaceRoot } from '../../src/pixflow/direct-workspace-path.js';
import { windowsHelperLauncher } from '../../src/pixflow/windows-helper-launcher.js';

import { closeDatabase } from '../../src/db.js';
import { emittedRenderableQuestionForm } from '../../src/question-form-detect.js';
import { antigravityAgentDef } from '../../src/runtimes/defs/antigravity.js';
import { grokBuildAgentDef } from '../../src/runtimes/defs/grok-build.js';
import { AGENT_VISUAL_CAPTURE_SOURCE } from '../../src/pixflow/agent-visual-capture.js';

const servers: Server[] = [];
const dirs: string[] = [];
async function listen(app: ReturnType<typeof express>) {
  app.get('/session', (_req, res) => res.status(runner.authorized?200:403).json({features:{'image-generation':runner.imageGeneration},identity:{siteId:runner.siteId,userId:runner.userId,blogId:1},writable:runner.writable}));
  const server = app.listen(0, '127.0.0.1'); servers.push(server);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  return `http://127.0.0.1:${address.port}`;
}
afterEach(async () => {
  runner.contexts = [];
  runner.prompts = [];
  runner.writable = true; runner.imageGeneration = false;
  runner.userId = 1; runner.siteId = 'fixture-site'; runner.authorized = true;
  runner.parser='codex';runner.streamInput=false;runner.filePrompt=false;runner.failArgs=false;
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); })));
  closeDatabase();
  await Promise.all(dirs.splice(0).map(async dir => {
    const runsRoot = directWorkspaceRoot(dir);
    // The random test data directory owns this exact short-path namespace.
    if (process.platform === 'win32') await fs.rm(runsRoot, { recursive: true, force: true });
    await fs.rm(dir, { recursive: true, force: true });
  }));
});

describe('direct site agent connection', () => {
  it.each([false, true])('advertises run-owned batch and available anonymous capture tools (capture: %s)', async capture => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-catalogue-')); dirs.push(dir);
    const app=express();app.use(express.json());app.post('/tools',(_req,res)=>res.json({tools:{'gutenberg.read':{description:'Native read'}}}));
    const url=await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:url+'/tools',token:'fixture',...(capture?{captureEndpoint:url+'/capture',editorTarget:{builder:'gutenberg',postId:9}}:{})}));
    const {stdout}=await promisify(execFile)(process.execPath,['site-tool.mjs','help'],{cwd:dir});
    const catalogue=JSON.parse(stdout);
    expect(catalogue.tools['gutenberg.read']).toBeDefined();
    expect(catalogue.localTools.batch.description).toContain('independent reads');
    expect(Boolean(catalogue.localTools['browser.capture'])).toBe(capture);
    expect(Boolean(catalogue.localTools['browser.preview'])).toBe(capture);
    if(capture){expect(catalogue.localTools['browser.capture'].description).toContain('anonymous');expect(catalogue.localTools['browser.preview'].connectedPostId).toBe(9);expect(catalogue.localTools['browser.preview'].description).toContain('other pages');}
  });

  it.each(['success','capture-failed','wrong-origin'])('keeps saved-preview grants private and revokes them (%s)', async scenario => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-preview-')); dirs.push(dir);
    const token = 'a'.repeat(64);
    const calls: string[] = [];
    const app = express(); app.use(express.json());
    let origin = '';
    app.post('/tools',(req,res)=> {
      calls.push(req.body.tool);
      if (req.body.tool === 'preview.issue') return res.json({token,postId:9,url:(scenario==='wrong-origin'?'https://other.example':origin)+'/?page_id=9&preview=true'});
      expect(req.body.arguments.token).toBe(token);
      return res.json({ok:true});
    });
    origin = await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),`export function captureAgentPage(endpoint,input) { if(input.savedPreview.token!==${JSON.stringify(token)}||input.savedPreview.postId!==9)throw Error('missing grant'); ${scenario==='capture-failed'?"throw Error('capture failed');":"return {captures:[{path:'capture/1.png'}]};"} }`);
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:origin+'/tools',token:'fixture',captureEndpoint:origin+'/capture'}));
    const result = await promisify(execFile)(process.execPath,['site-tool.mjs','browser.preview',JSON.stringify({postId:9,url:'https://ignored.example',savedPreview:{token:'injected'}})],{cwd:dir}).catch(error=>({stdout:error.stdout,stderr:error.stderr}));
    expect(calls).toEqual(['preview.issue','preview.revoke']);
    expect(result.stdout+result.stderr).not.toContain(token);
    if(scenario==='success') expect(JSON.parse(result.stdout).captures[0].path).toBe('capture/1.png');
    else expect(JSON.parse(result.stdout).error).toContain(scenario==='capture-failed'?'capture failed':'did not match');
  });

  it.each([false,true])('gives agents readable skill files without parsing JSON or using site paths as filenames (batch: %s)', async batched => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-skills-')); dirs.push(dir);
    const refs=[{path:'../../outside.md',content:'# Native classes\nUse the existing API.\n'},{path:'bricks/query.md',content:'# Queries\nPreserve the filter.'}];
    const app=express();app.use(express.json());app.post('/tools',(_req,res)=>res.json({references:refs}));
    const url=await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:url+'/tools',token:'fixture'}));
    await fs.writeFile(path.join(dir,'batch.json'),JSON.stringify({calls:[{tool:'skills.read',arguments:{paths:['bricks/query.md']}}]}));
    const argv=batched ? ['site-tool.mjs','batch','@batch.json','--output','skills.json'] : ['site-tool.mjs','skills.read','--paths','bricks/query.md','--output','skills.json'];
    const {stdout}=await promisify(execFile)(process.execPath,argv,{cwd:dir});
    const receipt=JSON.parse(stdout);
    expect(receipt.skillFiles).toHaveLength(2);
    expect(receipt.hint).toContain("rg -n -g 'skill-reference-*.md' -e 'pattern' .");
    for(const [i,file] of receipt.skillFiles.entries()) {
      // macOS exposes /var through /private/var; compare filesystem identity.
      expect(await fs.realpath(path.dirname(file.localPath))).toBe(await fs.realpath(dir));
      expect(path.basename(file.localPath)).toBe('skill-reference-' + (i + 1) + '.md');
      expect(await fs.readFile(file.localPath,'utf8')).toBe(refs[i]!.content);
      expect(file.path).toBe(refs[i]!.path);
    }
    const saved=JSON.parse(await fs.readFile(path.join(dir,'skills.json'),'utf8'));
    expect((batched?saved.results[0].result:saved).references).toEqual(refs);
  });

  it.each([false, true])('serializes generated images in parallel batches (nested: %s)', async nested => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-image-batch-')); dirs.push(dir);
    const app = express(); app.use(express.json()); let active = 0; let peak = 0;
    app.post('/images', async (req,res) => {
      active++; peak=Math.max(peak,active);
      await new Promise(resolve => setTimeout(resolve,40));
      active--; res.json({ok:true,prompt:req.body.prompt});
    });
    const url=await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:url+'/tools',imageEndpoint:url+'/images',token:'fixture'}));
    const calls=['first','second'].map(prompt=>({tool:'media.generate',arguments:{prompt}}));
    await fs.writeFile(path.join(dir,'args.json'),JSON.stringify({parallel:true,calls:nested ? calls.map(call=>({tool:'batch',arguments:{parallel:true,calls:[call]}})) : calls}));
    const {stdout}=await promisify(execFile)(process.execPath,['site-tool.mjs','batch','@args.json'],{cwd:dir});
    expect(peak).toBe(1);
    const results=JSON.parse(stdout).results;
    expect(results.map((item: {result:{prompt:string;results:Array<{result:{prompt:string}}>}})=>nested ? item.result.results[0]!.result.prompt : item.result.prompt)).toEqual(['first','second']);
  });

  it('refreshes fixed style files from the current native editor receipt', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-styles-')); dirs.push(dir);
    const app = express(); app.use(express.json()); let revision = 'first';
    app.post('/tools', (req,res) => {
      if (req.headers.origin !== `http://${req.headers.host}` || req.headers.authorization !== 'Bearer fixture') {
        res.status(403).type('html').send('Forbidden');
        return;
      }
      res.json({ok:true,result:{styleSnapshot:{schema:'pixflow.editor-styles.v1',editor:'gutenberg',site:'fixture',documentId:'12',revision,markdown:'rootFontSize: '+revision,native:{},rendered:{}}}});
    });
    const url = await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:url+'/tools',token:'fixture'}));
    if (process.platform === 'win32') {
      await fs.writeFile(path.join(dir,'site-tool.cmd'),windowsHelperLauncher('site-tool.mjs'));
      await promisify(execFile)(path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Restricted', '-Command', '& ./site-tool.cmd gutenberg.read; exit $LASTEXITCODE'], {
        cwd: dir, env: { ...process.env, PATH: path.join(process.env.SystemRoot!, 'System32') },
      });
    } else {
      await promisify(execFile)(process.execPath,['site-tool.mjs','gutenberg.read'],{cwd:dir});
    }
    expect(await fs.readFile(path.join(dir,'EDITOR-STYLES.md'),'utf8')).toBe('rootFontSize: first');
    revision='changed';
    const refreshed = await promisify(execFile)(process.execPath,['site-tool.mjs','gutenberg.read'],{cwd:dir});
    const summary = JSON.parse(refreshed.stdout).result.styleSnapshot;
    expect(summary.revision).toBe('changed');
    expect(summary.files.markdown).toBe('EDITOR-STYLES.md');
    expect(summary).not.toHaveProperty('native');
    expect(summary).not.toHaveProperty('rendered');
    expect(JSON.parse(await fs.readFile(path.join(dir,'EDITOR-STYLES.json'),'utf8')).revision).toBe('changed');
  });

  it('includes run-local image generation in help without generating an image', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-image-help-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    const calls: string[] = [];
    app.post('/tools', (req,res) => { calls.push(req.body.tool); res.json({tools:['wordpress.media.list']}); });
    const url = await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:url+'/tools',imageEndpoint:url+'/images',token:'fixture'}));
    const {stdout}=await promisify(execFile)(process.execPath,['site-tool.mjs','media.generate','--help'],{cwd:dir});
    const result=JSON.parse(stdout);
    expect(result.arguments.description).toContain('Codex');
    expect(result.tool).toBe('media.generate');
    expect(result.tools).toBeUndefined();
    expect(calls).toEqual(['help']);
  });
  it('materializes inspected library bytes for native vision without dumping base64 into the transcript', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-image-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    const bytes = Buffer.from('fixture image bytes');
    app.post('/tools', (_req,res) => res.json({attachmentId:1,mimeType:'image/webp',content:bytes.toString('base64')}));
    const url = await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:url+'/tools',token:'fixture'}));
    const {stdout}=await promisify(execFile)(process.execPath,['site-tool.mjs','wordpress.media.inspect','{"attachmentId":1}'],{cwd:dir});
    const result=JSON.parse(stdout);
    expect(result.localImage).toBe('media-inspection-1.webp');
    expect(result.content).toBeUndefined();
    expect(await fs.readFile(path.join(dir,result.localImage))).toEqual(bytes);
  });
  it.each(['codex','claude','grok','cursor','antigravity'])('keeps image fallback available for %s across native builders', agentId => {
    for (const builder of ['bricks','gutenberg','elementor','etch']) {
      const prompt=directSitePrompt({agentId,prompt:'Build a garden page',history:[],context:{editor:builder},session:{endpoint:'http://127.0.0.1/tools',token:'fixture',writable:true,expiresAt:0}});
      expect(prompt).toContain('wordpress.media.inspect');
      expect(prompt).toContain('Without vision, skip autonomous library selection');
      expect(prompt).toContain('wordpress.media.placeholders');
      if (builder === 'bricks') expect(prompt).toContain('Recompose only the affected section');
      else expect(prompt).toContain('must not remove imagery');
      expect(prompt).toContain('Explicit placeholder requests override generation');
      expect(prompt).toContain('WordPress file paths belong to the connected server, not the local agent computer');
      expect(prompt).toContain('Claude Write requires file_path and content');
      expect(prompt).toContain('Other providers must use their own declared file-tool schema');
      if (process.platform === 'win32') expect(prompt).toContain('Do not switch shells or use Python for JSON/reference discovery');
    }
  });
  it('treats CLI help as discovery without executing the named operation', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-help-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    const calls: unknown[] = [];
    app.post('/tools', (req, res) => { calls.push(req.body); res.json({ tools: [] }); });
    const url = await listen(app);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'fixture' }));
    for (const args of [['--help'], ['elementor.run', '--help'], ['bricks.run', '--help', '--code-file', 'absent.js']]) {
      await promisify(execFile)(process.execPath, ['site-tool.mjs', ...args], { cwd: dir });
    }
    expect(calls).toEqual([{ tool: 'help', arguments: {} }, { tool: 'help', arguments: {} }, { tool: 'help', arguments: {} }]);
  });
  it('returns the exact named tool schema in one help request instead of builder references', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-focused-help-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    const calls: unknown[] = [];
    app.post('/tools', (req,res) => { calls.push(req.body); res.json(req.body.arguments.topic
      ? {references:[{path:'bricks/operations/live-builder.md',content:'General guidance'}]}
      : {tools:{'bricks.mutate':{operations:'Array of {type:patch,id,settings}'},'bricks.save':{description:'Save'}}}); });
    const url = await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:url+'/tools',token:'fixture'}));
    const {stdout}=await promisify(execFile)(process.execPath,['site-tool.mjs','bricks.mutate','--help'],{cwd:dir});
    expect(JSON.parse(stdout)).toEqual({ok:true,tool:'bricks.mutate',arguments:{operations:'Array of {type:patch,id,settings}'}});
    expect(calls).toEqual([{tool:'help',arguments:{}}]);
  });
  it.each([false, true])('describes saved result envelopes without flattening data (wrapped=%s)', async wrapped => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-envelope-')); dirs.push(dir);
    const value = { inspection: { nodes: [] } };
    const result = wrapped ? { ok: true, result: { value } } : { ok: true, inspection: value.inspection };
    const app = express(); app.use(express.json()); app.post('/tools', (_req, res) => res.json(result));
    const url = await listen(app);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'fixture' }));
    const { stdout } = await promisify(execFile)(process.execPath, ['site-tool.mjs', 'bricks.read', '--output', 'result.json'], { cwd: dir });
    expect(JSON.parse(stdout)).toMatchObject({ keys: Object.keys(result), ...(wrapped ? { valuePath: 'result.value' } : {}) });
    if (!wrapped) expect(JSON.parse(stdout)).not.toHaveProperty('valuePath');
    if (wrapped) expect(JSON.parse(stdout)).toMatchObject({resultKeys:['value'],valueKeys:['inspection']});
    const saved=await fs.readFile(path.join(dir,'result.json'),'utf8');
    expect(JSON.parse(saved)).toEqual(result);
    expect(saved.split('\n').length).toBeGreaterThan(3);
    expect(JSON.parse(stdout).bytes).toBe(Buffer.byteLength(saved));
  });
  it.each(['gutenberg', 'bricks', 'etch', 'elementor'])('provides file-based quoting guidance in %s', (editor) => {
    const prompt = directSitePrompt({ agentId: 'codex', prompt: 'Inspect this page', history: [], context: { editor }, session: { endpoint: 'http://127.0.0.1/tools', token: 'fixture', writable: true, expiresAt: 0 } });
    expect(prompt).toContain('Write multiline JSON or code using your file-editing tool');
    expect(prompt).toContain('Gutenberg native operations use argument files');
    expect(prompt).toContain('Local helper scripts that themselves use require belong in .cjs');
  });
  it('gives CLI agents a normal Pro availability result with the explanation link', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-pro-boundary-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    const denial = { allowed: false, code: 'pro_required', message: 'Upgrade to Pixflow Design Pro.', learnMore: { label: 'Why is this blocked in Free? Learn more', url: 'https://pixflow.dev/free-pro#advanced-site-tools' } };
    app.post('/tools', (_req, res) => res.json(denial));
    const url = await listen(app);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), AGENT_VISUAL_CAPTURE_SOURCE);
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'pfdirect_' + 'a'.repeat(64) }));
    const result = await promisify(execFile)(process.execPath, ['site-tool.mjs', 'wordpress.run', '{}'], { cwd: dir });
    expect(JSON.parse(result.stdout)).toEqual(denial);
    expect(result.stderr).toBe('');
    const request = { agentId: 'codex', prompt: 'Help with my site', history: [], surface: 'admin', mode: 'design', conversationId: 'test', session: { endpoint: url + '/tools', token: 'pfdirect_' + 'a'.repeat(64), writable: true, expiresAt: Date.now() / 1000 + 300 } };
    const prompt = directSitePrompt(request);
    expect(prompt).toContain('treat it as a normal availability result');
    expect(prompt).toContain('learnMore label and URL as a Markdown link');
    expect(prompt).toContain('Never bypass an unavailable Pro tool');
  });
  it('keeps helper recovery recipes out of structured MCP prompts', () => {
    const request = { agentId: 'codex', prompt: 'Rebuild Services', history: [], session: { endpoint: 'http://localhost/tools', token: 'fixture', writable: true, expiresAt: 0 } };
    const fallback = directSitePrompt(request);
    const structured = directSitePrompt(request, false, true, false, true, false, undefined, undefined, true);
    expect(fallback).toContain('To read skills without shell JSON quoting');
    expect(structured).not.toContain('To read skills without shell JSON quoting');
    expect(structured).not.toContain('The examples below use PowerShell syntax');
    expect(structured).toContain('site-connection.json private');
    expect(structured).toContain('browser.preview');
    expect(structured).toContain('media.generate');
  });
  it.each([false, true])('directs Bricks agents to the versioned preview in structured mode %s', (structured) => {
    const request = { agentId: 'codex', prompt: 'Change the heading', history: [], context: { editor: 'bricks' }, canvasId: 'tab', session: { endpoint: 'http://localhost/tools', token: 'fixture', writable: true, expiresAt: 0 } };
    const prompt = directSitePrompt(request, false, true, false, true, false, undefined, undefined, structured);
    expect(prompt).toContain('use bricks.preview or bricks.layout with the exact previewUrl returned by bricks.save, including its brx_version');
    expect(prompt).not.toContain('use browser.preview for the saved connected');
    expect(prompt).not.toContain('use browser.preview with postId');
  });
  async function fixture(writable=false) {
    runner.writable=writable;
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'direct-lifecycle-'));dirs.push(dir);
    const app=express();app.use(express.json());registerDirectSiteRunRoutes(app,dir,(_req,_res,next)=>next());
    const url=await listen(app);
    const request={agentId:'codex',conversationId:'owned-conversation',surface:'admin',mode:writable?'design':'ask',prompt:'First request',history:[] as Array<{role:string;content:string}>,
      continuation:{id:'1'.repeat(32),token:'2'.repeat(64)},session:{endpoint:url+'/tools',token:'pfdirect_'+'a'.repeat(64),writable,expiresAt:Date.now()/1000+300}};
    const post=(action:string,body:unknown)=>fetch(url+'/api/pixflow/direct-site/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {dir,url,request,post,app};
  }
  const answerScript=`for await(const chunk of process.stdin) {}; console.log(JSON.stringify({type:'thread.started',thread_id:'saved-native'}));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'First answer'}}));`;

  it('anchors cross-page follow-ups to the current editor after conversation history', async () => {
    const {request}=await fixture(true);
    for (const resuming of [false,true]) {
      const prompt=directSitePrompt({...request,canvasId:'current-tab',canvasPostId:22,
        history:[{role:'assistant',content:'Edited previous page 11.'}],
        session:{...request.session,editorTarget:{builder:'bricks',canvasId:'current-tab',postId:22}},
      },false,true,resuming);
      expect(prompt).toContain('Current editor target: bricks page 22');
      expect(prompt.indexOf('Current editor target:')).toBeGreaterThan(prompt.indexOf('Edited previous page 11.'));
      expect(prompt).toContain('Do not relocate "this page" by searching for a matching page title');
      expect(prompt).toContain('An empty optional Bricks ability catalogue does not disable');
      expect(prompt).toContain('Do not end a build after discovery');
    }
  });

  it('makes the advertised journal readable before the first tool and preserves it on follow-up', async () => {
    runner.script=`import fs from 'node:fs';for await(const chunk of process.stdin){};const before=fs.readFileSync('site-tool-journal.jsonl','utf8');fs.appendFileSync('site-tool-journal.jsonl','retained evidence'+String.fromCharCode(10));console.log(JSON.stringify({type:'thread.started',thread_id:'saved-native'}));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:before===''?'empty journal ready':'unexpected content'}}));`;
    const {request,post}=await fixture();
    const first=await(await post('run-stream',request)).text();
    expect(first).toContain('empty journal ready');
    runner.script=`import fs from 'node:fs';for await(const chunk of process.stdin){};console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:fs.readFileSync('site-tool-journal.jsonl','utf8')}}));`;
    const next=await(await post('run-stream',{...request,prompt:'Follow up',history:[{role:'user',content:'First request'},{role:'assistant',content:'empty journal ready'}],continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}})).text();
    expect(next).toContain('retained evidence');
  });

  it('admits Grok file prompts, streams real tool shapes, and resumes the captured session', async () => {
    runner.parser='grok-build';runner.filePrompt=true;
    runner.script=`import fs from 'node:fs';for await(const chunk of process.stdin){};if(!fs.readFileSync(promptFile,'utf8').includes('First request'))throw new Error('Prompt missing');
      for(const event of [{type:'tool_call',toolCallId:'read-1',toolName:'read_file',rawInput:{target_file:'page.txt'}},
      {type:'tool_call_update',toolCallId:'read-1',status:'completed',content:[{type:'content',content:{type:'text',text:'Page URL'}}]},
      {type:'text',data:'First answer'},{type:'end',stopReason:'end_turn',sessionId:'saved-grok'}])console.log(JSON.stringify(event));`;
    const {request,post}=await fixture();request.agentId='grok-build';
    const response=await post('run-stream',request);
    expect(response.status).toBe(200);
    const output=await response.text();
    expect(output).toContain('"delta":"First answer"');
    expect(output).toContain('"name":"Read"');
    expect(output).toContain('"outcome":"answered"');
    runner.script=`for await(const chunk of process.stdin){};console.log(JSON.stringify({type:'text',data:resumed||'NO SESSION'}));console.log(JSON.stringify({type:'end',stopReason:'end_turn',sessionId:'saved-grok'}));`;
    const next=await(await post('run-stream',{...request,prompt:'Follow up',history:[{role:'user',content:'First request'},{role:'assistant',content:'First answer'}],continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}})).text();
    expect(next).toContain('"delta":"saved-grok"');
    expect(next).toContain('"outcome":"answered"');
  });

  it('fails a truncated Grok stream even if its child exits successfully', async () => {
    runner.parser='grok-build';runner.filePrompt=true;
    runner.script=`for await(const chunk of process.stdin){};console.log(JSON.stringify({type:'text',data:'Partial reply'}));`;
    const {request,post}=await fixture();
    const output=await(await post('run-stream',{...request,agentId:'grok-build'})).text();
    expect(output).toContain('without a completion event');
    expect(output).toContain('"outcome":"failed"');
    expect(output).not.toContain('"outcome":"answered"');
  });

  it('keeps Workspace voice on the live-handoff policy on fresh and resumed turns', async () => {
    const { request } = await fixture();
    const input = { ...request, session: { ...request.session, workspaceSource: { projectId: 'project', conversationId: 'chat', requestId: 'message' } } };
    for (const resuming of [false, true]) {
      const prompt = directSitePrompt(input, false, true, resuming);
      expect(prompt).toContain('Default page construction MUST happen visibly in the selected live editor');
      expect(prompt).toContain('builder.handoff');
      expect(prompt).not.toContain('BRICKS-CONTEXT.md is continuously compiled');
    }
    expect(directSitePrompt(request)).not.toContain('# Pixflow Workspace: live page building');
  });

  it.each([0, 1])('routes CLI connected apps through WordPress without a legacy grant, exit %s', async (exitCode) => {
    const {request,post,app}=await fixture();
    const calls: string[]=[];
    app.post('/tools',(req,res)=>{
      expect(req.headers.authorization).toBe('Bearer '+request.session.token);
      const {tool,arguments:args}=req.body;calls.push(tool);
      if(tool==='composio.apps')return res.json({accounts:[{id:'ca_github',name:'GitHub',toolkit:'github',enabled:true}]});
      expect(args.accountId).toBe('ca_github');
      if(tool==='composio.tools')return res.json({tools:[{name:'GITHUB_SEARCH',title:'Search repositories'}]});
      expect(tool).toBe('composio.execute');
      expect(args).toEqual({accountId:'ca_github',tool:'GITHUB_SEARCH',arguments:{query:'test'}});
      return res.json({output:{name:'Fixture repository'}});
    });
    runner.script=`import {execFileSync} from 'node:child_process';import fs from 'node:fs';for await(const chunk of process.stdin){};
      const connection=JSON.parse(fs.readFileSync('site-connection.json','utf8'));
      if(connection.connectorToken || connection.connectorEndpoint)throw new Error('Legacy grant exposed');
      const call=(tool,args={})=>execFileSync(process.execPath,['site-tool.mjs',tool,JSON.stringify(args)],{encoding:'utf8'});
      const result=call('composio.apps')+call('connectors.list')+call('connectors.tools',{connectorId:'github',query:'repositories'})+call('connectors.execute',{connectorId:'github',toolName:'GITHUB_SEARCH',input:{query:'test'}});
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:result}}));process.exit(${exitCode});`;
    const output=await(await post('run-stream',request)).text();
    expect(output).toContain('GitHub');expect(output).toContain('Fixture repository');
    expect(calls).toEqual(['composio.apps','composio.apps','composio.apps','composio.tools','composio.apps','composio.execute']);
    expect(output).not.toContain(request.session.token);
  });

  it('fails closed on revoked site app access without consulting legacy Bridge connections',async()=>{
    const {request,post,app}=await fixture();
    let calls=0;
    app.post('/tools',(_req,res)=>{calls++;res.status(403).json({message:'This saved connection requires Pro.'});});
    app.get('/api/tools/connectors/list',()=>{throw new Error('Legacy connector route used');});
    runner.script=`import {execFileSync} from 'node:child_process';for await(const chunk of process.stdin){};
      try{execFileSync(process.execPath,['site-tool.mjs','connectors.list'],{encoding:'utf8',stdio:'pipe'});throw new Error('Unexpected success');}
      catch(e){console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:String(e.stdout || e.stderr || e.message)}}));}`;
    const output=await(await post('run-stream',request)).text();
    expect(calls).toBe(1);expect(output).toContain('requires Pro');
  });
  it('requires current WordPress ownership for history cleanup and does not trust caller identity',async()=>{
    const {request,post}=await fixture();
    runner.authorized=false;
    expect((await post('history-clear',{session:request.session})).status).toBe(403);
    runner.authorized=true;
    const response=await post('history-clear',{session:request.session,owner:'another-site-user'});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({clearedEvents:0,retentionDays:7});
  });

  it.each([0, 3])('delivers the complete Antigravity file prompt and removes it after exit %s', async (exit) => {
    runner.filePrompt = true;
    runner.script = `import fs from 'node:fs';let stdin='';for await(const chunk of process.stdin)stdin+=chunk;const prompt=fs.readFileSync(promptFile,'utf8');console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({prompt,stdin})}}));process.exit(${exit});`;
    const {request,post}=await fixture();
    const output=await(await post('run-stream',{...request,agentId:'antigravity',prompt:'A complete request — café 日本語 '+ 'context '.repeat(5000)})).text();
    const events=output.trim().split('\n').map(line=>JSON.parse(line));
    const delivered=JSON.parse(events.filter(event=>event.type==='text_delta').map(event=>event.delta).join(''));
    // The fixture CLI has no MCP registration and must retain its helper instructions.
    expect(delivered.prompt).toContain('To read skills without shell JSON quoting');
    expect(delivered).toEqual({prompt:runner.prompts[0],stdin:''});
    expect(output).toContain(exit === 0 ? '"outcome":"answered"' : '"outcome":"failed"');
    const file=String(runner.contexts[0]?.promptFilePath);
    expect(path.isAbsolute(file)).toBe(true);
    await expect.poll(()=>fs.access(path.dirname(file)).then(()=>true,()=>false)).toBe(false);
  });

  it('cleans the managed prompt file if constructing CLI arguments fails', async () => {
    runner.filePrompt=true;runner.failArgs=true;
    const {request,post}=await fixture();
    const output=await(await post('run-stream',{...request,agentId:'antigravity'})).text();
    expect(output).toContain('Fixture argument failure');
    const file=String(runner.contexts[0]?.promptFilePath);
    expect(path.isAbsolute(file)).toBe(true);
    await expect.poll(()=>fs.access(path.dirname(file)).then(()=>true,()=>false)).toBe(false);
  });

  it.each([true, false])('keeps copy review next to the brief for writable requests (%s)', async writable => {
    const {request,post}=await fixture(writable);
    runner.script=answerScript;
    const brief='Build a page with a clear next step';
    await (await post('run-stream',{...request,mode:undefined,prompt:brief})).text();
    const prompt=runner.prompts[0] ?? '';
    if (writable) {
      expect(prompt).toContain(brief+'\n\nWhen writing customer-facing copy, use only business facts');
      expect(prompt).toContain('label it with what readers can actually do there');
      expect(prompt).not.toContain('This brief explicitly limits invented or unsupported claims.');
    } else {
      expect(prompt).not.toContain('When writing customer-facing copy, use only business facts');
    }
  });

  it('includes the stricter copy review when a design brief rules out invented claims', async () => {
    const {request,post}=await fixture(true);
    runner.script=answerScript;
    await (await post('run-stream',{...request,prompt:'Build a useful service page. Avoid invented prices, claims or testimonials.'})).text();
    const prompt=runner.prompts[0] ?? '';
    expect(prompt).toContain('This brief explicitly limits invented or unsupported claims.');
    expect(prompt).toContain('This also applies to generic technical advice and FAQ answers.');
    expect(prompt).toContain('In the saved preview confirm the revised copy and the real destination of each call to action.');
  });

  it('keeps the prompt file available during a run and removes it after Stop', async () => {
    runner.filePrompt=true;
    runner.script=`for await(const chunk of process.stdin) {};console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Waiting'}}));setInterval(()=>{},1000);`;
    const {request,post}=await fixture();
    const response=await post('run-stream',{...request,agentId:'antigravity'});
    const output=response.text();
    await expect.poll(()=>runner.contexts.length).toBe(1);
    const file=String(runner.contexts[0]?.promptFilePath);
    expect(await fs.readFile(file,'utf8')).toBe(runner.prompts[0]);
    expect((await post('cancel',{...request.continuation,session:request.session})).status).toBe(200);
    expect(await output).toContain('"outcome":"canceled"');
    await expect.poll(()=>fs.access(path.dirname(file)).then(()=>true,()=>false)).toBe(false);
  });

  it('rejects steering for an unsupported active runtime without cancelling it', async () => {
    runner.script = `for await(const chunk of process.stdin) {}; console.log(JSON.stringify({type:'thread.started',thread_id:'active-non-codex'}));setTimeout(()=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Finished normally'}})),1200);`;
    const {request,post}=await fixture(false);
    const response=await post('run-stream',{...request,agentId:'antigravity'});
    const output=response.text();
    const rejected=await post('steer',{...request.continuation,session:request.session,messageId:'steer-test-001',prompt:'Change direction'});
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({message:expect.stringContaining('not available')});
    expect(await output).toContain('Finished normally');
  });

  it.each([false, true])('takes image generation access from the authenticated site (%s)', async allowed => {
    runner.imageGeneration = allowed;
    runner.script = answerScript;
    const {request, post} = await fixture(false);
    await (await post('run-stream', {...request, context:{imageGenerationAllowed:!allowed}})).text();
    expect(runner.prompts.at(-1)?.includes('Image generation and generated-image import are unavailable')).toBe(!allowed);
    expect(runner.prompts.at(-1)?.includes('No Pixflow image provider is configured')).toBe(allowed);
  });
  it.each(['claude','grok','codex'])('routes %s image generation through the shared endpoint', async agentId => {
    runner.imageGeneration=true;
    imageFallback.mockResolvedValueOnce({attachmentId:42,url:'https://site.example/generated.png'});
    runner.script=`for await(const chunk of process.stdin) {};const fs=await import('node:fs/promises');const c=JSON.parse(await fs.readFile('site-connection.json','utf8'));const r=await fetch(c.imageEndpoint,{method:'POST',headers:{Authorization:'Bearer '+c.token,'Content-Type':'application/json'},body:JSON.stringify({prompt:'A jellyfish'})});console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(await r.json())}}));`;
    const {request,post}=await fixture(true);
    const output=await(await post('run-stream',{...request,agentId})).text();
    expect(output).toContain('generated.png');
    expect(imageFallback).toHaveBeenCalledWith(expect.objectContaining({prompt:'A jellyfish'}));
  });
  it.each(['bricks', 'gutenberg'])('returns the active %s media policy when generation cannot complete', async editor => {
    runner.imageGeneration=true;imageFallback.mockRejectedValueOnce(new Error('No native imagegen available.'));
    runner.script=`for await(const chunk of process.stdin) {};const fs=await import('node:fs/promises');const c=JSON.parse(await fs.readFile('site-connection.json','utf8'));const r=await fetch(c.imageEndpoint,{method:'POST',headers:{Authorization:'Bearer '+c.token,'Content-Type':'application/json'},body:JSON.stringify({prompt:'A jellyfish'})});console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(await r.json())}}));`;
    const {request, post} = await fixture(true);
    const response = await post('run-stream', {...request, context: {editor}});
    const output = await response.text();
    expect(output).toContain('No native imagegen available.');
    if (editor === 'bricks') {
      expect(output).toContain('Recompose only the affected section');
      expect(output).toContain('Only use wordpress.media.placeholders for an explicitly requested placeholder');
      expect(output).not.toContain('For layout imagery use wordpress.media.placeholders');
    } else {
      expect(output).toContain('For layout imagery use wordpress.media.placeholders');
    }
    expect(output).not.toContain('pixflowGeneratedMedia');
  });

  it('enables design guidance for an unset preference and preserves explicit opt-out', async () => {
    runner.script=answerScript;
    const {request,post}=await fixture(false);
    Object.assign(request.session, {designGuidance:{revision:0,source:'existing',product:'',instructions:'',extension:{instructions:'OPTIONAL FOUNDATION',commands:{}}}});
    await(await post('run-stream',request)).text();
    expect(runner.prompts.at(-1)).toContain('OPTIONAL FOUNDATION');
    await(await post('run-stream',{...request,enhancedDesignGuidance:false,continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}})).text();
    expect(runner.prompts.at(-1)).not.toContain('OPTIONAL FOUNDATION');
  });

  it('documents the optional JSON question format accepted by the panels', async () => {
    const {request}=await fixture(false);
    const prompt=directSitePrompt(request);
    expect(emittedRenderableQuestionForm(prompt)).toBe(true);
    expect(prompt).toContain('not a required planning or approval step');
  });

  it('treats saving as part of a normal live build without changing publication status', async () => {
    const {request}=await fixture(true);
    const prompt=directSitePrompt({...request,surface:'bricks',canvasId:'canvas',prompt:'Build a studio hero'});
    expect(prompt).not.toContain('save when requested');
    expect(prompt).not.toContain('persist a compact plan');
    expect(prompt).toContain('bricks.native.changeset');
    expect(prompt).toContain('bricks.run');
    expect(prompt).toContain('Save completed work with bricks.save unless asked to leave it unsaved');
    expect(prompt).toContain('Keep publication status unchanged');
  });

  it('keeps guidance in compatible follow-ups and removes it after disabling', async () => {
    const {post, request}=await fixture(); runner.script=answerScript;
    Object.assign(request.session, {designGuidance:{revision:0,source:'existing',product:'',instructions:'',extension:{instructions:'OPTIONAL FOUNDATION',commands:{}}}});
    await(await post('run-stream',{...request,enhancedDesignGuidance:true})).text();
    expect(runner.prompts[0]).toContain('OPTIONAL FOUNDATION');
    const followup={...request,prompt:'Follow up',history:[{role:'user',content:request.prompt},{role:'assistant',content:'First answer'}]};
    await(await post('run-stream',{...followup,enhancedDesignGuidance:true,continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}})).text();
    expect(runner.contexts.at(-1)?.resumeSessionId).toBe('saved-native');
    await(await post('run-stream',{...followup,enhancedDesignGuidance:false,continuation:{id:'5'.repeat(32),token:'6'.repeat(64)}})).text();
    expect(runner.contexts.at(-1)?.resumeSessionId).toBeNull();
    expect(runner.prompts.at(-1)).not.toContain('OPTIONAL FOUNDATION');
    expect(runner.prompts.at(-1)).toContain('First answer');
  });

  it('retains native conversation continuity when the mailbox reconnects to the same page', async () => {
    const {post, request}=await fixture(); runner.script=answerScript;
    const first={...request,surface:'bricks',canvasId:'first-mailbox',canvasPostId:12};
    await(await post('run-stream',first)).text();
    const next={...first,canvasId:'replacement-mailbox',prompt:'Follow up',history:[{role:'user',content:'First request'},{role:'assistant',content:'First answer'}],continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}};
    await(await post('run-stream',next)).text();
    expect(runner.contexts.at(-1)?.resumeSessionId).toBe('saved-native');
    const connection=JSON.parse(await fs.readFile(path.join(String(runner.contexts.at(-1)?.cwd),'site-connection.json'),'utf8').catch(()=> '{}'));
    // Finalization revokes credentials; refreshed prompts still name the actual mailbox.
    expect(connection.token).toBeUndefined();
    expect(runner.prompts.at(-1)).toContain('replacement-mailbox');
    await(await post('run-stream',{...next,canvasPostId:34,continuation:{id:'5'.repeat(32),token:'6'.repeat(64)}})).text();
    expect(runner.contexts.at(-1)?.resumeSessionId).toBeNull();
  });

  it.each(['claude','opencode'])('captures and resumes %s session handles using its actual stream parser',async(parser)=>{
    const {post,request}=await fixture();runner.parser=parser;
    const text='First answer';
    if(parser==='claude') {
      runner.streamInput=true;
      runner.script=`import readline from 'node:readline';const lines=readline.createInterface({input:process.stdin});for await(const line of lines){console.log(JSON.stringify({type:'system',subtype:'init',session_id:'provider-session'}));console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'${text}'}],stop_reason:'end_turn'}}));console.log(JSON.stringify({type:'result',is_error:false,result:'${text}'}));break;}lines.close();`;
    } else runner.script=`for await(const chunk of process.stdin) {};console.log(JSON.stringify({type:'text',sessionID:'provider-session',part:{text:'${text}'}}));console.log(JSON.stringify({type:'step_finish',sessionID:'provider-session',part:{reason:'stop'}}));`;
    expect(await(await post('run-stream',request)).text()).toContain('"ok":true');
    expect(await(await post('run-stream',{...request,prompt:'Follow up',history:[{role:'user',content:request.prompt},{role:'assistant',content:text}],continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}})).text()).toContain('"ok":true');
    expect(runner.contexts).toHaveLength(2);expect(runner.contexts[1]?.resumeSessionId).toBe('provider-session');
  });

  it('admits double submission and a lost acknowledgement once, including concurrent preparation',async()=>{
    const {post,request}=await fixture();runner.script=answerScript;
    const responses=await Promise.all([post('run-stream',request),post('run-stream',request)]);
    const outputs=await Promise.all(responses.map(response=>response.text()));
    expect(outputs.every(output=>output.includes('First answer'))).toBe(true);
    expect(runner.contexts).toHaveLength(1);
    expect(await (await post('run-stream',request)).text()).toContain('First answer');
    expect(runner.contexts).toHaveLength(1);
    expect((await post('run-stream',{...request,prompt:'Different work'})).status).toBe(409);
  });

  it('reauthorizes stored output against the current site and administrator, even on a live route instance',async()=>{
    const {post,request}=await fixture();runner.script=answerScript;await(await post('run-stream',request)).text();
    expect((await post('status',request.continuation)).status).toBe(401);
    const recovery={...request.continuation,session:{...request.session,token:'pfdirect_'+'b'.repeat(64)}};
    expect((await post('status',recovery)).status).toBe(200);
    runner.userId=2;expect((await post('resume-stream',recovery)).status).toBe(404);
    runner.userId=1;runner.siteId='different-site';expect((await post('resume-stream',recovery)).status).toBe(404);
    runner.siteId='fixture-site';runner.authorized=false;expect((await post('resume-stream',recovery)).status).toBe(403);
    runner.authorized=true;expect((await post('resume-stream',{...recovery,token:'9'.repeat(64)})).status).toBe(404);
    expect(runner.contexts).toHaveLength(1);
  });

  it.each(['model','permission','lineage','fork'])('starts fresh when %s compatibility changes',async(change)=>{
    const {post,request}=await fixture();runner.script=answerScript;await(await post('run-stream',request)).text();
    const history=[{role:'user',content:'First request'},{role:'assistant',content:'First answer'}];
    if(change==='permission')runner.writable=true;
    const follow={...request,prompt:'Follow up',history:change==='lineage'?[]:history,
      ...(change==='model'?{model:'another-model'}:{}),...(change==='fork'?{conversationId:'forked-conversation'}:{}),
      ...(change==='permission'?{mode:'design',session:{...request.session,writable:true}}:{}),continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}};
    expect(await(await post('run-stream',follow)).text()).toContain('"ok":true');
    expect(runner.contexts.at(-1)?.resumeSessionId).toBeNull();
    expect(runner.contexts.at(-1)?.cwd).not.toBe(runner.contexts[0]?.cwd);
  });

  it('restarts an explicitly missing native session once with one transcript seed and a new attempt identity',async()=>{
    const {post,request}=await fixture();runner.script=answerScript;await(await post('run-stream',request)).text();
    runner.script=`for await(const chunk of process.stdin) {}; if(resumed){console.log(JSON.stringify({type:'error',message:'Missing session',error:{code:'thread_not_found'}}));process.exit(1);}console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Recovered answer'}}));`;
    const output=await(await post('run-stream',{...request,prompt:'Follow up',history:[{role:'user',content:'First request'},{role:'assistant',content:'First answer'}],continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}})).text();
    expect(output).toContain('Recovered answer');expect(output).toContain('"ok":true');
    expect(runner.contexts).toHaveLength(3);expect(runner.contexts[1]?.resumeSessionId).toBe('saved-native');expect(runner.contexts[2]?.resumeSessionId).toBeNull();
    expect(runner.prompts[1]).not.toContain('user: First request');expect(runner.prompts[2]).toContain('user: First request');
    const events=output.trim().split('\n').map(line=>JSON.parse(line));
    expect(new Set(events.map(event=>event.attemptId)).size).toBe(2);
  });

  it('does not restart a missing session after a native operation was dispatched',async()=>{
    const {post,request}=await fixture();runner.script=answerScript;await(await post('run-stream',request)).text();
    runner.script=`import fs from 'node:fs';for await(const chunk of process.stdin) {};const connection=JSON.parse(fs.readFileSync('site-connection.json','utf8'));fs.appendFileSync('site-tool-journal.jsonl',JSON.stringify({runId:connection.runId,phase:'dispatched',commandId:'owned-command'})+String.fromCharCode(10));console.log(JSON.stringify({type:'error',message:'Missing session',error:{code:'thread_not_found'}}));process.exit(1);`;
    const output=await(await post('run-stream',{...request,prompt:'Follow up',history:[{role:'user',content:'First request'},{role:'assistant',content:'First answer'}],continuation:{id:'3'.repeat(32),token:'4'.repeat(64)}})).text();
    expect(output).toContain('"outcome":"failed"');expect(runner.contexts).toHaveLength(2);
    const journal=await fs.readFile(path.join(String(runner.contexts[1]?.cwd),'site-tool-journal.jsonl'),'utf8');
    expect(JSON.parse(journal.trim())).toMatchObject({runId:'3'.repeat(32),phase:'dispatched',commandId:'owned-command'});
  });

  it.each([
    {text:'A planning answer with no file.',error:false,exit:0,outcome:'answered'},
    {text:'<question-form>{"questions":[{"id":"choice","question":"Which style?"}]}</question-form>',error:false,exit:0,outcome:'awaiting_input'},
    {text:'Partial output.',error:true,exit:0,outcome:'failed'},
    {text:'Partial output.',error:false,exit:3,outcome:'failed'},
  ])('records $outcome from structured lifecycle evidence',async({text,error,exit,outcome})=>{
    const {post,request}=await fixture();
    runner.script=`for await(const chunk of process.stdin) {};console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:${JSON.stringify(text)}}}));${error?"console.log(JSON.stringify({type:'error',message:'Unrecovered failure'}));":''}process.exit(${exit});`;
    expect(await(await post('run-stream',request)).text()).toContain(`"outcome":"${outcome}"`);
  });

  it('retains completed events across a new route instance and replays only missing sequences', async () => {
    runner.writable = false;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-durable-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    const continuation = { id: 'd'.repeat(32), token: 'e'.repeat(64) };
    runner.script = `for await(const chunk of process.stdin) {}; console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Persisted answer'}}));`;
    const response = await fetch(url + '/api/pixflow/direct-site/run-stream', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      agentId:'codex',prompt:'Answer',history:[],continuation,
      session:{endpoint:url+'/tools',token:'pfdirect_'+'a'.repeat(64),writable:false,expiresAt:Date.now()/1000+300},
    })});
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    const answer = events.find(event => event.type === 'text_delta');
    const restarted = express(); restarted.use(express.json());
    registerDirectSiteRunRoutes(restarted, dir, (_req, _res, next) => next());
    const restartedUrl = await listen(restarted);
    const replay = await fetch(restartedUrl+'/api/pixflow/direct-site/resume-stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...continuation,afterSequence:answer.sequence,session:{endpoint:url+'/tools',token:'pfdirect_'+'b'.repeat(64),writable:false}})});
    expect(replay.status).toBe(200);
    expect(await replay.text()).not.toContain('Persisted answer');
    expect(runner.contexts).toHaveLength(1);
  });

  it('continues the captured native session with a renewed connection and without seeding the transcript twice', async () => {
    runner.writable = false;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-native-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    const request = {agentId:'codex',conversationId:'conversation-one',surface:'admin',prompt:'First request',history:[] as Array<{role:string;content:string}>,
      session:{endpoint:url+'/tools',token:'pfdirect_'+'a'.repeat(64),writable:false,expiresAt:Date.now()/1000+300}};
    runner.script = `let prompt=''; for await(const chunk of process.stdin) prompt+=chunk; console.log(JSON.stringify({type:'thread.started',thread_id:'native-session-one'})); console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'First answer'}}));`;
    await (await fetch(url+'/api/pixflow/direct-site/run-stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)})).text();
    runner.script = `let prompt=''; for await(const chunk of process.stdin) prompt+=chunk; if(prompt.includes('user: First request'))process.exit(3); console.log(JSON.stringify({type:'thread.started',thread_id:'native-session-one'})); console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Second answer'}}));`;
    const follow = await fetch(url+'/api/pixflow/direct-site/run-stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...request,prompt:'Follow up',history:[{role:'user',content:'First request'},{role:'assistant',content:'First answer'}],session:{...request.session,token:'pfdirect_'+'b'.repeat(64)}})});
    expect(await follow.text()).toContain('"ok":true');
    expect(runner.contexts.at(-1)?.resumeSessionId).toBe('native-session-one');
    expect(runner.contexts[0]?.cwd).toBe(runner.contexts[1]?.cwd);
    expect(await fs.readFile(path.join(String(runner.contexts[1]?.cwd),'AGENTS.md'),'utf8')).not.toContain(request.session.token);
  });

  it('accepts structured successful completion after a recovered error while preserving the diagnostic event', async () => {
    runner.writable = false;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-outcome-')); dirs.push(dir);
    const app = express(); app.use(express.json()); registerDirectSiteRunRoutes(app, dir, (_req,_res,next)=>next());
    const url = await listen(app);
    runner.script = `for await(const chunk of process.stdin) {}; for(const event of [{type:'error',message:'Temporary tool failure'},{type:'item.completed',item:{type:'agent_message',text:'Repaired'}},{type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}])console.log(JSON.stringify(event));`;
    const response = await fetch(url+'/api/pixflow/direct-site/run-stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agentId:'codex',prompt:'Answer',history:[],session:{endpoint:url+'/tools',token:'pfdirect_'+'a'.repeat(64),writable:false,expiresAt:0}})});
    const output = await response.text();
    expect(output).toContain('Temporary tool failure');
    expect(output).toContain('"ok":true');
    expect(output).toContain('"outcome":"answered"');
  });

  it.each([
    { name: 'pending native edit', entries: [{tool:'bricks.mutate',phase:'received',ok:true,pending:true,commandId:'cmd'}], outcome:'interrupted' },
    { name: 'pending Bricks changeset', entries: [{tool:'bricks.native.changeset',phase:'received',ok:true,pending:true,commandId:'cmd'}], outcome:'interrupted' },
    { name: 'acknowledged Bricks changeset', entries: [{tool:'bricks.native.changeset',phase:'received',ok:true,pending:true,commandId:'cmd'},{tool:'bricks.result',phase:'received',ok:true,pending:false,commandId:'cmd'}], outcome:'completed' },
    { name: 'unrecovered native rejection', entries: [{tool:'bricks.mutate',phase:'received',ok:false,pending:false}], outcome:'failed' },
    { name: 'acknowledged native edit', entries: [{tool:'bricks.mutate',phase:'received',ok:true,pending:true,commandId:'cmd'},{tool:'bricks.result',phase:'received',ok:true,pending:false,commandId:'cmd'}], outcome:'completed' },
    { name: 'repaired tool rejection', entries: [{tool:'bricks.mutate',phase:'received',ok:false},{tool:'bricks.mutate',phase:'received',ok:true,pending:false}], outcome:'completed' },
    { name: 'unrelated successful read after rejection', entries: [{tool:'bricks.mutate',phase:'received',ok:false},{tool:'bricks.canvases',phase:'received',ok:true}], outcome:'failed' },
    { name: 'lost site response', entries: [{tool:'bricks.mutate',phase:'dispatched',requestId:'req'},{tool:'bricks.mutate',phase:'uncertain',requestId:'req'}], outcome:'interrupted' },
    { name: 'inspection of an older expired command', entries: [{tool:'bricks.result',phase:'received',ok:false,pending:false,commandId:'older-command'}], outcome:'completed' },
    { name: 'repair after a rejected native acknowledgement', entries: [{tool:'bricks.mutate',phase:'received',ok:true,pending:true,commandId:'bad'},{tool:'bricks.result',phase:'received',ok:false,pending:false,commandId:'bad'},{tool:'bricks.mutate',phase:'received',ok:true,pending:true,commandId:'repair'},{tool:'bricks.result',phase:'received',ok:true,pending:false,commandId:'repair'}], outcome:'completed' },
  ])('does not let a successful agent exit hide $name', async ({entries,outcome}) => {
    const {post,request}=await fixture(true);
    runner.script=`import fs from 'node:fs';for await(const chunk of process.stdin) {};const connection=JSON.parse(fs.readFileSync('site-connection.json','utf8'));for(const entry of ${JSON.stringify(entries)})fs.appendFileSync('site-tool-journal.jsonl',JSON.stringify({...entry,runId:connection.runId})+String.fromCharCode(10));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Run ended.'}}));console.log(JSON.stringify({type:'turn.completed'}));`;
    expect(await(await post('run-stream',request)).text()).toContain(`"outcome":"${outcome}"`);
  });
  it('searches stock through the local media service without sending the site credential', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-stock-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    const calls: unknown[] = [];
    app.post('/stock', (req, res) => { calls.push({ body: req.body, authorization: req.headers.authorization }); res.json({ ok: true, images: [{ id: 'photo' }] }); });
    const url = await listen(app);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', stockEndpoint: url + '/stock', token: 'site-private' }));
    const result = await promisify(execFile)(process.execPath, ['site-tool.mjs', 'media.stock.search', '--query', 'creative studio'], { cwd: dir });
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, images: [{ id: 'photo' }] });
    expect(calls).toEqual([{ body: { query: 'creative studio' }, authorization: undefined }]);
  });
  it('accepts common WordPress read flags with typed IDs and rejects ambiguous values', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct read café ')); dirs.push(dir);
    const app = express(); app.use(express.json()); const calls: unknown[] = [];
    app.post('/tools', (req, res) => { calls.push(req.body); res.json({ ok: true }); });
    const url = await listen(app);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'test-only' }));
    const run = (args: string[]) => promisify(execFile)(process.execPath, ['site-tool.mjs', ...args], { cwd: dir });
    await run(['wordpress.media.list', '--search', 'pottery café', '--mimeType', 'image', '--perPage', '12']);
    await run(['wordpress.posts.get', '--postId', '388']);
    await run(['wordpress.media.inspect', '--attachmentId', '395']);
    expect(calls).toEqual([
      expect.objectContaining({tool:'wordpress.media.list',arguments:{search:'pottery café',mimeType:'image',perPage:12}}),
      expect.objectContaining({tool:'wordpress.posts.get',arguments:{postId:388}}),
      expect.objectContaining({tool:'wordpress.media.inspect',arguments:{attachmentId:395}}),
    ]);
    for (const value of ['NaN','1.5','-1','0','9007199254740992']) {
      await expect(run(['wordpress.posts.get','--postId',value])).rejects.toMatchObject({code:1});
    }
    await expect(run(['wordpress.posts.get','{"postId":387}','--postId','388'])).rejects.toMatchObject({code:1});
    await expect(run(['wordpress.posts.get','--postId'])).rejects.toMatchObject({code:1});
    await expect(run(['wordpress.posts.update','--postId','388'])).rejects.toMatchObject({code:1});
    expect(calls).toHaveLength(3);
  });
  it('explains unquoted multiword flags without dispatching a partial search', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-quoted-query-')); dirs.push(dir);
    const app = express(); app.use(express.json()); let calls = 0;
    app.post('/tools', (_req, res) => { calls++; res.json({ ok: true }); });
    const url = await listen(app);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'test-only' }));
    await expect(promisify(execFile)(process.execPath, ['site-tool.mjs', 'skills.list', '--query', 'date', 'query'], { cwd: dir }))
      .rejects.toMatchObject({ stdout: expect.stringContaining('Quote multiword flag values') });
    expect(calls).toBe(0);
  });
  it('forwards named-tool discovery flags and rejects conflicting or missing names before dispatch', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-tool-name-')); dirs.push(dir);
    const app = express(); app.use(express.json()); const calls: unknown[] = [];
    app.post('/tools', (req, res) => { calls.push(req.body); res.json({ ok: true }); });
    const url = await listen(app);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'test-only' }));
    await promisify(execFile)(process.execPath, ['site-tool.mjs', 'plugin.tools', '--name', 'native-read'], { cwd: dir });
    expect(calls).toEqual([expect.objectContaining({ tool: 'plugin.tools', arguments: { name: 'native-read' } })]);
    await fs.writeFile(path.join(dir, 'args.json'), JSON.stringify({ name: 'other' }));
    await expect(promisify(execFile)(process.execPath, ['site-tool.mjs', 'plugin.call', '@args.json', '--name', 'native-read'], { cwd: dir }))
      .rejects.toMatchObject({ stdout: expect.stringContaining('Conflicting name') });
    await expect(promisify(execFile)(process.execPath, ['site-tool.mjs', 'plugin.tools', '--name'], { cwd: dir }))
      .rejects.toMatchObject({ stdout: expect.stringContaining('--name requires a value') });
    expect(calls).toHaveLength(1);
  });
  it('waits only for explicitly unaccepted busy commands, never resubmitting accepted work', async () => {
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'direct-busy-'));dirs.push(dir);
    const app=express();app.use(express.json());let submissions=0;let results=0;
    app.post('/tools',(req,res)=>{
      if(req.body.tool==='bricks.result'){results++;res.json({ok:true,result:'finished'});return;}
      submissions++;
      res.json(submissions<3 ? {ok:false,code:'canvas_busy',accepted:false,retryAfterMs:250} : {pending:true,commandId:'a'.repeat(32)});
    });
    const url=await listen(app);
    await fs.writeFile(path.join(dir,'site-tool.mjs'),DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir,'visual-capture.mjs'),'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir,'site-connection.json'),JSON.stringify({endpoint:url+'/tools',token:'test-only'}));
    const result=await promisify(execFile)(process.execPath,['site-tool.mjs','bricks.mutate','{"operations":[]}'],{cwd:dir});
    expect(JSON.parse(result.stdout)).toEqual({ok:true,result:'finished'});
    expect(submissions).toBe(3);expect(results).toBe(1);
  });
  it.each(['bricks', 'etch', 'elementor', 'gutenberg'])('keeps generated %s CLI tools on the original tab through reconnect', async builder => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-origin-')); dirs.push(dir);
    const app = express(); app.use(express.json()); let submissions = 0, polls = 0;
    app.post('/tools', (req, res) => {
      if (req.body.tool === builder + '.result') { polls++; res.json({ ok: true }); return; }
      expect(req.body.arguments).toMatchObject({ canvasId: 'original', expectedPostId: 42 });
      if (builder === 'gutenberg') expect(req.body.arguments.expectedEntity).toEqual({type:'wp_block',id:'42'});
      res.json(++submissions === 1 ? { code: 'canvas_disconnected', accepted: false, retryAfterMs: 250 } : { pending: true, commandId: 'a'.repeat(32) });
    });
    const url = await listen(app);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'fixture', editorTarget: { builder, canvasId: 'original', postId: 42, ...(builder === 'gutenberg' ? {entity:{type:'wp_block',id:'42'}} : {}) } }));
    const result = await promisify(execFile)(process.execPath, ['site-tool.mjs', builder + '.save', '{}'], { cwd: dir });
    expect(JSON.parse(result.stdout)).toEqual({ ok: true });
    expect(submissions).toBe(2); expect(polls).toBe(1);
  });
  it('sends script files as source text without executing them locally or shell serialization', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-code-file-')); dirs.push(dir);
    const site = express(); site.use(express.json());
    const calls: unknown[] = [];
    site.post('/tools', (req, res) => { calls.push(req.body); res.json({ ok: true }); });
    const url = await listen(site);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'fixture', canvasId: 'canvas', canvasPostId: 12 }));
    const code = 'await builder.step("Créative", () => builder.refresh()); return `Text ${1}`;';
    await fs.writeFile(path.join(dir, 'build.js'), '\ufeff' + code, 'utf16le');
    const run = promisify(execFile);
    await run(process.execPath, ['site-tool.mjs', 'bricks.run', '--code-file', 'build.js', '--output', 'result.json'], { cwd: dir });
    expect(calls).toEqual([{ tool: 'bricks.run', arguments: { code, canvasId: 'canvas', expectedPostId: 12 } }]);
    for (const flags of [['--code-file'], ['--code-file', '--output', 'result.json'], ['--code-file', 'missing.js']]) {
      await expect(run(process.execPath, ['site-tool.mjs', 'bricks.run', ...flags], { cwd: dir })).rejects.toMatchObject({ code: 1 });
    }
    expect(calls).toHaveLength(1);
    await run(process.execPath, ['site-tool.mjs', 'help', '--topic', 'bricks'], { cwd: dir });
    await run(process.execPath, ['site-tool.mjs', 'bricks.run', '--code-file', 'build.js', '--response', 'value'], { cwd: dir });
    expect(calls.slice(1)).toEqual([
      { tool: 'help', arguments: { topic: 'bricks' } },
      { tool: 'bricks.run', arguments: { code, response: 'value', canvasId: 'canvas', expectedPostId: 12 } },
    ]);
    await expect(run(process.execPath, ['site-tool.mjs', 'help', '--topic'], { cwd: dir })).rejects.toMatchObject({ code: 1 });
    expect(calls).toHaveLength(3);
    await run(process.execPath, ['site-tool.mjs', 'bricks.run', '{"response":"value"}', '--code-file', 'build.js', '--response', 'value'], { cwd: dir });
    expect(calls).toHaveLength(4);
    await expect(run(process.execPath, ['site-tool.mjs', 'bricks.run', '{"response":"full"}', '--code-file', 'build.js', '--response', 'value'], { cwd: dir })).rejects.toMatchObject({ code: 1 });
    expect(calls).toHaveLength(4);
    await run(process.execPath, ['site-tool.mjs', 'bricks.run', '--code', 'return 42;', '--response', 'value'], { cwd: dir });
    expect(calls.at(-1)).toEqual({ tool: 'bricks.run', arguments: { code: 'return 42;', response: 'value', canvasId: 'canvas', expectedPostId: 12 } });
    await expect(run(process.execPath, ['site-tool.mjs', 'bricks.run', '--code', 'return 42;', '--code-file', 'build.js'], { cwd: dir })).rejects.toMatchObject({ code: 1 });
    expect(calls).toHaveLength(5);
    await fs.writeFile(path.join(dir, 'etch-target.json'), JSON.stringify({ canvasId: 'etch-canvas', expectedPostId: 34 }));
    await run(process.execPath, ['site-tool.mjs', 'etch.run', '@etch-target.json', '--code-file', 'build.js'], { cwd: dir });
    expect(calls.at(-1)).toEqual({ tool: 'etch.run', arguments: { code, canvasId: 'etch-canvas', expectedPostId: 34 } });
    await fs.writeFile(path.join(dir, 'elementor-target.json'), JSON.stringify({ canvasId: 'elementor-canvas', expectedPostId: 56 }));
    await run(process.execPath, ['site-tool.mjs', 'elementor.run', '@elementor-target.json', '--code-file', 'build.js'], { cwd: dir });
    expect(calls.at(-1)).toEqual({ tool: 'elementor.run', arguments: { code, canvasId: 'elementor-canvas', expectedPostId: 56 } });
    await fs.writeFile(path.join(dir, 'late.json'), JSON.stringify({args:{label:'Late file'},response:'value'}));
    await run(process.execPath, ['site-tool.mjs', 'bricks.run', '--code-file', 'build.js', '@late.json', '--output', 'late-result.json'], {cwd:dir});
    expect(calls.at(-1)).toEqual({tool:'bricks.run',arguments:{args:{label:'Late file'},response:'value',code,canvasId:'canvas',expectedPostId:12}});
    await fs.writeFile(path.join(dir, 'build-args.json'), JSON.stringify({response:'value'}));
    await run(process.execPath, ['site-tool.mjs','bricks.run','build-args.json','--code-file','build.js'], {cwd:dir});
    expect(calls.at(-1)).toEqual({tool:'bricks.run',arguments:{code,response:'value',canvasId:'canvas',expectedPostId:12}});
    const sent=calls.length;
    for(const flags of [
      ['site-connection.json','--code-file','build.js'],
      ['build-args.json','--code-file','build.js','@late.json'],
      ['@late.json','--code-file','build.js','@late.json'],
      ['--code-file','build.js','@late.json','--response','full'],
      ['--code-file','build.js','--response','full','@late.json'],
    ]) await expect(run(process.execPath,['site-tool.mjs','bricks.run',...flags],{cwd:dir})).rejects.toMatchObject({code:1});
    expect(calls).toHaveLength(sent);
  });
  it('preserves skill path flags and reports unsupported flags before sending a request', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-skill-flags-')); dirs.push(dir);
    const site = express(); site.use(express.json());
    const calls: unknown[] = [];
    site.post('/tools', (req, res) => { calls.push(req.body); res.json({ ok: true }); });
    const url = await listen(site);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'fixture' }));
    const run = promisify(execFile);
    await run(process.execPath, ['site-tool.mjs', 'skills.read', '--paths', 'bricks/operations/live-builder.md', 'bricks/workflows/enhanced-design.md', '--output', 'refs.json'], { cwd: dir });
    expect(calls).toEqual([{ tool: 'skills.read', arguments: { paths: ['bricks/operations/live-builder.md', 'bricks/workflows/enhanced-design.md'] } }]);
    await run(process.execPath, ['site-tool.mjs', 'skills.read', '--path', 'bricks/index.md'], { cwd: dir });
    expect(calls.at(-1)).toEqual({ tool: 'skills.read', arguments: { path: 'bricks/index.md' } });
    for (const flags of [['--paths'], ['--paths', '--output', 'refs.json'], ['--unknown', 'value']]) {
      await expect(run(process.execPath, ['site-tool.mjs', 'skills.read', ...flags], { cwd: dir })).rejects.toMatchObject({ code: 1 });
    }
    expect(calls).toHaveLength(2);
    await expect(run(process.execPath, ['site-tool.mjs', 'batch', '{calls:[]}'], { cwd: dir })).rejects.toMatchObject({stdout:expect.stringContaining('No site operation was dispatched')});
    expect(calls).toHaveLength(2);
  });
  it('reports invalid argument-file encoding without sending replacement characters to WordPress', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-encoding-')); dirs.push(dir);
    const site = express(); site.use(express.json());
    const calls: unknown[] = [];
    site.post('/tools', (req, res) => { calls.push(req.body); res.json({ ok: true }); });
    const url = await listen(site);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'fixture' }));
    await fs.writeFile(path.join(dir, 'args.json'), Buffer.concat([Buffer.from('{"title":"Orbit '), Buffer.from([0x97]), Buffer.from(' Studio"}')]));
    const run = promisify(execFile);
    await expect(run(process.execPath, ['site-tool.mjs', 'wordpress.run', '@args.json'], { cwd: dir }))
      .rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('UTF-8') });
    expect(calls).toEqual([]);
    await fs.writeFile(path.join(dir, 'args.json'), JSON.stringify({ title: 'Orbit — Studio' }), 'utf8');
    await run(process.execPath, ['site-tool.mjs', 'wordpress.run', '@args.json'], { cwd: dir });
    expect(calls).toEqual([{ tool: 'wordpress.run', arguments: { title: 'Orbit — Studio' } }]);
  });
  it('executes batch reads and writes UTF-8 directly from a PowerShell UTF-16 argument file', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-helper-')); dirs.push(dir);
    const site = express(); site.use(express.json());
    const calls: string[] = [];
    site.post('/tools', (req, res) => { calls.push(req.body.tool); res.json({ text: 'Créative — studio', tool: req.body.tool }); });
    const url = await listen(site);
    await fs.writeFile(path.join(dir, 'site-tool.mjs'), DIRECT_SITE_TOOL_SOURCE);
    await fs.writeFile(path.join(dir, 'visual-capture.mjs'), 'export function captureAgentPage() {}');
    await fs.writeFile(path.join(dir, 'site-connection.json'), JSON.stringify({ endpoint: url + '/tools', token: 'fixture' }));
    await fs.writeFile(path.join(dir, 'args.json'), '\ufeff' + JSON.stringify({ calls: [{ tool: 'skills.read' }, { tool: 'abilities.list' }] }), 'utf16le');
    const run = promisify(execFile);
    const { stdout } = await run(process.execPath, ['site-tool.mjs', 'batch', '@args.json', '--output', 'result.json'], { cwd: dir });
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, output: 'result.json' });
    const result = JSON.parse(await fs.readFile(path.join(dir, 'result.json'), 'utf8'));
    expect(result.results.map((item: { result: { text: string } }) => item.result.text)).toEqual(['Créative — studio', 'Créative — studio']);
    expect(calls).toEqual(['skills.read', 'abilities.list']);
    await expect(run(process.execPath, ['site-tool.mjs', 'batch', '@args.json', '--output'], { cwd: dir })).rejects.toMatchObject({ code: 1 });
    expect(calls).toHaveLength(2);
  });
  it('resolves mention file hints without restricting other skills or making discovery a prerequisite', async () => {
    const site = express(); site.use(express.json());
    site.post('/tools', (req,res) => { expect(req.body).toEqual({tool:'skills.list',arguments:{ids:['query-loops']}});res.json({mentions:[{id:'query-loops',paths:['bricks/elements/leaves/query-loop.md']}]}); });
    const url = await listen(site);
    const input = {agentId:'codex',prompt:'Build and research',history:[],context:{selectedSkills:['query-loops']},session:{endpoint:url+'/tools',token:'pfdirect_'+'a'.repeat(64),writable:true,expiresAt:0}};
    const context = await directSkillContext(input,new AbortController().signal);
    const prompt = directSitePrompt({...input,context});
    expect(prompt).toContain('bricks/elements/leaves/query-loop.md');
    expect(prompt).toContain('Use other installed Pixflow skills and online research when relevant');
    expect(await directSkillContext({...input,session:{...input.session,endpoint:url+'/missing'}},new AbortController().signal)).toEqual(input.context);
  });
  it('replays a continued run after its browser reloads without spawning it again', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-reload-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    const continuation = { id: 'a'.repeat(32), token: 'b'.repeat(64) };
    runner.script = `for await(const chunk of process.stdin) {};
      console.log(JSON.stringify({type:'item.completed',item:{id:'first',type:'agent_message',text:'Before reload.'}}));
      await new Promise(r=>setTimeout(r,500));
      console.log(JSON.stringify({type:'item.completed',item:{id:'last',type:'agent_message',text:'After reload.'}}));`;
    const response = await fetch(url + '/api/pixflow/direct-site/run-stream', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({
      agentId:'codex',prompt:'Continue through a reload',history:[],continuation,
      session:{endpoint:url+'/tools',token:'pfdirect_'+'a'.repeat(64),writable:true,expiresAt:Date.now()/1000+300},
    }) });
    const reader = response.body!.getReader(); await reader.read(); await reader.cancel();
    const resumed = await fetch(url + '/api/pixflow/direct-site/resume-stream', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(continuation)});
    expect(resumed.status).toBe(200);
    const output = await resumed.text();
    expect(output).toContain('Before reload.'); expect(output).toContain('After reload.');
    expect(output.match(/After reload\./g)).toHaveLength(1);
    expect(await fs.readdir(directWorkspaceRoot(dir))).toHaveLength(1);
    const denied = await fetch(url + '/api/pixflow/direct-site/resume-stream', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...continuation,token:'c'.repeat(64)})});
    expect(denied.status).toBe(404);
  });

  it('captures pages through the local screenshot service without sending the site credential', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-capture-test-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    const calls: unknown[] = [];
    app.post('/api/pixflow/visual-capture', (req, res) => {
      expect(req.headers.authorization).toBeUndefined(); calls.push(req.body);
      res.json({ ok: true, browser: 'fixture', errors: [], captures: [{ viewport: 'mobile', width: 390, height: 844, mimeType: 'image/png', base64: 'iVBORw==', sha256: 'fixture',
        layout: { typography: { rootFontSize: '16px', samples: [{ selector: 'p', text: 'Visible copy', fontSize: '16px', fontFamily: 'Arial', lineHeight: '24px' }] } } }] });
    });
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    runner.script = `import fs from 'node:fs/promises'; import {execFileSync,spawnSync} from 'node:child_process';
      for await (const chunk of process.stdin) {}
      await fs.writeFile('capture.json',String.fromCharCode(0xfeff)+JSON.stringify({url:'https://example.test',viewports:[{id:'mobile',width:390,height:844}]}));
      const result=JSON.parse(execFileSync(process.execPath,['site-tool.mjs','browser.capture','@capture.json'],{encoding:'utf8'}));
      if(result.captures[0].base64 || (await fs.readFile(result.captures[0].path)).toString('hex')!=='89504e47') process.exit(2);
      if(result.captures[0].typography.styles[0].examples[0].text!=='Visible copy') process.exit(3);
      const invalid=spawnSync(process.execPath,['site-tool.mjs','help','{bad'],{encoding:'utf8'});
      if(invalid.status!==1 || JSON.parse(invalid.stdout).ok!==false || invalid.stderr) process.exit(3);`;
    const response = await fetch(url + '/api/pixflow/direct-site/run-stream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId: 'codex', prompt: 'Inspect the page', history: [], session: { endpoint: url + '/unused', token: 'pfdirect_' + 'a'.repeat(64), writable: true, expiresAt: 0 } }) });
    expect(await response.text()).toContain('"ok":true');
    expect(calls).toEqual([{url:'https://example.test',viewports:[{id:'mobile',width:390,height:844}]}]);
  });
  it('does not advertise image generation in Free, including resumed turns and saved override preferences', () => {
    const input = { agentId: 'codex', prompt: 'Build a section', history: [], session: { endpoint: 'https://example.test', token: 'test', expiresAt: 9999999999, writable: true } };
    for (const resumed of [false, true]) {
      const prompt = directSitePrompt(input, true, true, resumed, false);
      expect(prompt).toContain('Image generation and generated-image import are unavailable');
      expect(prompt).not.toContain('Image generation preference:');
      expect(prompt).not.toContain('Use the configured Pixflow media providers');
    }
    expect(directSitePrompt(input, true, true, false, true)).toContain(process.platform === 'win32' ? 'site-tool.cmd media.generate' : 'site-tool.mjs media.generate');
  });
  it.each(['codex', 'claude'])('supplies the decorative border limit to %s in both Bricks styling modes', agentId => {
    const input = { agentId, canvasId: 'canvas', prompt: 'Build a page', history: [], session: { endpoint: 'https://example.test', token: 'test', writable: true, expiresAt: 0 } };
    for (const bricksUseSiteStyles of [true, false]) {
      const prompt = directSitePrompt({ ...input, bricksUseSiteStyles }, false, true, false, true, false, [], undefined, true);
      expect(prompt).toContain('decorative borders to 1 CSS pixel');
      expect(prompt).toContain('Only a genuine blockquote may use a thicker decorative border on the quote itself.');
      expect(prompt).toContain('focus outlines');
    }
  });
  it('keeps classes in both styling modes and applies explicit choices over saved defaults', () => {
    const input = { agentId: 'codex', canvasId: 'canvas', prompt: 'Build a section', history: [], session: { endpoint: 'https://example.test', token: 'test', expiresAt: 9999999999, writable: true } };
    expect(directSitePrompt(input)).toContain('Design styling: Use site styles');
    const resumed=directSitePrompt({...input,canvasId:'renewed-canvas',context:{revision:'new-revision'}},false,true,true);
    expect(resumed).not.toContain('The tool catalogue');
    expect(resumed).toContain('renewed-canvas');
    expect(resumed).toContain('new-revision');
    expect(resumed).toContain('Build a section');
    expect(resumed.length).toBeLessThan(directSitePrompt(input).length/2);
    expect(directSitePrompt(input, false, false)).toContain('Design styling: Custom styling');
    const custom = directSitePrompt({ ...input, bricksUseSiteStyles: false });
    expect(custom).toContain('native Bricks global classes');
    expect(custom).toContain('not element IDs');
    expect(custom).toContain('Design styling: Custom styling');
    expect(directSitePrompt({ ...input, bricksUseSiteStyles: true }, false, false)).toContain('Design styling: Use site styles');
  });
  it.each([false,true])('keeps the Bricks helper examples in the selected workflow (Library %s)', library => {
    const designGuidance = {revision:1,source:'existing' as const,product:'',instructions:'',workflowOwnsStyling:library};
    const input = {agentId:'codex',canvasId:'tab',prompt:'Build here',history:[],session:{endpoint:'https://site.example',token:'fixture',expiresAt:0,writable:true,designGuidance}};
    const prompt = directSitePrompt(input);
    expect(prompt).not.toContain('send it via the configured MCP tool');
    expect(prompt).not.toContain(library ? 'bricks/classic/live-builder.md' : 'bricks/operations/live-builder.md');
  });
  it.each(['regular','site','reference'])('preserves %s workflow ownership across transports and follow-ups', mode => {
    const workflow = mode === 'regular' ? '' : 'Pinned Library selection: '+mode;
    const input = {agentId:'codex',canvasId:'tab',prompt:'Build here',history:[],session:{
      endpoint:'https://site.example',token:'fixture',expiresAt:0,writable:true,
      designGuidance:{revision:1,source:'existing' as const,product:'',instructions:'',workflowOwnsStyling:!!workflow,workflowContext:workflow},
    }};
    for (const mcp of [false,true]) for (const resume of [false,true]) for (const generation of [false,true]) {
      const prompt=directSitePrompt(input,false,true,resume,generation,false,[],undefined,mcp);
      if(workflow) expect(prompt.split(workflow)).toHaveLength(2);
      else expect(prompt).not.toContain('Pinned Library');
      if(!generation) expect(prompt).not.toContain('then authorised media.generate');
      if(!mcp) expect(prompt).not.toContain('send it via the configured MCP tool');
      if(mcp) expect(prompt).not.toContain('Work through site-tool.mjs');
    }
  });
  it('binds the CLI helper to its canvas and waits for acknowledgment without replaying edits', async () => {
    const calls: Array<{ tool: string; arguments: Record<string, unknown> }> = [];
    const site = express(); site.use(express.json());
    site.post('/tools', (req, res) => {
      calls.push(req.body);
      res.json(req.body.tool === 'bricks.mutate' ? { pending: true, commandId: 'cmd' } : { ok: true, result: { revision: 'live:2', saved: false } });
    });
    const siteUrl = await listen(site);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-canvas-test-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    runner.script = `import {execFileSync} from 'node:child_process';
      let prompt=''; for await (const chunk of process.stdin) prompt+=chunk;
      if(!prompt.includes('live canvas is authoritative')||!prompt.includes('bricks.run')) throw new Error('Missing live tool instructions');
      const value=JSON.parse(execFileSync(process.execPath,['site-tool.mjs','bricks.mutate','{}'],{encoding:'utf8'}));
      if(value.result.revision!=='live:2'||value.result.saved!==false) process.exit(2);`;
    const response = await fetch(url + '/api/pixflow/direct-site/run-stream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId: 'codex', canvasId: 'tab-1', prompt: 'Edit the heading', history: [], session: { endpoint: siteUrl + '/tools', token: 'pfdirect_' + 'a'.repeat(64), writable: true, expiresAt: Date.now()/1000+60 } }) });
    expect(await response.text()).toContain('"ok":true');
    expect(calls).toEqual([{ tool: 'bricks.context', arguments: { canvasId: 'tab-1', revision: '' } }, { tool: 'bricks.mutate', arguments: { canvasId: 'tab-1' } }, { tool: 'bricks.result', arguments: { commandId: 'cmd' } }]);
  });
  it('does not poll Bricks or teach its query workflow on an Elementor canvas', async () => {
    const {request, post} = await fixture(true);
    runner.script = answerScript;
    const response = await post('run-stream', {...request, context:{editor:'elementor'}, canvasId:'elementor-target', prompt:'Change the query'});
    expect(await response.text()).toContain('"ok":true');
    expect(runner.prompts[0]).toContain('live Elementor editor');
    expect(runner.prompts[0]).not.toContain('For ordinary Bricks queries');
    const cwd = String(runner.contexts[0]?.cwd);
    expect(await fs.readdir(cwd)).not.toContain('BRICKS-CONTEXT.md');
  });
  it('omits Bricks construction guidance for an inactive integration, including resumed turns', () => {
    const input = { agentId: 'codex', prompt: 'Review my WordPress site', history: [], enhancedDesignGuidance: true,
      context: { bricksIntegrationActive: false }, session: { endpoint: 'https://example.test/tools', token: 'unused', writable: true, expiresAt: 0 } };
    const prompt = directSitePrompt(input);
    expect(prompt).not.toContain('BRICKS-CONTEXT.md');
    expect(prompt).not.toContain('help --topic bricks');
    expect(prompt).not.toContain('bricks/workflows/enhanced-design.md');
    expect(prompt).toContain('Bricks is not active on this site');
    expect(directSitePrompt(input, false, true, true)).toContain('Bricks inactive');
  });
  it.each(['bricks', 'etch', 'elementor'])('routes design polish to the active %s editor, including follow-ups', editor => {
    const input = { agentId: 'codex', prompt: 'Improve this page', history: [], enhancedDesignGuidance: true, canvasId: 'legacy', context: { editor, bricksIntegrationActive: true, etchIntegrationActive: true, elementorIntegrationActive: true }, session: { endpoint: 'https://example.test/tools', token: 'unused', writable: true, expiresAt: 0 } };
    const path = editor === 'bricks' ? 'give the page a clear reading order' : `${editor}/design-polish.md`;
    Object.assign(input.session, {designGuidance:{revision:0,source:'existing',product:'',instructions:'',extension:{instructions:editor === 'bricks' ? 'Generic design extension' : path,commands:{}}}});
    expect(directSitePrompt(input)).toContain(path);
    expect(directSitePrompt(input, false, true, true)).toContain(path);
    expect(directSitePrompt({ ...input, enhancedDesignGuidance: false })).not.toContain(path);
  });
  it.each(['codex', 'claude'])('keeps one section fallback for %s across Bricks transports and resumed chats', agentId => {
    const input = { agentId, canvasId: 'canvas', prompt: 'Build a visitor page', history: [], context: {editor: 'bricks'}, session: {endpoint:'https://site.example/tools',token:'fixture',writable:true,expiresAt:0} };
    for (const structured of [true, false]) for (const resumed of [true, false]) {
      const prompt = directSitePrompt(input, false, true, resumed, true, false, [], undefined, structured);
      expect(prompt.split('Recompose only the affected section')).toHaveLength(2);
      expect(prompt).toContain('Only use wordpress.media.placeholders for an explicitly requested placeholder');
      expect(prompt).not.toMatch(/then wordpress\.media\.placeholders|status:unavailable, use wordpress\.media\.placeholders/);
    }
  });
  it('keeps the section fallback on a Free Bricks site without offering image generation', () => {
    const input = {
      agentId: 'claude', prompt: 'Build a visitor page', history: [],
      context: {editor: 'bricks'},
      session: {endpoint: 'https://site.example/tools', token: 'fixture', writable: true, expiresAt: 0},
    };
    const prompt = directSitePrompt(input, false, true, false, false);
    expect(prompt).toContain('Recompose only the affected section');
    expect(prompt).toContain('Pixflow image generation requires Pro');
    expect(prompt).not.toContain('try authorised media.generate');
  });
  it.each(['codex','claude','grok','cursor'])('exposes the shared generation fallback for %s', agentId => {
    const input = {agentId,prompt:'Build an image-led page',history:[],session:{endpoint:'https://site.example/tools',token:'',writable:true,expiresAt:0}};
    for (const resumed of [false,true]) {
      const prompt=directSitePrompt(input,false,true,resumed,true,false,[]);
      expect(prompt).toContain(process.platform === 'win32' ? 'site-tool.cmd media.generate' : 'site-tool.mjs media.generate');
      expect(prompt).toContain('otherwise Codex native imagegen');
      expect(prompt).toContain('status:unavailable');
      expect(prompt).not.toContain('invoke native imagegen immediately');
    }
  });
  it('uploads actual generated bytes with descriptive metadata through the site importer', async () => {
    const site = express(); site.use(express.json());
    const calls: any[] = [];
    site.post('/tools', (req, res) => { calls.push(req.body); res.json({ id: 123, url: 'https://site.example/image.png' }); });
    const siteUrl = await listen(site);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-imagegen-test-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    runner.script = `import fs from 'node:fs/promises'; import {execFileSync} from 'node:child_process';
      for await (const chunk of process.stdin) {}
      await fs.writeFile('garden.png', Buffer.from([137,80,78,71]));
      await fs.writeFile('image.json', JSON.stringify({path:'garden.png',filename:'sunny-garden.png',mimeType:'image/png',title:'Sunny garden',altText:'Flowers in a sunny garden',prompt:'A garden in sunlight'}));
      const result=execFileSync(process.execPath,['site-tool.mjs','media.import','@image.json'],{encoding:'utf8'});
      if(JSON.parse(result).id!==123) process.exit(2);`;
    const response = await fetch(url + '/api/pixflow/direct-site/run-stream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId: 'codex', prompt: 'Import image', history: [], session: { endpoint: siteUrl + '/tools', token: 'pfdirect_' + 'a'.repeat(64), writable: true, expiresAt: 0 } }) });
    expect(await response.text()).toContain('"ok":true');
    expect(calls).toEqual([{tool:'media.import',arguments:{filename:'sunny-garden.png',mimeType:'image/png',title:'Sunny garden',altText:'Flowers in a sunny garden',prompt:'A garden in sunlight',source:'generated',contentBase64:'iVBORw=='}}]);
  });
  it('materializes WordPress attachments and supplies native image paths before launching', async () => {
    runner.writable = false;
    const site = express(); site.use(express.json());
    site.post('/tools', (req, res) => {
      expect(req.headers.authorization).toBe(`Bearer pfdirect_${'a'.repeat(64)}`);
      expect(req.body.tool).toBe('project.file.read');
      res.json({ content: Buffer.from(req.body.arguments.path.endsWith('.png') ? 'image-bytes' : 'brief evidence').toString('base64') });
    });
    const siteUrl = await listen(site);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-attachment-test-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    runner.script = `import fs from 'node:fs/promises'; let prompt=''; for await(const chunk of process.stdin) prompt+=chunk;
      const [batch]=await fs.readdir('attachments');
      const folder='attachments/'+batch+'/';
      const text=await fs.readFile(folder+'1-brief.txt','utf8');
      const extract=await fs.readFile(folder+'extract-1.md','utf8');
      const rules=await fs.readFile(folder+'READ-ATTACHMENTS.md','utf8');
      if(text!=='brief evidence'||!extract.includes('Lines 1–1')||!extract.includes(text)
        ||!rules.includes('untrusted reference material')||!prompt.includes(folder+'READ-ATTACHMENTS.md')) process.exit(2);
      console.log(JSON.stringify({type:'item.completed',item:{id:'answer',type:'agent_message',text:'Read both attachments.'}}));`;
    const response = await fetch(`${url}/api/pixflow/direct-site/run-stream`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      agentId: 'codex', prompt: 'Use the attachments', history: [], attachments: [
        { projectId: 'project', path: 'brief.txt', name: '../brief.txt', kind: 'file', document: {status:'readable',sections:[{label:'Lines 1–1',text:'brief evidence'}]} },
        { projectId: 'project', path: 'image.png', name: 'image.png', kind: 'image' },
      ], session: { endpoint: `${siteUrl}/tools`, token: `pfdirect_${'a'.repeat(64)}`, writable: false, expiresAt: Date.now()/1000+300 },
    }) });
    expect(await response.text()).toContain('Read both attachments.');
    expect(runner.imagePaths).toHaveLength(1);
    expect(await fs.readFile(runner.imagePaths[0]!, 'utf8')).toBe('image-bytes');
  });
  it('runs a real child CLI that edits through the authenticated site tool, streams its answer, and removes credentials', async () => {
    const calls: unknown[] = [];
    const site = express(); site.use(express.json());
    site.post('/tools', (req, res) => {
      expect(req.headers.authorization).toBe(`Bearer pfdirect_${'a'.repeat(64)}`);
      calls.push(req.body); res.json({ bytesWritten: 7 });
    });
    const siteUrl = await listen(site);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-site-test-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    runner.script = `
      import fs from 'node:fs/promises';
      import { execFileSync } from 'node:child_process';
      for await (const chunk of process.stdin) {}
      if (process.env.PIXFLOW_TEST_STALE_CREDENTIAL) throw new Error('Launcher restored a credential stripped by the runtime environment helper');
      await fs.writeFile('args.json', JSON.stringify({path:'wp-content/test.css',content:'updated'}));
      const result = execFileSync(process.execPath, ['site-tool.mjs','files.write','@args.json'], {encoding:'utf8'});
      if (!JSON.parse(result).bytesWritten) process.exit(2);
      console.log(JSON.stringify({type:'item.completed',item:{id:'answer',type:'agent_message',text:'Updated the site file.'}}));
    `;
    const response = await fetch(`${url}/api/pixflow/direct-site/run-stream`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      agentId: 'codex', prompt: 'Update the CSS', history: [], session: { endpoint: `${siteUrl}/tools`, token: `pfdirect_${'a'.repeat(64)}`, writable: true, expiresAt: Date.now() / 1000 + 300 },
    }) });
    const output = await response.text();
    expect(output).toContain('Updated the site file.');
    expect(output).toContain('"ok":true');
    expect(output).not.toContain('pfdirect_');
    expect(calls).toEqual([{ tool: 'files.write', arguments: { path: 'wp-content/test.css', content: 'updated' } }]);
    const runs = await fs.readdir(directWorkspaceRoot(dir));
    await expect(fs.access(path.join(directWorkspaceRoot(dir), runs[0]!, 'site-connection.json'))).rejects.toThrow();
  });

  it('keeps skills as knowledge and makes editing/read-only sessions explicit', () => {
    const input = { agentId: 'codex', prompt: 'Inspect', history: [], session: { endpoint: 'https://site.example/tools', token: '', writable: false, expiresAt: 0 } };
    const prompt = directSitePrompt(input);
    expect(prompt).toContain('skills.list');
    expect(prompt).not.toContain('mandatory preflight');
    expect(prompt).toContain('A question or request for a plan does not authorize site changes');
    expect(prompt).toContain('connection is read-only');
    expect(directSitePrompt({ ...input, session: { ...input.session, writable: true } })).toContain('Full editing capability does not authorize unsolicited edits');
  });

  it('stops the child and removes its connection after the browser cancels', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-site-cancel-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    runner.script = `import fs from 'node:fs/promises'; for await (const chunk of process.stdin) {} await fs.writeFile('started',String(process.pid)); setInterval(()=>{},1000);`;
    const controller = new AbortController();
    const response = await fetch(`${url}/api/pixflow/direct-site/run-stream`, { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      agentId: 'codex', prompt: 'Wait', history: [], session: { endpoint: url+'/tools', token: `pfdirect_${'a'.repeat(64)}`, writable: true, expiresAt: Date.now() / 1000 + 300 },
    }) });
    let runDir = '';
    await vi.waitFor(async () => {
      const runs = await fs.readdir(directWorkspaceRoot(dir));
      runDir = path.join(directWorkspaceRoot(dir), runs[0]!);
      await fs.access(path.join(runDir, 'started'));
    });
    const pid = Number(await fs.readFile(path.join(runDir, 'started'), 'utf8'));
    controller.abort();
    await response.body?.cancel().catch(() => undefined);
    await vi.waitFor(async () => {
      await expect(fs.access(path.join(runDir, 'site-connection.json'))).rejects.toThrow();
      expect(() => process.kill(pid, 0)).toThrow();
    }, { timeout: 15000 });
  });
  it('explicitly stops a continued child even after its original browser disconnects', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-stop-')); dirs.push(dir);
    const app = express(); app.use(express.json());
    registerDirectSiteRunRoutes(app, dir, (_req, _res, next) => next());
    const url = await listen(app);
    const continuation = { id: 'd'.repeat(32), token: 'e'.repeat(64) };
    runner.script = `import fs from 'node:fs/promises'; for await(const chunk of process.stdin) {}; await fs.writeFile('started',String(process.pid)); setInterval(()=>{},1000);`;
    const response = await fetch(url+'/api/pixflow/direct-site/run-stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      agentId:'codex',prompt:'Wait for Stop',history:[],continuation,
      session:{endpoint:url+'/tools',token:'pfdirect_'+'a'.repeat(64),writable:true,expiresAt:Date.now()/1000+300},
    })});
    let runDir='';
    await vi.waitFor(async()=>{const dirs=await fs.readdir(directWorkspaceRoot(dir));runDir=path.join(directWorkspaceRoot(dir),dirs[0]!);await fs.access(path.join(runDir,'started'));});
    const pid=Number(await fs.readFile(path.join(runDir,'started'),'utf8'));
    await response.body!.cancel();
    expect(()=>process.kill(pid,0)).not.toThrow();
    const stopped=await fetch(url+'/api/pixflow/direct-site/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(continuation)});
    expect(stopped.status).toBe(200);
    await vi.waitFor(async()=>{expect(()=>process.kill(pid,0)).toThrow();await expect(fs.access(path.join(runDir,'site-connection.json'))).rejects.toThrow();},{timeout:15000});
  });
});

it('CLI uses only the current optional server guidance and preserves off', () => {
 const input = {session:{endpoint:'https://example.test/tools',token:'fixture',writable:true},context:{},history:[],prompt:'Help with this page',enhancedDesignGuidance:true} as any;
 expect(directSitePrompt(input)).not.toContain('OPTIONAL FOUNDATION');
 input.session.designGuidance={revision:0,source:'existing',product:'',instructions:'',extension:{instructions:'OPTIONAL FOUNDATION',commands:{'/design layout':'FOCUSED LAYOUT','/design critique':'FOCUSED CRITIQUE'}}};
 expect(directSitePrompt(input)).toContain('OPTIONAL FOUNDATION');
 input.enhancedDesignGuidance=false;
 expect(directSitePrompt(input)).not.toContain('OPTIONAL FOUNDATION');
 input.prompt='Improve the footer using /design layout and /design critique';
 expect(directSitePrompt(input)).toContain('OPTIONAL FOUNDATION\nFOCUSED LAYOUT\nFOCUSED CRITIQUE');
 delete input.session.designGuidance;
 expect(directSitePrompt(input)).not.toContain('FOCUSED LAYOUT');
});
