import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

const codeFor = (phone: string): string | undefined => JSON.parse(readFileSync(process.env.E2E_CODES ?? "", "utf8"))[phone];

// Where the wizard is, and that it is still there after a reload
async function at(page: Page, title: string) {
    const heading = page.getByRole("heading", { level: 1, name: title });
    await expect(heading).toBeVisible();
    await page.reload();
    await expect(heading).toBeVisible();
}

test("onboarding: from sign-up to a store that can sell, with a reload after every step", async ({ page, browser }) => {
    const phone = `+1888${randomInt(10_000_000, 99_999_999)}`;
    const email = `e2e-${phone.slice(1)}@admin.test`;
    const password = `Brew-${phone}`;

    await page.goto("/signup");
    await page.getByLabel("Phone number").fill(phone);
    await page.getByRole("button", { name: "Send code" }).click();
    await expect.poll(() => codeFor(phone)).toMatch(/^\d{6}$/);
    await page.getByLabel("Code", { exact: true }).fill(codeFor(phone) ?? "");
    await page.getByLabel("First name").fill("Ann");
    await page.getByLabel("Last name").fill("Owner");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Create account" }).click();

    await at(page, "Tell us about your business");
    await page.getByLabel("Business name").fill("E2E Beans");
    await page.getByRole("button", { name: "Continue" }).dblclick();

    await at(page, "Choose a plan");
    await expect(page.getByText("You won't pay anything now.")).toBeVisible();
    await expect(page.getByText("$9.00 a month")).toBeVisible();
    await page.getByRole("button", { name: "Choose E2E Starter" }).dblclick();

    await at(page, "Add your store");
    await expect(page.getByLabel("Store name")).toHaveValue("E2E Beans");
    await page.getByLabel("City").fill("Mogadishu");
    await page.getByLabel("Time zone").fill("Africa/Mogadishu");
    await page.getByRole("button", { name: "Create store" }).dblclick();

    await at(page, "When are you open?");
    await page.getByLabel("Monday closes").fill("01:00");
    await page.getByRole("button", { name: "Save hours" }).click();
    await expect(page.getByText(/For midnight, enter 23:59/)).toBeVisible();
    await page.getByLabel("Monday 24 hours").check();
    await page.getByRole("button", { name: "Copy Monday to all days" }).click();
    await page.getByRole("button", { name: "Save hours" }).click();

    await at(page, "Tax and service charge");
    await page.getByLabel("I don't charge tax").check();
    await page.getByRole("button", { name: "Save" }).click();

    // Half the sample, a lost connection, a reload; then on another device
    await at(page, "Add your first items");
    let products = 0;
    await page.route("**/api/admin/menu/products", (route) => (++products > 3 ? route.abort() : route.continue()));
    await page.getByRole("button", { name: "Add the sample menu" }).click();
    await expect(page.getByText("3 of 8 added")).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("Can't reach the server");
    await at(page, "Add your first items");

    const context = await browser.newContext();
    const other = await context.newPage();
    await other.goto("/login");
    await other.getByLabel(/email or phone/i).fill(email);
    await other.getByLabel("Password").fill(password);
    await other.getByRole("button", { name: "Sign in" }).click();
    // It sells something, so home is where they start; the rest is offered in the wizard
    await expect(other.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await other.goto("/onboarding");
    const menuUrl = other.waitForRequest(/\/api\/admin\/menu\/categories\//);
    await at(other, "Add your first items");
    const storeUuid = new URL((await menuUrl).url()).pathname.split("/").at(-1);
    const tenantUuid = (await menuUrl).headers()["x-tenant-uuid"] ?? "";
    await other.getByRole("button", { name: "Add the rest" }).click();

    await at(other, "Your store is set up");
    await other.getByRole("link", { name: "Go to your home page" }).click();
    await expect(other.getByRole("region", { name: "Finish setting up" })).toBeVisible();

    // What a customer gets
    const response = await other.request.get(`/api/menu/stores/${storeUuid}/menu`, { headers: { "x-tenant-uuid": tenantUuid } });
    const { data } = await response.json() as { data: { categories: Array<{ name: string; products: Array<{ name: string; optionGroups: unknown[] }> }> } };
    expect(data.categories.map(({ name, products }) => [name, products.length])).toEqual([["Coffee", 4], ["Tea", 2], ["Food", 2]]);
    expect(data.categories.flatMap(({ products }) => products).filter(({ optionGroups }) => optionGroups.length === 1)).toHaveLength(3);

    // The double clicks made one of each
    const [me] = await Promise.all([other.waitForResponse(/\/api\/auth\/me$/), other.reload()]);
    const { data: account } = await me.json() as { data: { tenantUsers: Array<{ stores: unknown[] }> } };
    expect(account.tenantUsers.map(({ stores }) => stores.length)).toEqual([1]);
    console.log(`TENANT=${tenantUuid} STORE=${storeUuid}`);
    await context.close();
});
