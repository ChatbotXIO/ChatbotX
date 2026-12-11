import { describe, expect, test } from "vitest"
import {
  canonicalWebPage,
  canonicalWebParam,
  canonicalWebParams,
  isSameWebTouchSet,
  toWebTouchValues,
  WEB_PAGE_MAX_BYTES,
  WEB_PARAM_VALUE_MAX_BYTES,
  websiteSearchPrefixes,
} from "../src/contact-activity/web-source"

describe("canonicalWebPage", () => {
  test.each([
    ["https://Example.COM/Pricing", "https://example.com/Pricing"],
    ["https://example.com", "https://example.com/"],
    ["https://user:secret@example.com/a", "https://example.com/a"],
    ["https://example.com/a#section", "https://example.com/a"],
    ["https://example.com/a?utm_source=x&gclid=abc", "https://example.com/a"],
    ["https://example.com:443/a", "https://example.com/a"],
    ["http://example.com:80/a", "http://example.com/a"],
    ["https://example.com:8443/a", "https://example.com:8443/a"],
    ["https://example.com/a/../b/./c", "https://example.com/b/c"],
    [
      "https://bücher.example/straße",
      "https://xn--bcher-kva.example/stra%C3%9Fe",
    ],
    ["https://EXAMPLE.com/%7euser", "https://example.com/%7euser"],
  ])("canonicalizes %s", (raw, expected) => {
    expect(canonicalWebPage(raw)).toBe(expected)
  })

  test("gives equal pages one form whatever the casing, port, userinfo, query or fragment", () => {
    const forms = [
      "HTTPS://Example.com:443/p?a=1#x",
      "https://u:p@example.com/p",
      "https://example.com/p?utm_source=a",
    ].map(canonicalWebPage)

    expect(new Set(forms).size).toBe(1)
  })

  test.each([
    "javascript:alert(1)",
    "data:text/html,<p>",
    "ftp://example.com/a",
    "file:///etc/passwd",
    "chrome-extension://abc/page.html",
    "//example.com/a",
    "not a url",
    "",
  ])("rejects %s", (raw) => {
    expect(canonicalWebPage(raw)).toBeUndefined()
  })

  test("leaves hidden and direction characters of a path percent-encoded", () => {
    expect(canonicalWebPage("https://example.com/a\u202Eb\u200Bc")).toBe(
      "https://example.com/a%E2%80%AEb%E2%80%8Bc",
    )
  })

  test("keeps a page at the byte limit and drops one a byte over", () => {
    const prefix = "https://example.com/"
    const atLimit = `${prefix}${"a".repeat(WEB_PAGE_MAX_BYTES - prefix.length)}`

    expect(canonicalWebPage(atLimit)).toBe(atLimit)
    expect(canonicalWebPage(`${atLimit}a`)).toBeUndefined()
  })

  test("measures the limit on the encoded form, where a multi-byte path grows", () => {
    // Each "é" becomes %C3%A9 (6 bytes), so 70 of them overrun 400 bytes.
    expect(canonicalWebPage(`https://example.com/${"é".repeat(70)}`)).toBe(
      undefined,
    )
  })
})

describe("canonicalWebParams", () => {
  test("keeps the allow-listed parameters as name=value, in allow-list order", () => {
    expect(
      canonicalWebParams(
        "https://example.com/?ref=friend&utm_term=shoes&utm_source=google&utm_medium=cpc&utm_campaign=spring&utm_content=banner",
      ),
    ).toEqual([
      "utm_source=google",
      "utm_medium=cpc",
      "utm_campaign=spring",
      "utm_content=banner",
      "utm_term=shoes",
      "ref=friend",
    ])
  })

  test("drops click ids and every other parameter", () => {
    expect(
      canonicalWebParams(
        "https://example.com/?gclid=abc&fbclid=def&msclkid=1&session=9&UTM_SOURCE=x&utm_source_x=y",
      ),
    ).toEqual([])
  })

  test("decodes the value and keeps the first of a repeated name", () => {
    expect(
      canonicalWebParams(
        "https://example.com/?utm_campaign=spring%20sale&utm_source=a&utm_source=b",
      ),
    ).toEqual(["utm_source=a", "utm_campaign=spring sale"])
  })

  test("drops an empty or blank value", () => {
    expect(
      canonicalWebParams("https://example.com/?utm_source=&utm_medium=%20"),
    ).toEqual([])
  })

  test.each([
    ["a NUL byte", "utm_source=a%00b"],
    ["a newline", "utm_source=a%0Ab"],
    ["a tab", "utm_source=a%09b"],
    ["DEL", "utm_source=a%7Fb"],
    ["a C1 control", "utm_source=a%C2%85b"],
    ["a zero-width space", "utm_source=a%E2%80%8Bb"],
    ["a right-to-left override", "utm_source=a%E2%80%AEb"],
    ["a directional isolate", "utm_source=a%E2%81%A6b"],
  ])("drops a value with %s", (_name, query) => {
    expect(canonicalWebParams(`https://example.com/?${query}`)).toEqual([])
  })

  test("keeps a value at the byte limit and drops one over it", () => {
    const atLimit = "a".repeat(WEB_PARAM_VALUE_MAX_BYTES)

    expect(
      canonicalWebParams(`https://example.com/?utm_source=${atLimit}`),
    ).toEqual([`utm_source=${atLimit}`])
    expect(
      canonicalWebParams(`https://example.com/?utm_source=${atLimit}a`),
    ).toEqual([])
  })

  test("measures the value limit in bytes, not characters", () => {
    // 101 two-byte characters: 101 characters but 202 bytes.
    expect(
      canonicalWebParams(`https://example.com/?utm_source=${"é".repeat(101)}`),
    ).toEqual([])
  })

  test("reads no parameters from a non-http URL", () => {
    expect(canonicalWebParams("javascript:alert(1)?utm_source=a")).toEqual([])
  })
})

describe("canonicalWebParam", () => {
  test("is the stored form of an allow-listed parameter", () => {
    expect(canonicalWebParam("utm_source=newsletter")).toBe(
      "utm_source=newsletter",
    )
    expect(canonicalWebParam("utm_campaign= spring sale ")).toBe(
      "utm_campaign=spring sale",
    )
    expect(canonicalWebParam("ref=a=b")).toBe("ref=a=b")
  })

  test("agrees with what canonicalWebParams stores for the same parameter", () => {
    const [stored] = canonicalWebParams(
      "https://example.com/p?utm_campaign=spring%20sale",
    )

    expect(canonicalWebParam(stored ?? "")).toBe(stored)
  })

  test.each([
    ["a name outside the allow-list", "gclid=abc"],
    ["an upper-case name, which no writer records", "UTM_SOURCE=x"],
    ["no separator", "utm_source"],
    ["no name", "=x"],
    ["an empty value", "utm_source="],
    ["a blank value", "utm_source=   "],
    ["a control character", "utm_source=a\u0000b"],
    [
      "a value over the byte limit",
      `ref=${"x".repeat(WEB_PARAM_VALUE_MAX_BYTES + 1)}`,
    ],
  ])("refuses %s", (_name, raw) => {
    expect(canonicalWebParam(raw)).toBeUndefined()
  })
})

describe("toWebTouchValues", () => {
  test("is the page followed by its parameters", () => {
    expect(
      toWebTouchValues("https://Example.com/p?utm_source=ads&gclid=1#top"),
    ).toEqual([
      { referenceType: "webPage", value: "https://example.com/p" },
      { referenceType: "webParam", value: "utm_source=ads" },
    ])
  })

  test("is empty when the page itself cannot be recorded", () => {
    expect(toWebTouchValues("ftp://example.com/?utm_source=ads")).toEqual([])
  })
})

describe("isSameWebTouchSet", () => {
  test("is true for URLs that differ only in dropped parts", () => {
    expect(
      isSameWebTouchSet(
        toWebTouchValues("https://example.com/p?utm_source=a&gclid=1"),
        toWebTouchValues("https://EXAMPLE.com:443/p?gclid=2&utm_source=a#x"),
      ),
    ).toBe(true)
  })

  test.each([
    ["another page", "https://example.com/p", "https://example.com/q"],
    [
      "another parameter value",
      "https://example.com/p?utm_source=a",
      "https://example.com/p?utm_source=b",
    ],
    [
      "an added parameter",
      "https://example.com/p",
      "https://example.com/p?ref=x",
    ],
  ])("is false for %s", (_name, left, right) => {
    expect(
      isSameWebTouchSet(toWebTouchValues(left), toWebTouchValues(right)),
    ).toBe(false)
  })
})

describe("websiteSearchPrefixes", () => {
  test.each([
    [
      "with a scheme: scheme and host lower-cased, path as typed",
      "HTTPS://Shop.Example.com/Pricing/Pro",
      ["https://shop.example.com/Pricing/Pro"],
    ],
    [
      "surrounding spaces are dropped",
      "  https://shop.example.com/pr \n",
      ["https://shop.example.com/pr"],
    ],
    [
      "without a scheme: both schemes are tried",
      "Shop.Example.com/Pricing",
      ["https://shop.example.com/Pricing", "http://shop.example.com/Pricing"],
    ],
    [
      "a host alone",
      "Shop.Example.com",
      ["https://shop.example.com", "http://shop.example.com"],
    ],
    [
      "a scheme still being typed stays a scheme prefix",
      "HTTPS:/",
      ["https:/"],
    ],
    ["a scheme and a host being typed", "http://Sh", ["http://sh"]],
    [
      "`://` inside a path is not a scheme",
      "Shop.com/go/https://X.com/A",
      [
        "https://shop.com/go/https://X.com/A",
        "http://shop.com/go/https://X.com/A",
      ],
    ],
    [
      "the default port of the typed scheme is dropped, as it is stored",
      "https://Shop.com:443/x",
      ["https://shop.com/x"],
    ],
    [
      "without a scheme each default port belongs to its own scheme",
      "shop.com:80/x",
      ["https://shop.com:80/x", "http://shop.com/x"],
    ],
    [
      "a complete Unicode host is stored as punycode, with a scheme",
      "https://Bücher.de/X",
      ["https://xn--bcher-kva.de/X"],
    ],
    [
      "a complete Unicode host is stored as punycode, without a scheme",
      "bücher.de/x",
      ["https://xn--bcher-kva.de/x", "http://xn--bcher-kva.de/x"],
    ],
    [
      "an upper-case Unicode host",
      "BÜCHER.DE/x",
      ["https://xn--bcher-kva.de/x", "http://xn--bcher-kva.de/x"],
    ],
    [
      "a partial Unicode host stays as typed",
      "https://Bücher",
      ["https://bücher"],
    ],
    [
      "no trailing slash is added to a partial path",
      "https://a.test/pri",
      ["https://a.test/pri"],
    ],
  ])("a page, %s", (_name, raw, expected) => {
    expect(websiteSearchPrefixes("webPage", raw)).toEqual(expected)
  })

  test.each([
    ["an upper-case name", "UTM_Source=News", ["utm_source=News"]],
    ["a name still being typed", "UTM_so", ["utm_so"]],
    ["only the first = splits the name", "ref=A=B", ["ref=A=B"]],
  ])("a parameter, %s", (_name, raw, expected) => {
    expect(websiteSearchPrefixes("webParam", raw)).toEqual(expected)
  })

  test.each(["", "   ", "\t\n"])("blank text %j is no search", (raw) => {
    expect(websiteSearchPrefixes("webPage", raw)).toBeUndefined()
    expect(websiteSearchPrefixes("webParam", raw)).toBeUndefined()
  })

  test("text longer than any stored page matches nothing, measured in bytes", () => {
    const wide = `https://a.test/${"é".repeat(WEB_PAGE_MAX_BYTES / 2)}`
    expect(wide.length).toBeLessThan(WEB_PAGE_MAX_BYTES)
    expect(websiteSearchPrefixes("webPage", wide)).toEqual([])
    expect(
      websiteSearchPrefixes(
        "webPage",
        `https://a.test/${"a".repeat(WEB_PAGE_MAX_BYTES)}`,
      ),
    ).toEqual([])
  })

  test("a parameter longer than any stored one matches nothing", () => {
    expect(
      websiteSearchPrefixes(
        "webParam",
        `utm_campaign=${"a".repeat(WEB_PARAM_VALUE_MAX_BYTES + 1)}`,
      ),
    ).toEqual([])
  })
})
