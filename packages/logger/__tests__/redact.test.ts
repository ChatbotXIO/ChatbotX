import { describe, expect, test } from "vitest"
import {
  capText,
  DEFAULT_MAX_LOG_CHARS,
  redactSecrets,
  scrubSecretsInString,
  toLogSafeError,
} from "../src/redact"

const TOKEN = "EAABsecret1234567890"
const GRAPH_URL = `https://graph.facebook.com/v25.0/123?fields=name&access_token=${TOKEN}`

describe("redactSecrets", () => {
  test("redacts the camelCase secrets of an API request body", () => {
    const result = redactSecrets({
      accessToken: "system-user-token",
      appSecret: "app-secret",
      clientSecret: "client-secret",
      pageIds: ["1"],
    }) as Record<string, unknown>

    expect(result).toEqual({
      accessToken: "[redacted]",
      appSecret: "[redacted]",
      clientSecret: "[redacted]",
      pageIds: ["1"],
    })
  })

  test("redacts top-level sensitive keys and keeps ordinary ones", () => {
    const result = redactSecrets({
      access_token: "abc",
      apiKey: "xyz",
      api_key: "xyz",
      verify_token: "vt",
      password: "hunter2",
      signature: "sig",
      userId: "keep-me",
    }) as Record<string, unknown>

    expect(result.access_token).toBe("[redacted]")
    expect(result.apiKey).toBe("[redacted]")
    expect(result.api_key).toBe("[redacted]")
    expect(result.verify_token).toBe("[redacted]")
    expect(result.password).toBe("[redacted]")
    expect(result.signature).toBe("[redacted]")
    expect(result.userId).toBe("keep-me")
  })

  test("does not redact ordinary keys such as tokenCount (exact-match guard)", () => {
    const result = redactSecrets({ tokenCount: 42 }) as Record<string, unknown>

    expect(result.tokenCount).toBe(42)
  })

  test("redacts sensitive keys nested in objects and arrays", () => {
    const result = redactSecrets({
      user: { name: "alice", token: "secret-token" },
      entries: [{ client_secret: "s1", value: 1 }],
    }) as {
      user: { name: string; token: string }
      entries: Array<{ client_secret: string; value: number }>
    }

    expect(result.user.token).toBe("[redacted]")
    expect(result.user.name).toBe("alice")
    expect(result.entries[0].client_secret).toBe("[redacted]")
    expect(result.entries[0].value).toBe(1)
  })

  test("redacts the SDP value nested in a WhatsApp calling session under calls[] (the `sdp` key, not the whole session)", () => {
    const sentinel = "v=0 SENTINEL-SDP-OFFER-DO-NOT-LOG"
    const result = redactSecrets({
      entry: [
        {
          changes: [
            {
              field: "calls",
              value: {
                calls: [
                  {
                    id: "wacid.ABC",
                    event: "connect",
                    session: { sdp_type: "offer", sdp: sentinel },
                  },
                ],
              },
            },
          ],
        },
      ],
    }) as {
      entry: Array<{
        changes: Array<{
          value: {
            calls: Array<{
              id: string
              session: { sdp_type: string; sdp: string }
            }>
          }
        }>
      }>
    }

    const call = result.entry[0].changes[0].value.calls[0]
    // Only the `sdp` value is redacted — the `session` wrapper itself is kept
    // (adding `session` to the global key set was too broad a blast radius; the
    // SDP is the actual secret). See `packages/logger/src/redact.ts`.
    expect(call.session.sdp).toBe("[redacted]")
    expect(call.session.sdp_type).toBe("offer")
    expect(call.id).toBe("wacid.ABC")
    expect(JSON.stringify(result)).not.toContain(sentinel)
  })

  test("passes primitives through untouched", () => {
    expect(redactSecrets(42)).toBe(42)
    expect(redactSecrets("hello")).toBe("hello")
    expect(redactSecrets(null)).toBe(null)
    expect(redactSecrets(true)).toBe(true)
  })

  test("does not mutate the input", () => {
    const input = { token: "secret", nested: { password: "p" } }
    redactSecrets(input)

    expect(input.token).toBe("secret")
    expect(input.nested.password).toBe("p")
  })

  test("drops subtrees deeper than the depth limit without throwing", () => {
    let nested: unknown = { token: "deep-secret" }
    for (let i = 0; i < 200; i++) {
      nested = { child: nested }
    }

    let result: unknown
    expect(() => {
      result = redactSecrets(nested)
    }).not.toThrow()

    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain("deep-secret")
    expect(serialized).toContain("[omitted: too deeply nested]")
  })
})

describe("capText", () => {
  test("leaves text at or under the limit untouched", () => {
    expect(capText("hello", 10)).toBe("hello")
    expect(capText("a".repeat(10), 10)).toBe("a".repeat(10))
  })

  test("truncates and appends a marker when over the limit", () => {
    const result = capText("a".repeat(20), 10)

    expect(result.startsWith("a".repeat(10))).toBe(true)
    expect(result).toContain("…[truncated 10 chars]")
  })

  test("defaults to DEFAULT_MAX_LOG_CHARS", () => {
    const result = capText("a".repeat(DEFAULT_MAX_LOG_CHARS + 100))

    expect(result).toContain("…[truncated 100 chars]")
  })

  test("does not split a trailing surrogate pair", () => {
    // "😀" is a surrogate pair; place its high half on the cap boundary.
    const text = `${"a".repeat(9)}😀${"a".repeat(5)}`
    const result = capText(text, 10)
    const retained = result.slice(0, result.indexOf("…[truncated"))
    const lastCode = retained.charCodeAt(retained.length - 1)

    expect(lastCode >= 0xd8_00 && lastCode <= 0xdb_ff).toBe(false)
  })
})

describe("scrubSecretsInString", () => {
  test("redacts a token embedded in a URL query string", () => {
    const result = scrubSecretsInString(GRAPH_URL)

    expect(result).not.toContain(TOKEN)
    expect(result).toContain("access_token=[redacted]")
    expect(result).toContain("fields=name")
  })

  test("redacts a bare Gemini key query parameter", () => {
    const key = "AIzaSensitiveValue"
    const result = scrubSecretsInString(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${key}`,
    )

    expect(result).not.toContain(key)
    expect(result).toContain("key=[redacted]")
  })

  test("redacts the credentials of a URL, keeping its scheme and host", () => {
    expect(
      scrubSecretsInString(
        "tunnel failed: http://user:s3cret@vn.proxy.example:8080 refused",
      ),
    ).toBe("tunnel failed: http://[redacted]@vn.proxy.example:8080 refused")
  })

  test("redacts URL credentials whatever precedes the scheme, however long", () => {
    for (const prefix of ["-x", "...", "a".repeat(5000)]) {
      expect(scrubSecretsInString(`${prefix}http://u:p@h`)).toBe(
        `${prefix}http://[redacted]@h`,
      )
    }
    expect(scrubSecretsInString(`http://${"u".repeat(600)}:p@h`)).toBe(
      "http://[redacted]@h",
    )
  })

  test("scrubs a long run of scheme-like text in linear time", () => {
    // 64 KB of `a.a.a…`: a pattern that can start a match at every letter
    // rescans the run each time (over a second); this must stay well below.
    const startedAt = performance.now()
    scrubSecretsInString("a.".repeat(32 * 1024))
    scrubSecretsInString(`http://${"x".repeat(64 * 1024)}`)
    scrubSecretsInString("://a".repeat(16 * 1024))

    expect(performance.now() - startedAt).toBeLessThan(200)
  })

  test("redacts a login ticket or session id in a query string", () => {
    const result = scrubSecretsInString(
      "/passport/web/check?ticket=T1&sessionid=S2&aid=1459",
    )

    expect(result).toBe(
      "/passport/web/check?ticket=[redacted]&sessionid=[redacted]&aid=1459",
    )
  })

  test("leaves a string without secrets untouched", () => {
    expect(scrubSecretsInString("just a message")).toBe("just a message")
    expect(scrubSecretsInString("mail a@b.com at https://x.com")).toBe(
      "mail a@b.com at https://x.com",
    )
  })
})

describe("redactSecrets URL-value scrubbing", () => {
  test("scrubs a token inside a nested string value, not just by key", () => {
    const result = redactSecrets({ requestUrl: GRAPH_URL }) as Record<
      string,
      unknown
    >

    expect(JSON.stringify(result)).not.toContain(TOKEN)
    expect(result.requestUrl).toContain("access_token=[redacted]")
  })
})

describe("toLogSafeError", () => {
  test("scrubs a token from an error message and stack, dropping nested fields", () => {
    const error = Object.assign(
      new Error(`Request to ${GRAPH_URL} failed`),
      // A real HTTP-client error carries the request URL on a nested field.
      { request: { url: GRAPH_URL }, response: { status: 400 } },
    )

    const result = toLogSafeError(error)
    const serialized = JSON.stringify(result)

    expect(serialized).not.toContain(TOKEN)
    expect(result.name).toBe("Error")
    expect(result.message).toContain("access_token=[redacted]")
    // Nested request/response are dropped entirely (their getters are never
    // walked), so no credential can hide there.
    expect(result).not.toHaveProperty("request")
    expect(result).not.toHaveProperty("response")
  })

  test("handles a non-Error thrown value", () => {
    expect(toLogSafeError("boom")).toEqual({
      name: "NonError",
      message: "boom",
    })
  })
})

describe("debug_token request secrets", () => {
  const URL_WITH_TOKENS =
    "Request timed out: GET https://graph.facebook.com/v25.0/debug_token?input_token=PAGE-SECRET&access_token=APP-SECRET&appsecret_proof=PROOF-SECRET&client_secret=CS-SECRET"

  test("scrubs input_token, access_token, appsecret_proof and client_secret in a URL string", () => {
    const result = scrubSecretsInString(URL_WITH_TOKENS)

    for (const secret of [
      "PAGE-SECRET",
      "APP-SECRET",
      "PROOF-SECRET",
      "CS-SECRET",
    ]) {
      expect(result).not.toContain(secret)
    }
  })

  test("redacts input_token and appsecret_proof by key name", () => {
    expect(
      redactSecrets({ appsecret_proof: "p", input_token: "t", keep: "ok" }),
    ).toEqual({
      appsecret_proof: "[redacted]",
      input_token: "[redacted]",
      keep: "ok",
    })
  })
})
