import { composerRecoveryRecord } from '../pixflow/chat-recovery-store';
import { getPixflowWordPressConfig } from '../pixflow/wordpress-context';

// A quota failure must not restore stale text when the composer remounts.
// This tab-owned recovery copy never crosses a WordPress account boundary.
const fallback = new Map<string, string>();
function ownerKey(key: string): string {
  const site = getPixflowWordPressConfig();
  return JSON.stringify([site?.restBaseUrl || site?.siteUrl || '', site?.userId || '', key]);
}

function readRecovery(address: string): string | null {
  const latest = fallback.get(address);
  if (latest !== undefined) return latest;
  try { return window.sessionStorage.getItem(address); } catch { return null; }
}

function writeRecovery(address: string, value: string | null): boolean {
  if (value === null) fallback.delete(address);
  else fallback.set(address, value);
  try {
    if (value === null) window.sessionStorage.removeItem(address);
    else window.sessionStorage.setItem(address, value);
    return true;
  } catch { return false; }
}
const emergency = new Set<string>();
const pendingDrafts = new Map<string, string>();
const failedDrafts = new Set<string>();
const failureEvent = 'pixflow:composer-save-status';
function preventDraftLoss(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = '';
}
function settleDraft(address: string) {
  pendingDrafts.delete(address);
  if (!pendingDrafts.size) window.removeEventListener('beforeunload', preventDraftLoss);
  if (failedDrafts.delete(address)) window.dispatchEvent(new CustomEvent(failureEvent, { detail: address }));
}
function persistEmergencyDraft(address: string, value: string) {
  emergency.add(address);
  pendingDrafts.set(address, value);
  window.addEventListener('beforeunload', preventDraftLoss);
  void (async () => {
    const [session, local] = storedSnapshot(address);
    await composerRecoveryRecord(address, {value, session, local});
    if (pendingDrafts.get(address) === value) settleDraft(address);
  })().catch(() => {
    if (pendingDrafts.get(address) !== value) return;
    failedDrafts.add(address);
    window.dispatchEvent(new CustomEvent(failureEvent, { detail: address }));
  });
}

function storedSnapshot(address: string) {
  return [sessionStorage.getItem(address), localStorage.getItem(address)] as const;
}
const snapshotEvent = 'pixflow:composer-snapshot-changed';
/** Keep mounted surfaces current without broadcasting across site/account boundaries. */
export function subscribeComposerSnapshot<T>(key: string | undefined, receive: (snapshot: T) => void, onSaveFailure?: (failed: boolean) => void): () => void {
  if (!key || typeof window === 'undefined') return () => {};
  const address = 'pixflow:composer-snapshot:' + ownerKey(key);
  const update = (event: Event) => {
    const changed = event instanceof StorageEvent ? event.key : (event as CustomEvent<string>).detail;
    if (changed !== address || address !== 'pixflow:composer-snapshot:' + ownerKey(key)) return;
    const value = loadComposerSnapshot<T>(key);
    if (value) receive(value);
  };
  const status = () => onSaveFailure?.(failedDrafts.has(address));
  status();
  window.addEventListener(failureEvent, status);
  let mounted = true;
  const initial = JSON.stringify(loadComposerSnapshot(key));
  // A quota fallback can outlive a reload. Never overwrite newer typing or a
  // different tab's successful save while the asynchronous lookup is pending.
  void composerRecoveryRecord(address).then(record => {
    if (!mounted || !record || address !== 'pixflow:composer-snapshot:' + ownerKey(key)
      || initial !== JSON.stringify(loadComposerSnapshot(key))) return;
    const [session, local] = storedSnapshot(address);
    if (session !== record.session || local !== record.local) return;
    const restored = JSON.parse(record.value) as T;
    emergency.add(address);
    fallback.set(address, record.value);
    receive(restored);
  }).catch(() => {});
  window.addEventListener(snapshotEvent, update);
  window.addEventListener('storage', update);
  return () => { mounted = false; window.removeEventListener(failureEvent, status); window.removeEventListener(snapshotEvent, update); window.removeEventListener('storage', update); };
}
/** References to uploaded attachments only; no API keys or raw browser Files. */
export function loadComposerSnapshot<T>(key?: string): T | null {
  if (!key || typeof window === 'undefined') return null;
  const address = 'pixflow:composer-snapshot:' + ownerKey(key);
  try { return JSON.parse(readRecovery(address) ?? localStorage.getItem(address) ?? 'null') as T | null; }
  catch { return null; }
}

export function saveComposerSnapshot(key: string | undefined, snapshot: unknown): void {
  if (!key || typeof window === 'undefined') return;
  const address = 'pixflow:composer-snapshot:' + ownerKey(key);
  const value = JSON.stringify(snapshot);
  let previous: string | null | undefined;
  try { previous = readRecovery(address) ?? localStorage.getItem(address); } catch { previous = readRecovery(address); }
  if (previous === value && readRecovery(address) === null) return;
  let saved: boolean;
  try { localStorage.setItem(address, value); writeRecovery(address, null); saved = true; }
  catch { saved = writeRecovery(address, value); }
  if (saved) {
    settleDraft(address);
    if (emergency.delete(address)) void composerRecoveryRecord(address, null).catch(() => {});
  } else persistEmergencyDraft(address, value);
  if (previous !== value) window.dispatchEvent(new CustomEvent(snapshotEvent, { detail: address }));
}
export function loadComposerDraft(key?: string): string | null {
  if (!key || typeof window === 'undefined') return null;
  const cached = readRecovery('pixflow:draft-recovery:' + ownerKey(key));
  if (cached !== null) return cached;
  try { return window.localStorage.getItem(key); } catch { return null; }
}
export function saveComposerDraft(key: string | undefined, draft: string): void {
  if (!key || typeof window === 'undefined') return;
  try {
    if (draft) window.localStorage.setItem(key, draft);
    else window.localStorage.removeItem(key);
    writeRecovery('pixflow:draft-recovery:' + ownerKey(key), null);
  } catch { writeRecovery('pixflow:draft-recovery:' + ownerKey(key), draft); }
}
