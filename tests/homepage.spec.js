import { test, expect } from "@playwright/test";

test("homepage communicates COVERT PULSE's contractor growth proposition", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/COVERT PULSE/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Make every enquiry easier to move forward");
  await expect(page.locator(".hero-actions").getByRole("link", { name: /Explore the six-stage journey/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /More leads won't fix/i })).toBeVisible();
});


test("homepage explains three practical operating improvements without making performance claims", async ({ page }) => {
  await page.goto("/");
  const section = page.locator("#operating-difference");
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading", { name: /Make the next step visible to everyone/i })).toBeVisible();
  await expect(section.getByText("A visible next action")).toBeVisible();
  await expect(section.getByText("A managed decision")).toBeVisible();
  await expect(section.getByText("A clearer operating picture")).toBeVisible();
});

test("opportunity map progress indicator follows the selected stage", async ({ page }) => {
  await page.goto("/");
  const map = page.locator(".map-interface");
  await expect(map).toHaveCSS("--journey-progress", "16.7%");
  await page.getByRole("button", { name: /Outcome/ }).click();
  await expect(map).toHaveCSS("--journey-progress", "100%");
});

test("the brand has its own visual language and remains focused on cleaning contractors", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Independent UK cleaning contractors", { exact: true })).toBeVisible();
  await expect(page.locator(".hero-art")).toBeVisible();
  const accent = await page.locator(".header .brand-symbol").evaluate(el => getComputedStyle(el).backgroundColor);
  expect(accent).toBe("rgb(240, 90, 59)");
});

test("opportunity map updates each stage accessibly", async ({ page }) => {
  await page.goto("/");
  const quote = page.getByRole("button", { name: /Quotation/ });
  await quote.click();
  await expect(quote).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#stage-title")).toContainText("quote should never disappear");
  await expect(page.locator("#stage-risk")).toContainText("follow-up date");
  const outcome = page.getByRole("button", { name: /Outcome/ });
  await outcome.click();
  await expect(outcome).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#stage-move")).toContainText("Close the loop");
});

test("revenue scenario calculator validates and calculates only visitor-supplied assumptions", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Calculate my scenario/ }).click();
  await expect(page.locator("#calc-result")).toBeVisible();
  await expect(page.locator("#exposure-value")).toHaveText("£3,400");
  await expect(page.locator("#potential-value")).toHaveText("£680");
  await expect(page.locator("#calc-explanation")).toContainText("your own 20% scenario assumption");
  await page.getByLabel(/Quotes sent in a typical month/).fill("3");
  await page.getByLabel(/Quotes without a planned follow-up/).fill("4");
  await page.getByRole("button", { name: /Calculate my scenario/ }).click();
  await expect(page.locator("#calc-result")).toBeHidden();
});

test("calculator module does not transmit or persist visitor inputs", async ({ page }) => {
  await page.goto("/");
  const requests=[];
  page.on("request",request=>{if(!request.url().includes("fonts.googleapis.com")&&!request.url().includes("fonts.gstatic.com"))requests.push(request.url());});
  await page.locator("#quotes").fill("20");
  await page.locator("#leak-form button[type=submit]").click();
  expect(requests).toEqual([]);
});

test("diagnostic and contact boundaries are transparent", async ({ page }) => {
  await page.goto("/");
  const diagnosticFaq = page.locator(".faq-item").filter({ hasText: "What does the diagnostic include?" });
  await diagnosticFaq.locator("summary").click();
  await expect(diagnosticFaq.locator("p")).toContainText(/Final scope, timing and price will be confirmed/i);
  await expect(page.getByText(/Direct enquiry channel is being configured/i)).toBeVisible();
  await expect(page.getByText(/does not currently collect personal information/i)).toBeVisible();
});

test("FAQ disclosures remain keyboard accessible", async ({ page }) => {
  await page.goto("/");
  const item=page.locator(".faq-item").nth(1);
  await item.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(item).toHaveAttribute("open","");
});

test("mobile navigation opens and closes after a selection", async ({ page, isMobile }) => {
  test.skip(!isMobile,"Mobile navigation check");
  await page.goto("/");
  const toggle=page.locator(".menu-toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded","true");
  await page.getByRole("navigation").getByRole("link",{name:"The system"}).click();
  await expect(toggle).toHaveAttribute("aria-expanded","false");
});

test("no horizontal overflow at common mobile viewport", async ({ page, isMobile }) => {
  test.skip(!isMobile,"Mobile viewport check");
  await page.goto("/");
  const dimensions=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,content:document.documentElement.scrollWidth}));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
});


test("small text and primary controls maintain strong contrast", async ({ page }) => {
  await page.goto("/");
  const ratios = await page.evaluate(() => {
    const luminance = (rgb) => {
      const values = rgb.match(/[\d.]+/g).slice(0,3).map(Number).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
    };
    const ratio = (foreground, background) => {
      const [high, low] = [luminance(foreground), luminance(background)].sort((a,b) => b-a);
      return (high + 0.05) / (low + 0.05);
    };
    const pairs = [
      [".hero .eyebrow", "html"],
      [".hero h1 em", "html"],
      [".hero .button-primary", ".hero .button-primary"],
      [".detail-toggle", ".gaps-section"],
      [".stage-detail-top", ".map-interface"],
      [".calculator-foot", ".calculator"],
      [".faq-item>p", ".faq-section"]
    ];
    return pairs.map(([foreground, background]) => {
      const fg = document.querySelector(foreground);
      const bg = document.querySelector(background);
      return { selector: foreground, value: ratio(getComputedStyle(fg).color, getComputedStyle(bg).backgroundColor) };
    });
  });
  for (const item of ratios) expect(item.value, item.selector).toBeGreaterThanOrEqual(4.5);
});


test("homepage metadata and primary navigation describe the focused contractor proposition", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /independent UK cleaning contractors/i);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /Opportunity Control/i);
  await expect(page.locator(".menu-toggle")).toHaveAttribute("aria-controls", "primary-navigation");
  await expect(page.locator("#primary-navigation")).toHaveCount(1);
  await expect(page.getByRole("img", { name: /Illustrative process diagram/i })).toBeVisible();
});


test("homepage speaks directly to owner-led cleaning contractors without inventing proof", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(/owner-led teams of around 5–30 people/i)).toBeVisible();
  await expect(page.getByText(/site surveys, recurring work, mobilisation/i)).toBeVisible();
  await expect(page.getByText(/not a forecast, benchmark or promise/i)).toBeVisible();
  await expect(page.getByText(/Direct enquiry channel is being configured/i)).toBeVisible();
});

test("diagnostic journey explains intended outputs and requires agreed scope before paid work", async ({ page }) => {
  await page.goto("/");
  const outputs = page.locator(".diagnostic-outputs");
  await expect(outputs).toContainText("Your opportunity journey");
  await expect(outputs).toContainText("The friction points");
  await expect(outputs).toContainText("A practical action sequence");
  await expect(outputs).toContainText("A measurement plan");
  await expect(outputs).toContainText("scope, deliverables, timing, price and terms must be confirmed");
  await expect(outputs).toContainText("Implementation support is separate and optional");
  await outputs.getByRole("link", { name: /Read the diagnostic answers/ }).click();
  await expect(page).toHaveURL(/#faq$/);
});
