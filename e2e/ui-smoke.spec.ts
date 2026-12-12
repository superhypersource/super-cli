import { expect, test } from "@playwright/test";

test.describe("super-cli Mission Control UI smoke journeys", () => {
  test("renders Mission Control dashboard and switches CLI command tabs", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("main")).toBeVisible();
    await expect(page.getByRole("button", { name: /Run All Checks/i })).toBeVisible();

    const doctorTab = page.getByRole("tab", { name: "doctor" });
    await expect(doctorTab).toBeVisible();
    await doctorTab.click();
    await expect(doctorTab).toHaveAttribute("aria-selected", "true");
  });
});
