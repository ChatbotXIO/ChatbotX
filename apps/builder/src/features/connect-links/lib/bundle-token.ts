import { z } from "zod"

/** 32 random bytes, base64url: anything else is never a real standing link. */
const BUNDLE_TOKEN_PATTERN = /^cbx_clb_[A-Za-z0-9_-]{43}$/

export const bundleTokenSchema = z.string().regex(BUNDLE_TOKEN_PATTERN)

export const isBundleToken = (token: string): boolean =>
  BUNDLE_TOKEN_PATTERN.test(token)

export const bundlePagePath = (token: string, error?: string): string =>
  `/connect-link/${encodeURIComponent(token)}${error ? `?error=${error}` : ""}`
