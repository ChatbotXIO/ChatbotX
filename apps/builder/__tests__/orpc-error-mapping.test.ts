// @vitest-environment node

import {
  broadcastPlanLimitDataSchema,
  TRIAL_BROADCAST_PLAN_POLICY,
} from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockLoggerError, mockLoggerWarn } = vi.hoisted(() => ({
  mockLoggerError: vi.fn(),
  mockLoggerWarn: vi.fn(),
}))

vi.mock("@/lib/log", () => ({
  logger: { error: mockLoggerError, warn: mockLoggerWarn },
}))

vi.mock("@/middlewares/auth", () => ({ authMiddleware: {} }))
vi.mock("@/middlewares/account-token-auth", () => ({
  accountTokenAuthMiddleware: {},
}))
vi.mock("@/middlewares/channel-api-token-auth", () => ({
  channelApiTokenAuthMidddleware: {},
}))
vi.mock("@/middlewares/workspace-token-auth", () => ({
  workspaceTokenAuthMidddleware: {},
}))
vi.mock("@/middlewares/mobile-user-auth", () => ({
  mobileUserAuthMiddleware: {},
  mobileUserPasswordChangeAuthMiddleware: {},
}))

vi.mock("@chatbotx.io/database/errors", () => ({
  ModelNotfoundException: class ModelNotfoundException extends Error {},
}))

vi.mock("@chatbotx.io/sdk", () => ({
  SdkException: class SdkException extends Error {
    httpStatusCode?: number
    constructor(message: string, httpStatusCode?: number) {
      super(message)
      this.name = "SdkException"
      this.httpStatusCode = httpStatusCode
    }

    getOriginError() {
      return
    }
  },
}))

// `@/orpc` now attaches `commonApiErrors` (from orpc-error-helper.ts) to the
// public stacks, which reuses `DENIAL_MESSAGES` from this module — stub it so
// importing `@/orpc` doesn't pull in the real `@chatbotx.io/business` barrel
// (and transitively the google-calendar integration's `@chatbotx.io/sdk`
// `Integration` export, which the mock above doesn't provide).
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  DENIAL_MESSAGES: {
    trialExpired: "Trial expired",
    macLimitReached: "Monthly active contact limit reached",
  },
}))

const { broadcastPlanLimitException, ChatbotXException, validationException } =
  await import("@chatbotx.io/business/errors")
const { ModelNotfoundException } = await import("@chatbotx.io/database/errors")
const { FlowAuthoringException } = await import("@chatbotx.io/flow-config")
const { SdkException } = await import("@chatbotx.io/sdk")
const { ActionValidationError } = await import("next-safe-action")
const { ORPCError } = await import("@orpc/server")
const { z } = await import("zod")

const { mapKnownOrpcErrors } = await import("@/orpc")

beforeEach(() => {
  vi.clearAllMocks()
})

describe("mapKnownOrpcErrors", () => {
  test("maps a ChatbotXException subclass via instanceof, not error.name", () => {
    class SlotUnavailableException extends ChatbotXException {
      constructor() {
        super("Slot unavailable", "slotUnavailable", 409)
        this.name = "SlotUnavailableException"
      }
    }

    expect(() => mapKnownOrpcErrors(new SlotUnavailableException())).toThrow(
      expect.objectContaining({ code: "slotUnavailable", status: 409 }),
    )
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
    expect(mockLoggerError).not.toHaveBeenCalled()
  })

  test("maps ModelNotfoundException to a 404 notFound", () => {
    expect(() =>
      mapKnownOrpcErrors(new ModelNotfoundException("Flow not found")),
    ).toThrow(expect.objectContaining({ code: "notFound", status: 404 }))
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
  })

  test("maps SdkException to a 400 BAD_REQUEST using the provider's public message", () => {
    const error = new SdkException("(#100) Invalid parameter", 400)

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({
        code: "BAD_REQUEST",
        status: 400,
        message: "(#100) Invalid parameter",
      }),
    )
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
  })

  test("maps ActionValidationError to a 422 invalidRequestData", () => {
    const error = new ActionValidationError({ name: { _errors: ["bad"] } })

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({ code: "invalidRequestData", status: 422 }),
    )
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
  })

  test("maps a validationException-shaped ChatbotXException to a 422 validation error", () => {
    const error = new ChatbotXException("Name already taken", "validation", 422)

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({ code: "validation", status: 422 }),
    )
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
  })

  test("forwards schema-valid data for a broadcastPlanLimit exception", () => {
    const error = broadcastPlanLimitException("sendRate", {
      policy: TRIAL_BROADCAST_PLAN_POLICY,
      planName: "Trial",
    })

    let mapped: unknown
    try {
      mapKnownOrpcErrors(error)
    } catch (caught) {
      mapped = caught
    }

    expect(mapped).toMatchObject({
      code: "broadcastPlanLimit",
      status: 403,
      data: error.data,
    })
    expect(
      broadcastPlanLimitDataSchema.safeParse(
        (mapped as InstanceType<typeof ORPCError>).data,
      ).success,
    ).toBe(true)
  })

  test("does not forward validationException data", () => {
    const error = validationException("name", "Name already taken", {
      max: 1,
    })

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({
        code: "validation",
        status: 422,
        message: "Name already taken (max=1)",
        data: undefined,
      }),
    )
  })

  test("maps a tooManyRequests ChatbotXException to a 429 error", () => {
    const error = new ChatbotXException(
      "Too many requests. Retry after 5s.",
      "tooManyRequests",
      429,
    )

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({ code: "tooManyRequests", status: 429 }),
    )
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
  })

  test("maps a duplicate place category to a 409 placeCategoryDuplicated error", () => {
    const error = new ChatbotXException(
      "Place category already exists",
      "placeCategoryDuplicated",
      409,
    )

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({ code: "placeCategoryDuplicated", status: 409 }),
    )
  })

  test("maps a 5xx ChatbotXException without warn-logging — the route callback logs it once", () => {
    const error = new ChatbotXException("boom", "upstream", 502)

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({ code: "upstream", status: 502 }),
    )
    expect(mockLoggerWarn).not.toHaveBeenCalled()
    expect(mockLoggerError).not.toHaveBeenCalled()
  })

  test("leaves a plain ORPCError untouched and does not log", () => {
    const error = new ORPCError("UNAUTHORIZED")

    expect(() => mapKnownOrpcErrors(error)).not.toThrow()
    expect(mockLoggerWarn).not.toHaveBeenCalled()
    expect(mockLoggerError).not.toHaveBeenCalled()
  })

  test("does not throw or log for an unknown error — left for the route's logUnexpectedOrpcError", () => {
    const error = new Error("unexpected")

    expect(() => mapKnownOrpcErrors(error)).not.toThrow()
    expect(mockLoggerError).not.toHaveBeenCalled()
    expect(mockLoggerWarn).not.toHaveBeenCalled()
  })

  test("maps FlowAuthoringException to a 422 invalidRequestData with its structured errors", () => {
    const error = new FlowAuthoringException([
      {
        path: "steps[0].templateName",
        code: "unknownTemplate",
        message: 'No WhatsApp template named "welcom_promo" in this workspace.',
      },
    ])

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({
        code: "invalidRequestData",
        status: 422,
        data: error.errors,
      }),
    )
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
  })

  test("maps a raw ZodError to a 422 invalidRequestData as a safety net", () => {
    const result = z.object({ name: z.string() }).safeParse({})
    const error = result.error as InstanceType<typeof z.ZodError>

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({
        code: "invalidRequestData",
        status: 422,
        data: error.issues,
      }),
    )
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
  })
})

describe("mapKnownOrpcErrors — Conversions errors", () => {
  test("keeps the plain message of a refused retry and still forwards its `reason` data", async () => {
    const { eventActionRefusedError } = await import(
      "../../../packages/business/src/meta-conversions/event-action-refusal"
    )
    const error = eventActionRefusedError("notFailed")

    expect(() => mapKnownOrpcErrors(error)).toThrow(
      expect.objectContaining({
        message: error.message,
        data: { reason: "notFailed" },
      }),
    )
  })
})

describe("adAccountNotReady through the real interceptor", () => {
  test("keeps data.reason, which the dialogs read to show the translated text", async () => {
    const { adAccountNotReadyException } = await import(
      "@chatbotx.io/business/errors"
    )
    const { adAccountNotReadyReason } = await import(
      "@/features/ads-campaign/lib/ad-account-blocker"
    )

    let mapped: unknown
    try {
      mapKnownOrpcErrors(adAccountNotReadyException("noPaymentMethod"))
    } catch (caught) {
      mapped = caught
    }

    expect(mapped).toMatchObject({
      code: "adAccountNotReady",
      status: 422,
      data: { reason: "noPaymentMethod" },
    })
    expect(adAccountNotReadyReason(mapped)).toBe("noPaymentMethod")
  })
})
