// @vitest-environment happy-dom

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { LocaleProvider } from "../src/i18n/LocaleProvider";
import { TopicBar } from "../src/ui/TopicBar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("TopicBar", () => {
  let host: HTMLElement | null = null;

  afterEach(() => {
    host?.remove();
    host = null;
  });

  function render(toolbar: React.ReactNode) {
    host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => {
      root.render(
        <LocaleProvider storage={{ getItem: () => null, setItem: () => undefined }}>
          <TopicBar
            className={undefined}
            heading="#general"
            headingClass={undefined}
            headingRef={createRef<HTMLHeadingElement>()}
            onBack={() => undefined}
            menu={<p>Jump to a date</p>}
            toolbar={toolbar}
          />
        </LocaleProvider>,
      );
    });
    return host.querySelector<HTMLElement>(".topic-bar");
  }

  it("carries the toolbar after the topic menu on a phone conversation", () => {
    const bar = render(
      <div className="bar-actions">
        <button type="button">Refresh</button>
      </div>,
    );
    const group = bar?.querySelector(".topic-bar-end");
    expect(group).not.toBeNull();
    expect(group?.querySelector(".topic-menu")).not.toBeNull();
    expect(group?.querySelector(".bar-actions button")?.textContent).toBe("Refresh");
    expect(bar?.querySelectorAll(".bar-actions")).toHaveLength(1);
    expect(bar?.lastElementChild).toBe(group);
  });

  it("keeps the menu directly in the bar when no toolbar is given", () => {
    const bar = render(null);
    expect(bar?.querySelector(".topic-bar-end")).toBeNull();
    expect(bar?.querySelector(":scope > .topic-menu")).not.toBeNull();
  });
});
