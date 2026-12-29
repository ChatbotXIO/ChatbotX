// @vitest-environment jsdom

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsEntityDeleteDialog } from "@/features/ads/components/ads-entity-delete-dialog"
import { AdsEntityDuplicateDialog } from "@/features/ads/components/ads-entity-duplicate-dialog"
import { AdsEntityRowActions } from "@/features/ads/components/ads-entity-row-actions"
import { AdsHistoryViewerProvider } from "@/features/ads/components/ads-history-viewer"

// The delete (type the name, the token of the preview, the answer in words) and
// the duplicate (always paused, deep copy only up to Meta's three ads) of one
// Campaigns row, and who sees their menu entries.
const mocks = vi.hoisted(() => ({
  previewDelete: vi.fn(),
  remove: vi.fn(),
  duplicate: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      listCampaignTree: { key: () => ["adsAPI", "listCampaignTree"] },
      listChanges: { key: () => ["adsAPI", "listChanges"] },
      listStagedChanges: { key: () => ["adsAPI", "listStagedChanges"] },
      stageChange: {
        mutationOptions: (options: object = {}) => ({
          ...options,
          mutationFn: vi.fn(),
        }),
      },
      previewDeleteEntity: {
        mutationOptions: () => ({ mutationFn: mocks.previewDelete }),
      },
      deleteEntity: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.remove,
        }),
      },
      duplicateEntity: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.duplicate,
        }),
      },
    },
  },
}))

const rowOf = (over: Partial<CampaignTreeRow> = {}) =>
  ({
    id: "1",
    level: "campaign",
    network: "meta",
    key: "100",
    name: "Spring sale",
    presence: "listed",
    account: { adAccountId: "act_1", name: "Shop", currency: "USD" },
    childCounts: { adSets: 2, ads: 3 },
    settings: null,
    ...over,
  }) as unknown as CampaignTreeRow

const PREVIEW = {
  id: "100",
  adAccountId: "act_1",
  name: "Spring sale",
  childCounts: { adSets: 2, ads: 3 },
  refused: null,
  previewToken: "token-1",
  expiresInSeconds: 600,
}

describe("structure dialogs", () => {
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
  const button = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(label),
    )

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.stubGlobal("PointerEvent", MouseEvent)
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    mocks.previewDelete.mockResolvedValue(PREVIEW)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  describe("delete", () => {
    test("reads the object when it opens, says what goes with it and deletes only after the name is typed, with the preview's token", async () => {
      mocks.remove.mockResolvedValue({
        result: { id: "100", outcome: "deleted", adAccountId: "act_1" },
      })
      await render(
        <AdsEntityDeleteDialog
          onOpenChange={() => undefined}
          row={rowOf()}
          workspaceId="ws-1"
        />,
      )

      expect(mocks.previewDelete).toHaveBeenCalledTimes(1)
      expect(mocks.previewDelete.mock.calls[0]?.[0]).toMatchObject({
        workspaceId: "ws-1",
        network: "meta",
        level: "campaign",
        id: "100",
      })
      expect(
        document.body.querySelector('[data-testid="delete-inside"]')
          ?.textContent,
      ).toContain("ads.entityStructure.delete.insideCampaign")
      expect(document.body.textContent).toContain(
        "ads.entityStructure.delete.insideAll",
      )
      const deleteButton = button("ads.entityStructure.delete.confirm")
      expect(deleteButton?.disabled).toBe(true)

      type(
        document.body.querySelector<HTMLInputElement>(
          "input",
        ) as HTMLInputElement,
        "Spring",
      )
      expect(button("ads.entityStructure.delete.confirm")?.disabled).toBe(true)
      type(
        document.body.querySelector<HTMLInputElement>(
          "input",
        ) as HTMLInputElement,
        "Spring sale",
      )
      expect(button("ads.entityStructure.delete.confirm")?.disabled).toBe(false)
      await act(async () =>
        button("ads.entityStructure.delete.confirm")?.click(),
      )

      expect(mocks.remove).toHaveBeenCalledTimes(1)
      expect(mocks.remove.mock.calls[0]?.[0]).toMatchObject({
        id: "100",
        previewToken: "token-1",
      })
      expect(document.body.textContent).toContain(
        "ads.entityStructure.delete.deleted",
      )
    })

    test("a refused preview shows its reason and offers no delete", async () => {
      mocks.previewDelete.mockResolvedValue({
        ...PREVIEW,
        refused: "notFound",
        previewToken: null,
      })
      await render(
        <AdsEntityDeleteDialog
          onOpenChange={() => undefined}
          row={rowOf()}
          workspaceId="ws-1"
        />,
      )

      expect(document.body.textContent).toContain(
        "ads.entityChange.code.notFound",
      )
      expect(button("ads.entityStructure.delete.confirm")).toBeUndefined()
    })

    test("an answer that cannot be confirmed says to look in the ad network", async () => {
      mocks.remove.mockResolvedValue({
        result: {
          id: "100",
          outcome: "unverified",
          adAccountId: "act_1",
          code: "writeUnconfirmed",
        },
      })
      await render(
        <AdsEntityDeleteDialog
          onOpenChange={() => undefined}
          row={rowOf()}
          workspaceId="ws-1"
        />,
      )
      type(
        document.body.querySelector<HTMLInputElement>(
          "input",
        ) as HTMLInputElement,
        "Spring sale",
      )
      await act(async () =>
        button("ads.entityStructure.delete.confirm")?.click(),
      )

      expect(document.body.textContent).toContain(
        "ads.entityStructure.delete.unverified",
      )
    })
  })

  describe("delete of what has nothing inside, or nothing synced yet", () => {
    test("a campaign with no synced children still says everything inside goes; an ad has no such note", async () => {
      mocks.previewDelete.mockResolvedValue({
        ...PREVIEW,
        childCounts: { adSets: 0, ads: 0 },
      })
      await render(
        <AdsEntityDeleteDialog
          onOpenChange={() => undefined}
          row={rowOf()}
          workspaceId="ws-1"
        />,
      )
      expect(document.body.textContent).toContain(
        "ads.entityStructure.delete.insideAll",
      )
      expect(document.body.textContent).not.toContain(
        "ads.entityStructure.delete.insideCampaign",
      )

      act(() => root.unmount())
      root = createRoot(container)
      mocks.previewDelete.mockResolvedValue({
        ...PREVIEW,
        childCounts: null,
      })
      await render(
        <AdsEntityDeleteDialog
          onOpenChange={() => undefined}
          row={rowOf({ level: "ad", childCounts: null })}
          workspaceId="ws-1"
        />,
      )
      expect(document.body.textContent).not.toContain(
        "ads.entityStructure.delete.insideAll",
      )
    })

    test("both calls carry the key the dialog made, so a retry replays", async () => {
      mocks.remove.mockResolvedValue({
        result: { id: "100", outcome: "deleted", adAccountId: "act_1" },
      })
      await render(
        <AdsEntityDeleteDialog
          onOpenChange={() => undefined}
          row={rowOf()}
          workspaceId="ws-1"
        />,
      )
      type(
        document.body.querySelector<HTMLInputElement>(
          "input",
        ) as HTMLInputElement,
        "Spring sale",
      )
      await act(async () =>
        button("ads.entityStructure.delete.confirm")?.click(),
      )

      expect(mocks.remove.mock.calls[0]?.[0]).toMatchObject({
        idempotencyKey: expect.any(String),
      })
    })
  })

  describe("duplicate", () => {
    test("says the copy is paused and sends no deep copy unless it is asked for", async () => {
      mocks.duplicate.mockResolvedValue({
        result: {
          id: "100",
          outcome: "created",
          adAccountId: "act_1",
          copyId: "900",
        },
      })
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={rowOf({ childCounts: { adSets: 1, ads: 2 } })}
          workspaceId="ws-1"
        />,
      )

      expect(document.body.textContent).toContain(
        "ads.entityStructure.duplicate.paused",
      )
      await act(async () =>
        button("ads.entityStructure.duplicate.confirm")?.click(),
      )

      expect(mocks.duplicate).toHaveBeenCalledTimes(1)
      expect(mocks.duplicate.mock.calls[0]?.[0]).not.toHaveProperty("deepCopy")
      // The key of the dialog: pressing again after a lost answer replays, never copies twice.
      expect(mocks.duplicate.mock.calls[0]?.[0]).toMatchObject({
        idempotencyKey: expect.any(String),
      })
      expect(document.body.textContent).toContain(
        "ads.entityStructure.duplicate.created",
      )
    })

    test("a deep copy is sent only when ticked, and not offered above Meta's three ads", async () => {
      mocks.duplicate.mockResolvedValue({
        result: {
          id: "100",
          outcome: "created",
          adAccountId: "act_1",
          copyId: "9",
        },
      })
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={rowOf({ childCounts: { adSets: 1, ads: 3 } })}
          workspaceId="ws-1"
        />,
      )
      await act(async () =>
        document.body.querySelector<HTMLElement>('[role="checkbox"]')?.click(),
      )
      await act(async () =>
        button("ads.entityStructure.duplicate.confirm")?.click(),
      )
      expect(mocks.duplicate.mock.calls[0]?.[0]).toMatchObject({
        deepCopy: true,
      })

      act(() => root.unmount())
      root = createRoot(container)
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={rowOf({ childCounts: { adSets: 2, ads: 4 } })}
          workspaceId="ws-1"
        />,
      )
      expect(document.body.textContent).toContain(
        "ads.entityStructure.duplicate.deepCopyTooLarge",
      )
      expect(
        document.body
          .querySelector('[role="checkbox"]')
          ?.getAttribute("aria-disabled") ??
          document.body
            .querySelector('[role="checkbox"]')
            ?.hasAttribute("disabled"),
      ).toBeTruthy()
    })

    test("a lost answer says a copy may exist, and asking again later (even in a new dialog) uses the same key, so it cannot copy twice", async () => {
      mocks.duplicate.mockRejectedValueOnce(new Error("network"))
      const row = rowOf({ key: "555", childCounts: { adSets: 0, ads: 0 } })
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={row}
          workspaceId="ws-1"
        />,
      )
      await act(async () =>
        button("ads.entityStructure.duplicate.confirm")?.click(),
      )
      expect(document.body.textContent).toContain(
        "ads.entityStructure.duplicate.noAnswer",
      )
      const firstKey = mocks.duplicate.mock.calls[0]?.[0]?.idempotencyKey

      // The dialog was closed and opened again.
      act(() => root.unmount())
      root = createRoot(container)
      mocks.duplicate.mockResolvedValue({
        result: {
          id: "555",
          outcome: "created",
          adAccountId: "act_1",
          copyId: "9",
        },
      })
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={row}
          workspaceId="ws-1"
        />,
      )
      await act(async () =>
        button("ads.entityStructure.duplicate.confirm")?.click(),
      )
      expect(mocks.duplicate.mock.calls[1]?.[0]?.idempotencyKey).toBe(firstKey)

      // An answer ends the operation: the next copy of the same object is a new one.
      act(() => root.unmount())
      root = createRoot(container)
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={row}
          workspaceId="ws-1"
        />,
      )
      await act(async () =>
        button("ads.entityStructure.duplicate.confirm")?.click(),
      )
      expect(mocks.duplicate.mock.calls[2]?.[0]?.idempotencyKey).not.toBe(
        firstKey,
      )
    })

    test("an ad has nothing inside to copy: no checkbox", async () => {
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={rowOf({ level: "ad", childCounts: null })}
          workspaceId="ws-1"
        />,
      )

      expect(document.body.querySelector('[role="checkbox"]')).toBeNull()
    })

    test("a copy that cannot be confirmed says to check Ads Manager", async () => {
      mocks.duplicate.mockResolvedValue({
        result: {
          id: "100",
          outcome: "unverified",
          adAccountId: "act_1",
          copyId: null,
          code: "writeUnconfirmed",
        },
      })
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={rowOf()}
          workspaceId="ws-1"
        />,
      )
      await act(async () =>
        button("ads.entityStructure.duplicate.confirm")?.click(),
      )

      expect(document.body.textContent).toContain(
        "ads.entityStructure.duplicate.unverified",
      )
    })
  })

  describe("TikTok copy task", () => {
    test("a campaign copy is sent with what is inside and its accepted answer says the copy is being made", async () => {
      mocks.duplicate.mockResolvedValue({
        result: {
          id: "100",
          outcome: "accepted",
          adAccountId: "700",
          copyId: null,
          taskId: "task-9",
        },
      })
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={rowOf({ network: "tiktok", level: "campaign" })}
          workspaceId="ws-1"
        />,
      )

      // The task always carries the campaign's content: no checkbox, a note says so.
      expect(document.body.querySelector('[role="checkbox"]')).toBeNull()
      expect(document.body.textContent).toContain(
        "ads.entityStructure.duplicate.pausedTask",
      )
      await act(async () =>
        button("ads.entityStructure.duplicate.confirm")?.click(),
      )

      expect(mocks.duplicate.mock.calls[0]?.[0]).toMatchObject({
        network: "tiktok",
        deepCopy: true,
      })
      expect(document.body.textContent).toContain(
        "ads.entityStructure.duplicate.accepted",
      )
    })

    test("a campaign type TikTok does not copy says so", async () => {
      mocks.duplicate.mockResolvedValue({
        result: {
          id: "100",
          outcome: "rejected",
          adAccountId: "700",
          copyId: null,
          code: "copyNotAvailable",
        },
      })
      await render(
        <AdsEntityDuplicateDialog
          onOpenChange={() => undefined}
          row={rowOf({ network: "tiktok", level: "campaign" })}
          workspaceId="ws-1"
        />,
      )
      await act(async () =>
        button("ads.entityStructure.duplicate.confirm")?.click(),
      )

      expect(document.body.textContent).toContain(
        "ads.entityChange.code.copyNotAvailable",
      )
    })
  })

  describe("the row menu", () => {
    const openMenu = async (canSeeActors: boolean) => {
      await render(
        <AdsHistoryViewerProvider value={{ canSeeActors, me: "u1" }}>
          <AdsEntityRowActions
            bid={false}
            budget={false}
            canDelete
            duplicate
            endTime={false}
            row={rowOf()}
            spendCap={false}
            startTime={false}
            workspaceId="ws-1"
          />
        </AdsHistoryViewerProvider>,
      )
      await act(async () =>
        container.querySelector<HTMLElement>("button")?.click(),
      )
    }

    test("a member who manages ads can duplicate but not delete", async () => {
      await openMenu(false)

      expect(document.body.textContent).toContain(
        "ads.entityStructure.menu.duplicate",
      )
      expect(document.body.textContent).not.toContain(
        "ads.entityStructure.menu.delete",
      )
    })

    test("a workspace superAdmin can also delete", async () => {
      await openMenu(true)

      expect(document.body.textContent).toContain(
        "ads.entityStructure.menu.delete",
      )
    })
  })
})
