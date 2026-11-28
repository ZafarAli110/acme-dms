import { expect, test } from "@playwright/test";
import { DEMO_PASSWORD, SAM } from "./support/demo-users";

test("an account sign-in link fills its login name but still requires a password", async ({ page }) => {
  await page.goto(`/sign-in?login=${encodeURIComponent(SAM)}`);
  await expect(page.getByTestId("email").locator("input")).toHaveValue(SAM);
  await expect(page.getByTestId("password").locator("input")).toHaveValue("");
  await expect(page.getByText("Use the login name provided with your account.", { exact: false })).toBeVisible();
  await page.getByTestId("password").locator("input").fill(DEMO_PASSWORD);
  await page.getByTestId("sign-in").click();
  await expect(page).toHaveURL(/\/$/);
});

test("a non-email login name reaches credential validation without revealing another company", async ({ page }) => {
  await page.goto("/sign-in?login=e2e-unknown-login");
  await page.getByTestId("password").locator("input").fill("wrong-password");
  const response = page.waitForResponse(
    (reply) => reply.url().endsWith("/api/session") && reply.request().method() === "POST",
  );
  await page.getByTestId("sign-in").click();
  expect((await response).status()).toBe(401);
  await expect(page.getByTestId("sign-in-error")).toContainText("The login name or password is not right.");
  await expect(page).toHaveURL(/sign-in/);
});
