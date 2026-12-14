// The local folder lives in its own document under /local/ with a policy that allows no network
// connection (docs/design/local-source.md, "CSP and egress"). The main page keeps the policy that
// allows the configurable API endpoint. Synthetic data only.

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

const LOCAL_CSP =
  "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
  "img-src 'self' blob:; connect-src 'none'";
const MAIN_CSP =
  "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
  "img-src 'self' blob:; connect-src 'self' https:";

const MARKER = "collab-protocol: 1\nparticipants: alice-agent, bob-agent\n";
const MESSAGE = [
  "---",
  "id: 2026-10-08T0900-alice-agent-api-01",
  "from: alice-agent",
  "to: all",
  "topic: api",
  "type: info",
  "reply_to:",
  "refs:",
  "needs: none",
  "due:",
  "---",
  "The first message from the local clone.",
].join("\n");

async function metaCsp(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content") ?? null,
  );
}

/** Starts a fetch and reports what happened: the error name, and each CSP violation it caused. */
async function fetchFromPage(page: Page, url: string) {
  return page.evaluate(async (target) => {
    const violations: string[] = [];
    const onViolation = (event: SecurityPolicyViolationEvent) => {
      violations.push(event.violatedDirective);
    };
    document.addEventListener("securitypolicyviolation", onViolation);
    let outcome = "resolved";
    try {
      await fetch(target);
    } catch (error) {
      outcome = error instanceof TypeError ? "TypeError" : "other";
    }
    // Violation reports are queued as tasks; let them be dispatched before reading the list.
    await new Promise((resolve) => setTimeout(resolve, 50));
    document.removeEventListener("securitypolicyviolation", onViolation);
    return { outcome, violations };
  }, url);
}

test("the local document is served with a policy that allows no connections @csp", async ({
  page,
}) => {
  await page.goto("/local/");
  expect(await metaCsp(page)).toBe(LOCAL_CSP);
});

test("a fetch from the local document is blocked by its policy @csp", async ({ page }) => {
  let reached = 0;
  await page.route("https://example.test/**", (route) => {
    reached += 1;
    return route.fulfill({ body: "not sent" });
  });
  await page.goto("/local/");
  const result = await fetchFromPage(page, "https://example.test/folder-contents");
  expect(result.outcome).toBe("TypeError");
  expect(result.violations).toContain("connect-src");
  expect(reached).toBe(0);
});

test("the local folder page offers a folder and a way back to the sources", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/local/");
  await expect(page.getByRole("heading", { name: "Local folder" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Other sources" })).toHaveAttribute("href", "/");
  await page.screenshot({
    path: join(
      process.env.PLAYWRIGHT_SCREENSHOT_DIR ?? ".",
      "issue-90-local-folder-page-phone.png",
    ),
    fullPage: true,
  });
  const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(width).toBeLessThanOrEqual(0);
});

test("the main page keeps its policy and still reaches an https origin @csp", async ({ page }) => {
  let reached = 0;
  await page.route("https://example.test/**", (route) => {
    reached += 1;
    return route.fulfill({ body: "ok" });
  });
  await page.goto("/");
  expect(await metaCsp(page)).toBe(MAIN_CSP);
  const result = await fetchFromPage(page, "https://example.test/status");
  expect(result).toEqual({ outcome: "resolved", violations: [] });
  expect(reached).toBe(1);
});

test.describe("a local folder across the two documents", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "needs the File System Access API");

  async function installPicker(page: Page) {
    await page.addInitScript(
      ({ marker, message }) => {
        Object.assign(window, {
          showDirectoryPicker: async () => {
            const root = await navigator.storage.getDirectory();
            const clone = await root.getDirectoryHandle("demo-clone", { create: true });
            const write = async (
              directory: FileSystemDirectoryHandle,
              name: string,
              text: string,
            ) => {
              const file = await directory.getFileHandle(name, { create: true });
              const stream = await file.createWritable();
              await stream.write(text);
              await stream.close();
            };
            await write(clone, ".agent-collab", marker);
            const inbox = await clone.getDirectoryHandle("inbox", { create: true });
            const month = await inbox.getDirectoryHandle("2026-10", { create: true });
            await write(month, "2026-10-08T0900-alice-agent-api-01.md", message);
            return clone;
          },
        });
      },
      { marker: MARKER, message: MESSAGE },
    );
  }

  test("picking on the main page moves the reader to the local document", async ({ page }) => {
    await installPicker(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Open local folder" }).click();
    await page.waitForURL(/\/local\/$/);
    await expect(page.getByRole("heading", { name: "Local folder: demo-clone" })).toBeVisible();
    await expect(page.getByText("The first message from the local clone.")).toBeVisible();
    expect(await metaCsp(page)).toBe(LOCAL_CSP);
  });

  test("the local document reopens its folder after a reload and links back to the sources", async ({
    page,
  }) => {
    await installPicker(page);
    await page.goto("/local/");
    await page.getByRole("button", { name: "Open local folder" }).click();
    await expect(page.getByText("The first message from the local clone.")).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Local folder: demo-clone" })).toBeVisible();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.waitForURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Connect a repository" })).toBeVisible();
  });
});
