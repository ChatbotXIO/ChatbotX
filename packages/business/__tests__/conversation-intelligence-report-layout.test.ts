import { beforeEach, expect, test, vi } from "vitest"

const store = vi.hoisted(() => ({
  row: undefined as
    | undefined
    | {
        workspaceId: string
        order: string[]
        hidden: string[]
        colors: { outcomes: object; sentiments: object }
        version: number
        updatedById: string | null
        updatedAt: Date
      },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  intelligenceReportLayoutRepository: {
    get: () => Promise.resolve(store.row),
    save: (
      workspaceId: string,
      expectedVersion: number,
      values: Omit<NonNullable<typeof store.row>, "version" | "updatedAt">,
    ) => {
      if ((store.row?.version ?? 0) !== expectedVersion) {
        return Promise.resolve(undefined)
      }
      store.row = {
        ...values,
        workspaceId,
        version: expectedVersion + 1,
        updatedAt: new Date(),
      }
      return Promise.resolve(store.row)
    },
  },
}))

import { intelligenceReportLayouts } from "../src/conversation-intelligence/report-layout"

const save = {
  workspaceId: "1",
  actorUserId: "7",
  colors: { outcomes: { RESOLVED: "#00AA00" }, sentiments: {} },
} as const
beforeEach(() => {
  store.row = undefined
})
test("without a saved layout every member sees the default, with C7 and C8 hidden", async () => {
  const layout = await intelligenceReportLayouts.get("1")
  expect(layout.version).toBe(0)
  expect(layout.hidden).toEqual(["C7", "C8"])
  expect(layout.order).toHaveLength(28)
  expect(layout.colors).toEqual({ outcomes: {}, sentiments: {} })
})
test("a save completes the order, is shared, and a stale version conflicts with the current layout", async () => {
  const first = await intelligenceReportLayouts.update({
    ...save,
    expectedVersion: 0,
    order: ["O2", "O1"],
    hidden: ["I9"],
  })
  expect(first.conflict).toBe(false)
  expect(first.layout.order.slice(0, 3)).toEqual(["O2", "O1", "O3"])
  expect(first.layout.order).toHaveLength(28)
  // Another member reads the same layout.
  expect((await intelligenceReportLayouts.get("1")).hidden).toEqual(["I9"])
  const stale = await intelligenceReportLayouts.update({
    ...save,
    actorUserId: "8",
    expectedVersion: 0,
    order: [],
    hidden: [],
  })
  expect(stale).toMatchObject({
    conflict: true,
    layout: { version: 1, hidden: ["I9"] },
  })
})
test("restoring the default layout keeps colours, and restoring colours keeps the layout", async () => {
  await intelligenceReportLayouts.update({
    ...save,
    expectedVersion: 0,
    order: ["B4"],
    hidden: ["O1"],
  })
  const layout = await intelligenceReportLayouts.reset({
    workspaceId: "1",
    actorUserId: "7",
    expectedVersion: 1,
    scope: "layout",
  })
  expect(layout.layout).toMatchObject({
    hidden: ["C7", "C8"],
    colors: { outcomes: { RESOLVED: "#00AA00" } },
  })
  expect(layout.layout.order[0]).toBe("O1")
  const colors = await intelligenceReportLayouts.reset({
    workspaceId: "1",
    actorUserId: "7",
    expectedVersion: 2,
    scope: "colors",
  })
  expect(colors.layout).toMatchObject({
    hidden: ["C7", "C8"],
    colors: { outcomes: {}, sentiments: {} },
  })
})
