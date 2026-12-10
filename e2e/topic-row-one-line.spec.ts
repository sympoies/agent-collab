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
 * What the stubbed repository serves: three open topics, the long one holding two messages. The
 * topics have no generated index.md, so a topic's digest knows only its newest message and its
 * unread badge is the dot.
 */
async function serveRepository(page: Page) {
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
      await json(route, { truncated: false, tree: [entry("inbox", "inbox:long", "tree")] });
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
    } else if (path === "/git/blobs/index") {
      await route.fulfill({
        status: 200,
        body: [
          "| topic | title | status |",
          "|---|---|---|",
          "| api | | open |",
          "| general | | open |",
          `| ${LONG_TOPIC} | | open |`,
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
