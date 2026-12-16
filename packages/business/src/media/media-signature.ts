import { normalizeMimeType } from "@chatbotx.io/filesystem"

/** Bytes of a file's start that every signature below fits in. */
export const MEDIA_SIGNATURE_HEAD_BYTES = 16

const MP4 = "video/mp4"
const QUICKTIME = "video/quicktime"
const WEBM = "video/webm"

/** `ftyp` brands of still images (HEIC, AVIF): not the video this module knows. */
const IMAGE_FTYP_BRANDS = new Set([
  "avif",
  "avis",
  "heic",
  "heix",
  "mif1",
  "msf1",
])

const startsWith = (head: Buffer, bytes: readonly number[], offset = 0) =>
  bytes.every((byte, index) => head[offset + index] === byte)

const textAt = (head: Buffer, offset: number, length: number) =>
  head.subarray(offset, offset + length).toString("latin1")

/**
 * The image or video type a file's first bytes say it is, among the formats
 * the Media Library and the publishing rules take (JPEG, PNG, GIF, WebP, MP4,
 * QuickTime, WebM); `null` for any other bytes. The signatures are the formats'
 * own magic numbers, so a renamed file or a wrong `Content-Type` does not change the answer.
 */
export const detectMediaType = (head: Buffer): string | null => {
  if (startsWith(head, [0xff, 0xd8, 0xff])) {
    return "image/jpeg"
  }
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png"
  }
  const text = textAt(head, 0, 6)
  if (text === "GIF87a" || text === "GIF89a") {
    return "image/gif"
  }
  if (textAt(head, 0, 4) === "RIFF" && textAt(head, 8, 4) === "WEBP") {
    return "image/webp"
  }
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) {
    return WEBM
  }
  if (textAt(head, 4, 4) === "ftyp") {
    const brand = textAt(head, 8, 4)
    if (IMAGE_FTYP_BRANDS.has(brand)) {
      return null
    }
    return brand === "qt  " ? QUICKTIME : MP4
  }
  return null
}

const SIGNED_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  MP4,
  QUICKTIME,
  WEBM,
])

/** MP4 and QuickTime share one container (`ftyp`); phones and hosts label either way. */
const isSameFamily = (declared: string, detected: string) =>
  declared === detected ||
  ([MP4, QUICKTIME].includes(declared) && [MP4, QUICKTIME].includes(detected))

const baseTypeOf = (mimeType: string): string =>
  normalizeMimeType(mimeType).split(";")[0]?.trim() ?? ""

/** Whether a declared type is one whose bytes {@link contentMatchesDeclaredType} judges (a PDF, an SVG or a HEIC is not). */
export const hasMediaSignature = (declaredMimeType: string): boolean =>
  SIGNED_TYPES.has(baseTypeOf(declaredMimeType))

/**
 * Whether the first bytes agree with the type a file is declared as. A type
 * this module has no signature for passes (see {@link hasMediaSignature}); a
 * declared JPEG, PNG, GIF, WebP, MP4, QuickTime or WebM whose bytes are
 * anything else does not.
 */
export const contentMatchesDeclaredType = (
  declaredMimeType: string,
  head: Buffer,
): boolean => {
  if (!hasMediaSignature(declaredMimeType)) {
    return true
  }
  const declared = baseTypeOf(declaredMimeType)
  const detected = detectMediaType(head)
  return detected !== null && isSameFamily(declared, detected)
}
