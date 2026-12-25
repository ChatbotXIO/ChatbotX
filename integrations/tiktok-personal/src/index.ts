export { toIncomingContact as toTiktokPersonalIncomingContact } from "./handlers/contact"
export { toIncomingMessage as toTiktokPersonalIncomingMessage } from "./handlers/message/incoming-message"
export {
  integration,
  TIKTOK_PERSONAL_INTEGRATION_NAME,
} from "./integration"
export {
  decodeConversationRef,
  encodeConversationRef,
} from "./lib/conversation-ref"
export { isTiktokPersonalSessionError } from "./lib/error-mapper"
export {
  decryptTiktokProxyUrls,
  describeTiktokProxy,
  encryptTiktokProxyUrls,
  MAX_TIKTOK_PROXIES,
  parseTiktokProxyUrl,
  pickWorkingTiktokProxy,
  readTiktokProxyUrl,
  readTiktokProxyUrls,
  type TiktokEncryptedProxies,
  type TiktokProxyFailover,
  type TiktokProxyOwner,
  type TiktokProxySummary,
  TiktokProxyUrlError,
  tiktokActiveProxyIndex,
  tiktokProxyLabel,
} from "./lib/proxy"
export { buildTiktokPersonalAuth } from "./lib/session"
export {
  decryptTiktokVerifyValue,
  encryptTiktokVerifyValue,
  MAX_TIKTOK_VERIFY_VALUE_LENGTH,
  type TiktokEncryptedVerifyValue,
} from "./lib/verify-secret"
export type {
  TiktokPersonalActions,
  TiktokPersonalAuthValue,
  TiktokPersonalConfig,
  TiktokPersonalMessagePayload,
  TiktokPersonalSession,
} from "./schema"
