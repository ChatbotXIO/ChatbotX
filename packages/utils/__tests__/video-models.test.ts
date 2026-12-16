import { describe, expect, test } from "vitest"
import {
  aiVideoBlockOf,
  aiVideoRefusalOf,
  aiVideoStartImageRefusalOf,
  SEEDANCE_DEFAULT_MODELS,
} from "../src/video-models"

const request = {
  aspect: "9:16",
  audio: true,
  hasImage: false,
  referenceImageCount: 0,
  resolution: "720p",
  seconds: 5,
}

describe("aiVideoBlockOf", () => {
  test.each([
    [{ connected: true, perDay: 0 }, "off"],
    [{ connected: false, perDay: 0 }, "off"],
    [{ connected: false, perDay: 10 }, "notConnected"],
    [{ connected: true, perDay: 10 }, null],
  ] as const)("%j is %s", (props, expected) => {
    expect(aiVideoBlockOf(props)).toBe(expected)
  })
})

describe("aiVideoRefusalOf", () => {
  test("a request the model can make is not refused", () => {
    expect(
      aiVideoRefusalOf(SEEDANCE_DEFAULT_MODELS.byteplus, request),
    ).toBeNull()
  })

  test.each([
    ["an unknown model", "nope", request, "nope is unknown"],
    [
      "too few seconds",
      SEEDANCE_DEFAULT_MODELS.byteplus,
      { ...request, seconds: 3 },
      "4 to 15",
    ],
    [
      "too many seconds",
      SEEDANCE_DEFAULT_MODELS.byteplus,
      { ...request, seconds: 16 },
      "4 to 15",
    ],
    [
      "a resolution it does not make (1080p on the 2.0 fast model)",
      "dreamina-seedance-2-0-fast-260128",
      { ...request, resolution: "1080p" },
      "480p, 720p",
    ],
    [
      "a resolution that does not exist",
      SEEDANCE_DEFAULT_MODELS.byteplus,
      { ...request, resolution: "8k" },
      "not 8k",
    ],
    [
      "a ratio it does not offer",
      SEEDANCE_DEFAULT_MODELS.byteplus,
      { ...request, aspect: "2:3" },
      "ratio 2:3",
    ],
  ])("%s is refused with its reason", (_name, model, asked, reason) => {
    expect(aiVideoRefusalOf(model, asked)).toContain(reason)
  })

  test("the full models make 1080p, the flash, fast and mini models only 480p and 720p; 4k is never offered", () => {
    for (const resolution of ["480p", "720p", "1080p"]) {
      expect(
        aiVideoRefusalOf("dreamina-seedance-2-5-260628", {
          ...request,
          resolution,
        }),
      ).toBeNull()
    }
    for (const model of [
      "dreamina-seedance-2-5-flash-261115",
      "dreamina-seedance-2-0-mini-260615",
    ]) {
      expect(aiVideoRefusalOf(model, request)).toBeNull()
      expect(
        aiVideoRefusalOf(model, { ...request, resolution: "1080p" }),
      ).not.toBeNull()
    }
    expect(
      aiVideoRefusalOf("dreamina-seedance-2-5-260628", {
        ...request,
        resolution: "4k",
      }),
    ).not.toBeNull()
  })

  test("reference images: exclusive with a first frame, counted per model", () => {
    const refs = (referenceImageCount: number) => ({
      ...request,
      referenceImageCount,
    })
    expect(
      aiVideoRefusalOf(SEEDANCE_DEFAULT_MODELS.byteplus, refs(9)),
    ).toBeNull()
    expect(
      aiVideoRefusalOf(SEEDANCE_DEFAULT_MODELS.byteplus, refs(10)),
    ).toContain("at most 9")
    expect(
      aiVideoRefusalOf("dreamina-seedance-2-5-260628", refs(30)),
    ).toBeNull()
    expect(
      aiVideoRefusalOf("dreamina-seedance-2-5-260628", refs(31)),
    ).toContain("at most 30")
    expect(
      aiVideoRefusalOf("dreamina-seedance-2-5-flash-261115", refs(10)),
    ).toBeNull()
    expect(
      aiVideoRefusalOf("dreamina-seedance-2-5-flash-261115", refs(11)),
    ).toContain("at most 10")
    expect(
      aiVideoRefusalOf(SEEDANCE_DEFAULT_MODELS.byteplus, {
        ...refs(1),
        hasImage: true,
      }),
    ).toContain("not both")
    // Reference-to-video keeps the ratio check: only a first frame sets the shape.
    expect(
      aiVideoRefusalOf(SEEDANCE_DEFAULT_MODELS.byteplus, {
        ...refs(1),
        aspect: "2:3",
      }),
    ).toContain("ratio 2:3")
  })

  test("a first-frame picture sets the shape, so the ratio is not checked", () => {
    expect(
      aiVideoRefusalOf(SEEDANCE_DEFAULT_MODELS.byteplus, {
        ...request,
        aspect: "2:3",
        hasImage: true,
      }),
    ).toBeNull()
  })
})

describe("aiVideoStartImageRefusalOf", () => {
  const ok = { bytes: 1_000_000, height: 1920, width: 1080 }

  test("a picture inside the documented limits is accepted, at the edges too", () => {
    expect(aiVideoStartImageRefusalOf(ok)).toBeNull()
    expect(
      aiVideoStartImageRefusalOf({ bytes: 1, height: 300, width: 750 }),
    ).toBeNull()
    expect(
      aiVideoStartImageRefusalOf({ bytes: 1, height: 6000, width: 2400 }),
    ).toBeNull()
  })

  test.each([
    ["a side under 300 px", { ...ok, width: 299 }, "300 to 6000"],
    [
      "a side over 6000 px",
      { ...ok, height: 6001, width: 3000 },
      "300 to 6000",
    ],
    [
      "too wide (ratio over 2.5)",
      { ...ok, height: 400, width: 1001 },
      "0.4 to 2.5",
    ],
    [
      "too tall (ratio under 0.4)",
      { ...ok, height: 2501, width: 1000 },
      "0.4 to 2.5",
    ],
    ["30 MB or more", { ...ok, bytes: 30 * 1024 * 1024 }, "30 MB"],
  ])("%s is refused", (_name, image, reason) => {
    expect(aiVideoStartImageRefusalOf(image)).toContain(reason)
  })
})
