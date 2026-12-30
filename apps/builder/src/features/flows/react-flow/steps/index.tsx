import { type StepType, stepTypes } from "@chatbotx.io/flow-config"
import { memo } from "react"
import { activeCampaignSyncContactStep } from "./active-campaign-sync-contact"
import { addContactNotesStep } from "./add-contact-notes"
import { addContactTagStep } from "./add-contact-tag"
import { addNotesStep } from "./add-notes"
import { aiAnalyzeImageStep } from "./ai-analyze-image"
import { aiDeleteMessageHistoryStep } from "./ai-delete-message-history"
import { aiEditImageStep } from "./ai-edit-image/index"
import { aiExtractDataStep } from "./ai-extract-data/index"
import { aiGenerateImageStep } from "./ai-generate-image/index"
import { aiGenerateTextStep } from "./ai-generate-text"
import { aiGenerateTextAgentStep } from "./ai-generate-text-agent"
import { aiSegmentImageStep } from "./ai-segment-image/index"
import { aiSpeechToTextStep } from "./ai-speech-to-text"
import { aiTextToSpeechStep } from "./ai-text-to-speech"
import { appointmentSchedulingStep } from "./appointment-scheduling"
import { archiveConversationStep } from "./archive-conversation"
import { assignConversationStep } from "./assign-conversation"
import { autoAssignConversationStep } from "./auto-assign-conversation"
import { blockContactStep } from "./block-contact"
import { callPhoneNumberStep } from "./call-phone-number"
import { changeGamificationScoreStep } from "./change-gamification-score"
import { chooseChannelStep } from "./choose-channel"
import { clearCustomFieldStep } from "./clear-custom-field"
import { conditionStep } from "./condition"
import { copyTextStep } from "./copy-text"
import { countCharactersStep } from "./count-characters"
import { markCouponUsedStep, setUpCouponStep } from "./coupon"
import type { StepDefinition } from "./definition"
import { deleteContactStep } from "./delete-contact"
import { disableBotStep } from "./disable-bot"
import { disableMessengerComposerStep } from "./disable-messenger-composer"
import { dripSubscribeSubscriberStep } from "./drip-subscribe-subscriber"
import emailStep from "./email"
import { enableBotStep } from "./enable-bot"
import { enableMessengerComposerStep } from "./enable-messenger-composer"
import { evaluateDecisionStep } from "./evaluate-decision"
import { executeJavascriptStep } from "./execute-javascript"
import { externalRequestStep } from "./external-request"
import { facebookCustomAudienceStep } from "./facebook-custom-audience"
import { findPlacesNearMeStep } from "./find-places-near-me"
import { followConversationStep } from "./follow-conversation"
import { followUpStep } from "./follow-up"
import { formatDateStep } from "./format-date"
import { generateCodeStep } from "./generate-code"
import { getDataFromJsonStep } from "./get-data-from-json"
import { getResponseAddContactStep } from "./get-response-add-contact"
import { getUserDataStep } from "./get-user-data"
import { klaviyoSyncProfileStep } from "./klaviyo-sync-profile"
import { leadConnectorStep } from "./lead-connector"
import { mailchimpAddMemberStep } from "./mailchimp-add-member"
import { mailerLiteAddSubscriberStep } from "./mailer-lite-add-subscriber"
import { makeStep } from "./make"
import { markConversationAsReadStep } from "./mark-conversation-as-read"
import { markConversationAsUnreadStep } from "./mark-conversation-as-unread"
import { markEmailVerifiedStep } from "./mark-email-verified"
import { moosendCreateContactStep } from "./moosend-create-contact"
import { openMiniAppStep } from "./open-mini-app"
import { openWebsiteStep } from "./open-website"
import { optInEmailStep } from "./opt-in-email"
import { optInSmsStep } from "./opt-in-sms"
import { optOutEmailStep } from "./opt-out-email"
import { optOutSmsStep } from "./opt-out-sms"
import { pipelineStep } from "./pipeline"
import { questionnairesStep } from "./questionnaires"
import { removeContactTagStep } from "./remove-contact-tag"
import sendAudioStep from "./send-audio"
import { sendCarouselStep } from "./send-carousel"
import sendChannelPostStep from "./send-channel-post"
import sendCollectionStep from "./send-collection"
import sendFileStep from "./send-file"
import sendGifStep from "./send-gif"
import { sendGoogleAdsConversionStep } from "./send-google-ads-conversion"
import sendImageStep from "./send-image"
import sendMessengerTemplateMessageStep from "./send-messenger-template-message"
import { sendMetaCapiEventStep } from "./send-meta-capi-event"
import sendMultipleImagesStep from "./send-multiple-images"
import sendProductsStep from "./send-products"
import sendTextStep from "./send-text"
import { sendTiktokEventStep } from "./send-tiktok-event"
import { sendVideoStep } from "./send-video"
import sendViewCatalogStep from "./send-view-catalog"
import sendWaTemplateMessageStep from "./send-wa-template-message"
import { sendGridAddContactStep } from "./sendgrid-add-contact"
import { setCustomFieldStep } from "./set-custom-field"
import { setMessengerPersonaStep } from "./set-messenger-persona"
import { setMessengerUserPersistentMenuStep } from "./set-messenger-user-persistent-menu"
import { splitTrafficStep } from "./split-traffic"
import { spreadsheetClearRowStep } from "./spreadsheet-clear-row"
import { spreadsheetGetRandomRowStep } from "./spreadsheet-get-random-row"
import { spreadsheetGetRowStep } from "./spreadsheet-get-row"
import { spreadsheetSendDataStep } from "./spreadsheet-send-data"
import { spreadsheetUpdateRowStep } from "./spreadsheet-update-row"
import startAnotherNodeStep from "./start-another-node"
import { sendExternalFlowStep } from "./start-external-flow"
import { sendExternalNodeStep } from "./start-external-node"
import { subscribeBroadcastStep } from "./subscribe-broadcast"
import { subscribeSequenceStep } from "./subscribe-schedule"
import { threadControlStep } from "./thread-control"
import { triggerN8nStep } from "./trigger-n8n"
import typingStep from "./typing"
import { unarchiveConversationStep } from "./unarchive-conversation"
import { unassignConversationStep } from "./unassign-conversation"
import { unfollowConversationStep } from "./unfollow-conversation"
import { unsubscribeBroadcastStep } from "./unsubscribe-broadcast"
import { unsubscribeSequenceStep } from "./unsubscribe-sequence"
import { updateMessengerContactDataStep } from "./update-messenger-contact-data"
import { voiceHangUpStep } from "./voice-hang-up"
import { voiceTransferCallStep } from "./voice-transfer-call"
import { waitStep } from "./wait"
import whatsappCallButtonStep from "./whatsapp-call-button"
import whatsappFlowStep from "./whatsapp-flow"
import whatsappLocationStep from "./whatsapp-location"
import whatsappOptionListStep from "./whatsapp-option-list"
import { zaloPersonalFindUserStep } from "./zalo-personal-find-user"
import { zaloPersonalFriendRequestStep } from "./zalo-personal-friend-request"

// biome-ignore lint/suspicious/noExplicitAny: wip
export const allSteps: Record<StepType, StepDefinition<any> | undefined> = {
  [stepTypes.enum.sendText]: sendTextStep,
  [stepTypes.enum.sendImage]: sendImageStep,
  [stepTypes.enum.sendMultipleImages]: sendMultipleImagesStep,
  [stepTypes.enum.sendCard]: sendCarouselStep,
  [stepTypes.enum.sendCarousel]: sendCarouselStep,
  [stepTypes.enum.getUserData]: getUserDataStep,
  [stepTypes.enum.sendVideo]: sendVideoStep,
  [stepTypes.enum.sendViewCatalog]: sendViewCatalogStep,
  [stepTypes.enum.sendWaTemplateMessage]: sendWaTemplateMessageStep,
  [stepTypes.enum.sendGif]: sendGifStep,
  [stepTypes.enum.setDebounce]: undefined,
  [stepTypes.enum.sendMessengerOtn]: undefined,
  [stepTypes.enum.sendMessengerTemplateMessage]:
    sendMessengerTemplateMessageStep,
  [stepTypes.enum.sendAudio]: sendAudioStep,
  [stepTypes.enum.sendFile]: sendFileStep,
  [stepTypes.enum.addContactTag]: addContactTagStep,
  [stepTypes.enum.removeContactTag]: removeContactTagStep,
  [stepTypes.enum.notifyAgent]: undefined,
  [stepTypes.enum.threadControl]: threadControlStep,
  [stepTypes.enum.deleteContact]: deleteContactStep,
  [stepTypes.enum.callApi]: externalRequestStep,
  [stepTypes.enum.make]: makeStep,
  [stepTypes.enum.triggerN8n]: triggerN8nStep,
  [stepTypes.enum.executeJavascript]: executeJavascriptStep,
  [stepTypes.enum.disableBot]: disableBotStep,
  [stepTypes.enum.enableBot]: enableBotStep,
  [stepTypes.enum.assignConversation]: assignConversationStep,
  [stepTypes.enum.autoAssignConversation]: autoAssignConversationStep,
  [stepTypes.enum.unassignConversation]: unassignConversationStep,
  [stepTypes.enum.markConversationAsUnread]: markConversationAsUnreadStep,
  [stepTypes.enum.markConversationAsRead]: markConversationAsReadStep,
  [stepTypes.enum.addContactNotes]: addContactNotesStep,
  [stepTypes.enum.followConversation]: followConversationStep,
  [stepTypes.enum.unfollowConversation]: unfollowConversationStep,
  [stepTypes.enum.archiveConversation]: archiveConversationStep,
  [stepTypes.enum.unarchiveConversation]: unarchiveConversationStep,
  [stepTypes.enum.blockContact]: blockContactStep,
  [stepTypes.enum.markEmailVerified]: markEmailVerifiedStep,
  [stepTypes.enum.activeCampaignSyncContact]: activeCampaignSyncContactStep,
  [stepTypes.enum.facebookCustomAudience]: facebookCustomAudienceStep,
  [stepTypes.enum.sendMetaCapiEvent]: sendMetaCapiEventStep,
  [stepTypes.enum.sendGoogleAdsConversion]: sendGoogleAdsConversionStep,
  [stepTypes.enum.sendTiktokEvent]: sendTiktokEventStep,
  [stepTypes.enum.getResponseAddContact]: getResponseAddContactStep,
  [stepTypes.enum.dripSubscribeSubscriber]: dripSubscribeSubscriberStep,
  [stepTypes.enum.mailchimpAddMember]: mailchimpAddMemberStep,
  [stepTypes.enum.mailerLiteAddSubscriber]: mailerLiteAddSubscriberStep,
  [stepTypes.enum.moosendCreateContact]: moosendCreateContactStep,
  [stepTypes.enum.sendGridAddContact]: sendGridAddContactStep,
  [stepTypes.enum.klaviyoSyncProfile]: klaviyoSyncProfileStep,
  [stepTypes.enum.optInEmail]: optInEmailStep,
  [stepTypes.enum.optOutEmail]: optOutEmailStep,
  [stepTypes.enum.optInSms]: optInSmsStep,
  [stepTypes.enum.optOutSms]: optOutSmsStep,
  [stepTypes.enum.cancelContactInput]: undefined,
  [stepTypes.enum.getDataFromJson]: getDataFromJsonStep,
  [stepTypes.enum.formatDate]: formatDateStep,
  [stepTypes.enum.generateCode]: generateCodeStep,
  [stepTypes.enum.findPlacesNearMe]: findPlacesNearMeStep,
  [stepTypes.enum.countCharacters]: countCharactersStep,
  [stepTypes.enum.splitTraffic]: splitTrafficStep,
  [stepTypes.enum.startExternalFlow]: sendExternalFlowStep,
  [stepTypes.enum.startExternalNode]: sendExternalNodeStep,
  [stepTypes.enum.startAnotherNode]: startAnotherNodeStep,
  [stepTypes.enum.wait]: waitStep,
  [stepTypes.enum.followUp]: followUpStep,
  [stepTypes.enum.performAction]: undefined,
  [stepTypes.enum.openWebsite]: openWebsiteStep,
  [stepTypes.enum.openMiniApp]: openMiniAppStep,
  [stepTypes.enum.callPhoneNumber]: callPhoneNumberStep,
  [stepTypes.enum.copyText]: copyTextStep,
  [stepTypes.enum.setCustomField]: setCustomFieldStep,
  [stepTypes.enum.clearCustomField]: clearCustomFieldStep,
  [stepTypes.enum.landingPage]: undefined,
  [stepTypes.enum.subscribeBroadcast]: subscribeBroadcastStep,
  [stepTypes.enum.unsubscribeBroadcast]: unsubscribeBroadcastStep,
  [stepTypes.enum.subscribeSequence]: subscribeSequenceStep,
  [stepTypes.enum.unsubscribeSequence]: unsubscribeSequenceStep,
  [stepTypes.enum.chooseChannel]: chooseChannelStep,
  [stepTypes.enum.appointmentScheduling]: appointmentSchedulingStep,
  [stepTypes.enum.questionnaires]: questionnairesStep,
  [stepTypes.enum.setUpCoupon]: setUpCouponStep,
  [stepTypes.enum.markCouponUsed]: markCouponUsedStep,
  [stepTypes.enum.changeGamificationScore]: changeGamificationScoreStep,
  [stepTypes.enum.pipeline]: pipelineStep,
  [stepTypes.enum.condition]: conditionStep,
  [stepTypes.enum.addNotes]: addNotesStep,
  [stepTypes.enum.waitUserReply]: undefined,
  [stepTypes.enum.aiGenerateText]: aiGenerateTextStep,
  [stepTypes.enum.aiExtractData]: aiExtractDataStep,
  [stepTypes.enum.aiGenerateTextAgent]: aiGenerateTextAgentStep,
  [stepTypes.enum.aiGenerateImage]: aiGenerateImageStep,
  [stepTypes.enum.aiEditImage]: aiEditImageStep,
  [stepTypes.enum.aiSegmentImage]: aiSegmentImageStep,
  [stepTypes.enum.aiAnalyzeImage]: aiAnalyzeImageStep,
  [stepTypes.enum.aiSpeechToText]: aiSpeechToTextStep,
  [stepTypes.enum.aiTextToSpeech]: aiTextToSpeechStep,
  [stepTypes.enum.aiDeleteMessageHistory]: aiDeleteMessageHistoryStep,
  [stepTypes.enum.spreadsheetGetRow]: spreadsheetGetRowStep,
  [stepTypes.enum.spreadsheetGetRandomRow]: spreadsheetGetRandomRowStep,
  [stepTypes.enum.spreadsheetUpdateRow]: spreadsheetUpdateRowStep,
  [stepTypes.enum.spreadsheetClearRow]: spreadsheetClearRowStep,
  [stepTypes.enum.spreadsheetSendData]: spreadsheetSendDataStep,
  [stepTypes.enum.sendQuickReply]: undefined,
  [stepTypes.enum.email]: emailStep,
  [stepTypes.enum.typing]: typingStep,
  [stepTypes.enum.whatsappOptionList]: whatsappOptionListStep,
  [stepTypes.enum.whatsappCallButton]: whatsappCallButtonStep,
  [stepTypes.enum.whatsappFlow]: whatsappFlowStep,
  [stepTypes.enum.sendProducts]: sendProductsStep,
  [stepTypes.enum.sendCollection]: sendCollectionStep,
  [stepTypes.enum.sendChannelPost]: sendChannelPostStep,
  [stepTypes.enum.whatsappLocation]: whatsappLocationStep,
  [stepTypes.enum.setMessengerUserPersistentMenu]:
    setMessengerUserPersistentMenuStep,
  [stepTypes.enum.enableMessengerComposer]: enableMessengerComposerStep,
  [stepTypes.enum.disableMessengerComposer]: disableMessengerComposerStep,
  [stepTypes.enum.voiceHangUp]: voiceHangUpStep,
  [stepTypes.enum.voiceTransferCall]: voiceTransferCallStep,
  [stepTypes.enum.setMessengerPersona]: setMessengerPersonaStep,
  [stepTypes.enum.zaloPersonalFindUser]: zaloPersonalFindUserStep,
  [stepTypes.enum.zaloPersonalFriendRequest]: zaloPersonalFriendRequestStep,
  [stepTypes.enum.updateMessengerContactData]: updateMessengerContactDataStep,
  [stepTypes.enum.evaluateDecision]: evaluateDecisionStep,
  [stepTypes.enum.leadConnector]: leadConnectorStep,
}

export const DynamicStepEditor = memo(
  ({ type, parentName, ...props }: { type: StepType; parentName: string }) => {
    const Element = allSteps[type]?.editor

    return Element ? <Element parentName={parentName} {...props} /> : null
  },
)

export const DynamicStepViewer = memo(
  ({
    type,
    data,
    nodeId,
    channel,
    ...props
  }: {
    type: StepType
    // biome-ignore lint/suspicious/noExplicitAny: safe ignore
    data: any
    nodeId?: string
    /** The node's channel, for viewers that preview channel-specific output. */
    channel?: string
  }) => {
    const Element = allSteps[type]?.viewer

    return Element ? (
      <Element channel={channel} data={data} nodeId={nodeId} {...props} />
    ) : null
  },
)
