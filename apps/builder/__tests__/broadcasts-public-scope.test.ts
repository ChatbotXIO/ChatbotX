// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled: async () => true,
  channelHasContentSet: (channel: string) => channel === "messenger",
  resolveTemplateParamsFromContentSet: async (input: { entries: unknown[] }) =>
    input.entries.map(() => undefined),
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
  broadcastService: {
    list: vi.fn(),
    listAudience: vi.fn(),
    findByIdOrName: vi.fn(),
    listExistingIds: vi.fn(),
    listContactsPage: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateDraft: vi.fn(),
    scheduleDraft: vi.fn(),
    moveToDraft: vi.fn(),
    stopSending: vi.fn(),
    resumeSending: vi.fn(),
    resend: vi.fn(),
    cloneBroadcast: vi.fn(),
    softDeleteBroadcasts: vi.fn(),
  },
  broadcastRecurrenceService: {
    previewUpcoming: vi.fn(),
    listRunGroups: vi.fn(),
    listOccurrences: vi.fn(),
    setOccurrenceExcluded: vi.fn(),
  },
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited,
}))

vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))

vi.mock("@/env", () => ({ isCloud: () => true }))

// `@/orpc` also exports `authorizedAPI`, which pulls in the full better-auth
// stack via `authMiddleware` — irrelevant here and unsafe to initialize in a
// unit test. Same stub as workspace-token-scope-enforcement.test.ts.
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
}))

const { call } = await import("@orpc/server")
const { broadcastsPublicRouter } = await import(
  "../src/features/broadcasts/api/public"
)

const TOKEN = "cbx_ws_fixture"

const authResult = (scopes: string[] | null) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission: "full" as const, scopes },
})

// Exercises every procedure in the router, whose input/output shapes are
// all different.
const invoke = (procedure: unknown, input: unknown = {}) =>
  call(procedure as Parameters<typeof call>[0], input, {
    context: { headers: new Headers({ Authorization: `Bearer ${TOKEN}` }) },
  })

beforeEach(() => {
  vi.clearAllMocks()
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
})

describe("real router: broadcasts public API scope wiring", () => {
  test("a contacts-scoped token is denied the real GET /v1/broadcasts route with FORBIDDEN", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(invoke(broadcastsPublicRouter.list)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'broadcasts' scope",
    })
  })

  test("null scopes (unrestricted) passes the real GET /v1/broadcasts route", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    const { broadcastService } = await import("@chatbotx.io/business")
    vi.mocked(broadcastService.list).mockResolvedValue({
      data: [],
      pageCount: 1,
    } as never)

    await expect(invoke(broadcastsPublicRouter.list)).resolves.toMatchObject({
      data: [],
      pageCount: 1,
    })
  })

  // Every procedure the router exports must be built from
  // `workspaceTokenAuthAPIForScope("broadcasts")` — a route that forgot it
  // would either compile-fail (wrong base client) or, if built from an
  // unscoped client by mistake, silently accept a contacts-scoped token
  // here. Iterating every key means a newly added procedure is covered
  // automatically without a matching test being written by hand.
  const routeKeys = Object.keys(broadcastsPublicRouter) as Array<
    keyof typeof broadcastsPublicRouter
  >

  test.each(
    routeKeys,
  )("a contacts-scoped token is denied %s with FORBIDDEN", async (key) => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(
      invoke(broadcastsPublicRouter[key], { id: "b-1", idOrName: "b-1" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'broadcasts' scope",
    })
  })

  test("a read_only token is denied POST /v1/broadcasts before any service call", async () => {
    findWorkspaceByTokenHash.mockResolvedValue({
      workspace: { id: "ws-1", ownerId: "owner-1" },
      apiToken: {
        id: "token-1",
        permission: "read_only" as const,
        scopes: null,
      },
    })

    await expect(
      invoke(broadcastsPublicRouter.create, {
        channel: "whatsapp",
        flowId: "flow-1",
        subaction: "whatsappTemplateMessage",
        schedulesType: "now",
        schedulesAt: null,
        contactFilter: { operator: "and", conditions: [] },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })

    const { broadcastService } = await import("@chatbotx.io/business")
    expect(broadcastService.create).not.toHaveBeenCalled()
  })

  // Cross-workspace isolation: `workspaceId` must always come from the
  // authenticated token's `context.workspace.id`, never from client input —
  // even when the client's `id` path param names a resource in a different
  // workspace. These pin that down for the routes where a foreign id is
  // most likely to slip a guard (a broadcast id resolved to a row before a
  // status/existence check, per the plan's finding #5).
  describe("cross-workspace isolation: workspaceId always comes from the token", () => {
    beforeEach(() => {
      findWorkspaceByTokenHash.mockResolvedValue(
        authResult(null) /* unrestricted scope, full permission */,
      )
    })

    test("resend scopes to the token's workspace, not any workspace implied by the id", async () => {
      const { broadcastService } = await import("@chatbotx.io/business")
      vi.mocked(broadcastService.resend).mockResolvedValue({
        // Digit strings: the output schema validates bigint ids as int64.
        id: "1000001",
        name: "My broadcast (Resend)",
        status: "scheduled",
        schedulesType: "now",
        schedulesAt: new Date("2026-01-01T00:00:00.000Z"),
        flowId: "2000001",
        contactCount: 0,
        audienceRangeStart: null,
        audienceRangeEnd: null,
        sendRatePerMinute: null,
      } as never)

      await invoke(broadcastsPublicRouter.resend, { id: "999999" })

      expect(broadcastService.resend).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          id: "999999",
        }),
      )
    })

    describe("repeating broadcasts", () => {
      const recurrence = {
        frequency: "daily" as const,
        interval: 1,
        timeOfDay: "09:00",
        timezone: "Asia/Ho_Chi_Minh",
        startsOn: "2026-10-01",
        end: { kind: "never" as const },
      }
      const emptyStats = { "message:sent": 0 }

      test("previewRecurrence returns the next runs of the rule it was given", async () => {
        const { broadcastRecurrenceService } = await import(
          "@chatbotx.io/business"
        )
        vi.mocked(broadcastRecurrenceService.previewUpcoming).mockReturnValue({
          upcomingRuns: ["2026-10-14T02:00:00.000Z"],
          timezone: "Asia/Ho_Chi_Minh",
          weekStartsOn: "monday",
        })

        const result = await invoke(broadcastsPublicRouter.previewRecurrence, {
          recurrence,
        })

        expect(result).toEqual({
          upcomingRuns: ["2026-10-14T02:00:00.000Z"],
          timezone: "Asia/Ho_Chi_Minh",
          weekStartsOn: "monday",
        })
        expect(broadcastRecurrenceService.previewUpcoming).toHaveBeenCalledWith(
          expect.objectContaining({ rule: recurrence, count: 3 }),
        )
      })

      test("previewRecurrence rejects an invalid rule before the service is called", async () => {
        const { broadcastRecurrenceService } = await import(
          "@chatbotx.io/business"
        )
        await expect(
          invoke(broadcastsPublicRouter.previewRecurrence, {
            recurrence: { ...recurrence, timezone: "+07:00" },
          }),
        ).rejects.toBeDefined()
        expect(
          broadcastRecurrenceService.previewUpcoming,
        ).not.toHaveBeenCalled()
      })

      test("listRunGroups scopes to the token's workspace and defaults to day groups", async () => {
        const { broadcastRecurrenceService } = await import(
          "@chatbotx.io/business"
        )
        vi.mocked(broadcastRecurrenceService.listRunGroups).mockResolvedValue({
          data: [
            {
              periodStart: "2026-10-13",
              periodEnd: "2026-10-14",
              periodStartAt: "2026-10-12T17:00:00.000Z",
              periodEndAt: "2026-10-13T17:00:00.000Z",
              slotCount: 1,
              createdCount: 0,
              skippedCount: 0,
              missedCount: 1,
              reasonCounts: { catchUpSuperseded: 1 },
              runStateCounts: {},
              stats: emptyStats,
            },
          ],
          nextCursor: null,
          totalSlots: 1,
          totalRuns: 0,
          timezone: "Asia/Ho_Chi_Minh",
          weekStartsOn: "monday",
        } as never)

        const result = await invoke(broadcastsPublicRouter.listRunGroups, {
          idOrName: "999999",
        })

        expect(broadcastRecurrenceService.listRunGroups).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: "ws-1",
            idOrName: "999999",
            granularity: "day",
            limit: 31,
          }),
        )
        // A day nothing was sent is still a group, with its reason.
        expect(result).toMatchObject({
          data: [{ missedCount: 1, reasonCounts: { catchUpSuperseded: 1 } }],
        })
      })

      test("listOccurrences scopes to the token's workspace and passes the window", async () => {
        const { broadcastRecurrenceService } = await import(
          "@chatbotx.io/business"
        )
        vi.mocked(broadcastRecurrenceService.listOccurrences).mockResolvedValue(
          {
            data: [],
            nextCursor: null,
          } as never,
        )

        await invoke(broadcastsPublicRouter.listOccurrences, {
          idOrName: "999999",
          from: "2026-10-01T00:00:00.000Z",
          limit: "10",
        })

        expect(broadcastRecurrenceService.listOccurrences).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: "ws-1",
            idOrName: "999999",
            from: new Date("2026-10-01T00:00:00.000Z"),
            limit: 10,
          }),
        )
      })

      test.each([
        ["skipOccurrence", true],
        ["restoreOccurrence", false],
      ] as const)("%s scopes to the token's workspace and names the date", async (procedure, excluded) => {
        const { broadcastRecurrenceService } = await import(
          "@chatbotx.io/business"
        )
        const state = {
          excludeDates: excluded ? ["2026-12-25"] : [],
          nextSendAt: null,
          upcomingRuns: [],
        }
        vi.mocked(
          broadcastRecurrenceService.setOccurrenceExcluded,
        ).mockResolvedValue(state)

        const result = await invoke(broadcastsPublicRouter[procedure], {
          id: "999999",
          dates: ["2026-12-25"],
          occurrenceAts: ["2026-12-26T02:00:00.000Z"],
        })

        expect(
          broadcastRecurrenceService.setOccurrenceExcluded,
        ).toHaveBeenCalledWith({
          workspaceId: "ws-1",
          idOrName: "999999",
          dates: ["2026-12-25"],
          occurrenceAts: [new Date("2026-12-26T02:00:00.000Z")],
          excluded,
        })
        expect(result).toEqual(state)
      })

      test("skipOccurrence rejects a date that is not on the calendar", async () => {
        await expect(
          invoke(broadcastsPublicRouter.skipOccurrence, {
            id: "999999",
            dates: ["2026-02-30"],
          }),
        ).rejects.toBeDefined()
      })

      test("skipOccurrence needs at least one date or time", async () => {
        await expect(
          invoke(broadcastsPublicRouter.skipOccurrence, { id: "999999" }),
        ).rejects.toBeDefined()
        await expect(
          invoke(broadcastsPublicRouter.skipOccurrence, {
            id: "999999",
            dates: [],
          }),
        ).rejects.toBeDefined()
      })

      test("create and updateDraft forward the repeat rule to the service", async () => {
        const { broadcastService } = await import("@chatbotx.io/business")
        vi.mocked(broadcastService.create).mockResolvedValue({
          id: "999999",
          name: "Daily promo",
          status: "recurring",
          schedulesType: "recurring",
          schedulesAt: new Date("2026-10-14T02:00:00.000Z"),
          flowId: "1",
          contactCount: null,
          audienceRangeStart: null,
          audienceRangeEnd: null,
          sendRatePerMinute: null,
        } as never)
        vi.mocked(broadcastService.updateDraft).mockResolvedValue({
          id: "999999",
          status: "recurring",
        })
        const request = {
          channel: "whatsapp",
          flowId: "1",
          subaction: "whatsappTemplateMessage",
          schedulesType: "recurring",
          schedulesAt: null,
          recurrence,
          contactFilter: { operator: "and", conditions: [] },
        }

        await invoke(broadcastsPublicRouter.create, request)
        await invoke(broadcastsPublicRouter.updateDraft, {
          ...request,
          id: "999999",
        })

        expect(broadcastService.create).toHaveBeenCalledWith(
          expect.objectContaining({ workspaceId: "ws-1", recurrence }),
        )
        expect(broadcastService.updateDraft).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: "ws-1",
            data: expect.objectContaining({ recurrence }),
          }),
        )
      })

      test("schedule forwards the repeat rule to the service", async () => {
        const { broadcastService } = await import("@chatbotx.io/business")
        vi.mocked(broadcastService.scheduleDraft).mockResolvedValue({
          id: "999999",
        })

        await invoke(broadcastsPublicRouter.schedule, {
          id: "999999",
          schedulesType: "recurring",
          schedulesAt: null,
          recurrence,
        })

        expect(broadcastService.scheduleDraft).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: "ws-1",
            schedulesType: "recurring",
            recurrence,
          }),
        )
      })

      test("resume reports when a repeating broadcast runs next", async () => {
        const { broadcastService } = await import("@chatbotx.io/business")
        const nextRunAt = new Date("2026-10-14T02:00:00.000Z")
        vi.mocked(broadcastService.resumeSending).mockResolvedValue({
          id: "999999",
          nextRunAt,
        })

        const result = await invoke(broadcastsPublicRouter.resume, {
          id: "999999",
        })

        expect(result).toEqual({ id: "999999", nextRunAt })
      })

      test("list passes the run filters, reading query-string booleans literally", async () => {
        const { broadcastService } = await import("@chatbotx.io/business")
        vi.mocked(broadcastService.list).mockResolvedValue({
          data: [],
          pageCount: 1,
        } as never)

        await invoke(broadcastsPublicRouter.list, {
          schedulesType: "recurring",
          parentBroadcastId: "555",
          includeRuns: "false",
          excludeTemplates: "true",
        })

        expect(broadcastService.list).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: "ws-1",
            schedulesType: "recurring",
            parentBroadcastId: "555",
            includeRuns: false,
            excludeTemplates: true,
          }),
        )
      })

      test("list rejects a boolean that is not literally true or false", async () => {
        await expect(
          invoke(broadcastsPublicRouter.list, { includeRuns: "yes" }),
        ).rejects.toBeDefined()
      })
    })

    test("updateDraft scopes to the token's workspace, not any workspace implied by the id", async () => {
      const { broadcastService } = await import("@chatbotx.io/business")
      // The route's output declares `status` alongside `id`, so the mock
      // must return it too or oRPC's output validation rejects the response.
      vi.mocked(broadcastService.updateDraft).mockResolvedValue({
        id: "999999",
        status: "draft",
      } as never)

      await invoke(broadcastsPublicRouter.updateDraft, {
        id: "999999",
        channel: "whatsapp",
        flowId: "111111",
        subaction: "whatsappTemplateMessage",
        schedulesType: "now",
        schedulesAt: null,
        contactFilter: { operator: "and", conditions: [] },
        saveAsDraft: true,
      })

      expect(broadcastService.updateDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          broadcastId: "999999",
        }),
      )
    })

    test("listContacts scopes the lookup to the token's workspace", async () => {
      const { broadcastService } = await import("@chatbotx.io/business")
      vi.mocked(broadcastService.listContactsPage).mockResolvedValue({
        data: [],
        total: 0,
        pageCount: 0,
      } as never)

      await invoke(broadcastsPublicRouter.listContacts, {
        id: "999999",
        eventType: "message:sent",
        page: 1,
        perPage: 20,
      })

      expect(broadcastService.listContactsPage).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: "ws-1" }),
      )
    })
  })
})
