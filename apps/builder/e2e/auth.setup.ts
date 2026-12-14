import { expect, test as setup } from "@playwright/test"
import {
  AUTH_FILE,
  E2E_USER,
  inboxPath,
  readFixtureState,
} from "./fixtures/environment"

const COLD_START_MS = 180_000

// Signs in once through the real email/password form and keeps the session for
// the specs (https://playwright.dev/docs/auth#basic-shared-account-in-all-tests).
setup("sign in as the E2E user", async ({ page }) => {
  // The first sign-in compiles the sign-in and inbox pages and the API route
  // on a cold dev server, so every wait here gets the whole budget.
  setup.setTimeout(COLD_START_MS)
  const { userPassword, workspaceId } = readFixtureState()

  await page.goto("/auth/sign-in")
  await page.getByRole("button", { name: "Continue with Email" }).click()
  await page.getByLabel("Email").fill(E2E_USER.email)
  await page.getByLabel("Password", { exact: true }).fill(userPassword)
  await page.getByRole("button", { name: "Continue" }).click()

  // The form leaves the sign-in page once the session cookie is set.
  await page.waitForURL((url) => !url.pathname.startsWith("/auth/sign-in"))
  // The inbox page renders on the server, but its first client call compiles
  // the whole API route on a cold dev server (several seconds); wait for it here
  // so no spec pays for it inside its own assertion timeouts.
  const apiCompiled = page.waitForResponse(
    (response) => response.url().includes("/rpc/") && response.ok(),
  )
  await page.goto(inboxPath(workspaceId))
  await expect(page.getByRole("group", { name: "Quick filters" })).toBeVisible({
    timeout: COLD_START_MS,
  })
  await apiCompiled

  await page.context().storageState({ path: AUTH_FILE })
})
