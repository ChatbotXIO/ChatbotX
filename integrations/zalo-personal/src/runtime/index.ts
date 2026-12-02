/**
 * Long-running Zalo Web pieces: the QR login and the message listener. Only
 * the worker imports this subpath; the builder never holds a Zalo socket.
 */
export {
  HISTORY_REQUEST_TIMEOUT_MS,
  startZaloListener,
  type ZaloListenerEndReason,
  type ZaloListenerHandle,
  type ZaloListenerHandlers,
} from "./listener"
export {
  toZaloHistoryPage,
  toZaloPersonalPayload,
  type ZaloHistoryPage,
} from "./payload"
export {
  runZaloQrLogin,
  ZALO_QR_LIFETIME_MS,
  ZaloQrLoginError,
  type ZaloQrLoginEvent,
  type ZaloQrLoginFailure,
  type ZaloQrLoginResult,
} from "./qr-login"
