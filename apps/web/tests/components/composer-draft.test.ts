// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
const owner = vi.hoisted(() => ({ restBaseUrl: 'https://test.invalid/rest', userId: 1 }));
vi.mock('../../src/pixflow/wordpress-context', () => ({ getPixflowWordPressConfig: () => owner }));
vi.mock('../../src/pixflow/chat-recovery-store', () => ({composerRecoveryRecord:vi.fn(async()=>undefined)}));
import { loadComposerDraft, saveComposerDraft, loadComposerSnapshot, saveComposerSnapshot } from '../../src/components/composer-draft';
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); owner.userId = 1; });
it('keeps the latest draft through a quota failure and composer remount without resurrecting old text', () => {
  localStorage.setItem('quota-draft', 'Older text');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  saveComposerDraft('quota-draft', 'Current text\n\nWith paragraphs');
  expect(loadComposerDraft('quota-draft')).toBe('Current text\n\nWith paragraphs');
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw Error('Unavailable'); });
  saveComposerDraft('quota-draft', '');
  expect(loadComposerDraft('quota-draft')).toBe('');
});
it('does not expose one signed-in account recovery draft to another', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('Unavailable'); });
  saveComposerDraft('account-draft', 'Account one');
  owner.userId = 2; expect(loadComposerDraft('account-draft')).toBeNull();
  owner.userId = 1; expect(loadComposerDraft('account-draft')).toBe('Account one');
});

it('reads a newer snapshot written by another mounted surface instead of stale memory', () => {
  saveComposerSnapshot('shared', { text: 'old', attachments: [] });
  const key = Object.keys(localStorage).find(key => key.includes('composer-snapshot:'))!;
  localStorage.setItem(key, JSON.stringify({text: 'new', attachments: [{path: 'upload.png'}]}));
  expect(loadComposerSnapshot('shared')).toEqual({text: 'new', attachments: [{path:'upload.png'}]});
});
it('isolates attachment snapshots by signed-in owner', () => {
  saveComposerSnapshot('private-snapshot', {text:'private', attachments: [{path:'private.png'}]});
  owner.userId = 2;
  expect(loadComposerSnapshot('private-snapshot')).toBeNull();
});

it('recovers unsent text and uploaded file references after reload with local storage full', async () => {
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (this === localStorage) throw new DOMException('Full', 'QuotaExceededError');
    setItem.call(this, key, value);
  });
  saveComposerDraft('reload', 'follow-up');
  saveComposerSnapshot('reload', {text:'follow-up', attachments:[{path:'file.png'}]});
  vi.resetModules();
  const restored = await import('../../src/components/composer-draft');
  expect(restored.loadComposerDraft('reload')).toBe('follow-up');
  expect(restored.loadComposerSnapshot('reload')).toEqual({text:'follow-up', attachments:[{path:'file.png'}]});
  owner.userId = 2;
  expect(restored.loadComposerDraft('reload')).toBeNull();
  expect(restored.loadComposerSnapshot('reload')).toBeNull();
  owner.userId = 1;
  vi.restoreAllMocks();
  restored.saveComposerDraft('reload', '');
  restored.saveComposerSnapshot('reload', {text:'', attachments:[]});
  expect(sessionStorage.length).toBe(0);
});

it('recovers a quota snapshot on mount without overwriting newer typing', async () => {
  const { composerRecoveryRecord } = await import('../../src/pixflow/chat-recovery-store');
  const { subscribeComposerSnapshot } = await import('../../src/components/composer-draft');
  const read = vi.mocked(composerRecoveryRecord);
  const fresh = {text:'latest', attachments:[{path:'design.pdf'}]};
  read.mockResolvedValue({value:JSON.stringify(fresh), session:null, local:null});
  const receive=vi.fn();
  const unsubscribe=subscribeComposerSnapshot('quota-both', receive);
  await Promise.resolve();
  expect(receive).toHaveBeenCalledWith(fresh);
  unsubscribe();
  const changed=vi.fn();
  subscribeComposerSnapshot('other',changed);
  saveComposerSnapshot('other',{text:'new typing',attachments:[]});
  await Promise.resolve();
  expect(changed).not.toHaveBeenCalledWith(fresh);
});

it('warns before leaving an uncommitted draft and clears the warning after a successful save', async () => {
  const { composerRecoveryRecord } = await import('../../src/pixflow/chat-recovery-store');
  const { saveComposerSnapshot: save, subscribeComposerSnapshot: watch } = await import('../../src/components/composer-draft');
  const notify = vi.fn();
  const stop = watch('all-full', () => {}, notify);
  vi.mocked(composerRecoveryRecord).mockRejectedValueOnce(new DOMException('Full','QuotaExceededError'));
  const writes = vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('Full','QuotaExceededError'); });
  save('all-full',{text:'keep this', attachments:[]});
  await vi.waitFor(() => expect(notify).toHaveBeenLastCalledWith(true));
  expect(window.dispatchEvent(new Event('beforeunload',{cancelable:true}))).toBe(false);
  writes.mockRestore();
  save('all-full',{text:'saved now',attachments:[]});
  expect(notify).toHaveBeenLastCalledWith(false);
  expect(window.dispatchEvent(new Event('beforeunload',{cancelable:true}))).toBe(true);
  stop();
});
