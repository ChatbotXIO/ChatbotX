// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import en from "../messages/en.json"

const mocks = vi.hoisted(() => ({
  setQueryData: vi.fn(),
  details: undefined as
    | { currency: string; blocker?: string | null }
    | undefined,
  createPartnershipAd: vi.fn(),
  recheck: vi.fn(),
  toastError: vi.fn(),
}))

const message = (key: string, values?: Record<string, string>) =>
  Object.entries(values ?? {}).reduce(
    (text, [name, value]) => text.replace(`{${name}}`, value),
    key
      .split(".")
      .reduce<unknown>((node, part) => (node as never)?.[part], en) as string,
  )

vi.mock("next-intl", () => ({ useTranslations: () => message }))
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { kind: string }) =>
    options.kind === "details"
      ? { isPending: !mocks.details, data: mocks.details }
      : { isPending: false, data: { data: [] } },
  useMutation: () => ({ mutate: mocks.recheck, isPending: false }),
  useQueryClient: () => ({ setQueryData: mocks.setQueryData }),
}))
vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsCampaignAPI: {
      listAdAccounts: { queryOptions: () => ({ kind: "accounts" }) },
      getAdAccountDetails: {
        queryOptions: () => ({ kind: "details" }),
        queryKey: () => ["details"],
      },
    },
  },
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsCampaignAPI: { createPartnershipAd: mocks.createPartnershipAd },
  },
}))
vi.mock("@/features/ads-campaign/components/partnership-content-list", () => ({
  PartnershipContentList: () => null,
}))

const { PartnershipAdDialog } = await import(
  "@/features/ads-campaign/components/partnership-ad-dialog"
)

const STORAGE_KEY = "partnershipAdDraft:ws_1:ig_1"
const saved = {
  idempotencyKey: "key_1",
  adAccountId: "act_1",
  name: "Ad",
  contentId: "m_1",
  countries: ["VN"],
}

let container: HTMLDivElement
let root: Root

const render = () =>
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

const storedDraft = () =>
  JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "{}")

const budgetInput = () =>
  Array.from(document.body.querySelectorAll("input")).find(
    (input) => input.getAttribute("min") === "0",
  ) as HTMLInputElement

/** Sets the field's value the way typing or pasting does, so the number formatter runs. */
const typeBudget = (text: string) => {
  const setNativeValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set
  act(() => {
    setNativeValue?.call(budgetInput(), text)
    budgetInput().dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const submit = () =>
  act(async () => {
    ;(document.body.querySelector("form") as HTMLFormElement).requestSubmit()
    await Promise.resolve()
    await Promise.resolve()
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.details = undefined
  window.sessionStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("PartnershipAdDialog restoring a draft", () => {
  test("keeps 10.5 and the idempotency key while the account currency is still loading", () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetAmount: 10.5 }),
    )
    render()

    expect(budgetInput().value).toBe("10.5")
    expect(storedDraft()).toMatchObject({
      dailyBudgetAmount: 10.5,
      idempotencyKey: "key_1",
    })
  })

  test("the budget cannot be typed until the currency is known, so nothing typed can be overwritten or rounded", () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetMinorUnits: 1050 }),
    )
    render()
    expect(budgetInput().disabled).toBe(true)
    const steppers = Array.from(
      document.body.querySelectorAll("button"),
    ).filter((button) => button.getAttribute("aria-label")?.endsWith("value"))
    expect(steppers.length).toBeGreaterThan(0)
    expect(steppers.every((button) => button.disabled)).toBe(true)

    mocks.details = { currency: "USD" }
    render()
    expect(budgetInput().disabled).toBe(false)
  })

  test("a value with more decimals than a whole-unit currency takes is kept, not rounded", () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetAmount: 100.5 }),
    )
    render()
    mocks.details = { currency: "TWD" }
    render()

    expect(budgetInput().value).toBe("100.5")
    expect(storedDraft()).toMatchObject({
      dailyBudgetAmount: 100.5,
      idempotencyKey: "key_1",
    })
  })

  test("a draft saved with minor units keeps everything and becomes an amount once the currency is known", () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetMinorUnits: 1050 }),
    )
    render()
    expect(storedDraft()).toMatchObject({
      name: "Ad",
      contentId: "m_1",
      countries: ["VN"],
      idempotencyKey: "key_1",
      legacyBudgetMinorUnits: 1050,
    })

    mocks.details = { currency: "USD" }
    render()

    expect(storedDraft()).toMatchObject({
      dailyBudgetAmount: 10.5,
      idempotencyKey: "key_1",
    })
    expect(storedDraft().legacyBudgetMinorUnits).toBeUndefined()
    expect(budgetInput().value).toBe("10.5")
  })

  test("a whole-unit currency reads the legacy minor units as they are", () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetMinorUnits: 50_000 }),
    )
    mocks.details = { currency: "VND" }
    render()

    expect(storedDraft().dailyBudgetAmount).toBe(50_000)
  })
})

describe("PartnershipAdDialog empty budget", () => {
  test("starts empty, stays empty when cleared, and typing after a clear is not prefixed by a 0", () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
    mocks.details = { currency: "VND" }
    render()
    expect(budgetInput().value).toBe("")

    typeBudget("5")
    expect(budgetInput().value).toBe("5")
    typeBudget("")
    expect(budgetInput().value).toBe("")
    typeBudget("50000")
    expect(budgetInput().value).toBe("50000")
    expect(storedDraft().dailyBudgetAmount).toBe(50_000)
  })

  test("submitting without a budget shows the translated error and creates nothing", async () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
    mocks.details = { currency: "USD" }
    render()
    await submit()

    expect(document.body.textContent).toContain("Enter a budget above 0.")
    expect(mocks.createPartnershipAd).not.toHaveBeenCalled()
  })
})

describe("PartnershipAdDialog budget decimals", () => {
  test("a currency without decimals refuses cents with a translated field error, before any call", async () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetAmount: 100.5 }),
    )
    mocks.details = { currency: "TWD" }
    render()
    await submit()

    expect(mocks.createPartnershipAd).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("Too many decimals for TWD.")
  })

  test("a typed or pasted budget with too many decimals is shown as an error, not cut to fit", async () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
    mocks.details = { currency: "USD" }
    render()
    typeBudget("10.999")
    expect(budgetInput().value).toBe("10.999")
    await submit()

    expect(mocks.createPartnershipAd).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("Too many decimals for USD.")
  })

  test("stepping 4.1 down gives exactly 3.1, which the budget check accepts", async () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetAmount: 4.1 }),
    )
    mocks.details = { currency: "USD" }
    mocks.createPartnershipAd.mockResolvedValue({})
    render()
    act(() =>
      document.body
        .querySelector<HTMLButtonElement>('button[aria-label="Decrease value"]')
        ?.click(),
    )
    await submit()

    expect(mocks.createPartnershipAd).toHaveBeenCalledWith(
      expect.objectContaining({
        adSet: expect.objectContaining({ dailyBudgetAmount: "3.1" }),
      }),
    )
  })

  test("the server's partnershipBudgetInvalid shows the same translated error", async () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetAmount: 10 }),
    )
    mocks.details = { currency: "USD" }
    mocks.createPartnershipAd.mockRejectedValue(
      new ORPCError("partnershipBudgetInvalid", {
        status: 422,
        message: "English server text",
      }),
    )
    render()
    await submit()

    expect(mocks.createPartnershipAd).toHaveBeenCalledWith(
      expect.objectContaining({
        adSet: expect.objectContaining({ dailyBudgetAmount: "10" }),
      }),
    )
    expect(document.body.textContent).toContain("Too many decimals for USD.")
    expect(document.body.textContent).not.toContain("English server text")
  })
})

describe("PartnershipAdDialog ad account blocker", () => {
  const createButton = () =>
    Array.from(document.body.querySelectorAll("button")).find(
      (button) => button.textContent === en.adsCampaign.partnership.createDraft,
    ) as HTMLButtonElement

  test("shows the translated reason with a billing link and disables create", () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
    mocks.details = { currency: "USD", blocker: "noPaymentMethod" }
    render()

    expect(document.body.textContent).toContain(
      message("adsCampaign.accountBlocker.noPaymentMethod"),
    )
    expect(
      document.body.querySelector<HTMLAnchorElement>(
        'a[href="https://business.facebook.com/billing_hub"]',
      ),
    ).not.toBeNull()
    expect(createButton().disabled).toBe(true)
  })

  test("a blocker fixed in Meta's account page has no billing link", () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
    mocks.details = { currency: "USD", blocker: "disabled" }
    render()

    expect(document.body.textContent).toContain(
      message("adsCampaign.accountBlocker.disabled"),
    )
    expect(document.body.querySelector('a[href*="billing_hub"]')).toBeNull()
  })

  test("shows no alert and allows create when nothing blocks the account", () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
    mocks.details = { currency: "USD", blocker: null }
    render()

    expect(document.body.querySelector('[data-slot="alert"]')).toBeNull()
    expect(createButton().disabled).toBe(false)
  })

  test("a late adAccountNotReady from the server is shown translated, kept on screen, and the account is read again", async () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...saved, dailyBudgetAmount: 10 }),
    )
    mocks.details = { currency: "USD", blocker: null }
    mocks.createPartnershipAd.mockRejectedValue(
      new ORPCError("adAccountNotReady", {
        status: 422,
        message: "English server text",
        data: { reason: "unsettled" },
      }),
    )
    render()
    await submit()

    expect(mocks.toastError).toHaveBeenCalledWith(
      message("adsCampaign.accountBlocker.unsettled"),
    )
    const [, update] = mocks.setQueryData.mock.calls[0] ?? []
    expect(update({ currency: "USD", blocker: null })).toEqual({
      currency: "USD",
      blocker: "unsettled",
    })
    expect(mocks.recheck).toHaveBeenCalled()
  })
})
