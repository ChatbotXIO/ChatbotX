// @vitest-environment node
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isSuperAdmin: vi.fn(),
  canUseOwnCredentials: vi.fn(),
  cloud: { enabled: true },
  gate: { enabled: true },
  saveProvider: vi.fn(),
  removeProvider: vi.fn(),
  saveRouter: vi.fn(),
  removeRouter: vi.fn(),
  findOrFail: vi.fn(),
  warn: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND")
  }),
}))

vi.mock("@chatbotx.io/business", async () => {
  const { ChatbotXException: Exception } = await import(
    "@chatbotx.io/business/errors"
  )
  return {
    isSuperAdmin: mocks.isSuperAdmin,
    canUseOwnCredentials: mocks.canUseOwnCredentials,
    isPlatformAdmin: vi.fn(),
    isPlatformAiProvidersEnabled: () => mocks.gate.enabled,
    aiPlatformUnavailableException: (reason: string) => {
      const error = new Exception("unavailable", "aiPlatformUnavailable", 409)
      error.data = { reason }
      return error
    },
    aiPlatformCredentialService: {
      saveProvider: mocks.saveProvider,
      removeProvider: mocks.removeProvider,
      saveRouter: mocks.saveRouter,
      removeRouter: mocks.removeRouter,
      listSettings: vi.fn(async () => []),
    },
  }
})
vi.mock("@chatbotx.io/business/audit", () => ({
  getAuditActor: () => undefined,
  withAuditContext: (_actor: unknown, fn: () => unknown) => fn(),
}))
vi.mock("@chatbotx.io/database/client", () => ({
  findOrFail: mocks.findOrFail,
  isDatabaseError: () => false,
}))
vi.mock("@chatbotx.io/database/schema", () => ({ userModel: {} }))
vi.mock("@/env", () => ({ isCloud: () => mocks.cloud.enabled }))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: async () => "user-1",
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "vitest" }),
}))
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }))
vi.mock("@/lib/log", () => ({
  logger: { error: vi.fn(), warn: mocks.warn, info: vi.fn() },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))

const { updateAiProviderSettingsAction } = await import(
  "@/features/ai-providers/ai-provider/update-ai-provider-settings.action"
)
const { deleteAiProviderSettingsAction } = await import(
  "@/features/ai-providers/ai-provider/delete-ai-provider-settings.action"
)
const { updateAiRouterSettingsAction } = await import(
  "@/features/ai-providers/ai-router/update-ai-router-settings.action"
)
const { deleteAiRouterSettingsAction } = await import(
  "@/features/ai-providers/ai-router/delete-ai-router-settings.action"
)
const { default: AdminAiProvidersPage } = await import(
  "@/app/admin/ai-providers/page"
)

const input = {
  enabled: true,
  apiKey: "sk-1",
  rows: [{ model: "gpt-5.4-mini", capability: "chat", deductionMessages: 1 }],
}

type ActionResult = { serverError?: string; data?: unknown }
const call = (action: unknown, ...args: unknown[]) =>
  (action as (...a: unknown[]) => Promise<ActionResult>)(...args)

const rejectedStatus = () => {
  const err = mocks.warn.mock.calls.at(-1)?.[0]?.err
  return err instanceof ChatbotXException ? err.httpStatusCode : undefined
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.gate.enabled = true
  mocks.isSuperAdmin.mockResolvedValue(true)
  for (const fn of [
    mocks.saveProvider,
    mocks.removeProvider,
    mocks.saveRouter,
    mocks.removeRouter,
  ]) {
    fn.mockResolvedValue(undefined)
  }
  mocks.findOrFail.mockResolvedValue({
    id: "user-1",
    mustChangePassword: false,
  })
})

const ROOT = "1"
const RESELLER_TENANT = "7"

const setUser = (tenantId: string) =>
  mocks.findOrFail.mockResolvedValue({
    id: "user-1",
    mustChangePassword: false,
    tenantId,
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.gate.enabled = true
  mocks.cloud.enabled = true
  mocks.isSuperAdmin.mockResolvedValue(true)
  mocks.canUseOwnCredentials.mockResolvedValue(true)
  for (const fn of [
    mocks.saveProvider,
    mocks.removeProvider,
    mocks.saveRouter,
    mocks.removeRouter,
  ]) {
    fn.mockResolvedValue(undefined)
  }
  setUser(ROOT)
})

const notCalled = () => {
  expect(mocks.saveProvider).not.toHaveBeenCalled()
  expect(mocks.removeProvider).not.toHaveBeenCalled()
  expect(mocks.saveRouter).not.toHaveBeenCalled()
  expect(mocks.removeRouter).not.toHaveBeenCalled()
}

describe("AI provider key actions", () => {
  test("platform scope: a super admin saves the platform key (no userId)", async () => {
    const result = await call(
      updateAiProviderSettingsAction,
      "platform",
      "openai",
      input,
    )
    expect(result.serverError).toBeUndefined()
    expect(mocks.saveProvider).toHaveBeenCalledWith({
      provider: "openai",
      input,
      actor: { userId: "user-1" },
      userId: undefined,
    })
  })

  test("user scope: a reseller saves their own key (userId set)", async () => {
    const result = await call(
      updateAiProviderSettingsAction,
      "user",
      "openai",
      input,
    )
    expect(result.serverError).toBeUndefined()
    expect(mocks.saveProvider).toHaveBeenCalledWith({
      provider: "openai",
      input,
      actor: { userId: "user-1" },
      userId: "user-1",
    })
    await call(updateAiRouterSettingsAction, "user", "typesafe", input)
    expect(mocks.saveRouter).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", providerKind: "typesafe" }),
    )
  })

  test.each([
    ["update agent", updateAiProviderSettingsAction, "openai", input],
    ["delete agent", deleteAiProviderSettingsAction, "openai", undefined],
    ["update router", updateAiRouterSettingsAction, "typesafe", input],
    ["delete router", deleteAiRouterSettingsAction, "typesafe", undefined],
  ])("platform scope: non-super-admin gets 403 on %s", async (_label, action, provider, body) => {
    mocks.isSuperAdmin.mockResolvedValue(false)
    const result = await call(action, "platform", provider, body)
    expect(result.serverError).toBe("Unauthorized")
    expect(rejectedStatus()).toBe(403)
    notCalled()
  })

  test("user scope on cloud without the entitlement: update 403, delete allowed", async () => {
    mocks.canUseOwnCredentials.mockResolvedValue(false)
    const update = await call(
      updateAiProviderSettingsAction,
      "user",
      "openai",
      input,
    )
    expect(update.serverError).toBe("Unauthorized")
    expect(rejectedStatus()).toBe(403)
    expect(mocks.saveProvider).not.toHaveBeenCalled()

    const remove = await call(deleteAiProviderSettingsAction, "user", "openai")
    expect(remove.serverError).toBeUndefined()
    expect(mocks.removeProvider).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
    )
    await call(deleteAiRouterSettingsAction, "user", "typesafe")
    expect(mocks.removeRouter).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
    )
  })

  test.each([
    ["update agent", updateAiProviderSettingsAction, "openai", input],
    ["delete agent", deleteAiProviderSettingsAction, "openai", undefined],
    ["update router", updateAiRouterSettingsAction, "typesafe", input],
    ["delete router", deleteAiRouterSettingsAction, "typesafe", undefined],
  ])("user scope on self-hosted is refused on %s (it would be the platform key)", async (_label, action, provider, body) => {
    mocks.cloud.enabled = false
    mocks.isSuperAdmin.mockResolvedValue(false)
    const result = await call(action, "user", provider, body)
    expect(result.serverError).toBe("Unauthorized")
    expect(rejectedStatus()).toBe(403)
    notCalled()
  })

  test("a sub-account (reseller tenant) cannot save a key but can delete one", async () => {
    setUser(RESELLER_TENANT)
    const update = await call(
      updateAiProviderSettingsAction,
      "user",
      "openai",
      input,
    )
    expect(update.serverError).toBe("Unauthorized")
    expect(rejectedStatus()).toBe(403)
    const updateRouter = await call(
      updateAiRouterSettingsAction,
      "user",
      "typesafe",
      input,
    )
    expect(updateRouter.serverError).toBe("Unauthorized")
    expect(mocks.saveProvider).not.toHaveBeenCalled()
    expect(mocks.saveRouter).not.toHaveBeenCalled()

    const remove = await call(deleteAiProviderSettingsAction, "user", "openai")
    expect(remove.serverError).toBeUndefined()
    expect(mocks.removeProvider).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["platform"],
    ["user"],
  ])("gate off blocks a direct %s-scope action call", async (scope) => {
    mocks.gate.enabled = false
    const result = await call(
      updateAiProviderSettingsAction,
      scope,
      "openai",
      input,
    )
    expect(result.serverError).toBeDefined()
    const removal = await call(deleteAiProviderSettingsAction, scope, "openai")
    expect(removal.serverError).toBeDefined()
    notCalled()
  })

  test("rejects an unknown scope and a provider outside the slots", async () => {
    const badScope = await call(
      updateAiProviderSettingsAction,
      "tenant",
      "openai",
      input,
    )
    expect(badScope.data).toBeUndefined()
    const result = await call(
      updateAiProviderSettingsAction,
      "platform",
      "typesafe",
      input,
    )
    expect(result.data).toBeUndefined()
    // OpenRouter has no platform key.
    const openrouter = await call(
      updateAiProviderSettingsAction,
      "platform",
      "openrouter",
      input,
    )
    expect(openrouter.data).toBeUndefined()
    const router = await call(
      updateAiRouterSettingsAction,
      "platform",
      "openrouterDecision",
      input,
    )
    expect(router.data).toBeUndefined()
    notCalled()
  })

  test("gate off: the admin page is not found", async () => {
    mocks.gate.enabled = false
    await expect(AdminAiProvidersPage()).rejects.toThrow("NEXT_NOT_FOUND")
  })
})

const MANAGE_SIDEBAR_LINK =
  /aiProvidersEnabled\s*\?\s*\[\s*\{[^}]*"\/manage\/ai-providers"/s
const ADMIN_SIDEBAR_LINK =
  /showAiProviders\s*\?\s*\[\s*\{[^}]*"\/admin\/ai-providers"/s
const AI_SETTINGS_REFERENCE = /ai-providers|aiPlatformCredential/

describe("admin navigation and separation", () => {
  const read = (path: string) =>
    readFileSync(join(import.meta.dirname, "..", "src", path), "utf8")

  test("sidebar links AI providers only behind the server-resolved gate", () => {
    const sidebar = read("features/admin/components/admin-sidebar.tsx")
    expect(sidebar).toMatch(ADMIN_SIDEBAR_LINK)
    const layout = read("app/admin/layout.tsx")
    expect(layout).toContain("showAiProviders={isPlatformAiProvidersEnabled()}")
  })

  test("manage sidebar links the user's own AI keys only for non-sub-accounts", () => {
    const sidebar = read(
      "enterprise/features/manage/components/portal-manage-sidebar.tsx",
    )
    expect(sidebar).toMatch(MANAGE_SIDEBAR_LINK)
    const layout = read("app/manage/layout.tsx")
    expect(layout).toContain(
      "isPlatformAiProvidersEnabled() && !(await isSubAccountUser(user.id))",
    )
    const page = read("app/manage/ai-providers/page.tsx")
    expect(page).toContain("isSubAccountUser")
    expect(page).toContain("isPlatformAiProvidersEnabled()")
  })

  test("/manage/platform-credentials never renders AI settings", () => {
    const manage = read(
      "features/platform-credentials/manage-platform-credentials.tsx",
    )
    expect(manage).not.toMatch(AI_SETTINGS_REFERENCE)
  })
})
