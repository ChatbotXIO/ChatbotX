import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteProfileFields: vi.fn(),
  syncPersonas: vi.fn(),
  unsubscribePageFromAppWebhook: vi.fn(),
  loggerWarn: vi.fn(),
}))

vi.mock("../src/apis/page", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/apis/page")>()
  return {
    ...actual,
    deleteProfileFields: mocks.deleteProfileFields,
    syncPersonas: mocks.syncPersonas,
    unsubscribePageFromAppWebhook: mocks.unsubscribePageFromAppWebhook,
  }
})

vi.mock("../src/lib/logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

const { integration } = await import("../src/integration")

const auth = {
  clientId: "client-1",
  clientSecret: "secret-1",
  tokens: { accessToken: "page-token" },
  metadata: {
    pageId: "page-1",
    version: "v99.0",
  },
} as never

describe("Messenger disconnect", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.deleteProfileFields.mockResolvedValue(undefined)
    mocks.unsubscribePageFromAppWebhook.mockResolvedValue(undefined)
  })

  test("continues to app-token unsubscribe when persistent menu cleanup fails", async () => {
    const cleanupError = new Error("menu cleanup failed")
    mocks.deleteProfileFields.mockRejectedValueOnce(cleanupError)

    await integration.disconnect?.(auth)

    expect(mocks.deleteProfileFields).toHaveBeenCalledWith({
      ctx: { auth },
      fields: ["persistent_menu"],
    })
    expect(mocks.unsubscribePageFromAppWebhook).toHaveBeenCalledWith({
      pageId: "page-1",
      appAccessToken: "client-1|secret-1",
      version: "v99.0",
    })
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ err: cleanupError }),
      expect.any(String),
    )
  })

  test("unsubscribes with the Page token when the own app has no App Secret", async () => {
    const noSecretAuth = { ...(auth as object), clientSecret: "" } as never

    await integration.disconnect?.(noSecretAuth)

    expect(mocks.unsubscribePageFromAppWebhook).toHaveBeenCalledWith({
      pageId: "page-1",
      appAccessToken: "page-token",
      version: "v99.0",
    })
  })

  test("webhook.unsubscribe uses the Page token without an App Secret and the app token with one", async () => {
    const { unsubscribe } = (
      integration as unknown as {
        props: {
          connection: {
            webhook: {
              unsubscribe: (input: { auth: unknown }) => Promise<void>
            }
          }
        }
      }
    ).props.connection.webhook
    await unsubscribe({ auth: { ...(auth as object), clientSecret: "" } })
    await unsubscribe({ auth })

    expect(mocks.unsubscribePageFromAppWebhook).toHaveBeenNthCalledWith(1, {
      pageId: "page-1",
      appAccessToken: "page-token",
      version: "v99.0",
    })
    expect(mocks.unsubscribePageFromAppWebhook).toHaveBeenNthCalledWith(2, {
      pageId: "page-1",
      appAccessToken: "client-1|secret-1",
      version: "v99.0",
    })
  })
})
