// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsEntityBulkEditDialog } from "@/features/ads/components/ads-entity-bulk-edit-dialog"
import {
  type BulkEditDraft,
  EMPTY_BULK_EDIT_DRAFT,
  markApplyAnswered,
  operationOf,
  unansweredApplyKeyOf,
} from "@/features/ads/lib/ads-entity-bulk-edit"

// The bulk edit dialog: pick and type an operation, Check (skeleton only while
// it loads), the per-row table, the typed-in confirmation of spend warnings,
// Apply with the preview's rows and token and one key, then each row's answer.
const mocks = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn() }))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      getAttributedAds: { key: () => ["adsAPI", "getAttributedAds"] },
      listCampaignTree: { key: () => ["adsAPI", "listCampaignTree"] },
      listChanges: { key: () => ["adsAPI", "listChanges"] },
      listStagedChanges: { key: () => ["adsAPI", "listStagedChanges"] },
      stageChange: {
        mutationOptions: (options: object = {}) => ({
          ...options,
          mutationFn: vi.fn(),
        }),
      },
      previewBulkChange: {
        mutationOptions: () => ({ mutationFn: mocks.preview }),
      },
      bulkUpdateEntities: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.apply,
        }),
      },
    },
  },
}))

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Set ${id}`,
  field: "budget",
  period: "daily",
  adAccountId: "act_1",
  currency: "USD",
  current: "50.00",
  target: "40.00",
  warnings: [],
  refused: null,
  ...over,
})
const applicableOf = (id: string, target = "40.00") => ({
  id,
  change: { kind: "budget", amount: target },
  expected: "50.00",
})

describe("operationOf", () => {
  const draft = (over: Partial<BulkEditDraft>): BulkEditDraft => ({
    ...EMPTY_BULK_EDIT_DRAFT,
    ...over,
  })

  test("is null until what was typed is complete and valid, then the API's operation", () => {
    expect(operationOf(draft({ kind: "rename" }))).toBeNull()
    expect(
      operationOf(draft({ kind: "rename", template: "Q1 - {name}" })),
    ).toEqual({
      kind: "rename",
      template: "Q1 - {name}",
    })
    expect(
      operationOf(draft({ kind: "findReplace", find: "", replace: "x" })),
    ).toBeNull()
    expect(operationOf(draft({ kind: "setBudget", amount: "12,5" }))).toBeNull()
    expect(operationOf(draft({ kind: "setBudget", amount: "12.50" }))).toEqual({
      kind: "setBudget",
      amount: "12.50",
    })
    expect(
      operationOf(draft({ kind: "changeBudgetPercent", percent: "-95" })),
    ).toBeNull()
    expect(
      operationOf(draft({ kind: "changeBudgetPercent", percent: "-20" })),
    ).toEqual({
      kind: "changeBudgetPercent",
      percent: "-20",
    })
    expect(
      operationOf(draft({ kind: "shiftEnd", days: "0", hours: "" })),
    ).toBeNull()
    expect(operationOf(draft({ kind: "shiftEnd", days: "1.5" }))).toBeNull()
    expect(
      operationOf(draft({ kind: "shiftStart", days: "-1", hours: "2" })),
    ).toEqual({
      kind: "shiftSchedule",
      edge: "start",
      days: -1,
      hours: 2,
    })
  })
})

describe("bulk edit dialog", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async (node: ReactNode) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>{node}</QueryClientProvider>,
      ),
    )
    await act(async () => undefined)
  }
  const type = (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setter?.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  const pick = (select: HTMLSelectElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )?.set
    act(() => {
      setter?.call(select, value)
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }
  const button = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(label),
    )
  const click = async (target: Element | undefined) => {
    act(() => {
      target?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await act(async () => undefined)
  }
  const open = () =>
    render(
      <AdsEntityBulkEditDialog
        ids={["1", "2"]}
        leftOut={1}
        level="adSet"
        onOpenChange={() => undefined}
        workspaceId="ws-1"
      />,
    )
  const check = async () => {
    pick(
      document.body.querySelector("select") as HTMLSelectElement,
      "changeBudgetPercent",
    )
    type(document.body.querySelector("input") as HTMLInputElement, "-20")
    await click(button("ads.entity.bulkEdit.check"))
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.stubGlobal("PointerEvent", MouseEvent)
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    markApplyAnswered(unansweredApplyKeyOf("ws-1", "adSet", ["1", "2"]))
    markApplyAnswered(unansweredApplyKeyOf("ws-1", "adSet", ["1"]))
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  test("Check stays off until the operation is complete; while it loads only a skeleton shows; then each row with its refusal", async () => {
    let finish: (value: unknown) => void = () => undefined
    mocks.preview.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    await open()

    expect(
      (button("ads.entity.bulkEdit.check") as HTMLButtonElement).disabled,
    ).toBe(true)
    await check()
    expect(
      document.body.querySelector("[data-testid=bulk-edit-loading]"),
    ).not.toBeNull()
    expect(document.body.textContent).not.toContain(
      "ads.entity.bulkEdit.nothing",
    )

    await act(async () =>
      finish({
        rows: [
          row("1"),
          row("2", { target: null, refused: "budgetOnCampaign" }),
        ],
        applicable: [applicableOf("1")],
        previewToken: "token-1",
        expiresInSeconds: 600,
      }),
    )
    await act(async () => undefined)

    expect(mocks.preview.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "ws-1",
      network: "meta",
      level: "adSet",
      ids: ["1", "2"],
      operation: { kind: "changeBudgetPercent", percent: "-20" },
    })
    expect(
      document.body.querySelector("[data-testid=bulk-edit-loading]"),
    ).toBeNull()
    expect(document.body.textContent).toContain("Set 1")
    expect(document.body.textContent).toContain(
      "ads.entityChange.code.budgetOnCampaign",
    )
    expect(document.body.textContent).toContain('"count":1')
    // On a phone each row is a card with its own now/new/note, and the four-column table is hidden.
    const cards = Array.from(
      document.body.querySelectorAll("ul.sm\\:hidden > li"),
    )
    expect(cards).toHaveLength(2)
    expect(cards[0]?.textContent).toContain("Set 1")
    expect(cards[0]?.textContent).toContain("ads.entity.bulkEdit.columnNow")
    expect(cards[0]?.textContent).toContain("ads.entity.bulkEdit.columnNew")
    expect(cards[1]?.getAttribute("data-refused")).toBe("budgetOnCampaign")
    expect(cards[1]?.textContent).toContain(
      "ads.entityChange.code.budgetOnCampaign",
    )
    expect(
      document.body.querySelector("table.hidden.sm\\:table"),
    ).not.toBeNull()
    expect(
      (button("ads.entity.bulkEdit.apply") as HTMLButtonElement).disabled,
    ).toBe(false)
  })

  test("a spend warning needs the confirmation before Apply, which sends the preview's rows and token with one key and shows each answer", async () => {
    mocks.preview.mockResolvedValue({
      rows: [row("1", { warnings: ["overRatio"], target: "150.00" }), row("2")],
      applicable: [applicableOf("1", "150.00"), applicableOf("2")],
      previewToken: "token-2",
      expiresInSeconds: 600,
    })
    mocks.apply.mockResolvedValue({
      results: [
        {
          id: "1",
          field: "budget",
          period: "daily",
          adAccountId: "act_1",
          before: "50.00",
          after: "150.00",
          outcome: "updated",
        },
        {
          id: "2",
          field: "budget",
          period: "daily",
          adAccountId: "act_1",
          before: "50.00",
          after: null,
          outcome: "rejected",
          code: "stale",
        },
      ],
    })
    await open()
    await check()

    const apply = () => button("ads.entity.bulkEdit.apply") as HTMLButtonElement
    expect(apply().disabled).toBe(true)
    await click(document.body.querySelector("[role=checkbox]") ?? undefined)
    expect(apply().disabled).toBe(false)
    await click(apply())

    expect(mocks.apply).toHaveBeenCalledTimes(1)
    expect(mocks.apply.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "ws-1",
      network: "meta",
      level: "adSet",
      rows: [applicableOf("1", "150.00"), applicableOf("2")],
      previewToken: "token-2",
      confirmSpend: true,
      idempotencyKey: expect.any(String),
    })
    expect(document.body.querySelector("[role=status]")?.textContent).toContain(
      "ads.entity.bulkEdit.saved",
    )
    expect(document.body.textContent).toContain(
      "ads.entityChange.result.updated",
    )
    expect(document.body.textContent).toContain("ads.entityChange.code.stale")
  })

  test("a failed Apply keeps the same key for the retry, so it can only replay, never change twice", async () => {
    mocks.preview.mockResolvedValue({
      rows: [row("1")],
      applicable: [applicableOf("1")],
      previewToken: "token-3",
      expiresInSeconds: 600,
    })
    mocks.apply.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
      results: [
        {
          id: "1",
          field: "budget",
          period: "daily",
          adAccountId: "act_1",
          before: "50.00",
          after: "40.00",
          outcome: "updated",
        },
      ],
    })
    await open()
    await check()

    await click(button("ads.entity.bulkEdit.apply"))
    expect(document.body.textContent).toContain("ads.entityChange.failed")
    await click(button("ads.entity.bulkEdit.apply"))

    const [first, second] = mocks.apply.mock.calls.map(
      ([body]) => body.idempotencyKey,
    )
    expect(first).toBe(second)
    expect(mocks.apply.mock.calls[1]?.[0].confirmSpend).toBeUndefined()
  })

  test("closing after a lost answer and reopening resumes the same rows, token and key, and offers no new preview", async () => {
    mocks.preview.mockResolvedValue({
      rows: [row("1"), row("2")],
      applicable: [applicableOf("1"), applicableOf("2")],
      previewToken: "token-5",
      expiresInSeconds: 600,
    })
    mocks.apply.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
      results: [
        {
          id: "1",
          field: "budget",
          period: "daily",
          adAccountId: "act_1",
          before: "50.00",
          after: "40.00",
          outcome: "updated",
        },
        {
          id: "2",
          field: "budget",
          period: "daily",
          adAccountId: "act_1",
          before: "50.00",
          after: "40.00",
          outcome: "updated",
        },
      ],
    })
    await open()
    await check()
    await click(button("ads.entity.bulkEdit.apply"))
    expect(button("ads.entity.bulkEdit.back")).toBeUndefined()

    act(() => root.unmount())
    root = createRoot(container)
    await open()

    expect(mocks.preview).toHaveBeenCalledTimes(1)
    await click(button("ads.entity.bulkEdit.apply"))
    const [first, second] = mocks.apply.mock.calls.map(([body]) => body)
    expect(second.previewToken).toBe("token-5")
    expect(second.idempotencyKey).toBe(first.idempotencyKey)
    expect(document.body.querySelector("[role=status]")).not.toBeNull()
  })

  test("the dialog cannot be closed while the apply runs, and an unknown outcome is counted apart from the unchanged ones", async () => {
    mocks.preview.mockResolvedValue({
      rows: [row("1"), row("2")],
      applicable: [applicableOf("1"), applicableOf("2")],
      previewToken: "token-4",
      expiresInSeconds: 600,
    })
    let finish: (value: unknown) => void = () => undefined
    mocks.apply.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const onOpenChange = vi.fn()
    await render(
      <AdsEntityBulkEditDialog
        ids={["1", "2"]}
        leftOut={0}
        level="adSet"
        onOpenChange={onOpenChange}
        workspaceId="ws-1"
      />,
    )
    await check()
    await click(button("ads.entity.bulkEdit.apply"))

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      )
    })
    expect(onOpenChange).not.toHaveBeenCalled()

    await act(async () =>
      finish({
        results: [
          {
            id: "1",
            field: "budget",
            period: "daily",
            adAccountId: "act_1",
            before: "50.00",
            after: "40.00",
            outcome: "updated",
          },
          {
            id: "2",
            field: "budget",
            period: "daily",
            adAccountId: "act_1",
            before: "50.00",
            after: null,
            outcome: "unverified",
            code: "writeUnconfirmed",
          },
        ],
      }),
    )
    await act(async () => undefined)

    const summary =
      document.body.querySelector("[role=status]")?.textContent ?? ""
    expect(summary).toContain("ads.entity.bulkEdit.unverified")
    expect(summary).toContain('"count":1')
  })

  test("when nothing can be applied there is no Apply and the notes say so", async () => {
    mocks.preview.mockResolvedValue({
      rows: [row("1", { target: null, refused: "invalidTarget" })],
      applicable: [],
      previewToken: null,
      expiresInSeconds: null,
    })
    await open()
    await check()

    expect(document.body.textContent).toContain("ads.entity.bulkEdit.nothing")
    expect(
      (button("ads.entity.bulkEdit.apply") as HTMLButtonElement).disabled,
    ).toBe(true)
  })
})
