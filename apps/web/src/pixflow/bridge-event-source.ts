import { parseSseFrame } from '../providers/sse';

/** EventSource cannot carry the browser access header. Reconnect with fresh access and the last delivered event ID. */
export function bridgeEventSource(url: string, transport: typeof fetch): EventSource {
  const events = new EventTarget();
  const controller = new AbortController();
  let state = 0;
  let lastId = '';
  let retry: ReturnType<typeof setTimeout> | undefined;
  const source = Object.assign(events, {
    CLOSED: 2, CONNECTING: 0, OPEN: 1, url, withCredentials: false,
    onerror: null, onopen: null, onmessage: null,
    close() { state = 2; clearTimeout(retry); controller.abort(); },
  });
  Object.defineProperty(source, 'readyState', { get: () => state });
  const emit = (event: Event) => {
    events.dispatchEvent(event);
    const callback = Reflect.get(source, 'on' + event.type);
    if (typeof callback === 'function') callback.call(source, event);
  };
  async function connect(): Promise<void> {
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      if (lastId) headers.set('Last-Event-ID', lastId);
      const res = await transport(url, { headers, signal: controller.signal, cache: 'no-store' });
      if (controller.signal.aborted) { await res.body?.cancel(); return; }
      if (!res.ok || !res.body || !res.headers.get('content-type')?.startsWith('text/event-stream')) {
        await res.body?.cancel();
        if (res.status === 408 || res.status === 429 || res.status >= 500) throw new Error('Temporary stream outage');
        state = 2; emit(new Event('error')); return;
      }
      state = 1;
      emit(new Event('open'));
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer = (buffer + value).replace(/\r\n/g, '\n');
          let end: number;
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const frame = parseSseFrame(buffer.slice(0, end));
            buffer = buffer.slice(end + 2);
            if (frame?.kind !== 'event') continue;
            if (frame.id !== undefined) lastId = frame.id;
            emit(new MessageEvent(frame.event, { data: JSON.stringify(frame.data), lastEventId: lastId, origin: new URL(url).origin }));
          }
        }
      } finally { reader.releaseLock(); }
    } catch { /* A transient transport failure reopens the same read-only stream. */ }
    if (!controller.signal.aborted) {
      state = 0;
      emit(new Event('error'));
      retry = setTimeout(() => { void connect(); }, 2000);
    }
  }
  void connect();
  return source as unknown as EventSource;
}
