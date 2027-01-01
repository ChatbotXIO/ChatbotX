import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  SvgConversionError,
  svgPngSize,
  svgToPng,
} from "@/lib/upload/svg-to-png"

const SVG_NS = "http://www.w3.org/2000/svg"
const SVG_EXTENSION = /\.svg$/i

const svgFile = (markup: string, name = "logo.svg", type = "image/svg+xml") =>
  new File([markup], name, { type })

const readText = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })

describe("svgPngSize", () => {
  test.each([
    ["numeric width and height", { width: "200", height: "100" }, 1024, 512],
    ["px width and height", { width: "50px", height: "100px" }, 512, 1024],
    [
      "the viewBox when width and height are missing",
      { viewBox: "0 0 20 40" },
      512,
      1024,
    ],
    [
      "the viewBox when the size is not numeric",
      { width: "100%", height: "10em", viewBox: "0,0,300,150" },
      1024,
      512,
    ],
    ["the default size with nothing", {}, 1024, 512],
    [
      "the default size for a viewBox without area",
      { viewBox: "0 0 0 10" },
      1024,
      512,
    ],
  ])("takes the size from %s and scales the longest side to 1024", (_name, attributes, width, height) => {
    expect(svgPngSize(attributes)).toMatchObject({ width, height })
  })

  test("keeps a viewBox that is given", () => {
    expect(
      svgPngSize({ width: "10", height: "10", viewBox: "5 5 10 10" }).viewBox,
    ).toBe("5 5 10 10")
  })

  test("adds a viewBox from the size when there is none", () => {
    expect(svgPngSize({ width: "200", height: "100" }).viewBox).toBe(
      "0 0 200 100",
    )
    expect(svgPngSize({}).viewBox).toBe("0 0 300 150")
  })

  test.each([
    ["4in", "0 0 384 384"],
    ["2.54cm", "0 0 96 96"],
    ["25.4mm", "0 0 96 96"],
    ["72pt", "0 0 96 96"],
    ["6pc", "0 0 96 96"],
  ])("reads a size of %s in pixels", (size, viewBox) => {
    expect(svgPngSize({ width: size, height: size })).toEqual({
      width: 1024,
      height: 1024,
      viewBox,
    })
  })

  test("never returns a side below one pixel", () => {
    expect(svgPngSize({ width: "10000", height: "1" })).toMatchObject({
      width: 1024,
      height: 1,
    })
  })
})

type FakeContext = { drawImage: ReturnType<typeof vi.fn>; fillRect: unknown }

describe("svgToPng", () => {
  let imageOutcome: "load" | "error"
  let blobOutcome: Blob | null
  let drawFailure: Error | undefined
  let context: FakeContext | null
  let svgBlobs: Blob[]
  let sizes: Array<{ width: number; height: number }>
  const createObjectURL = vi.fn()
  const revokeObjectURL = vi.fn()

  beforeEach(() => {
    imageOutcome = "load"
    blobOutcome = new Blob(["png-bytes"], { type: "image/png" })
    drawFailure = undefined
    svgBlobs = []
    sizes = []
    context = {
      drawImage: vi.fn(() => {
        if (drawFailure) {
          throw drawFailure
        }
      }),
      fillRect: vi.fn(),
    }
    createObjectURL.mockImplementation((blob: Blob) => {
      svgBlobs.push(blob)
      return "blob:svg-1"
    })
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL, revokeObjectURL }),
    )
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        set src(_value: string) {
          queueMicrotask(() =>
            imageOutcome === "load" ? this.onload?.() : this.onerror?.(),
          )
        }
      },
    )
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      function (this: HTMLCanvasElement) {
        sizes.push({ width: this.width, height: this.height })
        return context as never
      },
    )
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (callback) => callback(blobOutcome),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  test("returns a file that is not an SVG as it is", async () => {
    const png = new File(["x"], "logo.png", { type: "image/png" })

    await expect(svgToPng(png)).resolves.toBe(png)
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  test.each([
    ["image/svg+xml", "logo.svg"],
    ["", "Logo.SVG"],
    ["text/xml", "logo.svg"],
  ])("converts a file of type %j named %s", async (type, name) => {
    const markup = `<svg xmlns="${SVG_NS}" width="200" height="100"/>`

    const png = await svgToPng(svgFile(markup, name, type))

    expect(png).toBeInstanceOf(File)
    expect(png.type).toBe("image/png")
    expect(png.name).toBe(name.replace(SVG_EXTENSION, ".png"))
    await expect(readText(png)).resolves.toBe("png-bytes")
  })

  test("appends .png when the name has no .svg", async () => {
    const png = await svgToPng(
      svgFile(`<svg xmlns="${SVG_NS}"/>`, "logo", "image/svg+xml"),
    )

    expect(png.name).toBe("logo.png")
  })

  test("draws on a canvas of the scaled size without painting a background", async () => {
    await svgToPng(svgFile(`<svg xmlns="${SVG_NS}" width="256" height="128"/>`))

    expect(sizes).toEqual([{ width: 1024, height: 512 }])
    expect(context?.drawImage).toHaveBeenCalledTimes(1)
    expect(context?.fillRect).not.toHaveBeenCalled()
  })

  test("renders the SVG at the scaled size and with a viewBox", async () => {
    await svgToPng(svgFile(`<svg xmlns="${SVG_NS}" width="256" height="128"/>`))

    const rendered = await readText(svgBlobs[0] as Blob)
    expect(svgBlobs[0]?.type).toBe("image/svg+xml")
    expect(rendered).toContain('viewBox="0 0 256 128"')
    expect(rendered).toContain('width="1024"')
    expect(rendered).toContain('height="512"')
  })

  test("the scaled size wins over a size set in CSS", async () => {
    await svgToPng(
      svgFile(
        `<svg xmlns="${SVG_NS}" width="256" height="128" style="color:red;width:10px"/>`,
      ),
    )

    expect(await readText(svgBlobs[0] as Blob)).toContain(
      'style="color:red;width:10px;width:1024px!important;height:512px!important"',
    )
  })

  test("revokes the blob URL after a conversion", async () => {
    await svgToPng(svgFile(`<svg xmlns="${SVG_NS}"/>`))

    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:svg-1")
  })

  test.each([
    ["markup that does not parse", "<svg"],
    ["a root that is not svg", "<html xmlns='http://www.w3.org/1999/xhtml'/>"],
  ])("throws SvgConversionError for %s, before anything is created", async (_name, markup) => {
    await expect(svgToPng(svgFile(markup))).rejects.toBeInstanceOf(
      SvgConversionError,
    )
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  test("throws SvgConversionError when the image cannot be decoded, and still revokes the URL", async () => {
    imageOutcome = "error"

    await expect(
      svgToPng(svgFile(`<svg xmlns="${SVG_NS}"/>`)),
    ).rejects.toBeInstanceOf(SvgConversionError)
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:svg-1")
  })

  test("throws SvgConversionError when the canvas is tainted, and still revokes the URL", async () => {
    drawFailure = new DOMException("tainted", "SecurityError")

    await expect(
      svgToPng(svgFile(`<svg xmlns="${SVG_NS}"/>`)),
    ).rejects.toBeInstanceOf(SvgConversionError)
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:svg-1")
  })

  test("throws SvgConversionError when the canvas gives no context", async () => {
    context = null

    await expect(
      svgToPng(svgFile(`<svg xmlns="${SVG_NS}"/>`)),
    ).rejects.toBeInstanceOf(SvgConversionError)
  })

  test("throws SvgConversionError when the canvas gives no PNG", async () => {
    blobOutcome = null

    await expect(
      svgToPng(svgFile(`<svg xmlns="${SVG_NS}"/>`)),
    ).rejects.toBeInstanceOf(SvgConversionError)
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:svg-1")
  })
})
