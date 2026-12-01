/**
 * Dependency-free button limits. Kept apart from `./button` (which pulls the
 * step schemas) so packages below flow-config — the database partials — can
 * read them through `@chatbotx.io/flow-config/button-limits` without loading
 * the whole flow schema graph.
 */

/**
 * Static ceiling of a flow button label (`buttonStepSchema.label`, the flow
 * DSL's `send` button `text`). It is NOT a channel's limit: each channel states
 * its own in `limits.buttonLabel` of its flow policy (`channel-rules/policies/`),
 * which publish enforces. Like `CARD_BUTTON_MAX`, it must be the largest
 * `buttonLabel` of any policy (Telegram's 64) — a test pins it.
 */
export const BUTTON_LABEL_MAX = 64

/**
 * The 20-character button label most platforms share (Messenger, Instagram,
 * WhatsApp reply buttons, TikTok, Facebook marketing messages). Use it where a
 * label goes to one of those platforms outside a flow node's channel policy —
 * a WhatsApp template's quick replies, a TikTok send, a marketing message —
 * never as a flow-wide cap (that is `BUTTON_LABEL_MAX`).
 */
export const COMMON_BUTTON_LABEL_MAX = 20

/**
 * Static ceiling of `sendCardStepSchema.buttons` (a `sendCard` step and every
 * card of a `sendCarousel`). It is NOT a channel's limit: each channel states
 * its own in `limits.cardButtonCount` of its flow policy
 * (`channel-rules/policies/`), which publish enforces. The card schema cannot
 * import the policies (they import the step schemas), so this number must be
 * the largest `cardButtonCount` of any policy — a test pins it, so raising a
 * policy without raising this fails there.
 */
export const CARD_BUTTON_MAX = 5
