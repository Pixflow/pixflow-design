import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { createSseResponse } from '../src/server.js';

afterEach(() => { vi.useRealTimers(); });

it('closes an admitted read stream at grant expiry and prevents late writes', () => {
  vi.useFakeTimers();
  const response = Object.assign(new EventEmitter(), {
    locals: { pixflowBrowserReadExpiresAt: Date.now() + 250 },
    setHeader: vi.fn(), write: vi.fn(), end: vi.fn(),
  });
  const sse = createSseResponse(response, { keepAliveIntervalMs: 0 });
  expect(sse.send('plugin', { id: 1 }, 1)).toBe(true);
  vi.advanceTimersByTime(250);
  expect(response.end).toHaveBeenCalledOnce();
  expect(sse.send('plugin', { id: 2 }, 2)).toBe(false);
  expect(response.write).toHaveBeenCalledOnce();
  response.emit('close');
});

it('leaves non-browser streams open and cancels deadlines on disconnect', () => {
  vi.useFakeTimers();
  for (const locals of [{}, { pixflowBrowserReadExpiresAt: Date.now() + 250 }]) {
    const response = Object.assign(new EventEmitter(), { locals, setHeader: vi.fn(), write: vi.fn(), end: vi.fn() });
    createSseResponse(response, { keepAliveIntervalMs: 0 });
    if ('pixflowBrowserReadExpiresAt' in locals) response.emit('close');
    vi.advanceTimersByTime(1000);
    expect(response.end).not.toHaveBeenCalled();
  }
});
