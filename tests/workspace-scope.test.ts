import { expect, it } from "vitest";
import { createWorkspaceScope } from "../src/web/workspace-scope";

it("rejects delayed replay completion even after switching away and back", async () => {
  const scope = createWorkspaceScope("replay");
  const acceptsReplay = scope.capture();
  let resolve!: (id: string) => void;
  const response = new Promise<string>(done => { resolve = done; });
  let displayed: string | null = null;
  const pending = response.then(id => { if (acceptsReplay()) displayed = id; });
  scope.switchTo("live");
  scope.switchTo("replay");
  resolve("old replay result");
  await pending;
  expect(displayed).toBeNull();
  expect(scope.capture()()).toBe(true);
});

it("invalidates polling callbacks synchronously before effect cleanup", () => {
  const scope = createWorkspaceScope("live");
  const acceptsPoll = scope.capture();
  scope.switchTo("replay");
  expect(acceptsPoll()).toBe(false);
  expect(scope.current()).toBe("replay");
});
