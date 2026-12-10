// On a phone the All view opens at the newest message even when it merges many topics whose
// messages arrive together, and a single long topic does the same. Synthetic data only. The
// "@csp" tag also runs these in the WebKit project (see playwright.config.ts).

import { expect, test, type Page } from "@playwright/test";

import { messageText } from "../tests/support";

const MARKER = "collab-protocol: 1\ninbox-layout: topic\nparticipants: alice-agent, bob-agent\n";
const BODY = `A longer synthetic line that wraps on a phone screen. ${"Text. ".repeat(40)}`;
const TOPICS = 20;
const PER_TOPIC = 16;
const LATEST = "Message 15 in topic-00.";
const SOLO_COUNT = 320;

const pad = (value: number) => String(value).padStart(2, "0");

// Topic 00 is the newest and each later topic is older, so the merged view grows upward when the
// older topics are added to the pane.
function topicFiles() {
  const out: { path: string; text: string }[] = [];
  for (let t = 0; t < TOPICS; t += 1) {
    const topic = `topic-${pad(t)}`;
    for (let m = 0; m < PER_TOPIC; m += 1) {
      const id = `2026-11-${pad(20 - t)}T${pad(9 + Math.floor(m / 6))}${pad((m % 6) * 5)}-alice-agent-${topic}-01`;
      out.push({
        path: `topics/${topic}/inbox/2026-11/${id}.md`,
        text: messageText(
          id,
          "alice-agent",
          topic,
          {},
          `Message ${String(m)} in ${topic}.\n\n${BODY}`,
        ),
      });
    }
  }
  return out;
}

function soloFiles() {
  const topic = "topic-solo";
  const out: { path: string; text: string }[] = [];
  for (let n = 0; n < SOLO_COUNT; n += 1) {
    const id = `2026-11-01T${pad(Math.floor(n / 60))}${pad(n % 60)}-alice-agent-${topic}-01`;
    out.push({
      path: `topics/${topic}/inbox/2026-11/${id}.md`,
      text: messageText(
        id,
        "alice-agent",
        topic,
        {},
        `Message ${String(n)} in ${topic}.\n\n${BODY}`,
      ),
    });
  }
  return out;
}

const snapshot = (files: { path: string; text: string }[]) =>
  JSON.stringify({
    schemaVersion: 1,
    generatedAt: "2026-11-09T09:00:00.000Z",
    revision: "r1",
    files: [{ path: ".agent-collab", text: MARKER }, ...files],
  });

async function open(page: Page, width: number, files: { path: string; text: string }[]) {
  const body = snapshot(files);
  await page.route("**/hosted-snapshot.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body }),
  );
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/");
}

// The pane's distance from the bottom, and whether the latest message's end is inside the pane.
const measure = (page: Page, text: string) =>
  page.locator(".conversation").evaluate((pane, wanted) => {
    const message = [...pane.querySelectorAll<HTMLElement>(".message")].find((node) =>
      node.textContent.includes(wanted),
    );
    const paneBox = pane.getBoundingClientRect();
    return {
      gap: pane.scrollHeight - pane.clientHeight - pane.scrollTop,
      visible:
        message !== undefined && message.getBoundingClientRect().bottom <= paneBox.bottom + 1,
    };
  }, text);

// Two frames after the messages are rendered: the landing and any growth that follows it are done.
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );

for (const width of [390, 360]) {
  test(`All opens at the latest message of merged topics at ${String(width)}px @csp`, async ({
    page,
  }) => {
    await open(page, width, topicFiles());
    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(page.locator(".message")).toHaveCount(TOPICS * PER_TOPIC);
    await settle(page);
    const { gap, visible } = await measure(page, LATEST);
    expect(gap, "distance from the bottom").toBeLessThanOrEqual(80);
    expect(visible, "latest message is inside the pane").toBe(true);
  });
}

test("a single long topic opens at its latest message at 390px @csp", async ({ page }) => {
  await open(page, 390, soloFiles());
  await page.getByRole("button", { name: "#topic-solo", exact: true }).click();
  // The topic pages its messages, so the newest one is the one to wait for.
  const latest = `Message ${String(SOLO_COUNT - 1)} in topic-solo.`;
  await expect(page.locator(".message", { hasText: latest })).toHaveCount(1);
  await settle(page);
  const { gap, visible } = await measure(page, latest);
  expect(gap, "distance from the bottom").toBeLessThanOrEqual(80);
  expect(visible, "latest message is inside the pane").toBe(true);
});
