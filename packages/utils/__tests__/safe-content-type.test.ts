import { describe, expect, test } from "vitest"
import {
  isSafeContentType,
  isSvgContentType,
  withPageExtension,
} from "../src/safe-content-type"

describe("isSafeContentType", () => {
  test.each([
    "text/html",
    "TEXT/HTML",
    " text/html ; charset=utf-8",
    "application/xhtml+xml",
    "text/xml",
    "application/xml",
    "application/atom+xml",
    "image/svg+xml",
    "image/svg+xml; charset=utf-8",
    "text/xsl",
    "text/javascript",
    "application/javascript",
    "application/x-javascript",
    "application/ecmascript",
    "text/ecmascript",
    "multipart/x-mixed-replace; boundary=b",
    "application/unknown",
    "unknown/unknown",
    "Unknown/Unknown",
    "application/x-unknown-content-type",
    "",
    "   ",
    "html",
    "text/",
    "/html",
    "text/html/extra",
    "text/ht ml",
    "*/*",
    "text/*",
    "image/*",
    "text/plain, text/html",
    ";charset=utf-8",
    "text/html(x",
    "text/html x",
    "(text/html",
    'text/html"',
    "text//html",
    "text/ html",
    "image/png;a=b,text/html",
    "image/png,unknown/unknown",
    "multipart/mixed",
    "multipart/form-data; boundary=abc",
    "foo/bar",
    "multipart/byteranges; boundary=b",
    "application/mathml+xml",
    "application/vnd.mozilla.xul+xml",
    "text/rdf",
    "imagex/foo",
    "application/vndfoo",
    "text/jscript",
  ])("treats %j as not safe", (contentType) => {
    expect(isSafeContentType(contentType)).toBe(false)
  })

  test.each([
    "application/pdf",
    "text/plain",
    "text/plain; charset=utf-8",
    "text/plain;",
    "text/css",
    "text/csv; charset=utf-8",
    "application/json",
    "message/rfc822",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/msword",
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
    "image/gif",
    "video/mp4",
    "audio/ogg",
    "application/zip",
    "application/x-zip-compressed",
    "application/x-gzip",
    "application/octet-stream",
    "text/plain; charset=a,b",
    "video/webm;codecs=vp8,opus",
    'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
    "image/heic",
    "image/x-icon",
    "audio/mpeg",
    "font/woff2",
    "application/vnd.ms-excel",
    "application/vnd.oasis.opendocument.text",
    "text/vcard",
  ])("treats %j as safe", (contentType) => {
    expect(isSafeContentType(contentType)).toBe(true)
  })
})

describe("withPageExtension", () => {
  test.each([
    ["a/b/key", "text/html", "a/b/key.html"],
    ["a/b/key", "application/xhtml+xml", "a/b/key.html"],
    ["a/b/key", "image/svg+xml", "a/b/key.svg"],
    ["a/b/key", "text/xml", "a/b/key.xml"],
    ["a/b/key", "application/atom+xml", "a/b/key.xml"],
    ["a/b/key", "image/png", "a/b/key"],
    ["a/b/key", "application/pdf", "a/b/key"],
    [
      "a/b/key",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "a/b/key",
    ],
    ["a/b/key", "text/javascript", "a/b/key"],
    ["a/b/key", "application/unknown", "a/b/key"],
    ["key", "image/svg+xml, image/svg+xml", "key.svg"],
    ["a/b/key.png", "image/svg+xml", "a/b/key.png"],
    ["a.b/key", "text/html", "a.b/key.html"],
  ])("%j with %j -> %j", (key, contentType, expected) => {
    expect(withPageExtension(key, contentType)).toBe(expected)
  })
})

describe("isSvgContentType", () => {
  test.each([
    ["image/svg+xml", true],
    ["IMAGE/SVG+XML; charset=utf-8", true],
    ["image/svg+xml, image/svg+xml", true],
    ["image/png", false],
  ])("%j -> %j", (contentType, expected) => {
    expect(isSvgContentType(contentType)).toBe(expected)
  })
})
