import type { ConversionDestinationRow } from "@chatbotx.io/database/repositories"
import { describe, expect, test, vi } from "vitest"

vi.mock("../src/platform-credential/service", () => ({
  platformCredentialService: {},
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: vi.fn(), findById: vi.fn() },
}))
vi.mock("../src/google-ads/owner", () => ({
  resolveCredentialOwnerIdForWorkspace: vi.fn(),
}))

const {
  classRankOf,
  conversionSetupReasonCodeSchema,
  conversionSetupStepKeySchema,
  deriveSetupState,
  reasonClassification,
} = await import("../src/conversions/setup-state")

const DAY_MS = 86_400_000
const BASE = new Date("2026-12-04T12:00:00.000Z")
const daysAgo = (days: number) => new Date(BASE.getTime() - days * DAY_MS)

/** A connected destination with a rule, nothing sent yet: `waiting`. */
const row = (
  overrides: Partial<ConversionDestinationRow> = {},
): ConversionDestinationRow => ({
  channel: "messenger",
  integrationId: "9",
  inboxId: "5",
  destinationKey: "meta:messenger:5",
  name: "Page",
  subtitle: null,
  supported: true,
  platformUnconfigured: false,
  capiScopeCheckedAt: null,
  datasetId: "ds",
  capiDisconnectedAt: null,
  hasCapiAccessToken: false,
  hasCapiScope: true,
  capiTestEventCode: null,
  capiLastTestedAt: null,
  capiLastTestSucceededAt: null,
  capiLastTestFailureCode: null,
  capiLastConnectFailedAt: null,
  capiLastConnectFailureCode: null,
  capiSettingsUpdatedAt: null,
  capiConnectionMethod: null,
  capiSettingsUpdatedById: null,
  adCustomers7d: 0,
  adCustomers30d: 0,
  enabledRules: 1,
  totalRules: 1,
  attempts24h: 0,
  failures24h: 0,
  lastSentAt: null,
  hasMetaCapiEvent: false,
  connection: "connected",
  classification: "waiting",
  classRank: 4,
  ...overrides,
})

const reasonsOf = (input: ConversionDestinationRow) =>
  deriveSetupState(input).steps.flatMap((step) =>
    step.reasonCode ? [step.reasonCode] : [],
  )

describe("deriveSetupState reason codes", () => {
  const scenarios: [
    string,
    Partial<ConversionDestinationRow>,
    string[],
    string,
  ][] = [
    [
      "notConnected",
      { connection: "notConnected", datasetId: null },
      ["notConnected"],
      "notConnected",
    ],
    ["reconnect", { connection: "reconnect" }, ["reconnect"], "needsAttention"],
    [
      "channelUnsupported",
      { supported: false },
      ["channelUnsupported"],
      "unavailable",
    ],
    [
      "whatsappNotConfigured",
      {
        channel: "whatsapp",
        platformUnconfigured: true,
        connection: "notConnected",
      },
      ["whatsappNotConfigured"],
      "unavailable",
    ],
    [
      "connectFailed (never connected)",
      {
        connection: "notConnected",
        capiLastConnectFailedAt: daysAgo(1),
        capiLastConnectFailureCode: "cancelled",
      },
      ["connectFailed"],
      "needsAttention",
    ],
    [
      "connectFailed (still connected)",
      {
        capiLastConnectFailedAt: daysAgo(1),
        enabledRules: 1,
        lastSentAt: daysAgo(1),
      },
      ["connectFailed"],
      "needsAttention",
    ],
    [
      "noSendingSource",
      { enabledRules: 0 },
      ["noSendingSource", "neverTested", "waitingFirstEvent"],
      "setupNotFinished",
    ],
    ["waitingFirstEvent", {}, ["neverTested", "waitingFirstEvent"], "waiting"],
    [
      "testModeOn",
      { capiTestEventCode: "TEST1", lastSentAt: daysAgo(1) },
      ["testModeOn"],
      "setupNotFinished",
    ],
    [
      "highFailureRate",
      { attempts24h: 20, failures24h: 4, lastSentAt: daysAgo(1) },
      ["highFailureRate"],
      "needsAttention",
    ],
    [
      "testFailed",
      { capiLastTestFailureCode: "testFailed", capiLastTestedAt: daysAgo(1) },
      ["testFailed", "waitingFirstEvent"],
      "needsAttention",
    ],
    [
      "ready",
      { lastSentAt: daysAgo(1), capiLastTestSucceededAt: daysAgo(2) },
      [],
      "ready",
    ],
  ]

  test.each(scenarios)("%s", (_name, overrides, reasons, classification) => {
    const input = row(overrides)

    expect(reasonsOf(input)).toEqual(expect.arrayContaining(reasons))
    expect(reasonsOf(input)).toHaveLength(reasons.length)
    expect(deriveSetupState(input).classification).toBe(classification)
  })

  test("every reason code is produced by some scenario and has a classification entry", () => {
    const produced = new Set(scenarios.flatMap(([, , reasons]) => reasons))

    for (const code of conversionSetupReasonCodeSchema.options) {
      expect(produced.has(code)).toBe(true)
      expect(reasonClassification).toHaveProperty(code)
    }
  })

  test("a test send never classifies a destination on its own", () => {
    expect(reasonClassification.neverTested).toBeNull()
    const state = deriveSetupState(row({ lastSentAt: null }))
    expect(state.steps.find((step) => step.key === "testSend")).toMatchObject({
      reasonCode: "neverTested",
      required: false,
    })
  })

  test("a production event or a succeeded test completes the test step", () => {
    for (const overrides of [
      { lastSentAt: daysAgo(1) },
      { capiLastTestSucceededAt: daysAgo(1) },
    ]) {
      expect(
        deriveSetupState(row(overrides)).steps.find(
          (step) => step.key === "testSend",
        )?.status,
      ).toBe("done")
    }
  })
})

describe("deriveSetupState precedence and stage", () => {
  test("needs attention outranks an unfinished setup, which outranks waiting", () => {
    expect(
      deriveSetupState(
        row({
          enabledRules: 0,
          capiTestEventCode: "T",
          attempts24h: 20,
          failures24h: 4,
        }),
      ).classification,
    ).toBe("needsAttention")
    expect(deriveSetupState(row({ enabledRules: 0 })).classification).toBe(
      "setupNotFinished",
    )
  })

  test("test mode stays visible as unfinished setup until its code is cleared", () => {
    const state = deriveSetupState(
      row({ capiTestEventCode: "TEST1", lastSentAt: daysAgo(1) }),
    )
    expect(state.classification).toBe("setupNotFinished")
    expect(state.stage).toBe("live")
    expect(state.steps.find((step) => step.key === "live")).toMatchObject({
      status: "actionNeeded",
      reasonCode: "testModeOn",
      fixAction: "turnOffTestMode",
    })
    expect(
      deriveSetupState(row({ capiTestEventCode: "", lastSentAt: daysAgo(1) }))
        .classification,
    ).toBe("ready")
    expect(
      deriveSetupState(row({ capiTestEventCode: "TEST1" })).classification,
    ).toBe("setupNotFinished")
  })

  test("a flow or manual event is a sending source without a rule", () => {
    expect(
      deriveSetupState(
        row({
          enabledRules: 0,
          hasMetaCapiEvent: true,
          lastSentAt: daysAgo(1),
        }),
      ).classification,
    ).toBe("ready")
  })

  test("steps after the connection are blocked until the destination is connected", () => {
    for (const overrides of [
      { connection: "notConnected" as const },
      { connection: "reconnect" as const },
      { supported: false },
    ]) {
      const state = deriveSetupState(row(overrides))
      expect(state.steps.map((step) => step.status)).toEqual([
        expect.toSatisfy((status: string) =>
          ["actionNeeded", "blocked"].includes(status),
        ),
        "blocked",
        "blocked",
        "blocked",
        "blocked",
      ])
      expect(state.stage).toBe("connect")
    }
  })

  test("the stage is the first required step that is not done; the optional test never is", () => {
    expect(deriveSetupState(row({ enabledRules: 0 })).stage).toBe("whenToSend")
    expect(deriveSetupState(row()).stage).toBe("receiving")
    expect(deriveSetupState(row({ lastSentAt: daysAgo(1) })).stage).toBeNull()
    expect(
      deriveSetupState(row({ capiTestEventCode: "T", lastSentAt: daysAgo(1) }))
        .stage,
    ).toBe("live")
  })

  test("steps come in the order of the exported step keys", () => {
    expect(deriveSetupState(row()).steps.map((step) => step.key)).toEqual(
      conversionSetupStepKeySchema.options,
    )
  })

  test("the connect step reports when the stored state was checked, and a high failure rate its counts", () => {
    const checked = deriveSetupState(row({ capiScopeCheckedAt: daysAgo(1) }))
      .steps[0]
    expect(checked?.checkedAt).toEqual(daysAgo(1))
    const failing = deriveSetupState(
      row({ attempts24h: 30, failures24h: 12, lastSentAt: daysAgo(1) }),
    )
    expect(failing.steps.at(-1)?.detail).toEqual({
      attempts24h: 30,
      failures24h: 12,
    })
  })
})

describe("high failure rate boundary", () => {
  const isHigh = (attempts: number, failures: number) =>
    reasonsOf(
      row({
        attempts24h: attempts,
        failures24h: failures,
        lastSentAt: daysAgo(1),
      }),
    ).includes("highFailureRate")

  test("needs the minimum attempts and the ratio, both inclusive", () => {
    expect(isHigh(19, 19)).toBe(false)
    expect(isHigh(20, 3)).toBe(false)
    expect(isHigh(20, 4)).toBe(true)
    expect(isHigh(35, 7)).toBe(true)
    expect(isHigh(35, 6)).toBe(false)
    expect(isHigh(1000, 200)).toBe(true)
  })
})

describe("failed test resolution", () => {
  const failedTest = {
    capiLastTestFailureCode: "testFailed",
    capiLastTestedAt: daysAgo(2),
  }

  test("unresolved until a production event succeeded after the test", () => {
    expect(reasonsOf(row({ ...failedTest, lastSentAt: null }))).toContain(
      "testFailed",
    )
    expect(reasonsOf(row({ ...failedTest, lastSentAt: daysAgo(5) }))).toContain(
      "testFailed",
    )
    expect(
      reasonsOf(row({ ...failedTest, lastSentAt: daysAgo(1) })),
    ).not.toContain("testFailed")
  })
})

describe("classRankOf", () => {
  test.each([
    ["needsAttention", 0, 0],
    ["needsAttention", 9, 0],
    ["setupNotFinished", 1, 1],
    ["setupNotFinished", 0, 4],
    ["ready", 0, 2],
    ["ready", 5, 2],
    ["notConnected", 3, 3],
    ["notConnected", 0, 4],
    ["waiting", 5, 4],
    ["unavailable", 5, 4],
  ] as const)("%s with %i ad customers ranks %i", (classification, customers, rank) => {
    expect(classRankOf(classification, customers)).toBe(rank)
  })
})
