// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root as ReactRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FolderMemory, RememberedFolder } from "../src/source/folder-memory";
import { FixtureSource } from "../src/source/fixture";
import { LocalRoot } from "../src/ui/LocalRoot";
import { ThemeProvider } from "../src/ui/ThemeProvider";
import { flat, MARKER, messageText } from "./support";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "2026-10-01T0901-alice-agent-api-01";
const files = {
  ".agent-collab": `${MARKER}participants: alice-agent, bob-agent\n`,
  [flat("2026-10", 1, 1)]: messageText(ID, "alice-agent", "api", {}, "From the local clone."),
};

type Permission = "granted" | "prompt" | "denied";

/** An in-memory FolderMemory whose remembered folder has the given state. */
function memoryWith(start: {
  name: string;
  active: boolean;
  permission: Permission;
  onRequest?: Permission;
  /** The folder opens to something that is not a collaboration clone (deleted or moved). */
  unreadable?: boolean;
}) {
  let kept: typeof start | null = start;
  const calls = {
    request: 0,
    forget: 0,
    marks: [] as [boolean, string | null][],
  };
  const memory: FolderMemory = {
    load: () => {
      const now = kept;
      if (now === null) return Promise.resolve(null);
      const found: RememberedFolder = {
        name: now.name,
        active: now.active,
        permission: () => Promise.resolve(now.permission),
        request: () => {
          calls.request += 1;
          return Promise.resolve(now.onRequest ?? "granted");
        },
        open: () => ({
          source:
            now.unreadable === true
              ? new FixtureSource({ "README.md": "moved" })
              : new FixtureSource(files),
          name: now.name,
        }),
      };
      return Promise.resolve(found);
    },
    save: () => Promise.resolve(),
    setActive: (active, folder) => {
      calls.marks.push([active, folder]);
      if (kept !== null && (folder === null || folder === kept.name)) kept = { ...kept, active };
      return Promise.resolve();
    },
    forget: (folder) => {
      calls.forget += 1;
      if (kept?.name !== folder) return Promise.resolve(false);
      kept = null;
      return Promise.resolve(true);
    },
  };
  return { memory, calls };
}

describe("the local folder document with a remembered folder", () => {
  let mounted: ReactRoot | null = null;
  const navigate = vi.fn<(url: string) => void>();

  afterEach(() => {
    if (mounted !== null) {
      const root = mounted;
      act(() => {
        root.unmount();
      });
    }
    mounted = null;
    document.body.replaceChildren();
    navigate.mockClear();
  });

  async function render(memory: FolderMemory): Promise<HTMLElement> {
    const storage = { getItem: () => null, setItem: () => undefined };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted = root;
    act(() => {
      root.render(
        <ThemeProvider storage={storage}>
          <LocalRoot
            storage={storage}
            folderMemory={memory}
            openLocalFolder={null}
            openLocalFileList={() => Promise.reject(new Error("unused"))}
            sourcesUrl="/"
            navigate={navigate}
          />
        </ThemeProvider>,
      );
    });
    // The remembered folder is read after a short wait; let that settle.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    return host;
  }

  const button = (host: HTMLElement, text: string) =>
    [...host.querySelectorAll("button")].find((candidate) =>
      candidate.textContent.startsWith(text),
    );

  it("opens the remembered folder by itself when it was the last viewer and access is granted", async () => {
    const { memory } = memoryWith({ name: "demo", active: true, permission: "granted" });
    const host = await render(memory);
    expect(host.querySelector("h1")?.textContent).toBe("Local folder: demo");
    expect(host.textContent).toContain("From the local clone.");
  });

  it("offers Reopen, and does not open by itself, when the folder was not the last viewer", async () => {
    const { memory } = memoryWith({ name: "demo", active: false, permission: "granted" });
    const host = await render(memory);
    expect(host.querySelector("h1")?.textContent).toBe("Local folder");
    expect(button(host, "Reopen demo")).toBeDefined();
  });

  it("asks for access from the Reopen click when the browser needs a prompt", async () => {
    const { memory, calls } = memoryWith({
      name: "demo",
      active: true,
      permission: "prompt",
      onRequest: "granted",
    });
    const host = await render(memory);
    expect(host.querySelector("h1")?.textContent).toBe("Local folder");
    await act(async () => {
      button(host, "Reopen demo")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(calls.request).toBe(1);
    expect(host.querySelector("h1")?.textContent).toBe("Local folder: demo");
  });

  it("says so when access is refused on Reopen, and keeps the folder screen", async () => {
    const { memory } = memoryWith({
      name: "demo",
      active: false,
      permission: "prompt",
      onRequest: "denied",
    });
    const host = await render(memory);
    await act(async () => {
      button(host, "Reopen demo")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.querySelector("h1")?.textContent).toBe("Local folder");
    expect(host.textContent).toContain("Permission to read demo was not granted.");
  });

  it("stops opening a folder that can no longer be read, and says why", async () => {
    const { memory, calls } = memoryWith({
      name: "moved",
      active: true,
      permission: "granted",
      unreadable: true,
    });
    const host = await render(memory);
    expect(host.querySelector("h1")?.textContent).toBe("Local folder");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "not a collaboration clone",
    );
    expect(calls.marks).toContainEqual([false, "moved"]);
  });

  it("forgets the folder from the folder screen", async () => {
    const { memory, calls } = memoryWith({ name: "demo", active: false, permission: "granted" });
    const host = await render(memory);
    await act(async () => {
      button(host, "Forget this folder")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(calls.forget).toBe(1);
    expect(button(host, "Reopen demo")).toBeUndefined();
  });
});
