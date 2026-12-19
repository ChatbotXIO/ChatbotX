import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ find: vi.fn() }))

vi.mock("@chatbotx.io/business/integration-seedance/service", () => ({
  integrationSeedanceService: { findByWorkspaceId: mocks.find },
}))

const { resolveVideoProvider } = await import("../src/server/video/providers")

const signal = new AbortController().signal
const account = (vendor?: string) => ({
  auth: {
    authType: "secretText",
    secretText: "key-123",
    ...(vendor ? { vendor } : {}),
  },
})
/** The host the resolved adapter sends the key to. */
const hostOf = async (model?: string) => {
  const fetchMock = vi.fn(
    async (_url: string) => new Response("{}", { status: 500 }),
  )
  vi.stubGlobal("fetch", fetchMock)
  const provider = await resolveVideoProvider("w1", model)
  await provider?.poll({ signal, taskId: "t" })
  vi.unstubAllGlobals()
  const [url] = fetchMock.mock.calls[0] ?? []
  return url ? new URL(url).host : null
}

beforeEach(() => mocks.find.mockReset())

describe("resolveVideoProvider", () => {
  test.each([
    ["evolink", "seedance-2.0-mini", "api.evolink.ai"],
    [
      "byteplus",
      "dreamina-seedance-2-0-260128",
      "ark.ap-southeast.bytepluses.com",
    ],
    // Connected before there was a choice.
    [
      undefined,
      "dreamina-seedance-2-0-260128",
      "ark.ap-southeast.bytepluses.com",
    ],
  ])("a %s key goes to its own vendor only", async (vendor, model, host) => {
    mocks.find.mockResolvedValue(account(vendor))

    expect(await hostOf(model)).toBe(host)
    expect(await hostOf()).toBe(host)
  })

  test("a job confirmed with the other vendor's model is not sent with this key", async () => {
    mocks.find.mockResolvedValue(account("evolink"))

    expect(
      await resolveVideoProvider("w1", "dreamina-seedance-2-0-260128"),
    ).toBeNull()
  })
})
