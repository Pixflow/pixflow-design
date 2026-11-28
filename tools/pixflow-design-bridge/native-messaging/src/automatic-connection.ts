/** Reconcile explicit browser consent with supported and remembered site candidates. */
export function automaticConnection(chrome: any, discover: () => Promise<{sites: string[]}>, activate: (origin: string) => Promise<void>) {
  let running: Promise<void> | undefined;
  let requested = false;
  return () => {
    requested = true;
    if (running) return running;
    running = (async () => {
      do {
        requested = false;
        const config = await discover();
        const stored = await chrome.storage.local.get('directSites');
        for (const origin of config.sites) {
          if ((stored.directSites || []).includes(origin)) continue;
          const url = new URL(origin);
          const pattern = url.protocol + '//' + url.hostname + '/*';
          if (await chrome.permissions.contains({origins: [pattern]})) {
            try { await activate(origin); } catch { /* A site or Bridge may be offline; retry on the next browser event/alarm. */ }
          }
        }
      } while (requested);
    })().finally(() => { running = undefined; });
    return running;
  };
}
