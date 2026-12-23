import { channelTypes } from "@chatbotx.io/utils/channel"
import type { ButtonType } from "../../steps/button"
import { apiFlowPolicy } from "./api"
import type { ChannelFlowPolicy, ChannelFlowPolicyMap } from "./define"
import { instagramFlowPolicy } from "./instagram"
import { lineFlowPolicy } from "./line"
import { messengerFlowPolicy } from "./messenger"
import { omnichannelFlowPolicy } from "./omnichannel"
import { smsFlowPolicy } from "./sms"
import { smtpFlowPolicy } from "./smtp"
import { telegramFlowPolicy } from "./telegram"
import { threadsFlowPolicy } from "./threads"
import { tiktokFlowPolicy } from "./tiktok"
import { tiktokPersonalFlowPolicy } from "./tiktok-personal"
import { voiceFlowPolicy } from "./voice"
import { webchatFlowPolicy } from "./webchat"
import { whatsappFlowPolicy } from "./whatsapp"
import { zaloFlowPolicy } from "./zalo"
import { zaloPersonalFlowPolicy } from "./zalo-personal"

export const CHANNEL_FLOW_POLICIES: ChannelFlowPolicyMap = {
  [channelTypes.enum.api]: apiFlowPolicy,
  [channelTypes.enum.instagram]: instagramFlowPolicy,
  [channelTypes.enum.line]: lineFlowPolicy,
  [channelTypes.enum.messenger]: messengerFlowPolicy,
  [channelTypes.enum.omnichannel]: omnichannelFlowPolicy,
  [channelTypes.enum.sms]: smsFlowPolicy,
  [channelTypes.enum.smtp]: smtpFlowPolicy,
  [channelTypes.enum.telegram]: telegramFlowPolicy,
  [channelTypes.enum.threads]: threadsFlowPolicy,
  [channelTypes.enum.tiktok]: tiktokFlowPolicy,
  [channelTypes.enum.tiktokPersonal]: tiktokPersonalFlowPolicy,
  [channelTypes.enum.voice]: voiceFlowPolicy,
  [channelTypes.enum.webchat]: webchatFlowPolicy,
  [channelTypes.enum.whatsapp]: whatsappFlowPolicy,
  [channelTypes.enum.zalo]: zaloFlowPolicy,
  [channelTypes.enum.zaloPersonal]: zaloPersonalFlowPolicy,
}

export const getChannelFlowPolicy = (
  channel: string | null | undefined,
): ChannelFlowPolicy | undefined => {
  const parsed = channelTypes.safeParse(channel)
  return parsed.success ? CHANNEL_FLOW_POLICIES[parsed.data] : undefined
}

/**
 * Whether the channel renders this button type as its own control on step and
 * card buttons (a call button that dials). False for an unknown channel, so
 * callers fall back to the reply form every channel can send.
 */
export const isNativeButtonType = (
  channel: string | null | undefined,
  buttonType: ButtonType,
): boolean =>
  getChannelFlowPolicy(channel)?.nativeButtonTypes.includes(buttonType) ?? false

/**
 * Whether the builder offers adding node quick replies on this channel (Zalo
 * OA and Zalo personal do not). True for an unknown channel.
 */
export const channelOffersQuickReplies = (
  channel: string | null | undefined,
): boolean => getChannelFlowPolicy(channel)?.quickReplies ?? true

export {
  type ButtonContainer,
  type ButtonStyleSupport,
  buttonContainers,
  CHANNEL_POLICY_VERSION,
  type ChannelFlowPolicy,
  channelDeliverableStepTypes,
  getButtonCountLimit,
  getQuickReplyCountLimit,
  type MediaNoteStepType,
  mediaNoteStepTypes,
  type StepSupport,
  stepSupport,
  type TextFormattingSupport,
  textFormattingDeliveries,
} from "./define"
export { LINE_BUTTON_STYLES } from "./line"
export { TIKTOK_CARD_TITLE_MAX } from "./tiktok"
