import { test, expect } from "@playwright/test";

test("community section presents an honest contractor network pilot", async ({ page }) => {
  await page.goto("/");
  const section = page.locator("#community");
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading", { name: /You don't have to work it all out alone/i })).toBeVisible();
  await expect(section).toContainText("PILOT IN DEVELOPMENT");
  await expect(section).toContainText("No public membership is open yet");
  await expect(section).toContainText("Real contractor conversations");
  await expect(section).toContainText("Practical resources");
  await expect(section).toContainText("Structured learning");
});

test("community navigation and primary action resolve to existing website sections", async ({ page }) => {
  await page.goto("/");
  const menuToggle = page.locator(".menu-toggle");
  if (await menuToggle.isVisible()) await menuToggle.click();
  await page.getByRole("navigation").getByRole("link", { name: "Community" }).click();
  await expect(page).toHaveURL(/#community$/);
  await page.locator("#community").getByRole("link", { name: /Explore your growth opportunities/ }).click();
  await expect(page).toHaveURL(/#diagnostic$/);
});

test("community pilot does not imply a live Skool group or collect visitor data", async ({ page }) => {
  await page.goto("/");
  const section = page.locator("#community");
  await expect(section.locator("a[href*='skool.com']")).toHaveCount(0);
  await expect(section.locator("form, input, textarea")).toHaveCount(0);
  await expect(section).toContainText("format and launch will follow real demand");
});

test("community section fits a narrow mobile viewport", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile viewport check");
  await page.goto("/");
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
});
