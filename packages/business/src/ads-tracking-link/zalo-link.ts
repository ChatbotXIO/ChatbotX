/**
 * Greeting pre-filled in the chat box of a Zalo tracking link when the seller
 * types none. The documented link format has a `prefill_text` next to
 * `dynamic_param`; it is plain greeting text, the ref is not in it.
 */
export const ZALO_DEFAULT_GREETING = "Xin chào"

/**
 * `https://zalo.me/<oa id>?open_type=c&prefill_text=<text>&dynamic_param=<ref>`:
 * opens the OA's chat and leaves `<ref>` as the user's `dynamic_param`, which
 * only `GET /v3.0/oa/user/detail` returns (the webhook carries none). Docs
 * only: the format and its length limits (140 and 100 characters; which one
 * belongs to which field is not stated) come from Google's partner document,
 * not from Zalo, and were not checked on a real account. A tracking ref is at
 * most 14 characters (`at_` + 11 base62 digits); the greeting is capped by
 * `ADS_TRACKING_LINK_GREETING_MAX_LENGTH`. Pure, so the builder can preview it.
 */
export const zaloDynamicParamLink = (input: {
  oaId: string
  greeting: string
  ref: string
}): string =>
  `https://zalo.me/${encodeURIComponent(input.oaId)}?open_type=c&prefill_text=${encodeURIComponent(input.greeting)}&dynamic_param=${encodeURIComponent(input.ref)}`
