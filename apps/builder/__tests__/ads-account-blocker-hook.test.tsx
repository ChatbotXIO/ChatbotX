// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ getDetails: vi.fn(), toastError: vi.fn() }))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))

vi.mock("@/lib/orpc/orpc", () => ({
  client: { adsCampaignAPI: { getAdAccountDetails: mocks.getDetails } },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsCampaignAPI: {
      getAdAccountDetails: {
        queryOptions: ({ input, enabled }: never) => ({
          queryKey: ["details", (input as { adAccountId: string }).adAccountId],
          queryFn: () => new Promise(() => undefined),
          enabled,
        }),
        queryKey: ({ input }: { input: { adAccountId: string } }) => [
          "details",
          input.adAccountId,
        ],
      },
    },
  },
}))

const { useAdAccountBlocker } = await import(
  "@/features/ads-campaign/hooks/use-ad-account-blocker"
)

const base = {
  workspaceId: "ws_1",
  channel: "instagram",
  integrationId: "ig",
} as const

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient
let recheck: () => void
let reportBlocker: (blocker: "noPaymentMethod") => void

function Probe({ adAccountId }: { adAccountId: string }) {
  const hook = useAdAccountBlocker({ ...base, adAccountId })
  recheck = hook.recheck
  reportBlocker = hook.reportBlocker
  return null
}

const render = (adAccountId: string) =>
  act(() => {
    root.render(
      (
        <QueryClientProvider client={queryClient}>
          <Probe adAccountId={adAccountId} />
        </QueryClientProvider>
      ) as ReactNode,
    )
  })

beforeEach(() => {
  queryClient = new QueryClient()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("useAdAccountBlocker recheck", () => {
  test("an answer for account A that lands after switching to B is stored under A, never B", async () => {
    let resolveA: (value: unknown) => void = () => undefined
    mocks.getDetails.mockReturnValue(
      new Promise((resolve) => {
        resolveA = resolve
      }),
    )
    render("act_1")
    act(() => recheck())
    render("act_2")

    await act(async () => {
      resolveA({ currency: "VND", blocker: "noPaymentMethod" })
      await Promise.resolve()
    })

    expect(mocks.getDetails).toHaveBeenCalledWith(
      expect.objectContaining({ adAccountId: "act_1", refresh: true }),
    )
    expect(queryClient.getQueryData(["details", "act_1"])).toMatchObject({
      blocker: "noPaymentMethod",
    })
    expect(queryClient.getQueryData(["details", "act_2"])).toBeUndefined()
  })

  test("a failed re-read says so, and keeps the details it had", async () => {
    queryClient.setQueryData(["details", "act_1"], {
      currency: "VND",
      blocker: "noPaymentMethod",
    })
    mocks.getDetails.mockRejectedValue(new Error("network"))
    render("act_1")

    await act(async () => {
      recheck()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.toastError).toHaveBeenCalledWith(
      "adsCampaign.accountBlocker.recheckFailed",
    )
    expect(queryClient.getQueryData(["details", "act_1"])).toMatchObject({
      blocker: "noPaymentMethod",
    })
  })

  test("a server refusal shows its reason at once and keeps it while the re-read fails", async () => {
    queryClient.setQueryData(["details", "act_1"], {
      currency: "VND",
      blocker: null,
    })
    mocks.getDetails.mockRejectedValue(new Error("network"))
    render("act_1")

    await act(async () => {
      reportBlocker("noPaymentMethod")
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(queryClient.getQueryData(["details", "act_1"])).toMatchObject({
      blocker: "noPaymentMethod",
    })
    expect(mocks.getDetails).toHaveBeenCalledWith(
      expect.objectContaining({ adAccountId: "act_1", refresh: true }),
    )
  })
})
