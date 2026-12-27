import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")
const builder = createRequire(`${root}/apps/builder/package.json`)
const { chromium, expect: baseExpect } = builder("@playwright/test")
const expect = baseExpect.configure({ timeout: 90_000 })
const { createORPCClient } = builder("@orpc/client")
const { RPCLink } = builder("@orpc/client/fetch")
const fixture = JSON.parse(
  readFileSync(
    process.env.AI_CREDIT_FIXTURE ?? "/tmp/ai-credit-usage-fixture.json",
    "utf8",
  ),
)
const origin = process.env.AI_CREDIT_BASE_URL ?? "http://localhost:3137"
if (!["localhost", "127.0.0.1"].includes(new URL(origin).hostname)) {
  throw new Error("Local UI testing only")
}
const out = process.env.AI_CREDIT_ARTIFACTS ?? "/tmp/ai-credit-usage-e2e"
mkdirSync(out, { recursive: true })
for (const name of ["failure.png", "failure.txt", "results.json"]) {
  rmSync(`${out}/${name}`, { force: true })
}
const callButton = /View call/
const personalTotalPattern = /^11\.189$/
const selectedWorkspaceTotalPattern = /^3\.412$/
const transferredTotalPattern = /^3\.333$/
const forbiddenCsvFields = /costMicroUsd|markupBps|providerOutcome/
const checks = []
const pages = []
const browser = await chromium.launch({
  headless: true,
  executablePath: "/usr/bin/google-chrome",
  args: ["--disable-gpu", "--disable-dev-shm-usage"],
})
async function signed(role, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport,
    locale: "en-US",
  })
  await context.addCookies([{ name: "NEXT_LOCALE", value: "en", url: origin }])
  const user = fixture.users.find((u) => u.role === role)
  const response = await context.request.post("/api/auth/sign-in/email", {
    data: { email: user.email, password: fixture.password },
    headers: { Origin: process.env.AI_CREDIT_AUTH_ORIGIN ?? origin },
    timeout: 240_000,
  })
  if (!response.ok()) {
    throw new Error(
      `Login ${role}: HTTP ${response.status()} ${(await response.text()).slice(0, 200)}`,
    )
  }
  const page = await context.newPage()
  pages.push(page)
  page.setDefaultTimeout(60_000)
  page.setDefaultNavigationTimeout(240_000)
  const rpc = createORPCClient(
    new RPCLink({
      url: `${origin}/rpc`,
      fetch: async (request) => {
        const response = await context.request.fetch(request.url, {
          method: request.method,
          headers: Object.fromEntries(request.headers),
          data: request.body ? await request.text() : undefined,
          timeout: 90_000,
        })
        return new Response(await response.body(), {
          status: response.status(),
          headers: response.headers(),
        })
      },
    }),
  )
  return { context, page, rpc }
}
async function navigate(page, path) {
  await page.goto(path, { waitUntil: "domcontentloaded" })
}
async function check(name, fn) {
  await fn()
  checks.push({ name, status: "passed" })
  console.log(`PASS ${name}`)
}
try {
  const { context, page, rpc } = await signed("owner")
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  await check("Account deep link loads real authenticated report", async () => {
    await navigate(page, "/?tab=ai-credit")
    await expect(
      page.getByRole("heading", { name: "AI Credit", exact: true }),
    ).toBeVisible({ timeout: 240_000 })
    await expect(page.getByText("114.7", { exact: true })).toHaveAttribute(
      "title",
      "114.7",
    )
    await expect(
      page.getByRole("paragraph").filter({ hasText: personalTotalPattern }),
    ).toBeVisible()
    await expect(page.getByText("62", { exact: true })).toBeVisible()
    await expect(page.getByText("35.3 / 150", { exact: true })).toHaveAttribute(
      "title",
      "35.300001 / 150.000001",
    )
  })
  await check(
    "Workspace choices survive filtering and support server search",
    async () => {
      const selector = page.getByRole("combobox", {
        name: "Workspace",
        exact: true,
      })
      await selector.click()
      await expect(
        page.getByRole("option", { name: "AI Credit E2E Owned", exact: true }),
      ).toBeVisible()
      await page
        .getByRole("option", { name: "AI Credit E2E Owned", exact: true })
        .click()
      await page.getByRole("button", { name: "Apply", exact: true }).click()
      await expect(
        page
          .getByRole("paragraph")
          .filter({ hasText: selectedWorkspaceTotalPattern }),
      ).toBeVisible()
      await selector.click()
      const transferredLabel = `Workspace no longer accessible (${fixture.workspaces[1].id})`
      await expect(
        page.getByRole("option", { name: transferredLabel, exact: true }),
      ).toBeVisible()
      const search = page.getByRole("combobox", { name: "Search", exact: true })
      await search.fill("AI Credit E2E Owned")
      await expect(
        page.getByRole("option", { name: transferredLabel, exact: true }),
      ).toHaveCount(0)
      await search.fill("")
      await expect(
        page.getByRole("option", { name: transferredLabel, exact: true }),
      ).toBeVisible()
      await page
        .getByRole("option", { name: transferredLabel, exact: true })
        .click()
      await page.getByRole("button", { name: "Apply", exact: true }).click()
      await expect(
        page
          .getByRole("paragraph")
          .filter({ hasText: transferredTotalPattern }),
      ).toBeVisible()
      await selector.click()
      await expect(
        page.getByRole("option", { name: "AI Credit E2E Owned", exact: true }),
      ).toBeVisible()
      await page.getByRole("option", { name: "All", exact: true }).click()
      await page.getByRole("button", { name: "Apply", exact: true }).click()
      await expect(
        page.getByRole("paragraph").filter({ hasText: personalTotalPattern }),
      ).toBeVisible()
    },
  )
  await check(
    "Real API totals, buckets, payer isolation and pending/free fees",
    async () => {
      const input = { from: fixture.yesterday, to: fixture.today }
      const overview = await rpc.aiCreditUsageAPI.getOverview(input)
      const milli = (value) => {
        const [whole, fraction = ""] = value.split(".")
        return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0"))
      }
      const sum = (rows) =>
        rows.reduce((total, row) => total + milli(row.creditsCharged), 0n)
      expect(overview.total.creditsCharged).toBe(fixture.expected.personal)
      expect(sum(overview.days)).toBe(milli(overview.total.creditsCharged))
      expect(sum(overview.allocations)).toBe(
        milli(overview.total.creditsCharged),
      )
      expect(sum(overview.features)).toBe(milli(overview.total.creditsCharged))
      const pending = await rpc.aiCreditUsageAPI.listTransactions({
        ...input,
        status: "pending",
      })
      expect(pending.rows).toHaveLength(1)
      expect(pending.rows[0].creditsCharged).toBeNull()
      const free = await rpc.aiCreditUsageAPI.getOverview({
        ...input,
        free: true,
      })
      expect(free.total.creditsCharged).toBe("0.000")
      expect(free.total.calls).toBe(1)
      const hidden = await rpc.aiCreditUsageAPI.getTransaction({
        ...input,
        callId: `${fixture.runId}-member`,
      })
      expect(hidden).toBeNull()
      expect(JSON.stringify(overview)).not.toMatch(forbiddenCsvFields)
    },
  )
  await check(
    "Allocation retains transferred/deleted charges without current metadata",
    async () => {
      await page.getByText("Allocation by workspace", { exact: true }).click()
      await expect(
        page.locator("details").getByText("3.333", { exact: true }),
      ).toBeVisible()
      await expect(
        page.locator("details").getByText("4.444", { exact: true }),
      ).toBeVisible()
      await expect(
        page.getByText("AI Credit E2E Transferred", { exact: true }),
      ).toHaveCount(0)
    },
  )
  await check("Cursor next/previous and charge detail work", async () => {
    await expect(page.locator("tbody tr")).toHaveCount(50)
    await page.getByRole("button", { name: "Next", exact: true }).click()
    await expect(page.locator("tbody tr")).toHaveCount(12)
    await page.getByRole("button", { name: "Previous", exact: true }).click()
    await expect(page.locator("tbody tr")).toHaveCount(50)
    await page.getByRole("button", { name: callButton }).first().click()
    await expect(page.getByRole("dialog")).toBeVisible()
    await expect(
      page.getByRole("dialog").getByText("Call ID", { exact: true }),
    ).toBeVisible()
    await page.keyboard.press("Escape")
  })
  await check(
    "CSV exports complete filtered history with UTC and exact fees",
    async () => {
      const event = page.waitForEvent("download")
      await page
        .getByRole("button", { name: "Export CSV", exact: true })
        .click()
      const download = await event
      await download.saveAs(`${out}/history.csv`)
      const csv = readFileSync(`${out}/history.csv`, "utf8")
      expect(csv.split("\r\n").filter(Boolean)).toHaveLength(63)
      expect(csv).toContain('"1.123"')
      expect(csv).toContain('"4.444"')
      expect(csv).not.toContain("AI Credit E2E Transferred")
      expect(csv).not.toMatch(forbiddenCsvFields)
    },
  )
  await check(
    "Chart toggles and date filter leave quota unchanged",
    async () => {
      await page.getByRole("button", { name: "Line", exact: true }).click()
      await page
        .getByRole("button", { name: "By feature", exact: true })
        .click()
      await page
        .getByLabel("From date (UTC)", { exact: true })
        .fill(fixture.today)
      await page
        .getByLabel("To date (UTC)", { exact: true })
        .fill(fixture.today)
      await page.getByRole("button", { name: "Apply", exact: true }).click()
      await expect(page.locator("tbody tr")).toHaveCount(0)
      await expect(page.getByText("114.7", { exact: true })).toHaveAttribute(
        "title",
        "114.7",
      )
      await page
        .getByRole("button", { name: "Reset filters", exact: true })
        .click()
      await expect(page.locator("tbody tr")).toHaveCount(50)
    },
  )
  await check(
    "Advanced fee status and zero-charge history keep their semantics",
    async () => {
      await expect(
        page.getByRole("combobox", { name: "Billing mode", exact: true }),
      ).toHaveCount(0)
      await page
        .getByRole("button", { name: "Advanced filters", exact: true })
        .click()
      await page
        .getByRole("combobox", { name: "Charge status", exact: true })
        .click()
      await page.getByRole("option", { name: "Pending", exact: true }).click()
      await page.getByRole("button", { name: "Apply", exact: true }).click()
      await expect(page.locator("tbody tr")).toHaveCount(1)
      await expect(
        page.getByText(
          "All calls in this range are pending. Charges have not been finalized.",
          { exact: true },
        ),
      ).toBeVisible()
      await expect(
        page.locator("tbody").getByText("Not finalized", { exact: true }),
      ).toBeVisible()
      await page
        .getByRole("button", { name: "Reset filters", exact: true })
        .click()
      await page.getByRole("button", { name: "Next", exact: true }).click()
      await expect(
        page.locator("tbody").getByText("No charge", { exact: true }),
      ).toBeVisible()
      await page.getByRole("button", { name: "Previous", exact: true }).click()
      await expect(page.locator("tbody tr")).toHaveCount(50)
    },
  )
  await check(
    "Media feature choices persist with empty and filtered history",
    async () => {
      const feature = page.getByRole("combobox", {
        name: "Feature",
        exact: true,
      })
      await feature.click()
      for (const name of [
        "Image generation",
        "Image editing",
        "Speech to text",
        "Text to speech",
      ]) {
        await expect(
          page.getByRole("option", { name, exact: true }),
        ).toBeVisible()
      }
      await page
        .getByRole("option", { name: "Image generation", exact: true })
        .click()
      await page.getByRole("button", { name: "Apply", exact: true }).click()
      await expect(
        page.getByText("No recorded AI calls match these filters.", {
          exact: true,
        }),
      ).toBeVisible()
      await feature.click()
      await expect(
        page.getByRole("option", { name: "Speech to text", exact: true }),
      ).toBeVisible()
      await page
        .getByRole("option", { name: "Speech to text", exact: true })
        .click()
      await page.getByRole("button", { name: "Apply", exact: true }).click()
      await expect(
        page.getByText("No recorded AI calls match these filters.", {
          exact: true,
        }),
      ).toBeVisible()
      await page
        .getByRole("button", { name: "Reset filters", exact: true })
        .click()
      await expect(page.locator("tbody tr")).toHaveCount(50)
    },
  )
  await check(
    "Real Home tabs, quota shortcut and browser back-forward",
    async () => {
      await page.locator("#home-tab-workspaces").click()
      await expect(page.locator("#home-tab-workspaces")).toHaveAttribute(
        "aria-current",
        "page",
      )
      await page
        .locator(
          'a[title="Current Monthly + Lifetime credits, shared across your workspaces. Report filters do not change this allowance."]',
        )
        .click()
      await expect(
        page.getByRole("heading", { name: "AI Credit", exact: true }),
      ).toBeVisible()
      await page.goBack({ waitUntil: "domcontentloaded" })
      await expect(page.locator("#home-tab-workspaces")).toHaveAttribute(
        "aria-current",
        "page",
      )
      await page.goForward({ waitUntil: "domcontentloaded" })
      await expect(page.locator("#home-tab-ai-credit")).toHaveAttribute(
        "aria-current",
        "page",
      )
      await expect(page.locator("tbody tr")).toHaveCount(50)
    },
  )
  await page.screenshot({ path: `${out}/account-desktop.png`, fullPage: true })
  await check(
    "Mobile account report fits viewport and navigation remains usable",
    async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page
        .getByRole("combobox", { name: "Workspace", exact: true })
        .click()
      const picker = page.locator('[data-slot="popover-content"]')
      await expect(
        page.getByRole("option", { name: "AI Credit E2E Owned", exact: true }),
      ).toBeVisible()
      const bounds = await picker.boundingBox()
      expect(bounds).not.toBeNull()
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(391)
      await page.screenshot({ path: `${out}/workspace-picker-mobile.png` })
      await page.keyboard.press("Escape")
      await expect(picker).not.toBeVisible()
      await page.screenshot({
        path: `${out}/account-mobile.png`,
        fullPage: true,
      })
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      ).toBe(true)
      await expect(
        page.getByRole("heading", { name: "AI Credit", exact: true }),
      ).toBeVisible()
    },
  )
  await check("Workspace AI credit routes and API are removed", async () => {
    const response = await context.request.get("/api/public-spec.json")
    expect(response.ok()).toBe(true)
    const spec = await response.json()
    expect(
      Object.keys(spec.paths).filter((path) =>
        path.startsWith("/v1/ai-credit-usage"),
      ),
    ).toEqual([])
    expect(
      Object.keys(spec.paths).filter((path) =>
        path.startsWith("/v1/account-ai-credit-usage/"),
      ),
    ).toHaveLength(6)
    await expect(
      rpc.aiCreditUsageAPI.workspaceGetOverview({
        workspaceId: fixture.workspaces[0].id,
        from: fixture.yesterday,
        to: fixture.today,
      }),
    ).rejects.toMatchObject({ status: 404 })
    const oldPage = await context.request.get(
      `/space/${fixture.workspaces[0].id}/ai-credit-usage`,
    )
    expect(oldPage.status()).toBe(404)
  })
  await context.close()
  for (const role of ["reader", "denied"]) {
    const { context: ctx, page: p, rpc: memberRpc } = await signed(role)
    await check(`Member ${role} status hides account balance`, async () => {
      const status = await memberRpc.aiPlatformAPI.getStatus({
        workspaceId: fixture.workspaces[0].id,
      })
      expect(status).not.toHaveProperty("credits")
      expect(status).toHaveProperty("models")
    })
    await check(`Personal quota edge state: ${role}`, async () => {
      await navigate(p, "/?tab=ai-credit")
      await expect(
        p.getByRole("heading", { name: "AI Credit", exact: true }),
      ).toBeVisible()
      const balance = await memberRpc.aiCreditUsageAPI.getBalance()
      if (role === "reader") {
        expect(balance).toBeNull()
        await expect(
          p.getByText("No credit allowance", { exact: true }).first(),
        ).toBeVisible()
      } else {
        expect(balance.remaining).toBe("-1.000000")
        await expect(p.getByText("-1", { exact: true })).toBeVisible()
        await expect(
          p.getByRole("progressbar", { name: "AI Credit", exact: true }),
        ).toHaveAttribute("aria-valuenow", "100")
        await expect(
          p.getByText(
            "Usage exceeds the allowance. The negative balance is shown as recorded.",
            { exact: true },
          ),
        ).toBeVisible()
      }
      await p.screenshot({ path: `${out}/quota-${role}.png`, fullPage: true })
    })
    await ctx.close()
  }
  expect(errors).toEqual([])
  writeFileSync(
    `${out}/results.json`,
    JSON.stringify(
      {
        checks,
        errors,
        scope: "account",
        fixtures: "real local PostgreSQL; isolated synthetic test users",
        productionAcceptance: false,
      },
      null,
      2,
    ),
  )
} catch (error) {
  // Playwright request errors can include authentication headers in later lines.
  const errorSummary = String(error).split("\n")[0]
  const activePage = pages.findLast((page) => !page.isClosed())
  if (activePage) {
    await activePage
      .screenshot({
        path: `${out}/failure.png`,
        fullPage: true,
        timeout: 10_000,
      })
      .catch(() => undefined)
    writeFileSync(
      `${out}/failure.txt`,
      await activePage
        .locator("body")
        .innerText({ timeout: 5000 })
        .catch(() => "Page unavailable"),
    )
  }
  writeFileSync(
    `${out}/results.json`,
    JSON.stringify(
      { checks, error: errorSummary, productionAcceptance: false },
      null,
      2,
    ),
  )
  console.error(errorSummary)
  process.exitCode = 1
} finally {
  await browser.close()
}
