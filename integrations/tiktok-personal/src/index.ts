export { toIncomingContact as toTiktokPersonalIncomingContact } from "./handlers/contact"
export {
  integration,
  TIKTOK_PERSONAL_INTEGRATION_NAME,
} from "./integration"
export {
  decodeConversationRef,
  encodeConversationRef,
} from "./lib/conversation-ref"
export { isTiktokPersonalSessionError } from "./lib/error-mapper"
export { buildTiktokPersonalAuth } from "./lib/session"
export type {
  TiktokPersonalActions,
  TiktokPersonalAuthValue,
  TiktokPersonalConfig,
  TiktokPersonalMessagePayload,
  TiktokPersonalSession,
} from "./schema"
