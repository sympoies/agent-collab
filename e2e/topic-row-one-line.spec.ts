// Desktop sidebar topic rows stay on one line (issue #140): a long hyphenated topic name is cut
// with an ellipsis instead of wrapping, the row is as tall as a short-name row, and the unread
// badge and the row's … menu share the name's vertical center. Synthetic data only: a stubbed
// GitHub API, no real network.

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page, type Route } from "@playwright/test";

const LONG_TOPIC = "recipe-app-release-planning-2026";
const MARKER = "collab-protocol: 1\ninbox-layout: topic\nparticipants: alice-agent\n";
const MESSAGE_IDS = [
  "2026-10-01T0900-alice-agent-recipe-app-release-planning-2026-01",
  "2026-10-02T0900-alice-agent-recipe-app-release-planning-2026-02",
];

const entry = (path: string, sha: string, type: "blob" | "tree") => ({
  path,
  sha,
  type,
  mode: type === "tree" ? "040000" : "100644",
});

async function json(route: Route, value: unknown) {
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(value),
  });
}

/**
 * The per-topic generated `index.md` listing 120 messages: the digest trusts the file, the row
 * badge then reads 99+, and the row keeps the same one-line geometry as with the dot badge.
 */
function topicIndexWith120Messages(topic: string): string {
  const rows: string[] = [];
  for (let i = 0; i < 120; i += 1) {
    const day = String(1 + (i % 28)).padStart(2, "0");
    const hour = String(8 + Math.floor(i / 28)).padStart(2, "0");
    rows.push(`| 2026-10-${day}T${hour}00-alice-agent-${topic}-01 | alice-agent |`);
  }
  return ["# index", "", "| id | from |", "|---|---|", ...rows].join("\n");
}

/**
 * What the stubbed repository serves: three open topics, the long one holding two messages. The
 * topics have no generated index.md by default, so a topic's digest knows only its newest message
 * and its unread badge is the dot; `longTopicIndex` serves a generated index for the long topic
 * instead.
 */
async function serveRepository(page: Page, longTopicIndex?: string) {
  await page.route("https://api.github.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/repos/alice-agent/fixture-repo", "");
    if (request.headers()["authorization"] !== "Bearer fake-token") {
      await route.fulfill({ status: 401, body: "{}" });
      return;
    }
    if (path === "/git/ref/heads/main") {
      await json(route, { object: { sha: "rev" } });
    } else if (path === "/git/commits/rev") {
      await json(route, { tree: { sha: "root" } });
    } else if (path === "/git/trees/root") {
      await json(route, {
        truncated: false,
        tree: [
          entry(".agent-collab", "marker", "blob"),
          entry("index.md", "index", "blob"),
          entry("topics", "topics", "tree"),
        ],
      });
    } else if (path === "/git/trees/topics") {
      await json(route, {
        truncated: false,
        tree: [
          entry("api", "topic:api", "tree"),
          entry("general", "topic:general", "tree"),
          entry(LONG_TOPIC, "topic:long", "tree"),
        ],
      });
    } else if (path === "/git/trees/topic:api" || path === "/git/trees/topic:general") {
      await json(route, { truncated: false, tree: [] });
    } else if (path === "/git/trees/topic:long") {
      await json(route, {
        truncated: false,
        tree: [
          entry("inbox", "inbox:long", "tree"),
          ...(longTopicIndex === undefined ? [] : [entry("index.md", "topic:long-index", "blob")]),
        ],
      });
    } else if (path === "/git/trees/inbox:long") {
      await json(route, {
        truncated: false,
        tree: [entry("2026-10", "month:long", "tree")],
      });
    } else if (path === "/git/trees/month:long") {
      await json(route, {
        truncated: false,
        tree: MESSAGE_IDS.map((id, index) =>
          entry(`${id}.md`, `message:long-${String(index + 1)}`, "blob"),
        ),
      });
    } else if (path === "/git/blobs/marker") {
      await route.fulfill({ status: 200, body: MARKER });
    } else if (path === "/git/blobs/topic:long-index") {
      await route.fulfill({ status: 200, body: longTopicIndex ?? "" });
    } else if (path === "/git/blobs/index") {
      await route.fulfill({
        status: 200,
        body: [
          "| topic | title | status |",
          "|---|---|---|",
          "| api | | open |",
          "| general | | open |",
          `| ${LONG_TOPIC} | Recipe app release planning | open |`,
        ].join("\n"),
      });
    } else {
      await route.fulfill({ status: 404, body: "{}" });
    }
  });
}

async function openRepository(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Open another repository" }).click();
  await page
    .getByRole("textbox", { name: "Repository", exact: true })
    .fill("alice-agent/fixture-repo");
  await page.getByLabel("Branch").fill("main");
  await page.getByLabel("Access token").fill("fake-token");
  await page.getByRole("button", { name: "Save and open" }).click();
  await page.locator(".identity-button").click();
  await page.locator("#profile-panel select").selectOption("alice-agent");
  await page.keyboard.press("Escape");
}

test("a long topic row stays on one line at desktop width", async ({ page }) => {
  const screenshots = process.env.PLAYWRIGHT_SCREENSHOT_DIR ?? "";
  await page.setViewportSize({ width: 1280, height: 800 });
  await serveRepository(page);
  await openRepository(page);

  const list = page.locator(".topics-pane");
  const longRow = list.getByRole("button", { name: `#${LONG_TOPIC}`, exact: true });
  const shortRow = list.getByRole("button", { name: "#api", exact: true });
  await expect(longRow).toBeVisible();

  // The badge arrives with the topic's background digest; the … menu is the row's sibling.
  const badge = longRow.locator(".count[data-count]");
  await expect(badge).toBeVisible();
  const menu = longRow.locator("xpath=following-sibling::details[1]");
  await expect(menu).toBeVisible();

  const name = longRow.locator(".topic-name");
  const middle = (box: { y: number; height: number }) => box.y + box.height / 2;
  const [longBox, shortBox, nameBox, badgeBox, menuBox] = await Promise.all([
    longRow.boundingBox(),
    shortRow.boundingBox(),
    name.boundingBox(),
    badge.boundingBox(),
    menu.boundingBox(),
  ]);
  if (
    longBox === null ||
    shortBox === null ||
    nameBox === null ||
    badgeBox === null ||
    menuBox === null
  )
    throw new Error("a row box is missing");
  // The row is one line: it is as tall as a short-name row.
  expect(Math.abs(longBox.height - shortBox.height)).toBeLessThanOrEqual(1);
  // The badge and the … menu share the name's vertical center.
  expect(Math.abs(middle(badgeBox) - middle(nameBox))).toBeLessThanOrEqual(1);
  expect(Math.abs(middle(menuBox) - middle(nameBox))).toBeLessThanOrEqual(1);

  // The name is cut with an ellipsis on one line, and it really is longer than the row.
  expect(
    await name.evaluate((node) => ({
      overflow: getComputedStyle(node).textOverflow,
      whiteSpace: getComputedStyle(node).whiteSpace,
      clipped: node.scrollWidth > node.clientWidth,
    })),
  ).toEqual({ overflow: "ellipsis", whiteSpace: "nowrap", clipped: true });

  // The tooltip carries the full name even when the row clips it: the name
  // plus the topic's title when it has one, and the name alone otherwise.
  await expect(longRow).toHaveAttribute("title", `#${LONG_TOPIC} — Recipe app release planning`);
  await expect(shortRow).toHaveAttribute("title", "#api");

  // Nothing overflows horizontally: the row clips its name and the page never scrolls sideways.
  expect(await longRow.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

  if (screenshots !== "") {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: join(screenshots, "topic-row-one-line-1280.png") });
  }
});

test("the 99+ badge still centres on the one-line clipped name", async ({ page }) => {
  const screenshots = process.env.PLAYWRIGHT_SCREENSHOT_DIR ?? "";
  await page.setViewportSize({ width: 1280, height: 800 });
  await serveRepository(page, topicIndexWith120Messages(LONG_TOPIC));
  await openRepository(page);

  const list = page.locator(".topics-pane");
  const longRow = list.getByRole("button", { name: `#${LONG_TOPIC}`, exact: true });
  const shortRow = list.getByRole("button", { name: "#api", exact: true });
  await expect(longRow).toBeVisible();

  // The per-topic index of 120 messages makes the badge read 99+, its widest form.
  const badge = longRow.locator(".count[data-count]");
  await expect(badge).toHaveAttribute("data-count", "99+");

  const name = longRow.locator(".topic-name");
  const middle = (box: { y: number; height: number }) => box.y + box.height / 2;
  const [longBox, shortBox, nameBox, badgeBox] = await Promise.all([
    longRow.boundingBox(),
    shortRow.boundingBox(),
    name.boundingBox(),
    badge.boundingBox(),
  ]);
  if (longBox === null || shortBox === null || nameBox === null || badgeBox === null)
    throw new Error("a row box is missing");
  // The row is one line, and the wide badge shares the name's vertical center.
  expect(Math.abs(longBox.height - shortBox.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(middle(badgeBox) - middle(nameBox))).toBeLessThanOrEqual(1);
  // The name still clips with an ellipsis beside the wide badge.
  expect(
    await name.evaluate((node) => ({
      clipped: node.scrollWidth > node.clientWidth,
      oneLine: getComputedStyle(node).whiteSpace === "nowrap",
    })),
  ).toEqual({ clipped: true, oneLine: true });

  if (screenshots !== "") {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: join(screenshots, "topic-row-99-plus-1280.png") });
  }
});
