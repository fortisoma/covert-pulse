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

    const primaryAction = page.getByRole("link", { name: "Request your diagnostic conversation" });
    await expect(primaryAction).toHaveAttribute("href", "#enquiry-form");
    await primaryAction.click();
    await expect(page).toHaveURL(/#enquiry-form$/);
    await expect(page.getByRole("form", { name: "Revenue Leak Diagnostic enquiry" })).toBeVisible();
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

  test("shows the enquiry form fields without implying that submission is live", async ({ page }) => {
    await page.goto(route);

    const form = page.getByRole("form", { name: "Revenue Leak Diagnostic enquiry" });
    await expect(form).toBeVisible();
    await expect(page.getByLabel("Full name REQUIRED")).toHaveAttribute("required", "");
    await expect(page.getByLabel("Work email REQUIRED")).toHaveAttribute("type", "email");
    await expect(page.getByLabel("Company name REQUIRED")).toHaveAttribute("required", "");
    await expect(page.getByLabel("Phone OPTIONAL")).toHaveAttribute("type", "tel");
    await expect(page.getByLabel("Team size OPTIONAL")).toBeVisible();
    await expect(page.getByLabel(/occasional COVERT PULSE insights/)).not.toBeChecked();
    await expect(page.getByRole("button", { name: /REQUEST MY REVENUE LEAK DIAGNOSTIC/ })).toBeDisabled();
    await expect(page.getByText(/FORM PREVIEW — ENQUIRY DELIVERY IS NOT CONNECTED YET/)).toBeVisible();
    await expect(page.locator('script[src*="analytics"], script[src*="gtag"], script[src*="pixel"]')).toHaveCount(0);
  });

  test("blocks native form submission even if the disabled button is bypassed", async ({ page }) => {
    await page.goto(route);

    await page.getByLabel("Full name REQUIRED").fill("Test Contact");
    await page.getByLabel("Work email REQUIRED").fill("test@example.invalid");
    await page.getByLabel("Company name REQUIRED").fill("Example Test Ltd");

    await page.locator("#enquiry-form").evaluate((form) => form.requestSubmit());

    await expect(page).toHaveURL(/revenue-leak-diagnostic\/$/);
    await expect(page.getByText(/FORM PREVIEW — ENQUIRY DELIVERY IS NOT CONNECTED YET/)).toBeVisible();
  });

  test("keeps preview form entries local and clears them on reload", async ({ page }) => {
    const submittedRequests = [];
    page.on("request", (request) => {
      if (request.method() !== "GET" && request.method() !== "HEAD") {
        submittedRequests.push({ method: request.method(), url: request.url() });
      }
    });

    await page.goto(route);
    await page.getByLabel("Full name REQUIRED").fill("Preview Only");
    await page.getByLabel("Work email REQUIRED").fill("preview@example.invalid");
    await page.getByLabel("Company name REQUIRED").fill("Preview Company");

    const storage = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length
    }));
    expect(storage).toEqual({ local: 0, session: 0 });
    expect(submittedRequests).toEqual([]);

    await page.reload();
    await expect(page.getByLabel("Full name REQUIRED")).toHaveValue("");
    await expect(page.getByLabel("Work email REQUIRED")).toHaveValue("");
    await expect(page.getByLabel("Company name REQUIRED")).toHaveValue("");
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
    await expect(page.getByRole("link", { name: "Request your diagnostic conversation" })).toBeVisible();
  });
});
