import { validationException } from "../errors"

const PATH_SEPARATOR = /[\\/]/
const MAX_STEM_LENGTH = 80
const ID_SUFFIX_LENGTH = 12

type DestinationNameInput<TExtension extends string> = {
  fileName: string
  /** The extensions (lower case, without the dot) the destination accepts. */
  allowedExtensions: readonly TExtension[]
  /** The destination's own error for an extension that is not allowed; gets the allowed list as text. */
  unsupportedType: (allowedExtensions: string) => Error
}

/** Letters, digits, `_` and `-` only; the rest of the name is the readable part the destination sees. */
const toSafeStem = (stem: string): string => {
  const safe = stem
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_STEM_LENGTH)
  return safe || "file"
}

/**
 * The name a destination sees, rebuilt from an allowlist and never forwarded
 * raw: `<stem of [A-Za-z0-9_-]>-<12 char unique suffix>.<allowed extension>`.
 * A name with a path separator is not a file name and is refused. Returns the
 * extension too, as one of `allowedExtensions`.
 */
export const buildDestinationName = <TExtension extends string>(
  input: DestinationNameInput<TExtension>,
): { name: string; extension: TExtension } => {
  const name = input.fileName.trim()
  if (!name || PATH_SEPARATOR.test(name)) {
    throw validationException("fileName", "Enter a valid file name")
  }
  const dot = name.lastIndexOf(".")
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
  const allowed = input.allowedExtensions.find(
    (candidate) => candidate === extension,
  )
  if (!allowed) {
    throw input.unsupportedType(input.allowedExtensions.join(", "))
  }
  const suffix = crypto
    .randomUUID()
    .replaceAll("-", "")
    .slice(0, ID_SUFFIX_LENGTH)
  return {
    name: `${toSafeStem(name.slice(0, dot))}-${suffix}.${allowed}`,
    extension: allowed,
  }
}
