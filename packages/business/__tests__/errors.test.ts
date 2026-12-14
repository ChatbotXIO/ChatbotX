import { DrizzleQueryError } from "@chatbotx.io/database/client"
import {
  ChannelError,
  ChannelErrorCategory,
  UNKNOWN_ERROR,
} from "@chatbotx.io/sdk"
import { describe, expect, test } from "vitest"
import {
  ChatbotXException,
  limitReachedFor,
  MessageTemplateUnavailableError,
  notFoundException,
  parseSendError,
  toPublicErrorMessage,
  validationException,
} from "../src/errors"

const FALLBACK = "The operation failed."

describe("toPublicErrorMessage", () => {
  test("replaces a driver error that carries the query and its parameters", () => {
    const error = new DrizzleQueryError(
      'select "id" from "MetaCatalogItem" where "productId" = $1',
      ["11628024917245952"],
      new Error('column "catalogId" does not exist'),
    )

    expect(toPublicErrorMessage(error, FALLBACK)).toBe(FALLBACK)
  })

  test("replaces an explicitly public query dump", () => {
    const dumped =
      'Failed query: select "id" from "MetaCatalogItem" params: 11628104474492929'

    expect(toPublicErrorMessage(new ChatbotXException(dumped), FALLBACK)).toBe(
      FALLBACK,
    )
  })

  test("keeps an explicitly public application message", () => {
    const message = "(#100) The parameter item_type is required."

    expect(toPublicErrorMessage(new ChatbotXException(message), FALLBACK)).toBe(
      message,
    )
  })

  test("fails closed for plain errors and strings", () => {
    expect(
      toPublicErrorMessage(
        new Error("connect ECONNREFUSED postgres.internal:5432"),
        FALLBACK,
      ),
    ).toBe(FALLBACK)
    expect(
      toPublicErrorMessage("https://redis.internal/?token=secret", FALLBACK),
    ).toBe(FALLBACK)
  })

  test("redacts credentials and strips control characters from trusted messages", () => {
    const message = new ChatbotXException(
      "Reconnect failed\nBearer abc.def access_token=secret password=hunter2",
    )

    expect(toPublicErrorMessage(message, FALLBACK)).toBe(
      "Reconnect failed Bearer [REDACTED] access_token=[REDACTED] password=[REDACTED]",
    )
  })

  test("redacts JSON credentials, client secrets, and Basic authorization", () => {
    const message = new ChatbotXException(
      'Meta said {"access_token":"SECRET"} client_secret=ANOTHER authorization: Basic dXNlcjpwYXNz',
    )

    expect(toPublicErrorMessage(message, FALLBACK)).toBe(
      'Meta said {"access_token":"[REDACTED]"} client_secret=[REDACTED] Authorization: [REDACTED]',
    )
  })

  test("redacts additional token variants in query strings", () => {
    const message = new ChatbotXException(
      "Request failed?client_id_token=SECRET&id_token=OTHER&private_key=KEY",
    )

    expect(toPublicErrorMessage(message, FALLBACK)).toBe(
      "Request failed?client_id_token=[REDACTED]&id_token=[REDACTED]&private_key=[REDACTED]",
    )
  })

  test("caps trusted public messages", () => {
    expect(
      toPublicErrorMessage(new ChatbotXException("x".repeat(800)), FALLBACK),
    ).toHaveLength(500)
  })

  test("surfaces the sentence Meta wrote for the end user, not the mapper's generic one", () => {
    const error = new ChannelError(
      "WhatsApp API call failed",
      ChannelErrorCategory.AUTH_FAILED,
      { code: 190 },
    ).setOriginError({
      userTitle: "Session expired",
      userMessage: "Reconnect the WhatsApp number to continue sending.",
    })

    expect(toPublicErrorMessage(error, FALLBACK)).toBe(
      "WhatsApp API call failed: Reconnect the WhatsApp number to continue sending. (code 190)",
    )
  })

  test("prints the user sentence once when the mapper already composed it into the message", () => {
    // WhatsApp's mapper folds `error_user_msg` into `ChannelError.message` and
    // still parks a copy on `originError` for its structured fields.
    const error = new ChannelError(
      "(#133010) Phone number is not verified. Phone number is not verified through SMS or voice.",
      ChannelErrorCategory.AUTH_FAILED,
      { code: 133_010 },
    ).setOriginError({
      userTitle: "Phone number is not verified",
      userMessage: "Phone number is not verified through SMS or voice.",
    })

    expect(toPublicErrorMessage(error, FALLBACK)).toBe(
      "(#133010) Phone number is not verified. Phone number is not verified through SMS or voice.",
    )
  })

  test("falls back to the title when the channel gave no user message", () => {
    const error = new ChannelError(
      "Messenger API call failed",
      ChannelErrorCategory.PERMISSION_DENIED,
      { code: 200 },
    ).setOriginError({ userTitle: "Missing Page permission" })

    expect(toPublicErrorMessage(error, FALLBACK)).toBe(
      "Messenger API call failed: Missing Page permission (code 200)",
    )
  })

  test("keeps a channel error that carries no extra detail, and never doubles its code", () => {
    const error = new ChannelError(
      "(#100) The parameter item_type is required.",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { code: 100 },
    )

    expect(toPublicErrorMessage(error, FALLBACK)).toBe(
      "(#100) The parameter item_type is required.",
    )
  })

  test("omits the code when the channel could not report one", () => {
    const error = new ChannelError(
      "Zalo request timed out",
      ChannelErrorCategory.NETWORK_ERROR,
    )

    expect(toPublicErrorMessage(error, FALLBACK)).toBe("Zalo request timed out")
  })

  test("keeps the endpoint a persisted flow/webhook error names", () => {
    // The URL in these messages is the one the operator configured; the
    // connect row redacts it (see connect-outcome.test.ts) because there the
    // URL is our own OAuth endpoint, not theirs.
    const error = new ChatbotXException(
      "Failed to POST https://api.customer.example/hook — 500",
    )

    expect(toPublicErrorMessage(error, FALLBACK)).toBe(
      "Failed to POST https://api.customer.example/hook — 500",
    )
  })

  test("still redacts credentials that ride along with a URL", () => {
    const error = new ChatbotXException(
      "GET https://graph.facebook.com/v21.0/me?access_token=SECRET failed",
    )

    expect(toPublicErrorMessage(error, FALLBACK)).toBe(
      "GET https://graph.facebook.com/v21.0/me?access_token=[REDACTED] failed",
    )
  })

  test("falls back for values that carry no message at all", () => {
    expect(toPublicErrorMessage(undefined, FALLBACK)).toBe(FALLBACK)
    expect(toPublicErrorMessage({ message: "spoofed" }, FALLBACK)).toBe(
      FALLBACK,
    )
    expect(toPublicErrorMessage("", FALLBACK)).toBe(FALLBACK)
  })
})

describe("validationException", () => {
  // 422 (not 400) is what the public API's `validation` error contract in
  // `apps/builder/src/lib/orpc/orpc-error-helper.ts` declares, so a change
  // here silently breaks that documented status for every public route.
  test("carries the validation code at status 422", () => {
    const error = validationException("name", "Name is already taken")

    expect(error).toBeInstanceOf(ChatbotXException)
    expect(error.code).toBe("validation")
    expect(error.httpStatusCode).toBe(422)
    expect(error.field).toBe("name")
    expect(error.message).toBe("Name is already taken")
  })

  test("keeps i18n params in `data` so the mapper can re-render the key", () => {
    const error = validationException("_", "validation.maxItemsReached", {
      max: 10,
    })

    expect(error.data).toEqual({ max: 10 })
  })
})

describe("notFoundException", () => {
  test("carries the notFound code at status 404", () => {
    const error = notFoundException("Contact not found")

    expect(error.code).toBe("notFound")
    expect(error.httpStatusCode).toBe(404)
  })
})

describe("parseSendError", () => {
  test("keeps the code and message of a refusal we raise on purpose", async () => {
    const parsed = await parseSendError(
      new MessageTemplateUnavailableError("42"),
    )

    expect(parsed).toEqual({
      message: "Template 42 is not available on this contact's page or number.",
      code: "messageTemplateUnavailable",
      statusCode: 422,
      subcode: UNKNOWN_ERROR.subcode,
    })
  })

  test("keeps the provider fields of a channel error", async () => {
    const parsed = await parseSendError(
      new ChannelError(
        "(#100) Invalid parameter",
        ChannelErrorCategory.AUTH_FAILED,
        {
          code: 100,
          httpStatusCode: 400,
        },
      ),
    )

    expect(parsed).toMatchObject({
      message: "(#100) Invalid parameter",
      statusCode: 400,
    })
  })

  test("hides the message of an unexpected error", async () => {
    const parsed = await parseSendError(
      new Error('relation "Secret" does not exist'),
    )

    expect(parsed).toEqual(UNKNOWN_ERROR)
  })
})

describe("limitReachedFor", () => {
  const planException = () =>
    new ChatbotXException("Workspace limit reached for this plan", "plan")

  test("a deployment refusal is the license pool's exception", () => {
    const err = limitReachedFor("deployment", "workspaces", planException)

    expect(err.code).toBe("LICENSE_LIMIT_REACHED")
    expect(err.message).toContain("workspaces")
  })

  test.each([
    "user",
    "pool",
    undefined,
  ])("a %s refusal is the plan's own exception", (level) => {
    expect(limitReachedFor(level, "workspaces", planException).code).toBe(
      "plan",
    )
  })
})
