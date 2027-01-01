const SVG_TYPE = "image/svg+xml"
const SVG_NAME = /\.svg$/i
const ABSOLUTE_SIZE = /^\s*(\d+(?:\.\d+)?)(px|in|cm|mm|pt|pc)?\s*$/i
const PIXELS_PER_UNIT: Record<string, number> = {
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  pt: 96 / 72,
  pc: 16,
}
const VIEW_BOX_SEPARATOR = /[\s,]+/
const LONGEST_SIDE = 1024
const DEFAULT_WIDTH = 300
const DEFAULT_HEIGHT = 150

/** An SVG that could not be turned into a PNG (invalid markup, decode or canvas failure). */
export class SvgConversionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "SvgConversionError"
  }
}

export type SvgSizeAttributes = {
  width?: string | null
  height?: string | null
  viewBox?: string | null
}

const parsePixels = (value: string | null | undefined): number | undefined => {
  const [, size, unit = "px"] = ABSOLUTE_SIZE.exec(value ?? "") ?? []
  const pixels = Number(size) * PIXELS_PER_UNIT[unit.toLowerCase()]
  return pixels > 0 ? pixels : undefined
}

const parseViewBox = (
  value: string | null | undefined,
): { width: number; height: number } | undefined => {
  const numbers = (value ?? "").trim().split(VIEW_BOX_SEPARATOR).map(Number)
  const [, , width, height] = numbers
  return numbers.length === 4 && width > 0 && height > 0
    ? { width, height }
    : undefined
}

/**
 * The PNG size of an SVG and the `viewBox` it is drawn with. The size comes from
 * absolute `width` and `height`, else from the `viewBox`, else 300x150;
 * it is scaled so the longest side is 1024 pixels. A `viewBox` that is given is
 * kept, otherwise one is made from the size.
 */
export function svgPngSize(attributes: SvgSizeAttributes): {
  width: number
  height: number
  viewBox: string
} {
  const width = parsePixels(attributes.width)
  const height = parsePixels(attributes.height)
  const intrinsic =
    width !== undefined && height !== undefined
      ? { width, height }
      : (parseViewBox(attributes.viewBox) ?? {
          width: DEFAULT_WIDTH,
          height: DEFAULT_HEIGHT,
        })
  const scale = LONGEST_SIDE / Math.max(intrinsic.width, intrinsic.height)
  return {
    width: Math.max(1, Math.round(intrinsic.width * scale)),
    height: Math.max(1, Math.round(intrinsic.height * scale)),
    viewBox:
      attributes.viewBox?.trim() ||
      `0 0 ${intrinsic.width} ${intrinsic.height}`,
  }
}

const isSvgFile = (file: File): boolean =>
  file.type === SVG_TYPE || SVG_NAME.test(file.name)

const readText = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(file)
  })

const parseSvg = (markup: string): Element => {
  const parsed = new DOMParser().parseFromString(markup, SVG_TYPE)
  const root = parsed.documentElement
  if (parsed.querySelector("parsererror") || root.localName !== "svg") {
    throw new SvgConversionError("The file is not valid SVG")
  }
  return root
}

const loadImage = (url: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () =>
      reject(new SvgConversionError("The SVG could not be decoded"))
    image.src = url
  })

const canvasToPng = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob)
      } else {
        reject(new SvgConversionError("The canvas produced no PNG"))
      }
    }, "image/png")
  })

const drawToPng = async (
  image: HTMLImageElement,
  size: { width: number; height: number },
): Promise<Blob> => {
  const canvas = document.createElement("canvas")
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext("2d")
  if (!context) {
    throw new SvgConversionError("The canvas is not available")
  }
  context.drawImage(image, 0, 0, size.width, size.height)
  return await canvasToPng(canvas)
}

/**
 * Turns an SVG file into a PNG of at most 1024 pixels on the longest side, on a
 * transparent background. Any other file is returned as it is.
 */
export async function svgToPng(file: File): Promise<File> {
  if (!isSvgFile(file)) {
    return file
  }

  try {
    const root = parseSvg(await readText(file))
    const size = svgPngSize({
      width: root.getAttribute("width"),
      height: root.getAttribute("height"),
      viewBox: root.getAttribute("viewBox"),
    })
    root.setAttribute("viewBox", size.viewBox)
    root.setAttribute("width", String(size.width))
    root.setAttribute("height", String(size.height))
    // CSS in the file wins over the attributes.
    root.setAttribute(
      "style",
      `${root.getAttribute("style") ?? ""};width:${size.width}px!important;height:${size.height}px!important`,
    )

    const url = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(root)], {
        type: SVG_TYPE,
      }),
    )
    try {
      const png = await drawToPng(await loadImage(url), size)
      const name = SVG_NAME.test(file.name)
        ? file.name.replace(SVG_NAME, ".png")
        : `${file.name}.png`
      return new File([png], name, { type: "image/png" })
    } finally {
      URL.revokeObjectURL(url)
    }
  } catch (error) {
    throw error instanceof SvgConversionError
      ? error
      : new SvgConversionError("The SVG could not be converted", {
          cause: error,
        })
  }
}
