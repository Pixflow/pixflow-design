import { afterEach, expect, it, vi } from 'vitest';
import { bridgeEventSource } from '../../src/pixflow/bridge-event-source';

afterEach(() => vi.useRealTimers());

it('reopens the read-only transport with its event ID and stops after a terminal response', async () => {
  vi.useFakeTimers();
  const origin = 'http://127.0.0.1:7456';
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('id: event-10\r\nevent: update\r\ndata: {"done":true}\r\n\r\n', {headers:{'Content-Type':'text/event-stream'}}))
    .mockResolvedValueOnce(new Response(null, {status:204}));
  const source = bridgeEventSource(origin + '/api/example/events', transport);
  const received = new Promise<MessageEvent>(resolve => source.addEventListener('update', event => resolve(event as MessageEvent)));
  const lost = new Promise(resolve => source.addEventListener('error', resolve, {once:true}));
  const event = await received;
  expect(event.lastEventId).toBe('event-10');
  expect(event.data).toBe('{"done":true}');
  await lost;
  await vi.advanceTimersByTimeAsync(2000);
  expect(new Headers(transport.mock.calls[1]?.[1]?.headers).get('last-event-id')).toBe('event-10');
  expect(source.readyState).toBe(source.CLOSED);
  source.close();
  await vi.advanceTimersByTimeAsync(5000);
  expect(transport).toHaveBeenCalledTimes(2);
});
