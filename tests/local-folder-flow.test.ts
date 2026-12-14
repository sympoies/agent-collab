import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FolderMemory } from "../src/source/folder-memory";
import { loadWithin } from "../src/ui/local-folder-flow";

describe("loadWithin", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves null after the wait when the folder store never answers", async () => {
    const never = { load: () => new Promise(() => undefined) } as unknown as FolderMemory;
    const found = loadWithin(never, 2000);
    await vi.advanceTimersByTimeAsync(1999);
    let settled = false;
    void found.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(found).resolves.toBeNull();
  });
});
