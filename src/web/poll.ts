export async function pollRun<T extends { status: string }>({
  read,
  update,
  lost,
  signal,
  delayMs = 600,
}: {
  read: () => Promise<T>;
  update: (value: T) => void;
  lost: () => void;
  signal: AbortSignal;
  delayMs?: number;
}) {
  let failures = 0;
  while (!signal.aborted) {
    try {
      const value = await read();
      if (signal.aborted) return;
      failures = 0;
      update(value);
      if (value.status !== "running") return;
    } catch {
      if (signal.aborted) return;
      if (++failures >= 3) {
        lost();
        return;
      }
    }
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, delayMs);
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) finish();
    });
  }
}
