// UI cases from replica/test-plan.md (IDs in the test names). Selectors are roles and
// labels, so they survive restyling and the rebrand.

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("response", (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
});

// X-A3: no console errors in any test
test.afterEach(async () => {
  expect(errors, "console errors").toEqual([]);
});

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const found = r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length}x ${v.nodes[0]?.target.join(" ")}`);
  expect(found, `axe on ${what}`).toEqual([]);
}

async function open(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("grid", { name: "Downloads" })).toBeVisible();
  await expect(rows(page).nth(1)).toBeVisible(); // the list has loaded, not just its header
}

const rows = (page: Page) => page.getByRole("grid", { name: "Downloads" }).getByRole("row");

test("X-A1 main window passes axe", async ({ page }) => {
  await open(page);
  await axe(page, "main window");
});

test("F02-H1 add a link and start it", async ({ page }) => {
  await open(page);
  const before = await rows(page).count();
  await page.getByRole("button", { name: /^Add URL/ }).click();
  const dialog = page.getByRole("dialog", { name: "Add a download" });
  await dialog.getByLabel("Link").fill("https://example.com/files/lecture-07.mp4");
  await expect(dialog.getByLabel("Save as")).toHaveValue("lecture-07.mp4");
  await expect(dialog.getByLabel("Category")).toHaveValue("5"); // Video, from .mp4
  await axe(page, "Add URL dialog");
  await dialog.getByRole("button", { name: "Download now" }).click();
  await expect(dialog).toBeHidden();
  await expect(rows(page)).toHaveCount(before + 1);
  await expect(page.getByRole("row", { name: /lecture-07\.mp4/ })).toBeVisible();
});

test("F02-E1 empty or not a link: can't start", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+n");
  const dialog = page.getByRole("dialog", { name: "Add a download" });
  const start = dialog.getByRole("button", { name: "Download now" });
  await expect(start).toBeDisabled();
  await dialog.getByLabel("Link").fill("hello");
  await page.waitForTimeout(700);
  await expect(start).toBeDisabled();
  await expect(dialog.getByLabel("Save as")).toHaveCount(0); // nothing probed
});

test("F02-E2 very long link and name keep the dialog usable", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+n");
  const dialog = page.getByRole("dialog", { name: "Add a download" });
  const long = `https://example.com/${"d".repeat(1900)}/${"n".repeat(250)}.zip`;
  await dialog.getByLabel("Link").fill(long);
  await expect(dialog.getByLabel("Save as")).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expect(dialog.getByRole("button", { name: "Download now" })).toBeInViewport();
});

test("F02-E5 double click on Start adds one download", async ({ page }) => {
  await open(page);
  const before = await rows(page).count();
  await page.keyboard.press("Control+n");
  const dialog = page.getByRole("dialog", { name: "Add a download" });
  await dialog.getByLabel("Link").fill("https://example.com/files/twice.zip");
  const start = dialog.getByRole("button", { name: "Download now" });
  await expect(start).toBeEnabled();
  await start.dblclick();
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(800);
  await expect(page.getByRole("row", { name: /twice\.zip/ })).toHaveCount(1);
  await expect(rows(page)).toHaveCount(before + 1);
});

test("F02-E6 keyboard only: add, then Esc", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+n");
  const dialog = page.getByRole("dialog", { name: "Add a download" });
  await expect(dialog.getByLabel("Link")).toBeFocused();
  await page.keyboard.type("https://example.com/files/keys.iso");
  await expect(dialog.getByLabel("Save as")).toHaveValue("keys.iso");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row", { name: /keys\.iso/ })).toBeVisible();
  // the list works from the keyboard too
  await page.getByRole("grid", { name: "Downloads" }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Delete");
  await expect(page.getByRole("dialog", { name: /^Delete/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused(); // never Delete by accident
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("F03-E4 Properties: refresh link, per-file speed limit kept", async ({ page }) => {
  await open(page);
  await page.getByRole("row", { name: /ubuntu/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /Properties/ }).click();
  const dialog = page.getByRole("dialog", { name: "Properties" });
  await axe(page, "Properties");
  await dialog.getByLabel("Link").fill("not a link");
  await dialog.getByRole("button", { name: "Refresh link" }).click();
  await expect(dialog.getByText("not a valid link")).toBeVisible();
  await dialog.getByLabel("Link").fill("https://mirror.example.com/ubuntu.iso");
  await dialog.getByRole("button", { name: "Refresh link" }).click();
  await expect(dialog.getByRole("status")).toContainText("Progress kept");
  await dialog.getByRole("switch", { name: /Limit this download/ }).check();
  await dialog.getByLabel("Speed limit for this download").fill("300");
  await dialog.getByRole("button", { name: "OK" }).click();
  await page.getByRole("row", { name: /ubuntu/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /Properties/ }).click();
  await expect(dialog.getByRole("switch", { name: /Limit this download/ })).toBeChecked();
  await expect(dialog.getByLabel("Speed limit for this download")).toHaveValue("300");
});

test("F05-N1 + F05-H1 queues: create, schedule, refuse a duplicate", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Scheduler" }).click();
  const dialog = page.getByRole("dialog", { name: "Queues and scheduler" });
  await axe(page, "Queues and scheduler");
  await dialog.getByLabel("New queue name").fill("Night");
  await dialog.getByRole("button", { name: "Create queue" }).click();
  await expect(dialog.getByRole("option", { name: /Night/ })).toBeVisible();
  await dialog.getByLabel("New queue name").fill("Night");
  await dialog.getByRole("button", { name: "Create queue" }).click();
  await expect(dialog.getByRole("alert")).toContainText("already a queue");
  await dialog.getByRole("switch", { name: "Run this queue on a schedule" }).check();
  await dialog.getByRole("button", { name: "Sat" }).click();
  await dialog.getByRole("button", { name: "Sun" }).click();
  await dialog.getByLabel("When it's done").selectOption("shutdown");
  await dialog.getByRole("button", { name: "Save schedule" }).click();
  await expect(dialog.getByText("Sat, Sun from 02:00 to 07:00, then shut down the PC")).toBeVisible();
  await dialog.getByRole("tab", { name: /Files/ }).click();
  await axe(page, "Queues: files tab");
});

test("F05-E7 when done: countdown, Cancel focused, Cancel stops it", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as unknown as { __dmFakeWhenDone: (r: unknown) => void }).__dmFakeWhenDone({ queue: "Night", action: "shutdown", program: null }));
  const dialog = page.getByRole("dialog", { name: /"Night" is done/ });
  await expect(dialog.getByRole("timer")).toContainText("shut down in 60 seconds");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await axe(page, "when-done countdown");
  await page.waitForTimeout(1200);
  await expect(dialog.getByRole("timer")).toContainText(/5\d seconds/);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("F08-H1 + F08-E1 options: every tab passes axe; bad proxy refused; theme applies", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog", { name: "Options" });
  for (const t of ["General", "Connection", "Save to", "File types", "Proxy", "Site logins"]) {
    await dialog.getByRole("tab", { name: t }).click();
    await axe(page, `Options > ${t}`);
  }
  await dialog.getByRole("tab", { name: "Proxy" }).click();
  await dialog.getByRole("radio", { name: "Use this proxy" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("proxy address");
  await dialog.getByRole("radio", { name: "Use the Windows proxy settings" }).check();
  await dialog.getByRole("tab", { name: "General" }).click();
  await dialog.getByRole("radio", { name: "Dark" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await axe(page, "main window, dark theme");
});

test("X-A1 pop-ups pass axe: catch window and download complete", async ({ page }) => {
  await page.goto("/?window=catch-1&source=clipboard");
  await expect(page.getByLabel("Save as")).toHaveValue("tool-setup-x64.exe");
  await expect(page.getByText("You copied this link")).toBeVisible();
  await axe(page, "catch window");
  await page.goto("/?window=done-2");
  await expect(page.getByRole("button", { name: "Open", exact: true })).toBeFocused();
  await axe(page, "download complete");
});

test("S01 10,000 downloads: only the visible rows exist; End, sort and selection work", async ({ page }) => {
  const t0 = Date.now();
  await page.goto("/?many=10000");
  const grid = page.getByRole("grid", { name: "Downloads" });
  await expect(grid.getByRole("row", { name: /ubuntu/ })).toBeVisible();
  expect(Date.now() - t0, "first paint with 10,005 rows").toBeLessThan(4000);
  await expect(grid).toHaveAttribute("aria-rowcount", "10006"); // header + 10,005
  expect(await grid.getByRole("row").count(), "rows in the page").toBeLessThan(80);
  // keyboard to the very end
  await grid.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  const last = grid.getByRole("row", { name: /bulk-file-09999\.zip/ });
  await expect(last).toBeInViewport();
  await expect(last).toHaveAttribute("aria-selected", "true");
  await expect(last).toHaveAttribute("aria-rowindex", "10006");
  // Home goes back; sorting by name re-orders all 10,005
  await page.keyboard.press("Home");
  await expect(grid.getByRole("row", { name: /ubuntu/ })).toBeInViewport();
  await grid.getByRole("button", { name: "Name" }).click();
  await expect(grid.getByRole("row").nth(1)).toContainText("a-very-long");
  await axe(page, "main window with 10,000 rows");
});

test("S01 columns: hide and show from the header; remembered; Name always shown", async ({ page }) => {
  await open(page);
  const grid = page.getByRole("grid", { name: "Downloads" });
  await grid.getByRole("columnheader", { name: "Speed" }).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitemcheckbox", { name: "Name" })).toHaveCount(0);
  await expect(menu.getByRole("menuitemcheckbox", { name: "Speed" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemcheckbox", { name: "Speed" }).click();
  await expect(grid.getByRole("columnheader", { name: "Speed" })).toHaveCount(0);
  await expect(grid.getByRole("row", { name: /ubuntu/ }).getByRole("gridcell")).toHaveCount(6);
  await page.reload();
  await expect(grid.getByRole("columnheader", { name: "Size" })).toBeVisible();
  await expect(grid.getByRole("columnheader", { name: "Speed" })).toHaveCount(0); // remembered
  await grid.getByRole("columnheader", { name: "Size" }).click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: "Speed" }).click();
  await expect(grid.getByRole("columnheader", { name: "Speed" })).toBeVisible();
});

test("S04 progress window: segments, live speed, pause and resume, passes axe", async ({ page }) => {
  await page.goto("/?window=progress-1"); // the paused 5.7 GB Ubuntu download
  await expect(page.getByRole("heading", { name: /ubuntu/ })).toBeVisible();
  await expect(page.getByText("61%")).toBeVisible();
  await expect(page.getByRole("img", { name: /segments/ })).toBeVisible();
  await axe(page, "progress window (paused)");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("Downloading")).toBeVisible();
  await expect(page.getByText(/MB\/s/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(page).toHaveTitle(/^\d+% ubuntu/);
  await axe(page, "progress window (running)");
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Paused")).toBeVisible();
  await page.getByRole("switch", { name: /Limit this download/ }).check();
  await expect(page.getByLabel("Speed limit for this download")).toBeEnabled();
});

test("S04 Show progress in the right-click menu", async ({ page }) => {
  await open(page);
  await page.getByRole("row", { name: /annual-report/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Show progress" })).toBeDisabled(); // already done
  await page.keyboard.press("Escape");
  await page.getByRole("row", { name: /ubuntu/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Show progress" })).toBeEnabled();
});

test("X-A2b default window (1120x680): every list column fits", async ({ page }) => {
  // the real window is 1120 wide including its frame; the page gets a little less
  await page.setViewportSize({ width: 1104, height: 641 });
  await open(page);
  const grid = page.getByRole("grid", { name: "Downloads" });
  const overflow = await grid.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow, "list needs a sideways scroll").toBeLessThanOrEqual(0);
  await expect(grid.getByRole("columnheader", { name: "Added" })).toBeInViewport({ ratio: 1 });
});

test("X-A2 smallest window (720x420) has no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 420 });
  await open(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(page.getByRole("button", { name: /^Options/ })).toBeInViewport();
  await page.keyboard.press("Control+,");
  const box = await page.getByRole("dialog", { name: "Options" }).boundingBox();
  expect(box!.width).toBeLessThanOrEqual(720);
});
