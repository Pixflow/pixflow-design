import { codexPersonalSkillSettings } from './provider-skill-policy.js';
import { createAgentInvocation } from '../runtimes/invocation.js';
import { assertCodexReasoningSupported, clampCodexReasoning } from '../runtimes/defs/shared.js';
import { changedPrompt, snapshotPrompt } from './direct-prompt-context.js';
import { createHash } from 'node:crypto';
import type { CodexPromptParts } from './direct-site-run.js';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { stopChildProcessTree } from '@open-design/platform';
import type { PixflowDirectSiteSteerResponse } from '@open-design/contracts';
import { codexNeedsDangerFullAccessSandbox } from '../runtimes/defs/codex.js';
import { voiceProgress } from './codex-voice.js';
import type { CodexMcpServers } from './direct-site-mcp.js';
import { NativeSessionMissingError } from './native-session-recovery.js';

import type { DirectCodexWorker } from './direct-codex-worker.js';

type Message = Record<string, any>;
export type CodexSteer = (messageId: string, prompt: string) => Promise<PixflowDirectSiteSteerResponse>;

/** One App Server owns one site turn; steering never replaces its process or turn. */
export async function runCodexTurn(options: {
  executable: string; env: NodeJS.ProcessEnv; cwd: string; prompt: string; images: string[];
  mcpServers?: CodexMcpServers | undefined;
  configArgs?: string[];
  personalSkills?: string[];
  /** Direct-site scratch workspaces own AGENTS.md; ancestor repository guidance is unrelated. */
  isolateProjectInstructions?: boolean;
  runtimeWorkspaceRoots?: string[];
  importImage?: (item: Message, threadId: string) => Promise<Record<string, unknown>>;
  onSettled?: (threadId: string, error?: unknown) => void;
  model?: string | undefined; reasoning?: string | undefined; fastMode?: boolean | undefined; resumeSessionId: string | null;
  signal: AbortSignal; onChild: (child: ReturnType<typeof spawn>) => void;
  warmWorker?: DirectCodexWorker;
  threadScope?: string;
  promptParts?: CodexPromptParts;
  onInput?: (bytes: number, attached: boolean) => void;
  onWorkerAcquired?: (warm: boolean) => void;
  onChildReleased?: () => void;
  onPhase?: (phase: 'initialized' | 'thread_ready' | 'submitted') => void;
  onEvent: (event: Message) => void; onSteerReady: (steer: CodexSteer | undefined) => void;
}): Promise<string> {
  assertCodexReasoningSupported(options.reasoning);
  const lease = options.isolateProjectInstructions && !options.configArgs?.length ? options.warmWorker?.acquire(options, options.resumeSessionId, options.threadScope) : undefined;
  let reusable = false;
  const invocation = createAgentInvocation({command:options.executable, args:['app-server', '--stdio', ...(options.configArgs ?? []),
    ...(options.isolateProjectInstructions ? ['-c', 'project_root_markers=["AGENTS.md"]'] : [])], env:options.env});
  const child = lease?.worker.child ?? spawn(invocation.command, invocation.args, {windowsVerbatimArguments:invocation.windowsVerbatimArguments,
    cwd: options.cwd, env: options.env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  options.onChild(child);
  options.onWorkerAcquired?.(Boolean(lease));
  let sequence = lease?.worker.sequence ?? 0, threadId = '', turnId = '', ended = false, buffer = '', completedCleanly = false;
  const imageImports: Promise<string | null>[] = [];
  let compacting = false, compacted = false;
  let startedMessageId = '', outputMessageId = '', hasText = false, trailingNewlines = 0;
  let activeMessageId = '';
  const replyWaiters = new Set<() => void>();
  const releaseReplyWaiters = () => { for (const release of replyWaiters) release(); replyWaiters.clear(); };
  const completeMessage = () => {
    if (!activeMessageId) return;
    options.onEvent({ type: 'assistant_message_boundary', phase: 'completed', messageId: activeMessageId });
    activeMessageId = '';
    releaseReplyWaiters();
  };
  const startMessage = (id: string) => {
    if (!id || id === activeMessageId) return;
    completeMessage();
    activeMessageId = id;
    options.onEvent({ type: 'assistant_message_boundary', phase: 'started', messageId: id });
  };
  const decoder = new StringDecoder('utf8');
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const deliveries = new Map<string, { prompt: string; result: Promise<PixflowDirectSiteSteerResponse> }>();
  let resolveTurn!: () => void, rejectTurn!: (error: Error) => void;
  const completion = new Promise<void>((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
  // A process failure can arrive while initialize is pending.
  void completion.catch(() => undefined);
  const write = (message: Message) => child.stdin.write(JSON.stringify(message) + '\n');
  const call = (method: string, params: Message, timeout = 30_000): Promise<any> => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Codex delivery could not be confirmed.')); }, timeout);
    pending.set(id, { resolve, reject, timer });
    write({ id, method, params });
  });
  const fail = (error: Error) => {
    rejectTurn(error);
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    pending.clear();
  };
  const abort = () => { fail(new Error('Stopped.')); };
  options.signal.addEventListener('abort', abort, { once: true });
  child.on('error', fail);
  const closed = () => fail(new Error('Codex disconnected before the turn finished.'));
  child.on('close', closed);
  child.stdin.on('error', fail);
  child.stderr.resume();
  const accept = (chunk: Buffer) => {
    buffer += decoder.write(chunk);
    if (buffer.length > 8_000_000) { fail(new Error('Codex returned an oversized message.')); return; }
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
      let message: Message; try { message = JSON.parse(line); } catch { continue; }
      if (message.method && message.id !== undefined) {
        write({ id: message.id, error: { code: -32601, message: 'Interactive requests are not supported by this client.' } });
        continue;
      }
      if (message.id !== undefined) {
        const entry = pending.get(message.id); if (!entry) continue;
        clearTimeout(entry.timer); pending.delete(message.id);
        if (message.error) entry.reject(Object.assign(new Error(message.error.message || 'Codex rejected the request.'), { rejected: true, rpcCode: message.error.code }));
        else entry.resolve(message.result);
        continue;
      }
      const params = message.params || {};
      if (params.threadId && threadId && params.threadId !== threadId) continue;
      if (params.item?.type === 'contextCompaction' && ['item/started','item/completed'].includes(message.method)) {
        compacted = true;
        compacting = message.method === 'item/started';
        options.onEvent({type:'status',label:compacting?'Compacting working context':'Working context compacted',contextCompaction:compacting?'running':'completed'});
      }
      if (message.method === 'turn/started') turnId = params.turn?.id || turnId;
      if (message.method === 'turn/completed') {
        if (turnId && params.turn?.id !== turnId) continue;
        completeMessage();
        ended = true;
        completedCleanly = params.turn?.status === 'completed';
        options.onSteerReady(undefined);
        if (params.turn?.status === 'completed') {
          options.onEvent({type:'status',label:'response_complete'});
          resolveTurn();
        }
        else rejectTurn(new Error(params.turn?.error?.message || 'Codex did not complete this turn.'));
      }
      const event = voiceProgress(message.method, params);
      if (message.method === 'item/started' && params.item?.type === 'agentMessage') {
        startedMessageId = String(params.item.id || '');
        startMessage(startedMessageId);
      }
      if (message.method === 'item/completed' && params.item?.type === 'agentMessage' && params.item.id === activeMessageId) completeMessage();
      if (event?.type === 'text_delta' && typeof event.delta === 'string' && event.delta.length) {
        // App Server item identity is the paragraph boundary. Steering may
        // produce another message inside the same turn; chunks within an
        // item must remain byte-for-byte contiguous (including code blocks).
        const messageId = String(params.itemId || startedMessageId);
        startMessage(messageId);
        if (hasText && messageId && outputMessageId && messageId !== outputMessageId) {
          const leading = event.delta.match(/^\n*/)?.[0].length || 0;
          const missing = Math.max(0, 2 - trailingNewlines - leading);
          if (missing) options.onEvent({ type: 'text_delta', delta: '\n'.repeat(missing) });
        }
        if (messageId) outputMessageId = messageId;
        hasText = true;
        const trailing = event.delta.match(/\n*$/)?.[0].length || 0;
        trailingNewlines = trailing === event.delta.length ? Math.min(2, trailingNewlines + trailing) : Math.min(2, trailing);
      }
      if (message.method === 'item/completed' && params.item?.type === 'imageGeneration' && options.importImage && event && !event.isError) {
        const imported = options.importImage(params.item, threadId).then(media => {
          options.onEvent({...event, content:JSON.stringify({pixflowGeneratedMedia:media})});
          return null;
        }).catch((error: Error) => {
          const detail = 'Image generated, but saving to Pixflow Media failed: ' + error.message;
          options.onEvent({...event,isError:true,content:detail});
          return detail;
        });
        imageImports.push(imported);
      } else if (event) options.onEvent(event);
    }
  };
  child.stdout.on('data', accept);
  try {
    if (options.signal.aborted) throw new Error('Stopped.');
    if (lease) await lease.worker.ready;
    options.signal.throwIfAborted();
    if (!lease) {
      await call('initialize', { clientInfo: { name: 'pixflow_design', title: 'Pixflow Design', version: '2.0.3' }, capabilities: { experimentalApi: true } });
      write({ method: 'initialized' });
    }
    options.onPhase?.('initialized');
    const settings = {
      cwd: options.cwd, model: options.model, approvalPolicy: 'never',
      ...(options.runtimeWorkspaceRoots?.length ? { runtimeWorkspaceRoots: options.runtimeWorkspaceRoots } : {}),
      sandbox: codexNeedsDangerFullAccessSandbox(process.platform, options.env) ? 'danger-full-access' : 'workspace-write',
      config: { model_reasoning_effort: clampCodexReasoning(options.model, options.reasoning && options.reasoning !== 'default' ? options.reasoning : 'medium'), 'sandbox_workspace_write.network_access': true, ...(options.mcpServers ? { mcp_servers: options.mcpServers } : {}) },
    };
    // An attached thread already has its effective skills. Only opening or restoring
    // a native thread needs discovery; warm follow-ups go straight to turn/start.
    const openSettings = async () => ({
      ...settings, config: {...settings.config, ...await codexPersonalSkillSettings(call,options.cwd,options.personalSkills)},
    });
    const settingsKey = createHash('sha256').update(JSON.stringify([settings,options.personalSkills])).digest('hex');
    const prior = lease?.worker.attached;
    const attached = !!prior && prior.settings === settingsKey;
    if (prior && !attached) {
      const detached = await call('thread/unsubscribe', { threadId: prior.id });
      if (detached?.status !== 'unsubscribed') throw new Error('Could not reset the previous Codex thread settings.');
    }
    const thread = attached ? { thread: { id: prior.id } } : await call(options.resumeSessionId ? 'thread/resume' : 'thread/start', {
      ...await openSettings(), ...(options.resumeSessionId ? { threadId: options.resumeSessionId, excludeTurns: true } : {}),
    }).catch((error: Error & {rejected?:boolean;rpcCode?:unknown}) => {
      // This boundary precedes turn/start, so no user work can have been accepted.
      if (options.resumeSessionId && error.rejected && (['thread_not_found','session_not_found'].includes(String(error.rpcCode))
        || /^(?:thread|session)\b.*\bnot found\b|^no rollout found for thread\b/i.test(error.message))) throw new NativeSessionMissingError();
      throw error;
    });
    threadId = thread.thread.id;
    options.onPhase?.('thread_ready');
    options.onEvent({ type: 'session', sessionId: threadId });
    const parts = options.promptParts;
    const snapshot = parts && snapshotPrompt(parts);
    const prompt = attached && prior.snapshot && parts && snapshot
      ? changedPrompt(parts, snapshot, prior.snapshot) : options.prompt;
    options.onInput?.(Buffer.byteLength(prompt, 'utf8'), attached);
    const startTurn = (text: string) => call('turn/start', {
      threadId, input: [{ type: 'text', text }, ...options.images.map(path => ({ type: 'localImage', path }))],
      summary: 'auto',
      ...(options.fastMode ? { serviceTier: 'fast' } : {}),
    });
    const submission = startTurn(prompt);
    options.onPhase?.('submitted');
    const result = await submission.catch(async error => {
      // A loaded thread can be evicted by App Server. Retry only an explicit
      // pre-admission rejection, never a transport error or a timed-out turn.
      if (!attached || !error.rejected || !(/^(?:thread not (?:loaded|found)|no rollout found for thread)\b/i.test(error.message)
        || ['thread_not_loaded', 'thread_not_found'].includes(error.rpcCode))) throw error;
      const resumed = await call('thread/resume', { ...await openSettings(), threadId, excludeTurns: true });
      if (resumed.thread?.id !== threadId) throw new Error('Codex resumed an unexpected thread.');
      options.signal.throwIfAborted();
      options.onInput?.(Buffer.byteLength(options.prompt, 'utf8'), false);
      return startTurn(options.prompt);
    });
    turnId = result.turn.id;
    if (!ended) options.onSteerReady((messageId, prompt) => {
      const previous = deliveries.get(messageId);
      if (previous) return previous.prompt === prompt ? previous.result : Promise.resolve({ messageId, state: 'rejected', message: 'This message identifier has already been used.' });
      if (ended) return Promise.resolve(completedCleanly && !options.signal.aborted
        ? { messageId, state: 'queued' }
        : { messageId, state: 'rejected', message: 'The current run has finished. Keep this message queued.' });
      // Do not mark the ID delivered: its existing queue entry can be retried after compaction.
      if (compacting) return Promise.resolve({messageId,state:'rejected',message:'Working context is being compacted. This message was not sent; keep it queued until compaction finishes.'});
      const delivery = (async () => {
        // turn/steer can stop the model's current text item mid-sentence. Wait
        // for that item before delivering; a completed final turn stays queued
        // for the ordinary next-turn path instead of being restarted here.
        const replyDeadline = Date.now() + 120_000;
        while (activeMessageId && !ended && !options.signal.aborted) {
          const remaining = replyDeadline - Date.now();
          // A long reply belongs to the current turn. Return ownership to the
          // composer's queue before its transport deadline, without a late send.
          if (remaining <= 0) return { messageId, state: 'queued' as const };
          await new Promise<void>(resolve => {
            const release = () => { clearTimeout(timer); replyWaiters.delete(release); resolve(); };
            const timer = setTimeout(release, remaining);
            replyWaiters.add(release);
          });
        }
        if (ended || options.signal.aborted) return completedCleanly && !options.signal.aborted
          ? { messageId, state: 'queued' as const }
          : { messageId, state: 'rejected' as const, message: 'The run stopped before this guidance was sent. Keep it queued.' };
        if (compacting) { deliveries.delete(messageId); return { messageId, state: 'rejected' as const, message: 'Working context is being compacted. Keep this guidance queued.' }; }
        return call('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text: prompt }], clientUserMessageId: messageId })
        .then((response): PixflowDirectSiteSteerResponse => ({ messageId, state: 'accepted', turnId: response.turnId }))
        .catch((error): PixflowDirectSiteSteerResponse => ({ messageId, state: error.rejected ? 'rejected' : 'unconfirmed', message: error.message }));
      })();
      deliveries.set(messageId, { prompt, result: delivery });
      return delivery;
    });
    await completion;
    const importError = (await Promise.all(imageImports)).find(Boolean);
    if (importError) throw new Error(importError);
    if (lease && options.threadScope && !options.signal.aborted) {
      lease.worker.attached = { id: threadId, scope: options.threadScope, settings: settingsKey, ...(snapshot && !compacted ? {snapshot} : {}) };
      reusable = true;
    } else if (lease && !options.signal.aborted) {
      // Older servers can reject unsubscribe. Keep the completed answer and retire that worker.
      try { reusable = (await call('thread/unsubscribe', { threadId }, 1_500))?.status === 'unsubscribed'; } catch { /* Retire on uncertain teardown. */ }
    }
    options.onSettled?.(threadId);
    return threadId;
  } catch (error) {
    options.onSettled?.(threadId, error);
    throw error;
  } finally {
    ended = true;
    releaseReplyWaiters();
    options.onSteerReady(undefined);
    options.signal.removeEventListener('abort', abort);
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Codex delivery could not be confirmed.')); }
    pending.clear();
    if (lease) {
      child.off('error', fail); child.off('close', closed); child.stdin.off('error', fail); child.stdout.off('data', accept);
      options.onChildReleased?.();
      lease.worker.sequence = sequence;
      lease.release(reusable && !options.signal.aborted);
    } else {
      await stopChildProcessTree(child).catch(() => child.kill());
      child.stdin.end();
    }
  }
}
