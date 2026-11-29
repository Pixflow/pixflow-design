import type { HistoryMessage } from './chat-history-client';

export interface OutboxStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function decodeOutbox<T extends HistoryMessage>(raw: string | null) {
  const value = JSON.parse(raw ?? '[]');
  const messages = Array.isArray(value) ? value : value?.version === 1 ? value.messages : null;
  const migrationIds = Array.isArray(value) ? [] : value?.migrationIds;
  if (!Array.isArray(messages) || messages.some(item => typeof item?.id !== 'string')
    || !Array.isArray(migrationIds) || migrationIds.some(id => typeof id !== 'string')) throw new Error('Unreadable chat recovery record');
  return { messages: messages as T[], migrationIds: migrationIds as string[] };
}

const storeName = 'outboxes';
let notifications: BroadcastChannel | undefined;
function recoveryNotifications() {
  if (!notifications && typeof BroadcastChannel === 'function') {
    try { notifications = new BroadcastChannel('pixflow:chat-history-outbox'); }
    catch { /* Optional cross-tab hint. Send still checks the server revision. */ }
  }
  return notifications;
}

export function watchRecoveryChanges(invalidate: () => void) {
  const channel = recoveryNotifications();
  channel?.addEventListener('message', invalidate);
  return () => channel?.removeEventListener('message', invalidate);
}
let opening: Promise<IDBDatabase> | undefined;
function openStore() {
  if (!opening) opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('pixflow-chat-recovery', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = undefined; };
      db.onclose = () => { opening = undefined; };
      resolve(db);
    };
  }).catch(error => { opening = undefined; throw error; });
  return opening;
}

type EmergencyDraft = { value: string; session: string | null; local: string | null };

/** Composer snapshot keys are disjoint from conversation outbox keys in this store. */
export async function composerRecoveryRecord(address: string, value?: EmergencyDraft | null): Promise<EmergencyDraft | undefined> {
  if (typeof indexedDB === 'undefined') {
    if (value !== undefined && value !== null) throw new Error('IndexedDB is unavailable');
    return;
  }
  const db = await openStore();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, value === undefined ? 'readonly' : 'readwrite');
    const store = tx.objectStore(storeName);
    const read = value === undefined ? store.get(address) : undefined;
    if (value === null) store.delete(address);
    else if (value !== undefined) store.put(value, address);
    tx.oncomplete = () => resolve(read?.result);
    tx.onabort = () => reject(tx.error ?? new Error('Composer recovery transaction aborted'));
  });
}

type Pair = [string | null, string | null];

// An older tab may write localStorage after migration. Preserve distinct versions
// as recoverable alternatives, while keeping the current IndexedDB copy canonical.
export function mergeLegacyRecovery(current: Pair, legacy: Pair): Pair {
  const result: Pair = [...current];
  const extra: HistoryMessage[] = [];
  if (legacy[0] !== null) {
    const older = decodeOutbox(legacy[0]);
    if (current[0] === null) result[0] = legacy[0];
    else if (legacy[0] !== current[0]) {
      const saved = decodeOutbox(current[0]);
      const byId = new Map(saved.messages.map(item => [item.id, item]));
      const migration = new Set(saved.migrationIds);
      const olderMigration = new Set(older.migrationIds);
      for (const item of older.messages) {
        const prior = byId.get(item.id);
        if (!prior) {
          byId.set(item.id, item);
          if (olderMigration.has(item.id!)) migration.add(item.id!);
        } else if (JSON.stringify(prior) !== JSON.stringify(item)) extra.push(item);
      }
      result[0] = JSON.stringify({ version: 1, messages: [...byId.values()], migrationIds: [...migration] });
    }
  }
  if (legacy[1] !== null) extra.push(...decodeOutbox(legacy[1]).messages);
  if (extra.length) {
    const archive = decodeOutbox(current[1]).messages;
    const versions = new Set(archive.map(item => JSON.stringify(item)));
    for (const item of extra) {
      const version = JSON.stringify(item);
      if (!versions.has(version)) { archive.push(item); versions.add(version); }
    }
    result[1] = JSON.stringify(archive);
  }
  return result;
}

/** Read, merge and replace both the active and alternate slots in one transaction. */
export function withOutbox<T>(key: string, update: (storage: OutboxStorage) => T): T | Promise<T> {
  if (typeof indexedDB === 'undefined') return update(localStorage);
  return openStore().then(db => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.get(key);
    const keys = [key, key + ':alternates'];
    let legacy: Pair;
    let result: T;
    let changed = false;
    let failure: unknown;
    request.onsuccess = () => {
      try {
        const current: Pair = request.result ?? [null, null];
        legacy = [localStorage.getItem(key), localStorage.getItem(keys[1]!)];
        const slots = mergeLegacyRecovery(current, legacy);
        const index = (name: string) => {
          if (name === key) return 0;
          if (name === keys[1]) return 1;
          throw new Error('Unexpected outbox key');
        };
        result = update({
          getItem: name => slots[index(name)],
          setItem: (name, raw) => { slots[index(name)] = raw; },
          removeItem: name => { slots[index(name)] = null; },
        });
        changed = slots.some((raw, i) => raw !== current[i]);
        if (changed) {
          if (slots.every(raw => raw === null)) store.delete(key);
          else store.put(slots, key);
        }
      } catch (error) { failure = error; tx.abort(); }
    };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('Chat recovery transaction aborted'));
    tx.oncomplete = () => {
      // Recheck the legacy bytes after commit. A changed copy belongs to another writer.
      try {
        for (const [i, raw] of legacy.entries()) {
          if (raw !== null && localStorage.getItem(keys[i]!) === raw) localStorage.removeItem(keys[i]!);
        }
      } catch { /* The committed copy is safe. A later visit can finish cleanup. */ }
      if (changed) recoveryNotifications()?.postMessage(key);
      resolve(result);
    };
  }));
}

// Migrate inactive conversations too, so reopening one chat releases legacy quota.
export async function migrateOwnerOutboxes(prefix: string, activeKey: string) {
  if (typeof indexedDB === 'undefined') return;
  const keys = new Set<string>();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) keys.add(key.replace(/:alternates$/, ''));
  }
  for (const key of keys) {
    if (key === activeKey) continue;
    try { await withOutbox(key, () => undefined); }
    catch { /* Preserve unreadable records and let their owning chat report them. */ }
  }
}
