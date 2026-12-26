import { test, expect } from "@playwright/test";

test("homepage communicates COVERT PULSE's contractor growth proposition", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/COVERT PULSE/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Stop losing good work");
  await expect(page.getByRole("link", { name: /Explore the opportunity map/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /More leads won't fix/i })).toBeVisible();
});

test("the brand has its own visual language and remains focused on cleaning contractors", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(/Independent UK cleaning contractors/i)).toBeVisible();
  await expect(page.locator(".hero-art")).toBeVisible();
  const accent = await page.locator(".brand-symbol").evaluate(el => getComputedStyle(el).backgroundColor);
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
  await expect(page.getByText(/Final scope, timing and price will be confirmed/i)).toBeVisible();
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
