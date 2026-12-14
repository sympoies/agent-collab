// @vitest-environment happy-dom

// The main page only picks and remembers a local folder, then moves the reader to the local folder
// document (local/index.html), which opens it. It never reads a folder itself.

import { act } from "react";
import { createRoot, type Root as ReactRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryStore } from "../src/credentials/store";
import type { FolderMemory, RememberedFolder } from "../src/source/folder-memory";
import type { LocalFolderOpen } from "../src/source/local-folder-open";
import { FixtureSource } from "../src/source/fixture";
import { Root } from "../src/ui/Root";
import { ThemeProvider } from "../src/ui/ThemeProvider";
import { flat, MARKER, messageText } from "./support";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "2026-10-01T0901-alice-agent-api-01";
const files = {
  ".agent-collab": MARKER,
  [flat("2026-10", 1, 1)]: messageText(ID, "alice-agent", "api", {}, "From the local clone."),
};
const LOCAL_DOCUMENT = "/local/";

type Permission = "granted" | "prompt" | "denied";

/** An in-memory FolderMemory with at most one remembered folder. */
function memoryWith(
  start: { name: string; active: boolean; permission: Permission; onRequest?: Permission } | null,
) {
  let kept = start;
  const calls = { marks: [] as [boolean, string | null][], request: 0, forget: 0 };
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
        open: () => ({ source: new FixtureSource(files), name: now.name }),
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

describe("the main page and the local folder document", () => {
  let mounted: ReactRoot | null = null;
  const navigate = vi.fn<(url: string) => void>();

  beforeEach(() => {
    navigate.mockClear();
  });

  afterEach(() => {
    if (mounted !== null) {
      const root = mounted;
      act(() => {
        root.unmount();
      });
    }
    mounted = null;
    document.body.replaceChildren();
  });

  async function render(
    memory: FolderMemory,
    openLocalFolder: (() => Promise<LocalFolderOpen>) | null,
    hosted?: () => FixtureSource,
  ): Promise<HTMLElement> {
    const storage = { getItem: () => null, setItem: () => undefined };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted = root;
    act(() => {
      root.render(
        <ThemeProvider storage={storage}>
          <Root
            storage={storage}
            stores={{ memory: new MemoryStore(), "browser-encrypted": new MemoryStore() }}
            createSource={() => new FixtureSource({})}
            createDemoSource={() => new FixtureSource({})}
            createLiveDemoSource={() => new FixtureSource({})}
            openLocalFolder={openLocalFolder}
            folderMemory={memory}
            navigate={navigate}
            {...(hosted === undefined ? {} : { createHostedSource: hosted })}
          />
        </ThemeProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    return host;
  }

  const button = (host: HTMLElement, text: string) =>
    [...host.querySelectorAll("button")].find((candidate) =>
      candidate.textContent.startsWith(text),
    );

  async function click(element: Element | undefined): Promise<void> {
    expect(element).toBeDefined();
    await act(async () => {
      element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }

  it("picks a folder, remembers it, and only then moves to the local folder document", async () => {
    const order: string[] = [];
    const open = () =>
      Promise.resolve({
        source: new FixtureSource(files),
        name: "clone",
        remember: () => {
          order.push("remember");
          return Promise.resolve();
        },
      });
    navigate.mockImplementation(() => {
      order.push("navigate");
    });
    const host = await render(memoryWith(null).memory, open);
    await click(button(host, "Open local folder"));
    expect(order).toEqual(["remember", "navigate"]);
    expect(navigate).toHaveBeenCalledWith(LOCAL_DOCUMENT);
    expect(host.querySelector("h1")?.textContent).toBe("Collab Viewer");
    navigate.mockReset();
  });

  it("stays on the main page with a neutral message when the reader cancels the picker", async () => {
    const host = await render(memoryWith(null).memory, () =>
      Promise.reject(new DOMException("cancelled", "AbortError")),
    );
    await click(button(host, "Open local folder"));
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "No folder selected, or the browser does not allow this folder.",
    );
  });

  it("without a folder picker, the button moves to the local folder document, which offers files", async () => {
    const host = await render(memoryWith(null).memory, null);
    expect(host.querySelector(".local-unsupported")).not.toBeNull();
    await click(button(host, "Open local folder"));
    expect(navigate).toHaveBeenCalledWith(LOCAL_DOCUMENT);
  });

  it("never opens a remembered folder itself, even when it was the last viewer", async () => {
    const host = await render(
      memoryWith({ name: "demo", active: true, permission: "granted" }).memory,
      null,
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector("h1")?.textContent).toBe("Collab Viewer");
    expect(host.textContent).not.toContain("From the local clone.");
  });

  it("Reopen marks the folder as the last viewer, then moves to the local folder document", async () => {
    const { memory, calls } = memoryWith({ name: "demo", active: false, permission: "granted" });
    const host = await render(memory, null);
    await click(button(host, "Reopen demo"));
    expect(calls.marks).toContainEqual([true, "demo"]);
    expect(navigate).toHaveBeenCalledWith(LOCAL_DOCUMENT);
  });

  it("Reopen asks for access from the click, and stays put when it is refused", async () => {
    const { memory, calls } = memoryWith({
      name: "demo",
      active: false,
      permission: "prompt",
      onRequest: "denied",
    });
    const host = await render(memory, null);
    await click(button(host, "Reopen demo"));
    expect(calls.request).toBe(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Permission to read demo was not granted.");
  });

  it("clears the last-view mark when another viewer replaces the folder", async () => {
    const { memory, calls } = memoryWith({ name: "my-clone", active: true, permission: "granted" });
    const host = await render(memory, null, () => new FixtureSource(files));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.querySelector("h1")?.textContent).toBe("Collaboration snapshot");
    expect(calls.marks.at(-1)).toEqual([false, null]);
  });

  it("opens the snapshot without waiting for a folder store that never answers", async () => {
    const never: FolderMemory = {
      load: () => new Promise(() => undefined),
      save: () => Promise.resolve(),
      setActive: () => Promise.resolve(),
      forget: () => Promise.resolve(false),
    };
    const host = await render(never, null, () => new FixtureSource(files));
    // The page waits about two seconds for the store, then opens the snapshot.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2300));
      for (let round = 0; round < 6; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });
    expect(host.querySelector("h1")?.textContent).toBe("Collaboration snapshot");
  }, 8000);
});
