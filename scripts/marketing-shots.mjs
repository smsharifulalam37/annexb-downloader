// Screenshots for the website and store listings: the real interface with its sample data.
// Needs the UI dev server (npm --prefix app run dev).  node scripts/marketing-shots.mjs
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(join(root, "app", "package.json"))("@playwright/test");
const out = join(root, "website", "assets");
mkdirSync(out, { recursive: true });
copyFileSync(join(root, "extension", "icons", "32.png"), join(out, "icon-32.png"));

const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
await page.goto("http://localhost:1420/");
await page.getByRole("row", { name: /ubuntu/ }).click();
// the "browser preview" badge isn't part of the product
await page.getByText("Browser preview: simulated downloads").evaluate((el) => el.remove());
await page.getByRole("button", { name: /^Resume/ }).click();
await page.getByText(/MB\/s/).first().waitFor();
await page.waitForTimeout(1200);
await page.screenshot({ path: join(out, "main.png") });
await browser.close();
console.log("wrote website/assets/main.png");
