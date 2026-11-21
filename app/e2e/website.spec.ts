// The landing page in website/: accessibility, phone width, and honest content.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const url = new URL("../../website/index.html", import.meta.url).href;

for (const colorScheme of ["light", "dark"] as const) {
  for (const [label, width, height] of [["desktop", 1280, 800], ["phone", 375, 812]] as const) {
    test(`website ${label} ${colorScheme}: axe clean, no sideways scroll, no outside requests`, async ({ page }) => {
      const problems: string[] = [];
      page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
      page.on("requestfailed", (r) => problems.push(`failed: ${r.url()}`));
      page.on("request", (r) => { if (!r.url().startsWith("file:")) problems.push(`outside request: ${r.url()}`); });
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height });
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      // checked before axe, whose own stylesheet fetch is refused on file:// pages
      expect(problems).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(a11y.violations.map((v) => `${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
    });
  }
}

for (const doc of ["privacy", "terms", "support"]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`website ${doc} ${colorScheme}: axe clean at phone width, marked as a draft`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(new URL(`../../website/${doc}.html`, import.meta.url).href);
      await expect(page.locator(".draft")).toBeVisible(); // remove with the placeholders at release
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(a11y.violations.map((v) => `${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
    });
  }
}

test("website: says it isn't released, no fake proof, no competitor named", async ({ page }) => {
  await page.goto(url);
  await page.getByRole("link", { name: "Get Annexb Downloader" }).click();
  await expect(page.getByRole("heading", { name: "Not released yet" })).toBeInViewport();
  await expect(page.locator("#waitlist")).toBeHidden(); // no dead sign-up button
  const html = await page.content();
  expect(html).not.toMatch(/testimonial|trusted by|\d+\+? users|★/i);
  const { avoid } = JSON.parse(readFileSync(new URL("../../replica/brand.json", import.meta.url), "utf8")) as { avoid: string[] };
  for (const name of avoid) expect(html.toLowerCase()).not.toMatch(new RegExp(`\\b${name.toLowerCase()}\\b`));
});
