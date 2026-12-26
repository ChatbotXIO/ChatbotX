// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import en from "../messages/en.json"

const lookup = (key: string) =>
  key
    .split(".")
    .reduce<unknown>((node, part) => (node as never)?.[part], en) as string

vi.mock("next-intl", () => ({
  useTranslations: () => lookup,
}))
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ isPending: false, data: undefined }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({}),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsCampaignAPI: {
      listAdAccounts: { queryOptions: () => ({}) },
      getAdAccountDetails: { queryOptions: () => ({}) },
    },
  },
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: { adsCampaignAPI: { createPartnershipAd: vi.fn() } },
}))
vi.mock("@/features/ads-campaign/hooks/use-partnership-draft", () => ({
  usePartnershipDraft: () => undefined,
}))
vi.mock("@/features/ads-campaign/components/partnership-content-list", () => ({
  PartnershipContentList: () => null,
}))

const { PartnershipAdDialog } = await import(
  "@/features/ads-campaign/components/partnership-ad-dialog"
)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("PartnershipAdDialog validation", () => {
  test("shows plain messages, not raw Zod text, when submitted empty", async () => {
    act(() => {
      root.render(
        <PartnershipAdDialog
          integrationId="ig_1"
          isReconnecting={false}
          onCreated={vi.fn()}
          onOpenChange={vi.fn()}
          onReconnect={vi.fn()}
          open
          workspaceId="ws_1"
        />,
      )
    })
    const form = document.body.querySelector("form") as HTMLFormElement
    await act(async () => {
      form.requestSubmit()
      await Promise.resolve()
    })

    const text = document.body.textContent ?? ""
    expect(text).toContain("Enter a name for the ad.")
    expect(text).toContain("Pick an ad account.")
    expect(text).toContain("Enter a budget above 0.")
    expect(text).toContain("Pick at least one country.")
    expect(text).not.toContain("Too small")
  })

  test("a cleared budget shows the plain budget message, not a type error", async () => {
    act(() => {
      root.render(
        <PartnershipAdDialog
          integrationId="ig_1"
          isReconnecting={false}
          onCreated={vi.fn()}
          onOpenChange={vi.fn()}
          onReconnect={vi.fn()}
          open
          workspaceId="ws_1"
        />,
      )
    })
    // The budget field starts empty; it is the only input with a minimum.
    const budget = document.body.querySelector(
      'input[min="0"]',
    ) as HTMLInputElement
    expect(budget).toBeDefined()
    const setValue = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(budget),
      "value",
    )?.set
    await act(async () => {
      setValue?.call(budget, "")
      budget.dispatchEvent(new Event("input", { bubbles: true }))
      await Promise.resolve()
    })
    const form = document.body.querySelector("form") as HTMLFormElement
    await act(async () => {
      form.requestSubmit()
      await Promise.resolve()
    })

    const text = document.body.textContent ?? ""
    expect(text).toContain("Enter a budget above 0.")
    expect(text).not.toContain("Invalid input")
  })
})
