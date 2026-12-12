import { expect, test as setup } from "@playwright/test"
import {
  AUTH_FILE,
  E2E_USER,
  inboxPath,
  readFixtureState,
} from "./fixtures/environment"

// Signs in once through the real email/password form and keeps the session for
// the specs (https://playwright.dev/docs/auth#basic-shared-account-in-all-tests).
setup("sign in as the E2E user", async ({ page }) => {
  // The first sign-in compiles the sign-in and inbox pages on a cold dev server.
  setup.setTimeout(180_000)
  const { userPassword, workspaceId } = readFixtureState()

  await page.goto("/auth/sign-in")
  await page.getByRole("button", { name: "Continue with Email" }).click()
  await page.getByLabel("Email").fill(E2E_USER.email)
  await page.getByLabel("Password", { exact: true }).fill(userPassword)
  await page.getByRole("button", { name: "Continue" }).click()

  // The form leaves the sign-in page once the session cookie is set.
  await page.waitForURL((url) => !url.pathname.startsWith("/auth/sign-in"))
  // The inbox page renders on the server, but its first client call compiles
  // the whole API route on a cold dev server (seconds on CI); wait for it here
  // so no spec pays for it inside its own assertion timeouts.
  const apiCompiled = page.waitForResponse(
    (response) => response.url().includes("/rpc/") && response.ok(),
  )
  await page.goto(inboxPath(workspaceId))
  await expect(page.getByRole("group", { name: "Quick filters" })).toBeVisible()
  await apiCompiled

  await page.context().storageState({ path: AUTH_FILE })
})
