/**
 * Long-running TikTok Web pieces: the QR login (headless Chrome) and the
 * message listener. Only the worker imports this subpath; the builder never
 * holds a TikTok socket or starts a browser.
 */
export { getTiktokApi } from "../lib/client"
export {
  fetchTiktokConversationHistory,
  fetchTiktokHistoryContacts,
  listTiktokHistoryConversations,
  pauseFor,
  TIKTOK_HISTORY_MESSAGES_PER_PAGE,
  type TiktokHistoryApi,
  type TiktokHistoryConversation,
  type TiktokHistoryPage,
} from "./history"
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
  TIKTOK_QR_VERIFY_DEADLINE_MS,
  TiktokQrLoginError,
  type TiktokQrLoginEvent,
  type TiktokQrLoginFailure,
  type TiktokQrLoginResult,
  type TiktokQrVerifyHandler,
} from "./qr-login"
export {
  TIKTOK_VERIFY_CODE_KINDS,
  TIKTOK_VERIFY_INPUT_KINDS,
  TiktokQrVerifier,
  type TiktokVerifyChoice,
  type TiktokVerifyFailureReason,
  type TiktokVerifyMethod,
  type TiktokVerifyMethodKind,
  TiktokVerifyStepError,
  tiktokVerifyKindOfLabel,
} from "./qr-verify"
