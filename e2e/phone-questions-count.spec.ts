// The Questions entry of the topic list shows the same open-question count on a phone as on a
// desktop, once the open topics are read. Before that, the phone list reads no topic, so it shows
// no count rather than "0 open". Synthetic data only.

import { expect, test, type Page } from "@playwright/test";

import { messageText } from "../tests/support";

const MARKER = "collab-protocol: 1\ninbox-layout: topic\nparticipants: alice-agent, bob-agent\n";
const GENERAL_ID = "2026-11-04T0900-alice-agent-general-01";
const OPS_ID = "2026-11-04T0910-bob-agent-ops-01";
const snapshot = JSON.stringify({
  schemaVersion: 1,
  generatedAt: "2026-11-04T09:59:00.000Z",
  revision: "r1",
  files: [
    { path: ".agent-collab", text: MARKER },
    {
      path: `topics/general/inbox/2026-11/${GENERAL_ID}.md`,
      text: messageText(
        GENERAL_ID,
        "alice-agent",
        "general",
        {
          type: "question",
          to: "bob-agent",
        },
        "Is the schema final?",
      ),
    },
    {
      path: `topics/ops/inbox/2026-11/${OPS_ID}.md`,
      text: messageText(
        OPS_ID,
        "bob-agent",
        "ops",
        { type: "question", to: "alice-agent" },
        "Which region first?",
      ),
    },
  ],
});

async function openViewer(page: Page, width: number): Promise<void> {
  await page.route("**/hosted-snapshot.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: snapshot }),
  );
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/");
}

test.describe("the Questions count in the topic list", () => {
  test("is the same open count on desktop and on a phone, and never 0 before it is read", async ({
    page,
  }) => {
    await openViewer(page, 1280);
    const desktopEntry = page.getByRole("button", { name: /^Questions/ });
    await expect(desktopEntry).toContainText("2 open");
    const desktopCount = await desktopEntry.textContent();

    await openViewer(page, 390);
    const phoneEntry = page.getByRole("button", { name: /^Questions/ });
    // The phone list reads no topic until one is opened, so it shows no count at all.
    await expect(phoneEntry.locator(".count")).toHaveCount(0);

    // A topic opened and left does not bring back a partial count.
    await page.getByRole("button", { name: "#general", exact: true }).click();
    await page.locator(".topic-bar").getByRole("button", { name: "Back to conversations" }).click();
    await expect(phoneEntry.locator(".count")).toHaveCount(0);

    // Opening Questions reads the open topics; the list then shows the same count as desktop.
    await phoneEntry.click();
    await expect(page.locator("#conversation-heading")).toHaveText("Questions");
    await page.locator(".topic-bar").getByRole("button", { name: "Back to conversations" }).click();
    await expect(phoneEntry).toContainText("2 open");
    await expect(phoneEntry).toHaveText(desktopCount ?? "");
  });
});
