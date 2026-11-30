import { expect, test } from "@playwright/test";

const adminEmail = process.env.SEED_ADMIN_EMAIL || "admin@campuskart.local";
const adminPassword = process.env.SEED_ADMIN_PASSWORD || "ChangeMe-CampusKart-2026";

test("home page renders the campus marketplace hero and navigation", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Everything You Need, On Campus/i })).toBeVisible();
  await expect(page.locator("#header").getByRole("link", { name: /CampusKart home/i })).toBeVisible();
  await expect(page.getByRole("link", { name: "Start Browsing" })).toBeVisible();
  await expect(page.locator("#header").getByRole("link", { name: /Sign Up/i })).toBeVisible();
});

test("registration collects the ID card photo", async ({ page }) => {
  await page.goto("/#/register");
  await expect(page.getByRole("heading", { name: /Register with your ID card/i })).toBeVisible();
  await expect(page.locator('input[type="file"][name="id_card"]')).toBeAttached();
  await expect(page.getByLabel(/Full name, exactly as on your ID card/i)).toBeVisible();
});

test("wrong credentials show an error instead of logging in", async ({ page }) => {
  await page.goto("/#/login");
  await page.locator("#le").fill("nobody@example.edu.in");
  await page.locator("#lp").fill("WrongPassword123");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.locator("#toast")).toContainText(/Wrong email or password/i);
  await expect(page).toHaveURL(/#\/login$/);
});

test("admin logs in and can open the college directory", async ({ page }) => {
  await page.goto("/#/login");
  await page.locator("#le").fill(adminEmail);
  await page.locator("#lp").fill(adminPassword);
  await page.getByRole("button", { name: "Log in" }).click();

  await expect(page).toHaveURL(/#\/admin$/);
  await expect(page.getByRole("heading", { name: "Admin panel" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  await page.getByRole("link", { name: "Colleges" }).click();
  await expect(page.getByRole("heading", { name: "Colleges" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Add a college" })).toBeVisible();
  await expect(page.getByText(/Adding a domain lets students/i)).toBeVisible();
});

test("rental browse tab lists the rental catalogue shell", async ({ page }) => {
  await page.goto("/#/browse?tab=rent");
  await expect(page.getByRole("heading", { name: /Rent for a few days/i })).toBeVisible();
  const tabs = page.locator("#app");
  await expect(tabs.getByRole("link", { name: "Items" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Rent" })).toBeVisible();
});
