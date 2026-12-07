import { NOT_SENT_ERROR_CODES } from "@chatbotx.io/utils/transport-error"
import { describe, expect, test } from "vitest"
import {
  classifySendFailure,
  WhatsappConversionsApiException,
} from "../src/api/conversions"

const source = { httpStatusCode: 400, message: "x" }
const failure = (origin: unknown) =>
  new WhatsappConversionsApiException(source, false, origin)
const fetchFailed = (code: string) =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error(code), { code }),
  })

describe("WhatsApp conversions send failure", () => {
  test.each([
    ...NOT_SENT_ERROR_CODES,
  ])("%s before the connection is not sent, so it is not an unknown outcome", (code) => {
    expect(classifySendFailure(failure(fetchFailed(code)))).toBe("notSent")
  })

  test.each([
    "ECONNRESET",
    "UND_ERR_SOCKET",
  ])("%s after connecting is unknown", (code) => {
    expect(classifySendFailure(failure(fetchFailed(code)))).toBe("unknown")
  })

  test("a timeout, an abort and an unreadable 2xx are unknown", () => {
    for (const origin of [
      Object.assign(new Error("t"), { name: "TimeoutError" }),
      Object.assign(new Error("a"), { name: "AbortError" }),
      new SyntaxError("Unexpected end of JSON input"),
    ]) {
      expect(classifySendFailure(failure(origin))).toBe("unknown")
    }
  })

  test("an HTTP error response is definite, and a foreign error is not a send failure", () => {
    const http = Object.assign(new Error("503"), { response: { status: 503 } })
    expect(classifySendFailure(failure(http))).not.toBe("unknown")
    expect(classifySendFailure(new Error("x"))).toBe("local")
  })
})

describe("WhatsApp conversions send failure: routes that vanish", () => {
  const origin = (extra: object) =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("route"), {
        code: "ENETUNREACH",
        ...extra,
      }),
    })

  test("ENETUNREACH is not sent only when the connect step failed", () => {
    expect(classifySendFailure(failure(origin({ syscall: "connect" })))).toBe(
      "notSent",
    )
    expect(classifySendFailure(failure(origin({})))).toBe("unknown")
  })
})
