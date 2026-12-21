// The daemon polls every five seconds. A slow AppX query must neither hold up
// its first heartbeat nor launch another PowerShell process on every poll.
export function storeLookup(
  probe: (timeoutMs: number) => Promise<string | undefined>,
  now = Date.now,
) {
  let pending: Promise<void> | undefined;
  let cached: string | undefined;
  let next = 0;
  let state: "idle" | "pending" | "missing" | "failed" | "ready" = "idle";

  function read(exists: (file: string) => boolean = () => true) {
    if (cached && exists(cached)) return cached;
    if (pending || now() < next) return undefined;
    cached = undefined;
    state = "pending";
    pending = probe(16000)
      .then((file) => {
        cached = file;
        state = file ? "ready" : "missing";
        next = file ? 0 : now() + 60000;
      })
      .catch(() => {
        state = "failed";
        next = now() + 15000;
      })
      .finally(() => {
        pending = undefined;
      });
    return undefined;
  }

  return {
    read,
    state: () => state,
    async resolve(exists: (file: string) => boolean) {
      read(exists);
      await pending;
      return cached && exists(cached) ? cached : undefined;
    },
  };
}
