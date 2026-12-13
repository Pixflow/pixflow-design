import fs from 'node:fs/promises';
import path from 'node:path';
import type { PixflowBricksLiveContext, PixflowDirectSiteSession } from '@open-design/contracts';

function isContext(value: unknown): value is PixflowBricksLiveContext {
  const item = value as PixflowBricksLiveContext | undefined;
  return item?.schemaVersion === 1 && typeof item.documentId === 'string'
    && typeof item.revision === 'number' && typeof item.postId === 'number'
    && typeof item.markdown === 'string' && Boolean(item.sections && typeof item.sections === 'object');
}

/** A bounded starting point for normal builds. Historical palette matches are ambiguous. */
export function bricksStyleOverview(value: unknown, session: PixflowDirectSiteSession, canvasPostId?: number) {
  if (!isContext(value) || value.status !== 'ready' || session.designGuidance?.workflowOwnsStyling) return;
  const target = session.editorTarget?.postId ?? canvasPostId;
  if (target !== undefined && value.postId !== target) return;
  const guidance = session.designGuidance;
  const custom = guidance?.source === 'custom' ? guidance.design : undefined;
  const profileId = guidance?.source === 'system' ? guidance.system?.id : undefined;
  const palette = new Map<string, Set<string>>();
  const requested = new Set(custom?.toLowerCase().match(/#[0-9a-f]{3,8}\b/g) ?? []);
  const profiles = new Map<string, Map<string, Set<string>>>();
  const variables = value.sections.variables;
  if (Array.isArray(variables)) for (const variable of variables) {
    if (typeof variable?.name !== 'string' || typeof variable.value !== 'string') continue;
    const colour = variable.value.trim().toLowerCase();
    if (!requested.has(colour)) continue;
    const names = palette.get(colour) ?? new Set<string>();
    names.add(variable.name);
    palette.set(colour, names);
    if (typeof variable.category === 'string' && variable.category && custom) {
      const profile = profiles.get(variable.category) ?? new Map<string, Set<string>>();
      const roles = profile.get(colour) ?? new Set<string>();
      roles.add(variable.name);
      profile.set(colour, roles);
      profiles.set(variable.category, profile);
    }
  }
  // Offer role choices only when a single namespace matches the whole document palette.
  const matching = requested.size >= 2 ? [...profiles.values()].filter(profile => profile.size === requested.size) : [];
  return {
    postId: value.postId,
    elementCount: typeof value.sections.elementCount === 'number' ? value.sections.elementCount : Array.isArray(value.sections.elements) ? value.sections.elements.length : undefined,
    source: custom ? 'Selected DESIGN.md in the brief' : profileId ? 'Selected system profile in the brief' : 'Existing builder styles',
    ...(profileId ? {profileId} : {}),
    ...(custom ? {documentColours: [...requested].slice(0,24).map(colour => {
      const names=palette.get(colour);
      if (names?.size === 1) return {colour,variable:[...names][0]};
      const roles = matching.length === 1 ? matching[0]?.get(colour) : undefined;
      return roles ? {colour,matchingRoles:[...roles].slice(0,8)} : {colour};
    })} : {}),
  };
}

/** Mirrors existing builder snapshots, never asks Bricks to compile or inspect DOM. */
export async function startBricksContextMirror(workspace: string, session: PixflowDirectSiteSession, canvasId: string, initial?: unknown, canvasPostId?: number) {
  const startingPost = session.editorTarget?.postId ?? canvasPostId;
  let snapshot = isContext(initial) && (startingPost === undefined || initial.postId === startingPost)
    ? initial : undefined;
  let knownRevision = '';
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let lastState = '';
  let failures = 0;
  const controller = new AbortController();
  const write = async (connection: string) => {
    const signature = `${knownRevision}:${connection}`;
    if (signature === lastState) return;
    const metadata = { canvasId, connection, mirroredAt: new Date().toISOString(), context: snapshot || null };
    const guidance = session.designGuidance;
    const styleSource = guidance?.workflowOwnsStyling ? 'Use the selected reference and its styling mode.'
      : guidance?.source === 'custom' && guidance.design?.trim() ? 'Use the selected DESIGN.md from the run brief, including its heading and body families. Match tokens by value; older profiles listed below are inventory.'
      : guidance?.source === 'system' && guidance.system ? 'Use the selected system profile in the run brief: ' + JSON.stringify({ id: guidance.system.id, title: guidance.system.title }) + '. Match its token namespace first.'
      : 'Use the current site styling. The installed font catalogue lists available families, not the active heading or body font.';
    const overview = bricksStyleOverview(snapshot, session);
    const markdown = `Mirror connection: ${connection}. Canvas: ${canvasId}.\n\nStyling source: ${styleSource}\n${overview ? JSON.stringify(overview) : ''}\n\nNative record lookup: BRICKS-ELEMENTS.jsonl contains existing element instances on this document, not a catalogue of available element types or their control schemas; an empty page has no element records. Use bricks.native.catalogue and the relevant element reference for supported types/settings. BRICKS-CLASSES.jsonl contains the site global class records. Both files have one complete native record per line, searchable by text, ID or class name without a parsing script: rg -F -e "literal" BRICKS-ELEMENTS.jsonl BRICKS-CLASSES.jsonl. The first line is _mirror metadata; subsequent lines are raw records with id/name/settings. Element class IDs are in settings._cssGlobalClasses. The full JSON paths are context.sections.elements and context.sections.classes (arrays, not wrappers). Check the documentId/revision in each file before combining records after a change.\n\n${snapshot?.markdown || '# Live Bricks context\n\nNo compiled snapshot has reached the bridge yet.'}`;
    const records = (key: 'elements' | 'classes') => {
      const values = snapshot?.sections[key];
      return [JSON.stringify({_mirror:{canvasId,connection,documentId:snapshot?.documentId ?? null,revision:snapshot?.revision ?? null,postId:snapshot?.postId ?? null}}),
        ...(Array.isArray(values) ? values.map(value => JSON.stringify(value)) : [])].join('\n') + '\n';
    };
    // Each file is atomically replaced. Revision headers identify the pair during a read.
    for (const [name, content] of [['BRICKS-CONTEXT.json', JSON.stringify(metadata, null, 2)], ['BRICKS-ELEMENTS.jsonl',records('elements')], ['BRICKS-CLASSES.jsonl',records('classes')], ['BRICKS-CONTEXT.md', markdown]] as const) {
      const target = path.join(workspace, name);
      await fs.writeFile(`${target}.tmp`, content, 'utf8');
      await fs.rename(`${target}.tmp`, target);
    }
    lastState = signature;
  };
  if (snapshot && !snapshot.partial) knownRevision = `${snapshot.documentId}:${snapshot.revision}`;
  await write('awaiting connection confirmation');
  const poll = async () => {
    try {
      const response = await fetch(session.endpoint, { method: 'POST', redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        headers: { 'Content-Type': 'application/json', Origin: new URL(session.endpoint).origin, Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({ tool: 'bricks.context', arguments: { canvasId, revision: knownRevision } }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const value = await response.json() as { context?: unknown; connected?: boolean; postId?: number; revision?: string };
      if (stopped) return;
      if (isContext(value.context)) { snapshot = value.context; knownRevision = `${snapshot.documentId}:${snapshot.revision}`; }
      else if (snapshot && (value.postId !== snapshot.postId || value.revision !== knownRevision)) { snapshot = undefined; knownRevision = ''; }
      failures = 0;
      await write(value.connected ? 'connected' : 'stale: builder heartbeat unavailable');
    } catch (error) {
      if (!stopped) { failures++; await write(`stale: ${error instanceof Error ? error.message : 'transport unavailable'}`); }
    }
    if (!stopped) timer = setTimeout(() => { inFlight = poll(); void inFlight.catch(() => undefined); }, Math.min(30000, 5000 * 2 ** Math.min(failures, 3)));
  };
  inFlight = poll(); void inFlight.catch(() => undefined);
  return async () => {
    stopped = true; clearTimeout(timer); controller.abort();
    await inFlight?.catch(() => undefined);
    await write('stale: agent run ended; mirroring stopped');
  };
}
