import { describe, expect, it } from 'vitest';
import { decodeOutbox, mergeLegacyRecovery } from '../../src/pixflow/chat-recovery-store';

describe('chat recovery migration', () => {
  const message = (id: string, content: string) => ({ id, content });
  const format = (messages: ReturnType<typeof message>[], migrationIds: string[] = []) =>
    JSON.stringify({ version: 1, messages, migrationIds });

  it('preserves old writes and their provenance alongside a newer IndexedDB copy', () => {
    const current = message('a', 'current');
    const alternate = message('a', 'other tab');
    const imported = message('b', 'insert only');
    const legacy = format([alternate, imported], ['b']);
    const [active, archive] = mergeLegacyRecovery([format([current]), null], [legacy, JSON.stringify([alternate])]);
    expect(decodeOutbox(active)).toEqual({ messages: [current, imported], migrationIds: ['b'] });
    expect(decodeOutbox(archive).messages).toEqual([alternate]);
    expect(mergeLegacyRecovery([active, archive], [legacy, JSON.stringify([alternate])])).toEqual([active, archive]);
  });

  it('rejects unreadable recovery or alternate data before it can be retired', () => {
    expect(() => mergeLegacyRecovery([null, null], ['{}', null])).toThrow();
    expect(() => mergeLegacyRecovery([null, null], [null, '{broken'])).toThrow();
  });
});
