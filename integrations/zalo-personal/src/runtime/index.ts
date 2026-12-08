/**
 * Long-running Zalo Web pieces: the QR login and the message listener. Only
 * the worker imports this subpath; the builder never holds a Zalo socket.
 */
export {
  startZaloListener,
  type ZaloListenerEndReason,
  type ZaloListenerHandle,
  type ZaloListenerHandlers,
} from "./listener"
export { toZaloPersonalPayload } from "./payload"
export {
  createPhoneSyncClient,
  PHONE_SYNC_CONVERSATIONS_PER_REQUEST,
  type PhoneConversation,
  type PhoneSyncClient,
  PhoneSyncError,
  type PhoneSyncFailure,
  type PhoneSyncStatus,
} from "./phone-sync"
export {
  runZaloQrLogin,
  ZALO_QR_LIFETIME_MS,
  ZaloQrLoginError,
  type ZaloQrLoginEvent,
  type ZaloQrLoginFailure,
  type ZaloQrLoginResult,
} from "./qr-login"
