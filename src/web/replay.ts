/** One manual step reveals at most one additional closed candle. */
export function nextReplayFrame(cutoff: number, length: number) {
  const last = Math.max(0, length - 1);
  const next = Math.min(last, Math.max(0, cutoff + 1));
  return { cutoff: next, finished: length === 0 || next >= last };
}
