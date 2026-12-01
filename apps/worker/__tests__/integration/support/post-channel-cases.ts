import type { PostChannelCase } from "./post-channel-case-types"
import {
  instagramFacebookCase,
  instagramLoginCase,
  messengerCase,
} from "./post-channel-cases-meta"
import { threadsCase } from "./post-channel-cases-threads"
import { tiktokCase } from "./post-channel-cases-tiktok"

export type {
  CaseWorld,
  Failure,
  PostChannelCase,
} from "./post-channel-case-types"
export { newThumbUrl, PNG_1X1 } from "./post-channel-case-types"
export { threadsReplyBody } from "./post-channel-cases-threads"
export {
  TIKTOK_COMMENT_AND_VIDEO_SCOPES,
  tiktokListUrl,
  tiktokRefreshed,
  tiktokRefreshRefused,
  tiktokRefreshTokenUrl,
  tiktokRefreshTransient,
  tiktokTokenRejected,
} from "./post-channel-cases-tiktok"

export const postChannelCases: PostChannelCase[] = [
  messengerCase,
  instagramLoginCase,
  instagramFacebookCase,
  threadsCase,
  tiktokCase,
]
