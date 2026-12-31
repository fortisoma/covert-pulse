import { expect, test } from "@playwright/test";

const route = "/landing-pages/revenue-leak-diagnostic/";

test.describe("Revenue Leak Diagnostic landing page", () => {
  test("serves an independent, discoverable campaign page", async ({ page }) => {
    await page.goto(route);

    await expect(page).toHaveTitle("Revenue Leak Diagnostic — COVERT PULSE");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Good work can be lost between the steps.");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /revenue leak diagnostic for UK commercial cleaning contractors/
    );
    await expect(page.getByText("THE REVENUE LEAK DIAGNOSTIC", { exact: true })).toBeVisible();
  });

  test("keeps its primary action within the diagnostic narrative", async ({ page }) => {
    await page.goto(route);

    const primaryAction = page.getByRole("link", { name: "Explore the diagnostic" });
    await expect(primaryAction).toHaveAttribute("href", "#what-you-get");
    await primaryAction.click();
    await expect(page).toHaveURL(/#what-you-get$/);
    await expect(page.getByRole("heading", { name: /Find the friction/ })).toBeVisible();
  });

  test("keeps all in-page links connected to real sections", async ({ page }) => {
    await page.goto(route);

    const brokenTargets = await page.locator('a[href^="#"]').evaluateAll((links) =>
      links
        .map((link) => link.getAttribute("href"))
        .filter((href) => href && !document.getElementById(href.slice(1)))
    );

    expect(brokenTargets).toEqual([]);
  });

  test("does not load third-party resources", async ({ page }) => {
    const requestUrls = [];
    page.on("request", (request) => requestUrls.push(request.url()));

    await page.goto(route);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const pageOrigin = new URL(page.url()).origin;
    const thirdPartyRequests = requestUrls.filter((url) => new URL(url).origin !== pageOrigin);
    expect(thirdPartyRequests).toEqual([]);
  });

  test("does not pretend that lead capture or tracking is configured", async ({ page }) => {
    await page.goto(route);

    await expect(page.locator("form")).toHaveCount(0);
    await expect(page.locator('input, textarea, select')).toHaveCount(0);
    await expect(page.locator('script[src*="analytics"], script[src*="gtag"], script[src*="pixel"]')).toHaveCount(0);
    await expect(page.getByText("DIRECT DIAGNOSTIC ENQUIRY CHANNEL NOT YET CONFIGURED")).toBeVisible();
    await expect(page.getByText(/No enquiry form, analytics or tracking is active on this page/)).toBeVisible();
  });

  test("provides a usable keyboard focus path", async ({ page }) => {
    await page.goto(route);
    await page.keyboard.press("Tab");

    const firstFocus = page.locator(":focus");
    await expect(firstFocus).toHaveAttribute("aria-label", "COVERT PULSE main website");
    await expect(firstFocus).toHaveCSS("outline-style", "solid");
    await expect(firstFocus).toHaveCSS("outline-width", "3px");
  });

  test("respects reduced-motion preferences", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(route);

    await expect(page.locator("html")).toHaveCSS("scroll-behavior", "auto");
  });

  test("does not overflow a narrow 320px viewport", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto(route);

    const dimensions = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth
    }));

    expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewportWidth);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Explore the diagnostic" })).toBeVisible();
  });
});
