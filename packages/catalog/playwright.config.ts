// The admin console's page (index.html) in a browser, opened from file:// as an administrator would open it from a
// file share: e2e/setup.ts makes a repository and runs devbi-catalog on it (after `pnpm build`).
import { defineConfig, devices } from "@playwright/test";

const executablePath = process.env.E2E_BROWSER_EXECUTABLE;

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/setup.ts",
  timeout: 30_000,
  reporter: process.env.CI ? "github" : "list",
  use: {
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1400, height: 1000 } } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
    // The narrowest phones in use (360px): long paths and names must wrap, not push the page sideways.
    { name: "narrow", use: { ...devices["Pixel 7"], viewport: { width: 360, height: 780 } } },
  ],
});
