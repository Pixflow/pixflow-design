/** Share one desktop decision only among requests for the same validated site and address. */
export function createPendingSiteApproval() {
  let pending: { key: string; address: string; result: Promise<string | undefined> } | undefined;
  return (key: string, address: string, request: () => Promise<string | undefined>) => {
    if (pending) {
      if (pending.key === key && pending.address === address) return pending.result;
      return Promise.resolve('Try connecting again in a moment.');
    }
    const result = Promise.resolve().then(request).finally(() => { pending = undefined; });
    pending = { key, address, result };
    return result;
  };
}
