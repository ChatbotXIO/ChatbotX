import { parseEnvBool } from "../env"

const DEFAULT_BUILDER_URL = "http://localhost:3123"
const STORAGE_PATH = "/storage/"
const TRAILING_SLASHES = /\/+$/
/** `/` or `\` written as a percent escape: they could climb out of the storage path. */
const ENCODED_SEPARATOR = /%(?:2f|5c)/i

type StorageBase = { origin: string; path: string }

const toBase = (rawUrl: string, isHttpsForced: boolean): StorageBase[] => {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.replace(TRAILING_SLASHES, ""))
  } catch {
    return []
  }
  const path = `${parsed.pathname.replace(TRAILING_SLASHES, "")}/`
  const forms = [parsed.origin]
  if (isHttpsForced && parsed.protocol === "http:") {
    const secure = new URL(parsed)
    secure.protocol = "https:"
    forms.push(secure.origin)
  }
  return forms.map((origin) => ({ origin, path }))
}

/**
 * Where this server's own files live. Read from the server environment on
 * every call, never from the tenant's `storageUrl` in the database: only the
 * operator's configuration may decide which URLs skip the address check.
 * Reads `process.env` directly so it also works when env validation is skipped.
 */
const ownStorageBases = (): StorageBase[] => {
  const env = process.env
  const isHttpsForced = parseEnvBool(env.FORCE_PUBLIC_HTTPS)
  const builderUrl = env.NEXT_PUBLIC_BUILDER_URL || DEFAULT_BUILDER_URL
  return [
    ...toBase(
      `${builderUrl.replace(TRAILING_SLASHES, "")}${STORAGE_PATH}`,
      isHttpsForced,
    ),
    ...(env.NEXT_PUBLIC_STORAGE_URL
      ? toBase(env.NEXT_PUBLIC_STORAGE_URL, isHttpsForced)
      : []),
    ...(env.S3_ENDPOINT && env.S3_BUCKET
      ? toBase(
          `${env.S3_ENDPOINT.replace(TRAILING_SLASHES, "")}/${env.S3_BUCKET}`,
          false,
        )
      : []),
  ]
}

/**
 * Whether `url` is a file in this server's own storage: same origin as a
 * configured storage address, no userinfo, a path under that address, and a
 * non-empty rest with no encoded separator. Anything else is not "own
 * storage" (it is downloaded through the checked path, not refused).
 */
export const isOwnStorageUrl = (url: string): boolean => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.username || parsed.password) {
    return false
  }
  return ownStorageBases().some(({ origin, path }) => {
    if (parsed.origin !== origin || !parsed.pathname.startsWith(path)) {
      return false
    }
    const rest = parsed.pathname.slice(path.length)
    return rest !== "" && !ENCODED_SEPARATOR.test(rest)
  })
}

/**
 * Whether a file the workspace sends out can be read without an address check:
 * it is in own storage, or its bytes are in the URL itself (`data:`).
 */
export const isTrustedFileUrl = (url: string): boolean =>
  url.startsWith("data:") || isOwnStorageUrl(url)
