import { describe, expect, test } from "vitest"
import {
  classifyTransportFailure,
  NOT_SENT_ERROR_CODES,
  NOT_SENT_WHEN_CONNECTING_CODES,
} from "../src/transport-error"

const withCode = (code: string) => Object.assign(new Error(code), { code })
const fetchFailed = (code: string) =>
  new TypeError("fetch failed", { cause: withCode(code) })

describe("classifyTransportFailure", () => {
  test.each([
    ...NOT_SENT_ERROR_CODES,
  ])("%s before the connection is not sent, directly or one cause deep", (code) => {
    expect(classifyTransportFailure(withCode(code))).toBe("notSent")
    expect(classifyTransportFailure(fetchFailed(code))).toBe("notSent")
  })

  test.each([
    ...NOT_SENT_WHEN_CONNECTING_CODES,
  ])("%s is not sent when the connect step failed, but unknown on an established connection", (code) => {
    const connecting = new TypeError("fetch failed", {
      cause: Object.assign(new Error(code), { code, syscall: "connect" }),
    })
    const timedOut = new TypeError("fetch failed", {
      cause: Object.assign(new Error(code), {
        code,
        name: "ConnectTimeoutError",
      }),
    })

    expect(classifyTransportFailure(connecting)).toBe("notSent")
    expect(classifyTransportFailure(timedOut)).toBe("notSent")
    expect(classifyTransportFailure(fetchFailed(code))).toBe("unknown")
    expect(
      classifyTransportFailure(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error(code), { code, syscall: "read" }),
        }),
      ),
    ).toBe("unknown")
  })

  test.each([
    "ECONNRESET",
    "EPIPE",
    "UND_ERR_SOCKET",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
  ])("%s after the connection stays unknown", (code) => {
    expect(classifyTransportFailure(fetchFailed(code))).toBe("unknown")
  })

  test.each([
    [
      "a timeout",
      Object.assign(new Error("timed out"), { name: "TimeoutError" }),
    ],
    ["an abort", Object.assign(new Error("aborted"), { name: "AbortError" })],
    ["an unreadable 2xx body", new SyntaxError("Unexpected end of JSON input")],
  ])("%s is unknown", (_label, error) => {
    expect(classifyTransportFailure(error)).toBe("unknown")
  })

  test("an error with an HTTP answer, or one that is no error, is answered", () => {
    const http = Object.assign(new Error("503"), { response: { status: 503 } })
    expect(classifyTransportFailure(http)).toBe("answered")
    expect(classifyTransportFailure(new Error("x", { cause: http }))).toBe(
      "answered",
    )
    expect(classifyTransportFailure("boom")).toBe("answered")
    expect(classifyTransportFailure(undefined)).toBe("answered")
  })

  test("only one cause hop is unwrapped", () => {
    const deep = new Error("a", {
      cause: new Error("b", { cause: withCode("ENOTFOUND") }),
    })
    expect(classifyTransportFailure(deep)).toBe("unknown")
  })
})
