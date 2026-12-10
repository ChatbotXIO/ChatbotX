// @vitest-environment node

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: unknown) => Promise<unknown>
type Captured = {
  handler?: Handler
  input?: { safeParse: (value: unknown) => { success: boolean } }
  method: string
  path: string
  use: unknown[]
}

const mocks = vi.hoisted(() => {
  const privateRoutes: Captured[] = []
  const publicRoutes: Captured[] = []
  return {
    approval: {
      approve: vi.fn(),
      approveMany: vi.fn(),
      reject: vi.fn(),
    },
    assertNotBlocked: vi.fn(),
    privateRoutes,
    publicRoutes,
  }
})

vi.mock("@chatbotx.io/business", () => ({
  assertSchedulePlan: vi.fn(),
  emitSocialPostChanged: vi.fn(),
  messageUsageService: { assertRoom: vi.fn() },
  publishDestinationService: {},
  socialPostApprovalService: mocks.approval,
  socialPostIssuesException: vi.fn(),
  socialPostPublishService: {},
  socialPostRecurrenceService: {},
  socialPostRemoveService: {},
  socialPostScheduleService: {},
  socialPostService: {},
}))
vi.mock("@chatbotx.io/business/social-post/creator-settings", () => ({
  creatorSettingsIssues: vi.fn(),
}))
vi.mock("@/lib/workspace-quota", () => ({
  assertWorkspaceNotBlocked: mocks.assertNotBlocked,
}))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: { kind: "authorized" },
  workspacePermissionMiddleware: (key: string) => ({ key, kind: "permission" }),
}))
vi.mock("@/lib/orpc/orpc-error-helper", () => ({
  possibleErrorsOnChangingSocialPost: {},
  possibleErrorsOnChangingSocialPostAiStudio: {},
  possibleErrorsOnChangingAiSeries: {},
  possibleErrorsOnFindingResource: {},
  possibleErrorsOnListingResource: {},
}))
vi.mock("@/orpc", () => {
  const makeProcedure = (
    config: { method: string; path: string },
    into: Captured[],
  ) => {
    const entry: Captured = {
      method: config.method,
      path: config.path,
      use: [],
    }
    const chain = {
      errors: vi.fn(() => chain),
      handler: vi.fn((handler: Handler) => {
        entry.handler = handler
        return { handler }
      }),
      input: vi.fn((schema: Captured["input"]) => {
        entry.input = schema
        return chain
      }),
      output: vi.fn(() => chain),
      use: vi.fn((middleware: unknown) => {
        entry.use.push(middleware)
        return chain
      }),
    }
    into.push(entry)
    return chain
  }
  return {
    authorizedAPI: {
      route: (config: { method: string; path: string }) =>
        makeProcedure(config, mocks.privateRoutes),
    },
    workspaceTokenAuthAPIForScope: () => ({
      route: (config: { method: string; path: string }) =>
        makeProcedure(config, mocks.publicRoutes),
    }),
  }
})

const { socialPostsApprovalAPIs } = await import(
  "@/features/social-posts/api/approval-private"
)
const approvalRoutes = [...mocks.privateRoutes]
await import("@/features/social-posts/api/public")
await import("@/features/social-posts/api/ai-series-public")
const publicRoutes = [...mocks.publicRoutes]

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url))
const DECISION =
  /socialPostApprovalService\s*\.\s*(approve|approveMany|reject)\b/
const APPROVAL_COLUMNS = /approval(State|SlotAt|DecidedBy)/
const GUARD_STATUS = /NEEDS_HUMAN_APPROVAL_CODE,\s*403/

// Type-only imports vanish at build time, so they carry no code into a route.
const TYPE_IMPORT = /import\s+type\s[^;]*?from\s*"[^"]+"/gs
const IMPORT_FROM = /(?:from|import\()\s*"([^"]+)"/g
const CANDIDATE_SUFFIXES = [".ts", ".tsx", "/index.ts", "/index.tsx"]

/** The repo path of a local import (`@/` or relative) of `from`, or `null` for a package. */
const resolveLocal = (from: string, specifier: string): string | null => {
  let base: string
  if (specifier.startsWith("@/")) {
    base = `apps/builder/src/${specifier.slice(2)}`
  } else if (specifier.startsWith(".")) {
    base = resolve("/", from, "..", specifier).slice(1)
  } else {
    return null
  }
  return (
    CANDIDATE_SUFFIXES.map((suffix) => `${base}${suffix}`).find((candidate) =>
      existsSync(resolve(REPO_ROOT, candidate)),
    ) ?? null
  )
}

/** Every builder source file `entry` imports, directly or not (packages are not followed). */
const importGraphOf = (entry: string): Set<string> => {
  const seen = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.pop() as string
    if (seen.has(file)) {
      continue
    }
    seen.add(file)
    for (const match of source(file)
      .replace(TYPE_IMPORT, "")
      .matchAll(IMPORT_FROM)) {
      const next = resolveLocal(file, match[1] as string)
      if (next) {
        queue.push(next)
      }
    }
  }
  return seen
}

const source = (path: string): string =>
  readFileSync(resolve(REPO_ROOT, path), "utf8")

const route = (suffix: string): Captured => {
  const found = approvalRoutes.find((entry) => entry.path.endsWith(suffix))
  if (!found) {
    throw new Error(`no route ${suffix}`)
  }
  return found
}
const context = {
  user: { id: "u-1" },
  workspace: { id: "ws-1", ownerId: "owner-1" },
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe("the approval procedures are session-only", () => {
  test("there are exactly three, each behind the workspace check and the Posts permission", () => {
    expect(Object.keys(socialPostsApprovalAPIs)).toHaveLength(3)
    expect(approvalRoutes).toHaveLength(3)
    for (const entry of approvalRoutes) {
      expect(entry.method).toBe("POST")
      expect(entry.use).toEqual([
        { kind: "authorized" },
        { key: "broadcast", kind: "permission" },
      ])
    }
  })

  test("no code a public procedure can reach decides a post: the public router's whole import graph", () => {
    expect(publicRoutes.length).toBeGreaterThan(20)
    const reached = importGraphOf("apps/builder/src/routers/public.ts")
    // Every public router, `social-posts-ai/api/public.ts` and the Posts ones included, is in the walk.
    expect(reached.size).toBeGreaterThan(100)
    for (const file of [
      "apps/builder/src/features/social-posts/api/public.ts",
      "apps/builder/src/features/social-posts/api/ai-series-public.ts",
      "apps/builder/src/features/social-posts-ai/api/public.ts",
    ]) {
      expect(reached.has(file), file).toBe(true)
    }
    // The session-only approval router is not reachable from a public one ...
    expect(
      reached.has(
        "apps/builder/src/features/social-posts/api/approval-private.ts",
      ),
    ).toBe(false)
    // ... and nothing else in the graph calls a decision method of the approval service.
    const callers = [...reached].filter((file) => DECISION.test(source(file)))
    expect(callers).toEqual([])
  })

  test("no public request can set the approval state, slot or decider", () => {
    const create = publicRoutes.find(
      (entry) => entry.method === "POST" && entry.path === "/v1/posts",
    )
    const update = publicRoutes.find(
      (entry) => entry.method === "PATCH" && entry.path === "/v1/posts/{id}",
    )
    const schemaSource = source(
      "apps/builder/src/features/social-posts/schema/request.ts",
    )
    expect(create?.input).toBeDefined()
    expect(update?.input).toBeDefined()
    expect(schemaSource).not.toMatch(APPROVAL_COLUMNS)
  })
})

describe("reject stays open when the plan has expired", () => {
  test("the reject route is the gate's allow-listed discard path, and approve is not", () => {
    const gate = source(
      "apps/builder/src/lib/workspace/authorize-workspace-access.ts",
    )
    expect(route("/{id}/reject").path).toBe(
      "/workspaces/{workspaceId}/social-posts/{id}/reject",
    )
    expect(gate).toContain("SOCIAL_POST_REJECT_POST_PATH,\n")
    expect(gate).not.toContain("approve")
  })
})

describe("approve", () => {
  test("acts as the signed-in member, with the new time and the acknowledgement", async () => {
    mocks.approval.approve.mockResolvedValue({ id: "p-1" })

    const result = await route("/{id}/approve").handler?.({
      context,
      input: {
        acknowledgeChanges: true,
        expectedUpdatedAt: "2026-03-09T10:00:00.000Z",
        id: "p-1",
        scheduledAt: "2026-03-10T09:00:00+07:00",
        workspaceId: "ws-1",
      },
    })

    expect(result).toEqual({ id: "p-1" })
    expect(mocks.assertNotBlocked).toHaveBeenCalledWith("owner-1")
    expect(mocks.approval.approve).toHaveBeenCalledExactlyOnceWith({
      acknowledgeChanges: true,
      actor: { kind: "member", userId: "u-1" },
      expectedUpdatedAt: new Date("2026-03-09T10:00:00.000Z"),
      scheduledAt: new Date("2026-03-10T02:00:00.000Z"),
      socialPostId: "p-1",
      workspaceId: "ws-1",
    })
  })

  test("without a new time the slot decides, and a blocked workspace is refused first", async () => {
    mocks.assertNotBlocked.mockRejectedValue(new Error("blocked"))

    await expect(
      route("/{id}/approve").handler?.({
        context,
        input: {
          expectedUpdatedAt: "2026-03-09T10:00:00.000Z",
          id: "p-1",
          workspaceId: "ws-1",
        },
      }),
    ).rejects.toThrow("blocked")
    expect(mocks.approval.approve).not.toHaveBeenCalled()
  })

  test("the request needs a valid id and an ISO time with an offset", () => {
    const parse = route("/{id}/approve").input?.safeParse
    const seen = "2026-03-09T10:00:00.000Z"
    const base = { expectedUpdatedAt: seen, workspaceId: "w" }
    expect(parse?.({ ...base, id: "12" }).success).toBe(true)
    expect(parse?.({ ...base, id: "x" }).success).toBe(false)
    // The version the person saw is required: approving without it is refused.
    expect(parse?.({ id: "12", workspaceId: "w" }).success).toBe(false)
    expect(
      parse?.({ ...base, id: "12", scheduledAt: "tomorrow" }).success,
    ).toBe(false)
    expect(
      parse?.({ ...base, id: "12", scheduledAt: "2026-03-10T09:00:00" })
        .success,
    ).toBe(false)
  })
})

describe("reject and approve-many", () => {
  test("reject acts as the member", async () => {
    mocks.approval.reject.mockResolvedValue({ id: "p-1" })

    await route("/{id}/reject").handler?.({
      context,
      input: { id: "p-1", workspaceId: "ws-1" },
    })

    expect(mocks.approval.reject).toHaveBeenCalledExactlyOnceWith({
      actor: { kind: "member", userId: "u-1" },
      socialPostId: "p-1",
      workspaceId: "ws-1",
    })
  })

  test("approve-many answers one result per post", async () => {
    mocks.approval.approveMany.mockResolvedValue([
      { id: "1", ok: true },
      { id: "2", ok: false, reason: "approvalSlotPassed" },
    ])

    const result = await route("/approve-many").handler?.({
      context,
      input: {
        posts: [
          { id: "1", updatedAt: "2026-03-09T10:00:00.000Z" },
          { id: "2", updatedAt: "2026-03-09T11:00:00.000Z" },
        ],
        workspaceId: "ws-1",
      },
    })

    expect(result).toEqual({
      results: [
        { id: "1", ok: true },
        { id: "2", ok: false, reason: "approvalSlotPassed" },
      ],
    })
    expect(mocks.approval.approveMany).toHaveBeenCalledWith({
      actor: { kind: "member", userId: "u-1" },
      posts: [
        { id: "1", updatedAt: new Date("2026-03-09T10:00:00.000Z") },
        { id: "2", updatedAt: new Date("2026-03-09T11:00:00.000Z") },
      ],
      workspaceId: "ws-1",
    })
  })

  test("approve-many is bounded and never empty", () => {
    const parse = route("/approve-many").input?.safeParse
    const posts = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: String(index + 1),
        updatedAt: "2026-03-09T10:00:00.000Z",
      }))
    expect(parse?.({ posts: posts(50), workspaceId: "w" }).success).toBe(true)
    expect(parse?.({ posts: posts(51), workspaceId: "w" }).success).toBe(false)
    expect(parse?.({ posts: [], workspaceId: "w" }).success).toBe(false)
    expect(parse?.({ posts: [{ id: "1" }], workspaceId: "w" }).success).toBe(
      false,
    )
  })
})

describe("every public path that can schedule, publish or copy a post is inventoried", () => {
  /**
   * The public procedures that give a post a time, publish it, copy it or make
   * it a template. Each reaches a service function that refuses a post waiting
   * for a person (403 `needsHumanApproval`); the real-database proof of each is
   * in `packages/business/__tests__/integration/social-post-approval-db.test.ts`
   * and `social-post-ai-series-db.test.ts`. A new public write that is in
   * neither list fails here, so it has to be classified on purpose.
   */
  const GUARDED = [
    "POST /v1/posts",
    "PATCH /v1/posts/{id}",
    "POST /v1/posts/{id}/duplicate",
    "POST /v1/posts/{id}/publish",
    "POST /v1/posts/{id}/reschedule",
    "PUT /v1/posts/{id}/recurrence",
  ]
  const CANNOT_SCHEDULE = [
    "POST /v1/posts/validate",
    "POST /v1/posts/preview",
    "PATCH /v1/posts/{id}/ai-studio",
    "DELETE /v1/posts/{id}",
    "POST /v1/posts/{id}/unschedule",
    "POST /v1/posts/{id}/targets/{targetId}/retry",
    "POST /v1/posts/{id}/targets/{targetId}/remove",
    "POST /v1/posts/{id}/targets/{targetId}/resolve",
    "DELETE /v1/posts/{id}/recurrence",
    "POST /v1/posts/{id}/recurrence/pause",
    "POST /v1/posts/{id}/recurrence/resume",
    "POST /v1/posts/{id}/recurrence/occurrences/skip",
    "POST /v1/posts/{id}/recurrence/occurrences/restore",
  ]

  const writes = publicRoutes
    .filter((entry) => entry.path.startsWith("/v1/posts"))
    .filter((entry) => !entry.path.startsWith("/v1/posts/ai"))
    .map((entry) => `${entry.method} ${entry.path}`)
    .filter((key) => !key.startsWith("GET "))

  test("nothing is unclassified", () => {
    expect(
      writes.filter(
        (key) => !(GUARDED.includes(key) || CANNOT_SCHEDULE.includes(key)),
      ),
    ).toEqual([])
    for (const key of GUARDED) {
      expect(writes).toContain(key)
    }
  })

  test("the service functions they reach carry the guard", () => {
    const business = "packages/business/src/social-post"
    // Behaviour is proved against the real database in
    // `social-post-approval-db.test.ts`; this only keeps the calls from vanishing.
    for (const file of ["schedule.service.ts", "publish.service.ts"]) {
      expect(source(`${business}/${file}`)).toContain("gateCaller(")
    }
    for (const file of ["recurrence.service.ts", "clone.ts"]) {
      expect(source(`${business}/${file}`)).toContain(
        "assertApprovalAllowsPublishing(",
      )
    }
    expect(
      source("packages/database/src/repositories/social-post/publishing.ts"),
    ).toContain("publishableByApproval(")
  })

  test("the guard answers 403 needsHumanApproval", () => {
    const guard = source(
      "packages/business/src/social-post/approval-transitions.ts",
    )
    expect(guard).toContain('NEEDS_HUMAN_APPROVAL_CODE = "needsHumanApproval"')
    expect(guard).toMatch(GUARD_STATUS)
  })
})

const SKIPPED_DIRS = new Set([
  "node_modules",
  ".next",
  "dist",
  "__tests__",
  ".turbo",
  ".git",
])
const SOURCE = /\.(ts|tsx|mjs)$/
const TEST_FILE = /\.(test|spec)\.(ts|tsx)$/
const CALLS = [
  /socialPostApprovalService\s*\.\s*(?:approve|approveMany|reject)\s*\(/,
  /socialPostApprovalService\s*\[/,
  /\{[^}]*\b(?:approve|approveMany|reject)\b[^}]*\}\s*=\s*socialPostApprovalService\b/,
]

describe("the decision methods have one caller in the whole repository", () => {
  const sourcesUnder = (dir: string): string[] =>
    readdirSync(resolve(REPO_ROOT, dir), { withFileTypes: true }).flatMap(
      (entry) => {
        const path = `${dir}/${entry.name}`
        if (entry.isDirectory()) {
          return SKIPPED_DIRS.has(entry.name) ? [] : sourcesUnder(path)
        }
        return SOURCE.test(entry.name) && !TEST_FILE.test(entry.name)
          ? [path]
          : []
      },
    )

  test("only the session-only approval router calls approve, approveMany or reject", () => {
    const callers = ["packages", "apps", "integrations"]
      .flatMap(sourcesUnder)
      .filter((file) => CALLS.some((call) => call.test(source(file))))
    expect(callers).toEqual([
      "apps/builder/src/features/social-posts/api/approval-private.ts",
    ])
  })
})
