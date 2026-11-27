import { describe, expect, it, vi } from 'vitest';
import { createPendingSiteApproval } from '../src/pending-site-approval.js';

describe('pending desktop approval', () => {
  it.each([undefined, 'Connection declined on this computer.'])('shares the exact site decision including denial (%s)', async verdict => {
    const approve = createPendingSiteApproval();
    let finish!: (value: string | undefined) => void;
    const prompt = vi.fn(() => new Promise<string | undefined>(resolve => { finish = resolve; }));
    const first = approve('alpha', 'https://example.test/a', prompt);
    const duplicate = approve('alpha', 'https://example.test/a', prompt);
    await expect(approve('beta', 'https://example.test/a', prompt)).resolves.toBe('Try connecting again in a moment.');
    await expect(approve('alpha', 'https://example.test/b', prompt)).resolves.toBe('Try connecting again in a moment.');
    expect(prompt).toHaveBeenCalledTimes(1);
    finish(verdict);
    await expect(Promise.all([first, duplicate])).resolves.toEqual([verdict, verdict]);
    await expect(approve('alpha', 'https://example.test/a', async () => 'new decision')).resolves.toBe('new decision');
  });
  it('clears a failed prompt without granting access', async () => {
    const approve = createPendingSiteApproval();
    const first = approve('alpha', 'https://example.test/a', async () => { throw Error('closed'); });
    await expect(first).rejects.toThrow('closed');
    await expect(approve('beta', 'https://example.test/b', async () => 'next')).resolves.toBe('next');
  });
});
