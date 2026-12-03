import {
  type MetaBusinessAgentErrorCode,
  MetaBusinessAgentException,
} from "@chatbotx.io/integration-meta-business-agent"
import { describe, expect, test, vi } from "vitest"

// The destination module imports the runtime (database, Redis); this test only
// needs its pure failure classification.
vi.mock("../src/meta-business-agent/runtime", () => ({}))

const { classifyKnowledgeFileFailure, knowledgeFileRefusalErrorCode } =
  await import("../src/meta-business-agent/knowledge-file-destination")

const failure = (
  code: MetaBusinessAgentErrorCode,
  options: { httpStatusCode?: number; outcomeUnknown?: boolean } = {},
) =>
  new MetaBusinessAgentException(
    { httpStatusCode: options.httpStatusCode ?? 400 },
    { code, outcomeUnknown: options.outcomeUnknown ?? false },
  )

describe("classifyKnowledgeFileFailure (the §6.2 failure table)", () => {
  test.each([
    ["a 429", failure("rateLimited", { httpStatusCode: 429 })],
    [
      "a request that was never sent (connection refused)",
      failure("unavailable", { httpStatusCode: 502 }),
    ],
  ])("%s did not apply: retry", (_name, error) => {
    expect(classifyKnowledgeFileFailure(error)).toBe("notApplied")
  })

  test.each([
    [
      "an answered 401 refusal",
      failure("noAccess", { httpStatusCode: 401 }),
      "accessDenied",
    ],
    [
      "terms not accepted",
      failure("termsRequired", { httpStatusCode: 403 }),
      "notReady",
    ],
    ["not onboarded", failure("notOnboarded"), "notReady"],
    ["routing not set up", failure("routingSetupRequired"), "notReady"],
    ["payment required", failure("paymentRequired"), "notReady"],
    [
      "a 404",
      failure("notFound", { httpStatusCode: 404 }),
      "targetUnavailable",
    ],
  ])("%s is a final refusal with code %s", (_name, error, errorCode) => {
    expect(classifyKnowledgeFileFailure(error)).toBe("refused")
    expect(knowledgeFileRefusalErrorCode(error)).toBe(errorCode)
  })

  test.each([
    [
      "a timeout or dropped connection after sending started",
      failure("unavailable", { httpStatusCode: 502, outcomeUnknown: true }),
    ],
    [
      "a 503",
      failure("unavailable", { httpStatusCode: 503, outcomeUnknown: true }),
    ],
    [
      "a 500",
      failure("unavailable", { httpStatusCode: 500, outcomeUnknown: true }),
    ],
    ["a 409 duplicate name", failure("alreadyExists", { httpStatusCode: 409 })],
    ["another 409", failure("conflict", { httpStatusCode: 409 })],
    ["an unreadable 2xx answer", failure("invalidResponse")],
  ])("%s may have applied: reconcile, never resend", (_name, error) => {
    expect(classifyKnowledgeFileFailure(error)).toBe("maybeApplied")
  })

  test("an unknown outcome wins over the code, whatever the status said", () => {
    expect(
      classifyKnowledgeFileFailure(
        failure("rateLimited", { httpStatusCode: 429, outcomeUnknown: true }),
      ),
    ).toBe("maybeApplied")
  })

  test.each([
    ["a 400 content rejection", failure("contentRejected")],
    [
      "another definite 4xx",
      failure("invalidRequest", { httpStatusCode: 422 }),
    ],
  ])("%s is final", (_name, error) => {
    expect(classifyKnowledgeFileFailure(error)).toBe("rejected")
  })

  test("an error that is not Meta's cannot be proven unsent, so it is reconciled", () => {
    expect(classifyKnowledgeFileFailure(new TypeError("fetch failed"))).toBe(
      "maybeApplied",
    )
  })
})
