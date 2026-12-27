// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

// The "Waiting for approval" card and the approval policy card (Stage 3 PR 21):
// a skeleton only while loading, nothing when there is nothing to show, an
// approve button only for someone who may decide, a withdraw button for the
// proposer, and what the click sends. Queries and mutations are faked.
const state = vi.hoisted(() => ({
  list: { data: undefined as unknown, isError: false },
  closed: { data: { items: [] } as unknown, isError: false },
  policy: { data: undefined as unknown, isError: false },
  decide: vi.fn(),
  save: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }),
  useLocale: () => "en",
}))
vi.mock("sonner", () => ({
  toast: {
    error: state.toastError,
    success: state.toastSuccess,
    warning: state.toastWarning,
  },
}))
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: (options: { queryKey: [string, { mine?: boolean }?] }) => {
    if (options.queryKey[0] === "list") {
      return options.queryKey[1]?.mine ? state.closed : state.list
    }
    return state.policy
  },
  useMutation: (options: { mutationKey: string[] }) => ({
    isPending: false,
    mutateAsync: options.mutationKey[0] === "decide" ? state.decide : vi.fn(),
    mutate: options.mutationKey[0] === "save" ? state.save : vi.fn(),
  }),
}))
vi.mock("@/lib/orpc/query", () => {
  const key = (name: string) => () => [name]
  const queryOptions =
    (name: string) => (options?: { input?: Record<string, unknown> }) => ({
      queryKey: [name, options?.input],
    })
  const mutationOptions = (name: string) => () => ({ mutationKey: [name] })
  return {
    orpc: {
      adsAPI: {
        listStagedChanges: {
          key: key("list"),
          queryOptions: queryOptions("list"),
        },
        getApprovalPolicy: {
          key: key("policy"),
          queryOptions: queryOptions("policy"),
        },
        decideStagedChange: { mutationOptions: mutationOptions("decide") },
        setApprovalPolicy: { mutationOptions: mutationOptions("save") },
        listCampaignTree: { key: key("tree") },
        listChanges: { key: key("changes") },
      },
    },
  }
})

import { AdsApprovalPolicyCard } from "@/features/ads/components/ads-approval-policy-card"
import { AdsStagedChangesCard } from "@/features/ads/components/ads-staged-changes-card"

const staged = (patch: Record<string, unknown> = {}) => ({
  id: "1",
  operation: "updateEntity",
  category: "money",
  network: "meta",
  level: "adSet",
  input: { id: "200", change: { kind: "budget", amount: "60" } },
  objects: [{ id: "200", name: null, currency: null }],
  state: "pending",
  proposedByYou: false,
  canDecide: true,
  createdAt: "2026-12-27T00:00:00.000Z",
  expiresAt: "2027-01-03T00:00:00.000Z",
  decidedAt: null,
  resultCode: null,
  result: null,
  resultRequestId: null,
  ...patch,
})

describe("approvals UI", () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    state.list = { data: undefined, isError: false }
    state.closed = { data: { items: [] }, isError: false }
    state.policy = { data: undefined, isError: false }
    state.decide.mockReset().mockResolvedValue({
      id: "1",
      state: "applied",
      result: { result: { outcome: "updated" } },
      resultCode: null,
      refused: null,
    })
    state.save.mockReset()
    state.toastError.mockReset()
    state.toastSuccess.mockReset()
    state.toastWarning.mockReset()
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  const renderList = () =>
    act(async () => root.render(<AdsStagedChangesCard workspaceId="1" />))
  const click = (label: string) =>
    act(() => {
      for (const button of Array.from(container.querySelectorAll("button"))) {
        if (button.textContent === label) {
          button.click()
        }
      }
    })

  test("while loading only a skeleton is drawn, never the list or its title", async () => {
    await renderList()

    expect(container.querySelector("[aria-busy='true']")).not.toBeNull()
    expect(container.textContent).not.toContain("ads.approvals.title")
  })

  test("nothing is drawn when nothing waits and nothing of the member's own has closed", async () => {
    state.list = { data: { items: [] }, isError: false }

    await renderList()

    expect(container.innerHTML).toBe("")
  })

  test("the member's own closed change is shown with how it ended, without buttons", async () => {
    state.list = { data: { items: [] }, isError: false }
    state.closed = {
      data: {
        items: [
          staged({
            state: "failed",
            proposedByYou: true,
            canDecide: false,
            resultCode: "stale",
          }),
        ],
      },
      isError: false,
    }

    await renderList()

    expect(container.textContent).toContain("ads.approvals.state.failed")
    expect(container.querySelectorAll("button")).toHaveLength(0)
  })

  test("a bulk change lists what each object gets, and a turn-on lists its ids", async () => {
    state.list = {
      data: {
        items: [
          staged({
            id: "1",
            operation: "bulkUpdateEntities",
            input: {
              rows: [
                { id: "200", change: { kind: "budget", amount: "60" } },
                { id: "201", change: { kind: "rename", name: "New" } },
              ],
            },
          }),
          staged({
            id: "2",
            operation: "updateEntityStatus",
            input: { ids: ["300", "301"], status: "active" },
          }),
        ],
      },
      isError: false,
    }

    await renderList()

    const text = container.textContent ?? ""
    expect(text).toContain("ads.approvals.change.budget")
    expect(text).toContain("ads.approvals.change.rename")
    expect(text).toContain("300, 301")
  })

  test("a change names the objects we hold and shows amounts in their account's currency", async () => {
    state.list = {
      data: {
        items: [
          staged({
            objects: [{ id: "200", name: "Spring sale", currency: "USD" }],
          }),
          staged({
            id: "2",
            operation: "updateEntityStatus",
            input: { ids: ["300", "301"], status: "active" },
            objects: [
              { id: "300", name: "Launch", currency: "VND" },
              { id: "301", name: null, currency: null },
            ],
          }),
        ],
      },
      isError: false,
    }

    await renderList()

    const text = container.textContent ?? ""
    expect(text).toContain('"amount":"$60.00"')
    // The budget line carries the label as its `id` value (escaped inside that line's values).
    expect(text).toContain(
      String.raw`"id":"ads.approvals.objectLabel {\"name\":\"Spring sale\",\"id\":\"200\"}"`,
    )
    expect(text).toContain(
      'ads.approvals.objectLabel {"name":"Launch","id":"300"}, 301',
    )
  })

  test("a change the spend guard held for confirmation says why, and its next approve confirms the spend", async () => {
    state.list = {
      data: { items: [staged({ resultCode: "confirmSpendRequired" })] },
      isError: false,
    }

    await renderList()
    await click("ads.approvals.approveConfirm")

    expect(state.decide).toHaveBeenCalledWith({
      workspaceId: "1",
      id: "1",
      decision: "approve",
      confirmSpend: true,
    })
  })

  test("the first approve of a raise the spend guard holds asks for the confirmation, not an error", async () => {
    state.list = { data: { items: [staged()] }, isError: false }
    state.decide.mockResolvedValue({
      id: "1",
      state: "pending",
      result: null,
      resultCode: "confirmSpendRequired",
      refused: null,
    })

    await renderList()
    await click("ads.approvals.approve")

    expect(state.toastWarning).toHaveBeenCalledWith(
      "ads.approvals.spendConfirmNeeded",
    )
    expect(state.toastError).not.toHaveBeenCalled()
  })

  test("a write that only partly went through is not announced as a success", async () => {
    state.list = { data: { items: [staged()] }, isError: false }
    state.decide.mockResolvedValue({
      id: "1",
      state: "applied",
      result: { results: [{ outcome: "updated" }, { outcome: "rejected" }] },
      resultCode: null,
      refused: null,
    })

    await renderList()
    await click("ads.approvals.approve")

    expect(state.toastWarning).toHaveBeenCalledWith(
      "ads.approvals.appliedPartly",
    )
    expect(state.toastSuccess).not.toHaveBeenCalled()
  })

  test("someone else's waiting change can be approved or rejected; the first approve does not confirm any spend", async () => {
    state.list = { data: { items: [staged()] }, isError: false }

    await renderList()
    await click("ads.approvals.approve")

    expect(container.textContent).toContain("ads.approvals.change.budget")
    expect(container.textContent).toContain("ads.approvals.reject")
    expect(state.decide).toHaveBeenCalledWith({
      workspaceId: "1",
      id: "1",
      decision: "approve",
    })
    expect(state.toastSuccess).toHaveBeenCalledWith("ads.approvals.applied")
  })

  test("the proposer sees its own change with only Withdraw; a member who may not decide sees no button", async () => {
    state.list = {
      data: {
        items: [
          staged({ id: "1", proposedByYou: true, canDecide: false }),
          staged({ id: "2", canDecide: false }),
        ],
      },
      isError: false,
    }

    await renderList()

    const buttons = Array.from(container.querySelectorAll("button")).map(
      (button) => button.textContent,
    )
    expect(buttons).toEqual(["ads.approvals.withdraw"])
  })

  test("a refused decision says why and shows no success", async () => {
    state.list = { data: { items: [staged()] }, isError: false }
    state.decide.mockResolvedValue({
      id: "1",
      state: null,
      result: null,
      resultCode: null,
      refused: "alreadyDecided",
    })

    await renderList()
    await click("ads.approvals.approve")

    expect(state.toastError).toHaveBeenCalledWith(
      "ads.approvals.refused.alreadyDecided",
    )
    expect(state.toastSuccess).not.toHaveBeenCalled()
  })

  test("the policy form starts from what is saved and sends the ticked kinds", async () => {
    state.policy = { data: { requiredFor: ["money"] }, isError: false }

    await act(async () =>
      root.render(<AdsApprovalPolicyCard workspaceId="1" />),
    )
    act(() => {
      container.querySelector("form")?.requestSubmit()
    })

    expect(state.save).toHaveBeenCalledWith({
      workspaceId: "1",
      requiredFor: ["money"],
    })
  })

  test("the policy card shows a skeleton while it loads", async () => {
    await act(async () =>
      root.render(<AdsApprovalPolicyCard workspaceId="1" />),
    )

    expect(container.querySelector("[aria-busy='true']")).not.toBeNull()
    expect(container.querySelector("form")).toBeNull()
  })
})
