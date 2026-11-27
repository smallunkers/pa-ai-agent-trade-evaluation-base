import { expect, it, vi } from "vitest";
import { pollRun } from "../src/web/poll";

it("recovers from a transient status failure without losing the run", async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ status: "running" })
    .mockResolvedValueOnce({ status: "completed" });
  const update = vi.fn(),
    lost = vi.fn();
  await pollRun({ read, update, lost, signal: new AbortController().signal, delayMs: 0 });
  expect(read).toHaveBeenCalledTimes(3);
  expect(update.mock.calls.map((c) => c[0].status)).toEqual(["running", "completed"]);
  expect(lost).not.toHaveBeenCalled();
});

it("reports exhausted retries and can be cancelled during retry delay", async () => {
  const lost = vi.fn();
  await pollRun({
    read: async () => {
      throw new Error("offline");
    },
    update: vi.fn(),
    lost,
    signal: new AbortController().signal,
    delayMs: 0,
  });
  expect(lost).toHaveBeenCalledTimes(1);
  const controller = new AbortController(),
    update = vi.fn(),
    cancelledLost = vi.fn();
  const pending = pollRun({
    read: async () => {
      controller.abort();
      return { status: "running" };
    },
    update,
    lost: cancelledLost,
    signal: controller.signal,
    delayMs: 0,
  });
  await pending;
  expect(update).not.toHaveBeenCalled();
  expect(cancelledLost).not.toHaveBeenCalled();
});
