// @vitest-environment happy-dom

// The legacy (monthly-layout) topic rows render the same unread badge as the topic-layout list:
// an exact count to 99, "99+" past it, and a lower bound as "N+" while the first page does not
// list every month. These tests mount the App over a fixture whose older months stay past the
// first page, so the digest is incomplete and no seen marker exists.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Loader } from "../src/loader/loader";
import { FixtureSource } from "../src/source/fixture";
import { App } from "../src/ui/App";
import { ThemeProvider } from "../src/ui/ThemeProvider";
import { MARKER, messageText, monthly } from "./support";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** Repository files for topic "api" messages keyed by month, day, and minute of the hour. */
function repository(
  entries: readonly (readonly [string, number, number])[],
): Record<string, string> {
  const files: Record<string, string> = { ".agent-collab": MARKER };
  for (const [month, day, minute] of entries) {
    const path = monthly(month, day, minute);
    const id = path.slice(path.lastIndexOf("/") + 1, -".md".length);
    files[path] = messageText(id, "alice-agent", "api");
  }
  return files;
}

describe("legacy topic row unread badges", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root !== null) act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
    window.localStorage.removeItem("agent-collab-viewer.view:test");
  });

  beforeEach(() => {
    window.location.hash = "";
  });

  async function mount(source: FixtureSource, pageSize: number): Promise<HTMLElement> {
    // The first page stops at pageSize messages, so later months stay unlisted and the snapshot
    // reports older history.
    const loader = new Loader(source, { pageSize });
    await loader.open();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <ThemeProvider storage={{ getItem: () => null, setItem: () => undefined }}>
          <App
            loader={loader}
            title="Repo"
            selfNames={new Set(["alice-agent"])}
            identity={{ storage: null, key: "test" }}
            notice={null}
            onOpenSettings={() => undefined}
          />
        </ThemeProvider>,
      );
      for (let round = 0; round < 4; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });
    return host;
  }

  function row(host: HTMLElement, topic: string): HTMLElement {
    const button = [...host.querySelectorAll<HTMLElement>("button.topic-entry-button")].find(
      (candidate) => candidate.querySelector(".topic-name")?.textContent === `#${topic}`,
    );
    if (button === undefined) throw new Error(`The legacy row of ${topic} is missing.`);
    return button;
  }

  it("bounds the loaded ids as N+ when an older month is past the first page", async () => {
    // Two of the three October messages fit the first page; September stays unlisted.
    const host = await mount(
      new FixtureSource(
        repository([
          ["2026-10", 1, 10],
          ["2026-10", 2, 20],
          ["2026-10", 3, 30],
          ["2026-09", 1, 10],
        ]),
      ),
      2,
    );
    const button = row(host, "api");
    expect(button.querySelector(".count[data-count]")?.getAttribute("data-count")).toBe("2+");
    expect(button.getAttribute("aria-description")).toBe("At least 2 unread");
  });

  it("shows one count per row: the unread badge, not the loaded total beside it", async () => {
    const host = await mount(
      new FixtureSource(
        repository([
          ["2026-10", 1, 10],
          ["2026-10", 2, 20],
          ["2026-10", 3, 30],
          ["2026-09", 1, 10],
        ]),
      ),
      2,
    );
    const button = row(host, "api");
    expect(button.querySelectorAll(".count")).toHaveLength(1);
    expect(button.querySelector(".count")?.getAttribute("data-count")).toBe("2+");
  });

  it("reads 99+ with an At least description when the bound reaches a hundred", async () => {
    // One hundred and one October messages: the first page of 100 loads, one stays pending, and
    // September stays unlisted, so the bound is the 100 loaded ids.
    const entries: (readonly [string, number, number])[] = [];
    for (let day = 1; day <= 25; day += 1) {
      for (const minute of [10, 20, 30, 40]) entries.push(["2026-10", day, minute]);
    }
    entries.push(["2026-10", 26, 10]);
    entries.push(["2026-09", 1, 10]);
    const host = await mount(new FixtureSource(repository(entries)), 100);
    const button = row(host, "api");
    expect(button.querySelector(".count[data-count]")?.getAttribute("data-count")).toBe("99+");
    expect(button.getAttribute("aria-description")).toBe("At least 100 unread");
  });
});
