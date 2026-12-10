// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useFollowLatest } from "../src/ui/follow-latest";
import type { MessageView, Row } from "../src/ui/timeline";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CLIENT_HEIGHT = 500;

// Only `message.id` is read by the hook, so the fixture carries nothing else.
const group = (ids: readonly string[]): Row => ({
  kind: "group",
  key: ids.join(","),
  from: "alice-agent",
  topic: "topic",
  own: false,
  messages: ids.map((id) => ({ message: { id } }) as unknown as MessageView),
});

interface Pane {
  readonly element: HTMLElement;
  scrollHeight: number;
  /** Scroll events are queued like a browser's: they fire later, not inside scrollTo. */
  readonly queued: (() => void)[];
  flush(): void;
}

function makePane(): Pane {
  const element = document.createElement("main");
  const pane = { element, scrollHeight: 1000, queued: [] as (() => void)[] } as Pane;
  let scrollTop = 0;
  const max = () => Math.max(0, pane.scrollHeight - CLIENT_HEIGHT);
  Object.defineProperty(element, "clientHeight", { configurable: true, get: () => CLIENT_HEIGHT });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => pane.scrollHeight,
  });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.min(Math.max(0, value), max());
    },
  });
  element.scrollTo = (options?: ScrollToOptions | number) => {
    const top = typeof options === "number" ? options : (options?.top ?? 0);
    element.scrollTop = top;
    pane.queued.push(() => {
      element.dispatchEvent(new Event("scroll"));
    });
  };
  pane.flush = () => {
    for (const fire of pane.queued.splice(0)) fire();
  };
  return pane;
}

// The hook observes the pane's content and calls back on growth; the test triggers that callback.
let resizeCallback: (() => void) | null = null;
const originalResizeObserver = globalThis.ResizeObserver;

class StubResizeObserver {
  constructor(callback: () => void) {
    resizeCallback = callback;
  }
  observe() {}
  disconnect() {}
  unobserve() {}
}

function Harness(props: {
  readonly pane: HTMLElement;
  readonly rows: readonly Row[];
  readonly pending: { current: string | null };
}) {
  useFollowLatest(props.pane, "chat:topic", true, props.rows, props.pending, null);
  return null;
}

let container: HTMLElement;
let root: Root;
// The message a "jump" asked for by link; null when the pane opens at the newest message.
let pending: { current: string | null };

beforeEach(() => {
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
  resizeCallback = null;
  pending = { current: null };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  globalThis.ResizeObserver = originalResizeObserver;
});

function render(pane: HTMLElement, rows: readonly Row[]) {
  act(() => {
    root.render(<Harness pane={pane} rows={rows} pending={pending} />);
  });
}

describe("useFollowLatest on a phone-sized pane", () => {
  it("keeps following when the landing scroll event arrives after older messages were added", () => {
    const pane = makePane();
    const newest = ["2026-11-20T0900-a", "2026-11-20T0905-a"];
    render(pane.element, [group(newest)]);
    // Landing: scroll to the bottom. The scroll event is queued, as in a browser.
    expect(pane.element.scrollTop).toBe(500);

    // The same frame: All merges older topics, so the content grows above the newest message.
    pane.scrollHeight = 1600;
    render(pane.element, [group(["2026-11-01T0900-b", ...newest])]);
    // The landing scroll event now fires at the old bottom position, which is no longer the bottom.
    pane.flush();

    // Newer content still follows the bottom.
    pane.scrollHeight = 1800;
    act(() => {
      resizeCallback?.();
    });
    expect(pane.element.scrollTop).toBe(1300);
  });

  it("keeps a jump to a message in the middle when newer content arrives", () => {
    const pane = makePane();
    pending.current = "msg-middle";
    render(pane.element, [group(["2026-11-01T0900-b", "2026-11-20T0905-a"])]);
    // The jump lands on the message it asked for, not at the bottom.
    expect(pane.element.scrollTop).toBe(0);

    // The reader is moved to the middle of the pane: a scroll down, not up.
    pane.element.scrollTop = 200;
    pane.element.dispatchEvent(new Event("scroll"));

    // Newer content arrives below and the resize observer fires: the jump target must stay.
    pane.scrollHeight = 1800;
    act(() => {
      resizeCallback?.();
    });
    expect(pane.element.scrollTop).toBe(200);
  });

  it("stops following when the reader scrolls up", () => {
    const pane = makePane();
    render(pane.element, [group(["2026-11-20T0900-a"])]);
    // The landing scroll event has fired by the time the reader scrolls.
    pane.flush();
    pane.element.scrollTop = 100;
    pane.element.dispatchEvent(new Event("scroll"));

    pane.scrollHeight = 1800;
    act(() => {
      resizeCallback?.();
    });
    expect(pane.element.scrollTop).toBe(100);
  });
});
