import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bricksStartupContext } from '@open-design/contracts';
import { bricksStyleOverview, startBricksContextMirror } from '../../src/pixflow/bricks-context-mirror.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
it('loads full records for the same revision after a large catalogue uses a compact startup snapshot', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'context-startup-'));
  const identity = { schemaVersion: 1, documentId: 'doc', revision: 1, postId: 12, status: 'ready', updatedAt: 'now', markdown: '' };
  const elements = [{ id: 'hero', name: 'heading', settings: { text: 'Welcome' } }];
  const small = { ...identity, sections: { elements } };
  const full = { ...identity, sections: { elements, classes: [{ id: 'global', settings: { _cssCustom: 'x'.repeat(140_000) } }] } };
  expect(bricksStartupContext(small)).toBe(small);
  const startup = bricksStartupContext(full);
  expect(startup).toMatchObject({ partial: true, sections: { elements, elementCount: 1 } });
  expect(JSON.stringify(startup)).not.toContain('_cssCustom');
  const fetcher = vi.fn().mockResolvedValue(Response.json({ context: full, revision: 'doc:1', connected: true, postId: 12 }));
  vi.stubGlobal('fetch', fetcher);
  const stop = await startBricksContextMirror(dir, { endpoint: 'https://site.invalid/tools', token: 'test', expiresAt: 9999999999, writable: false }, 'tab', startup);
  try {
    expect(JSON.parse(fetcher.mock.calls[0]![1].body).arguments.revision).toBe('');
    await vi.waitFor(async () => expect(await fs.readFile(path.join(dir, 'BRICKS-CLASSES.jsonl'), 'utf8')).toContain('_cssCustom'));
  } finally {
    await stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
it('exposes searchable native records and clears them when the document is lost', async () => {
  vi.useFakeTimers();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'context-records-'));
  const elements = [{id:'price',name:'heading',settings:{text:'Studio plan',_cssGlobalClasses:['accent']}},{id:'other',name:'text',settings:{text:'Other section'}}];
  const classes = [{id:'accent',name:'brand-card',settings:{_background:{color:{raw:'var(--brand)'}}}}];
  const snapshot = {schemaVersion:1,documentId:'doc',revision:3,postId:12,markdown:'# Pricing',sections:{elements,classes}};
  let resolve!: (value: Response) => void;
  vi.stubGlobal('fetch',vi.fn().mockImplementation(() => new Promise<Response>(r => {resolve=r;})));
  const stop=await startBricksContextMirror(dir,{endpoint:'https://site.invalid/tools',token:'private',expiresAt:9999999999,writable:false},'tab',snapshot);
  try {
    for(const [file,records] of [['BRICKS-ELEMENTS.jsonl',elements],['BRICKS-CLASSES.jsonl',classes]] as const) {
      const rows=(await fs.readFile(path.join(dir,file),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
      expect(rows[0]._mirror).toMatchObject({documentId:'doc',revision:3,postId:12});
      expect(rows.slice(1)).toEqual(records);
    }
    const matches=(await fs.readFile(path.join(dir,'BRICKS-ELEMENTS.jsonl'),'utf8')).split('\n').filter(line=>line.includes('Studio'));
    expect(matches).toHaveLength(1);expect(JSON.parse(matches[0]!)).toEqual(elements[0]);
    expect(await fs.readFile(path.join(dir,'BRICKS-CONTEXT.md'),'utf8')).toContain('context.sections.elements');
    expect(await fs.readFile(path.join(dir,'BRICKS-CONTEXT.md'),'utf8')).toContain('rg -F -e "literal" BRICKS-ELEMENTS.jsonl BRICKS-CLASSES.jsonl');
    expect(await fs.readFile(path.join(dir,'BRICKS-CONTEXT.md'),'utf8')).toContain('not a catalogue of available element types');
    resolve(Response.json({context:null,revision:'',connected:true,postId:12}));
    await vi.waitFor(async()=>expect(await fs.readFile(path.join(dir,'BRICKS-ELEMENTS.jsonl'),'utf8')).not.toContain('Studio'));
  } finally {resolve(Response.json({context:null,revision:'',connected:true,postId:12}));await stop();await fs.rm(dir,{recursive:true,force:true});}
});
it('clears a previous document when the same page reconnects without a snapshot', async () => {
  vi.useFakeTimers();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'context-reconnect-'));
  const snapshot = { schemaVersion: 1, documentId: 'old', revision: 2, postId: 12, status: 'ready', updatedAt: 'now', markdown: 'OLD DOCUMENT', sections: {} };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ context: null, revision: '', connected: true, postId: 12 })));
  const stop = await startBricksContextMirror(dir, { endpoint: 'https://site.invalid/tools', token: 'private', expiresAt: 9999999999, writable: false }, 'tab', snapshot);
  try {
    await vi.waitFor(async () => {
      const file = await fs.readFile(path.join(dir, 'BRICKS-CONTEXT.md'), 'utf8');
      expect(file).toContain('No compiled snapshot');
      expect(file).not.toContain('OLD DOCUMENT');
    });
  } finally { await stop(); await fs.rm(dir, { recursive: true, force: true }); }
});
it('mirrors revisions, marks transport failure stale, and stops on run completion', async () => {
  vi.useFakeTimers();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'context-mirror-'));
  const snapshot = { schemaVersion: 1, documentId: 'doc', revision: 1, postId: 12, status: 'ready', updatedAt: 'now', markdown: '# Variables\n--brand: blue', sections: { variables: [] } };
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ context: snapshot, connected: true, postId: 12 }))
    .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
  vi.stubGlobal('fetch', fetcher);
  const stop = await startBricksContextMirror(dir, { endpoint: 'https://site.invalid/tools', token: 'private-token', expiresAt: 9999999999, writable: false }, 'tab', snapshot);
  try {
    // Real filesystem work completes independently of fake timers.
    await vi.waitFor(async () => expect(await fs.readFile(path.join(dir, 'BRICKS-CONTEXT.md'), 'utf8')).toContain('Mirror connection: connected'));
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(async () => expect(await fs.readFile(path.join(dir, 'BRICKS-CONTEXT.md'), 'utf8')).toContain('stale: HTTP 403'));
    expect(JSON.parse(fetcher.mock.calls[1]![1].body).arguments.revision).toBe('doc:1');
    await stop();
    expect(await fs.readFile(path.join(dir, 'BRICKS-CONTEXT.md'), 'utf8')).toContain('mirroring stopped');
    const json = await fs.readFile(path.join(dir, 'BRICKS-CONTEXT.json'), 'utf8');
    expect(json).not.toContain('private-token');
    expect(JSON.parse(json).context).toEqual(snapshot);
    // File search tools must be able to retrieve one field without returning the entire catalogue.
    const postLines = json.split('\n').filter(line => line.includes('"postId"'));
    expect(postLines).toHaveLength(1);
    expect(postLines[0]!.trim()).toBe('"postId": 12,');
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { await stop(); await fs.rm(dir, { recursive: true, force: true }); }
});

it('only maps unambiguous document colours from the active canvas', () => {
  const session = { endpoint: 'https://site.invalid', expiresAt: 99, token: 'fixture', writable: true,
    editorTarget: { builder: 'bricks' as const, postId: 12, canvasId: 'tab' },
    designGuidance: { revision: 1, product: '', instructions: '', source: 'custom' as const, design: '#ABC and #123456' } };
  const snapshot = { schemaVersion: 1, documentId: 'doc', revision: 1, postId: 12, status: 'ready', markdown: '',
    sections: { elements: [], variables: [{name:'brand',value:'#abc'}, {name:'one',value:'#123456'}, {name:'two',value:'#123456'}] } };
  expect(bricksStyleOverview(snapshot, session)?.documentColours).toEqual([{colour:'#abc',variable:'brand'},{colour:'#123456'}]);
  expect(bricksStyleOverview({...snapshot,postId:13}, session)).toBeUndefined();
  const profile = [{name:'ink',value:'#abc',category:'site'}, {name:'body',value:'#abc',category:'site'}, {name:'brand',value:'#123456',category:'site'}];
  const other = {name:'historical',value:'#abc',category:'other'};
  const fromProfiles = (variables: typeof profile) => bricksStyleOverview({...snapshot,sections:{variables}}, session)?.documentColours;
  expect(fromProfiles([...profile,other])?.[0]).toEqual({colour:'#abc',matchingRoles:['ink','body']});
  expect(fromProfiles([...profile,other,{...other,value:'#123456'}])?.[0]).toEqual({colour:'#abc'});
  const {editorTarget, ...legacySession} = session;
  expect(bricksStyleOverview(snapshot, legacySession, editorTarget.postId + 1)).toBeUndefined();
  expect(bricksStyleOverview(snapshot, {...session,designGuidance:{...session.designGuidance,workflowOwnsStyling:true}})).toBeUndefined();
  expect(bricksStyleOverview(snapshot, {...session,designGuidance:{...session.designGuidance,design:''}})?.source).toBe('Existing builder styles');
});
