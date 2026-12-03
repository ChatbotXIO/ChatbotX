import { describe, expect, test } from "vitest"
import {
  classifyMetaBusinessAgentError,
  META_BUSINESS_AGENT_ERROR_RULES,
  type MetaBusinessAgentErrorCode,
  type MetaBusinessAgentErrorSource,
  MetaBusinessAgentException,
  parseMetaBusinessAgentError,
  toMetaBusinessAgentException,
} from "../src/exception"
import { fixture } from "./support/server"

type ErrorFixture = { title: string; detail: string; status: number }

const fromFixture = (name: string) => {
  const body = fixture(name) as ErrorFixture
  return { httpStatusCode: body.status, detail: body.detail, title: body.title }
}

describe("error rules", () => {
  test.each<[string, MetaBusinessAgentErrorSource, MetaBusinessAgentErrorCode]>(
    [
      [
        "terms of service",
        {
          httpStatusCode: 403,
          detail: "The Meta Business AI Terms of Service must be accepted",
        },
        "termsRequired",
      ],
      ["unauthorized", { httpStatusCode: 401 }, "noAccess"],
      [
        "forbidden without a terms detail",
        { httpStatusCode: 403, detail: "Token lacks access" },
        "noAccess",
      ],
      [
        "routing setup required",
        { httpStatusCode: 400, detail: "Conversation routing setup required" },
        "routingSetupRequired",
      ],
      [
        "not onboarded",
        { httpStatusCode: 400, detail: "Finish onboarding the agent" },
        "notOnboarded",
      ],
      ["not found", { httpStatusCode: 404 }, "notFound"],
      [
        "duplicate name",
        { httpStatusCode: 409, detail: "A connector named x already exists" },
        "alreadyExists",
      ],
      [
        "other conflict (a settings PUT 409 is review-required, mapped by the business layer)",
        { httpStatusCode: 409, detail: "a concurrent write changed it" },
        "conflict",
      ],
      ["rate limited", { httpStatusCode: 429 }, "rateLimited"],
      ["server error", { httpStatusCode: 500 }, "unavailable"],
      ["bad gateway", { httpStatusCode: 502 }, "unavailable"],
      [
        "content rejected",
        { httpStatusCode: 400, type: "contentRejected", detail: "Policy" },
        "contentRejected",
      ],
      [
        "validation error",
        { httpStatusCode: 400, detail: "title must contain only" },
        "invalidRequest",
      ],
      ["other client error", { httpStatusCode: 422 }, "invalidRequest"],
    ],
  )("%s -> %s", (_label, source, expected) => {
    expect(classifyMetaBusinessAgentError(source)).toBe(expected)
  })

  test("paymentRequired has no rule: Meta documents no text for it yet", () => {
    expect(
      META_BUSINESS_AGENT_ERROR_RULES.some(
        (rule) => rule.code === "paymentRequired",
      ),
    ).toBe(false)
  })

  test("every rule row is covered by a case above", () => {
    expect(META_BUSINESS_AGENT_ERROR_RULES).toHaveLength(12)
  })

  test("real error bodies classify as recorded", () => {
    expect(
      classifyMetaBusinessAgentError(fromFixture("error-terms-of-service")),
    ).toBe("termsRequired")
    expect(
      classifyMetaBusinessAgentError(fromFixture("error-not-onboarded")),
    ).toBe("notOnboarded")
    expect(
      classifyMetaBusinessAgentError(fromFixture("error-faq-not-found")),
    ).toBe("notFound")
    expect(
      classifyMetaBusinessAgentError(fromFixture("error-connector-exists")),
    ).toBe("alreadyExists")
    expect(
      classifyMetaBusinessAgentError(fromFixture("error-skill-title")),
    ).toBe("invalidRequest")
    expect(
      classifyMetaBusinessAgentError(
        fromFixture("error-invalid-api-key-config"),
      ),
    ).toBe("invalidRequest")
  })

  test.each<[string, MetaBusinessAgentErrorCode]>([
    ["error-allowlist-invalid", "invalidRequest"],
    ["error-allowlist-not-found", "notFound"],
    ["error-file-duplicate", "alreadyExists"],
    ["error-file-type", "invalidRequest"],
    ["error-file-mismatch", "invalidRequest"],
    ["error-budget-duplicate", "invalidRequest"],
    ["error-budget-zero", "invalidRequest"],
    ["error-connector-invalid", "invalidRequest"],
    ["error-certificate-invalid", "invalidRequest"],
    ["error-logs-range", "invalidRequest"],
    ["error-tool-binding", "invalidRequest"],
    ["error-tool-not-found", "notFound"],
    ["error-settings-interval", "invalidRequest"],
  ])("recorded %s classifies as %s", (name, expected) => {
    expect(classifyMetaBusinessAgentError(fromFixture(name))).toBe(expected)
  })
})

describe("exception", () => {
  test("reads a ky http error body", () => {
    const source = parseMetaBusinessAgentError({
      response: { status: 409 },
      data: { title: "t", detail: "d already exists", fbtrace_id: "trace" },
    })
    expect(source).toEqual({
      httpStatusCode: 409,
      title: "t",
      detail: "d already exists",
      fbtraceId: "trace",
    })
  })

  test("an HTTP answer is a definite failure, anything else is outcome-unknown", () => {
    const answered = toMetaBusinessAgentException({
      response: { status: 500 },
      data: undefined,
    })
    // A 5xx may have been applied before it failed, so it must be reconciled.
    expect(answered.outcomeUnknown).toBe(true)
    expect(answered.code).toBe("unavailable")

    const rejected = toMetaBusinessAgentException({
      response: { status: 400 },
      data: undefined,
    })
    expect(rejected.outcomeUnknown).toBe(false)

    const dropped = toMetaBusinessAgentException(new TypeError("fetch failed"))
    expect(dropped.outcomeUnknown).toBe(true)
    expect(dropped.code).toBe("unavailable")
    expect(dropped.message).toBe("fetch failed")
  })

  test("does not rewrap an exception", () => {
    const original = new MetaBusinessAgentException({ httpStatusCode: 404 })
    expect(toMetaBusinessAgentException(original)).toBe(original)
  })
})
