import { z } from "zod"

export const stepTypes = z.enum([
  "landingPage",

  // Channel (H_)
  "chooseChannel",

  // Send Messages (S_)
  "sendText",
  "sendImage",
  "sendMultipleImages",
  "sendCard",
  "sendCarousel",
  "sendViewCatalog",
  "sendVideo",
  "sendGif",
  "sendMessengerOtn",
  "sendAudio",
  "sendFile",
  "sendQuickReply",

  // Wait/Timing (W_)
  "waitUserReply",
  "setDebounce",
  "wait",
  "followUp",
  "getUserData",
  "typing",

  // Contact Operations (C_)
  "addContactTag",
  "removeContactTag",
  "deleteContact",
  "blockContact",
  "addContactNotes",
  "setCustomField",
  "clearCustomField",
  "cancelContactInput",
  "appointmentScheduling",
  "questionnaires",
  "setUpCoupon",
  "markCouponUsed",
  "changeGamificationScore",
  "pipeline",
  "condition",
  "evaluateDecision",

  // Inbox Operations (I_)
  "disableBot",
  "enableBot",
  "assignConversation",
  "autoAssignConversation",
  "unassignConversation",
  "markConversationAsUnread",
  "markConversationAsRead",
  "followConversation",
  "unfollowConversation",
  "archiveConversation",
  "unarchiveConversation",
  "notifyAgent",
  "threadControl",

  // AI/OpenAI Operations (A_)
  "aiGenerateText",
  "aiGenerateTextAgent",
  "aiAnalyzeImage",
  "aiGenerateImage",
  "aiEditImage",
  "aiSegmentImage",
  "aiSpeechToText",
  "aiTextToSpeech",
  "aiExtractData",
  "aiDeleteMessageHistory",

  // Email Operations (E_)
  "markEmailVerified",
  "optInEmail",
  "optOutEmail",
  "optInSms",
  "optOutSms",

  // Utilities/Tools (U_)
  "getDataFromJson",
  "formatDate",
  "generateCode",
  "countCharacters",
  "performAction",
  "callApi",
  "executeJavascript",
  "splitTraffic",
  "make",
  "triggerN8n",

  // Flow Operations (F_)
  "startAnotherNode",
  "startExternalFlow",
  "startExternalNode",

  // External/Others (X_)
  "openWebsite",
  "openMiniApp",
  "callPhoneNumber",
  "copyText",
  "addNotes",

  // Broadcast Operations (B_)
  "subscribeBroadcast",
  "unsubscribeBroadcast",

  // Google Sheets Operations (G_)
  "spreadsheetSendData",
  "spreadsheetGetRow",
  "spreadsheetGetRandomRow",
  "spreadsheetUpdateRow",
  "spreadsheetClearRow",

  // LeadConnector (CRM) Operations
  "leadConnector",

  // Mail Marketing Operations (M_)
  "activeCampaignSyncContact",
  "getResponseAddContact",
  "mailchimpAddMember",
  "mailerLiteAddSubscriber",
  "moosendCreateContact",
  "dripSubscribeSubscriber",
  "sendGridAddContact",
  "klaviyoSyncProfile",

  // Sequence Operations (Q_)
  "subscribeSequence",
  "unsubscribeSequence",

  // Email
  "email",

  // WhatsApp Template Message
  "sendWaTemplateMessage",
  "whatsappOptionList",
  "whatsappCallButton",
  "whatsappLocation",
  "whatsappFlow",
  "sendProducts",
  "sendCollection",
  "sendChannelPost",

  "sendMessengerTemplateMessage",

  // Messenger Operations (N_)
  "facebookCustomAudience",
  "sendMetaCapiEvent",
  "sendGoogleAdsConversion",
  "sendTiktokEvent",
  "setMessengerUserPersistentMenu",
  "enableMessengerComposer",
  "disableMessengerComposer",
  "setMessengerPersona",
  "updateMessengerContactData",

  // More options
  "findPlacesNearMe",

  // Zalo personal account operations
  "zaloPersonalFindUser",
  "zaloPersonalFriendRequest",
  // Voice
  "voiceHangUp",
  "voiceTransferCall",
])

export type StepType = z.infer<typeof stepTypes>

export const disabledCopyActionTypes = [
  stepTypes.enum.markEmailVerified,
  stepTypes.enum.optInEmail,
  stepTypes.enum.optOutEmail,
  stepTypes.enum.optInSms,
  stepTypes.enum.optOutSms,
]

export const hiddenActionsStepTypes = [
  stepTypes.enum.email,
  stepTypes.enum.splitTraffic,
  stepTypes.enum.wait,
  stepTypes.enum.condition,
]
