/**
 * Long-running TikTok Web pieces: the QR login (headless Chrome) and the
 * message listener. Only the worker imports this subpath; the builder never
 * holds a TikTok socket or starts a browser.
 */
export {
  startTiktokListener,
  type TiktokListenerEndReason,
  type TiktokListenerHandle,
  type TiktokListenerHandlers,
} from "./listener"
export { toTiktokPersonalPayload } from "./payload"
export {
  runTiktokQrLogin,
  TIKTOK_QR_LIFETIME_MS,
  TIKTOK_QR_LOGIN_DEADLINE_MS,
  TiktokQrLoginError,
  type TiktokQrLoginEvent,
  type TiktokQrLoginFailure,
  type TiktokQrLoginResult,
} from "./qr-login"
