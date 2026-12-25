import { test, expect } from "@playwright/test";

test("homepage communicates the commercial proposition", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/COVERT PULSE/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Good work shouldn't get lost");
  await expect(page.getByRole("link", { name: /Explore the revenue diagnostic/i }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: /Four places to make/i })).toBeVisible();
});

test("cleaning is the initial focus without limiting the wider brand", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(/initial specialist focus is independent and growing cleaning contractors/i)).toBeVisible();
  await expect(page.getByText(/not our permanent limit/i)).toBeVisible();
});

test("FAQ disclosures work and remain keyboard accessible", async ({ page }) => {
  await page.goto("/");
  const first = page.locator(".faq-item").first();
  await first.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(first).toHaveAttribute("open", "");
  await expect(first.locator("p")).toBeVisible();
});

test("mobile navigation opens and closes after a selection", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile navigation check");
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "Open navigation" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("navigation").getByRole("link", { name: "Our approach" }).click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});

test("the page is honest about the contact channel not being live", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(/direct enquiry channel is being configured/i)).toBeVisible();
  await expect(page.getByText(/not collecting or transmitting personal information/i)).toBeVisible();
});

test("no horizontal overflow at common mobile viewport", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile viewport check");
  await page.goto("/");
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
});