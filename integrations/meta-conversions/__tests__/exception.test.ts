import { NOT_SENT_ERROR_CODES } from "@chatbotx.io/utils/transport-error"
import { describe, expect, test } from "vitest"
import {
  classifySendFailure,
  isInvalidCustomerIdentityError,
  isRetryableMetaConversionsStatus,
  MetaConversionsException,
} from "../src/exception"

describe("Meta Conversions error classification", () => {
  test("classifies only retry-safe HTTP statuses as retryable", () => {
    expect(isRetryableMetaConversionsStatus(408)).toBe(true)
    expect(isRetryableMetaConversionsStatus(409)).toBe(true)
    expect(isRetryableMetaConversionsStatus(429)).toBe(true)
    expect(isRetryableMetaConversionsStatus(500)).toBe(true)
    expect(isRetryableMetaConversionsStatus(504)).toBe(true)
    expect(isRetryableMetaConversionsStatus(400)).toBe(false)
    expect(isRetryableMetaConversionsStatus(403)).toBe(false)
  })

  test("stores retryable classification on the typed exception", () => {
    const retryableError = new MetaConversionsException({
      httpStatusCode: 429,
      message: "Rate limited",
    })
    const terminalError = new MetaConversionsException({
      httpStatusCode: 400,
      message: "Invalid parameter",
    })

    expect(retryableError.retryable).toBe(true)
    expect(terminalError.retryable).toBe(false)
  })
})

describe("classifySendFailure: unknown outcomes", () => {
  const source = { httpStatusCode: 400, message: "x" }

  test("a transport failure with no HTTP answer is unknown", () => {
    expect(
      classifySendFailure(
        new MetaConversionsException(source, false, new Error("timed out")),
      ) === "unknown",
    ).toBe(true)
  })

  test("an HTTP error response is a definite failure", () => {
    const httpError = Object.assign(new Error("HTTP 503"), {
      response: { status: 503 },
    })
    expect(
      classifySendFailure(
        new MetaConversionsException({ httpStatusCode: 503 }, true, httpError),
      ) === "unknown",
    ).toBe(false)
  })

  test("an error without a transport failure behind it, or a foreign error, is not unknown", () => {
    expect(classifySendFailure(new MetaConversionsException(source))).not.toBe(
      "unknown",
    )
    expect(classifySendFailure(new Error("x"))).toBe("local")
  })
})

describe("classifySendFailure: failures before the request was sent", () => {
  const source = { httpStatusCode: 400, message: "x" }
  const fetchFailed = (code: string) =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error(code), { code }),
    })

  test.each([
    ...NOT_SENT_ERROR_CODES,
  ])("%s is not sent, so it is not an unknown outcome", (code) => {
    const error = new MetaConversionsException(source, false, fetchFailed(code))
    expect(classifySendFailure(error)).toBe("notSent")
  })

  test.each([
    "ECONNRESET",
    "UND_ERR_SOCKET",
    "EPIPE",
  ])("%s after connecting stays unknown", (code) => {
    expect(
      classifySendFailure(
        new MetaConversionsException(source, false, fetchFailed(code)),
      ),
    ).toBe("unknown")
  })

  test("a timeout and an abort stay unknown", () => {
    for (const name of ["TimeoutError", "AbortError"]) {
      const origin = Object.assign(new Error(name), { name })
      expect(
        classifySendFailure(
          new MetaConversionsException(source, false, origin),
        ),
      ).toBe("unknown")
    }
  })
})

describe("classifySendFailure: routes that vanish", () => {
  const source = { httpStatusCode: 400, message: "x" }
  const origin = (extra: object) =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("route"), {
        code: "EHOSTUNREACH",
        ...extra,
      }),
    })

  test("EHOSTUNREACH is not sent only when the connect step failed", () => {
    expect(
      classifySendFailure(
        new MetaConversionsException(
          source,
          false,
          origin({ syscall: "connect" }),
        ),
      ),
    ).toBe("notSent")
    expect(
      classifySendFailure(
        new MetaConversionsException(source, false, origin({})),
      ),
    ).toBe("unknown")
  })
})

describe("isInvalidCustomerIdentityError", () => {
  const refused = (subCode: number, message: string) =>
    new MetaConversionsException({ httpStatusCode: 400, subCode, message })

  test("subcode 2804019 naming a user_data chat-identity param is a customer refusal", () => {
    expect(
      isInvalidCustomerIdentityError(
        refused(
          2_804_019,
          "(#100 - 2804019) Invalid parameter. Param $['data'][0]['user_data']['page_scoped_user_id'][0] must be a number",
        ),
      ),
    ).toBe(true)
  })

  test("subcode 2804019 about another field, or another subcode, is not", () => {
    expect(
      isInvalidCustomerIdentityError(
        refused(
          2_804_019,
          "Invalid parameter. Param $['data'][0]['custom_data']['currency'] must be a valid currency",
        ),
      ),
    ).toBe(false)
    expect(
      isInvalidCustomerIdentityError(
        refused(
          33,
          "Param $['data'][0]['user_data']['page_scoped_user_id'][0] must be a number",
        ),
      ),
    ).toBe(false)
    expect(isInvalidCustomerIdentityError(new Error("x"))).toBe(false)
  })
})
