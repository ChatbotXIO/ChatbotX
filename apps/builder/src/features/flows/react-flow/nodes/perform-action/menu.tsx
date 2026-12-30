import type { PlatformAiCapability } from "@chatbotx.io/business/ai-platform/client"
import { type ChannelType, channelTypes } from "@chatbotx.io/database/partials"
import { stepTypes } from "@chatbotx.io/flow-config"
import {
  SiClaude,
  SiGooglegemini,
  SiMake,
  SiMessenger,
  SiMeta,
  SiN8n,
  SiZalo,
} from "@icons-pack/react-simple-icons"
import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  BellOffIcon,
  BellRingIcon,
  BotIcon,
  CalculatorIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  CircleEllipsisIcon,
  ClipboardListIcon,
  CloudDownloadIcon,
  CodeIcon,
  CogIcon,
  ContactIcon,
  EllipsisIcon,
  GlobeIcon,
  KeyboardIcon,
  KeyboardOffIcon,
  Layers,
  Layers2,
  LayersPlus,
  MailIcon,
  MailOpenIcon,
  MapPinIcon,
  MegaphoneIcon,
  MessageCircleMoreIcon,
  MessageCirclePlusIcon,
  MessageCircleXIcon,
  MessageSquareOffIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  OctagonXIcon,
  PackageOpenIcon,
  PhoneForwardedIcon,
  PhoneIcon,
  PhoneOffIcon,
  SaveIcon,
  SaveOffIcon,
  SearchIcon,
  SheetIcon,
  ShuffleIcon,
  SparklesIcon,
  SquareKanbanIcon,
  StarIcon,
  StarOffIcon,
  TagIcon,
  TicketPercentIcon,
  TrophyIcon,
  UserIcon,
  UserPlusIcon,
  UserRoundXIcon,
  WebhookIcon,
  ZapIcon,
} from "lucide-react"
import type { LeadConnectorStatus } from "@/features/integration-lead-connector/schema"
import { OpenAIIcon } from "@/icons/openai"
import { isAdEventStepAvailable } from "../../lib/ad-event-step-channels"
import type { MenuAiPlatform, MenuItem, TranslationFn } from "../types"

const sheetsMenus = (t: TranslationFn): MenuItem[] => [
  {
    label: t("flows.actions.spreadsheetGetRow"),
    icon: SheetIcon,
    stepType: stepTypes.enum.spreadsheetGetRow,
  },
  {
    label: t("flows.actions.spreadsheetGetRandomRow"),
    icon: SheetIcon,
    stepType: stepTypes.enum.spreadsheetGetRandomRow,
  },
  {
    label: t("flows.actions.spreadsheetUpdateRow"),
    icon: SheetIcon,
    stepType: stepTypes.enum.spreadsheetUpdateRow,
  },
  {
    label: t("flows.actions.spreadsheetClearRow"),
    icon: SheetIcon,
    stepType: stepTypes.enum.spreadsheetClearRow,
  },
  {
    label: t("flows.actions.spreadsheetSendData"),
    icon: SheetIcon,
    stepType: stepTypes.enum.spreadsheetSendData,
  },
]

type StepType = (typeof stepTypes.enum)[keyof typeof stepTypes.enum]

type StepEntry = {
  stepType: StepType
  getLabel: (t: TranslationFn, providerName: string) => string
}

type ProviderConfig = {
  label: string
  icon:
    | typeof import("lucide-react")["BotIcon"]
    | typeof SiClaude
    | typeof SiGooglegemini
    | typeof OpenAIIcon
  providerKey: string
  steps: StepEntry[]
}

const stepWithName =
  (key: Parameters<TranslationFn>[0]) => (t: TranslationFn, name: string) =>
    t(key, { name })

const stepWithAiName =
  (key: Parameters<TranslationFn>[0]) => (t: TranslationFn, aiName: string) =>
    t(key, { aiName })

const PROVIDER_CONFIGS: ProviderConfig[] = [
  {
    label: "OpenAI",
    icon: OpenAIIcon,
    providerKey: "openai",
    steps: [
      {
        stepType: stepTypes.enum.aiGenerateText,
        getLabel: stepWithName("flows.aiGenerateText.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateImage,
        getLabel: stepWithName("flows.aiGenerateImage.label"),
      },
      {
        stepType: stepTypes.enum.aiEditImage,
        getLabel: stepWithName("flows.aiEditImage.label"),
      },
      {
        stepType: stepTypes.enum.aiAnalyzeImage,
        getLabel: stepWithName("flows.aiAnalyzeImage.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateTextAgent,
        getLabel: stepWithAiName("fields.flows.aiGenerateTextAgent"),
      },
      {
        stepType: stepTypes.enum.aiExtractData,
        getLabel: stepWithName("flows.aiExtractData.label"),
      },
      {
        stepType: stepTypes.enum.aiSpeechToText,
        getLabel: stepWithAiName("fields.flows.aiSpeechToText"),
      },
      {
        stepType: stepTypes.enum.aiTextToSpeech,
        getLabel: stepWithAiName("fields.flows.aiTextToSpeech"),
      },
      {
        stepType: stepTypes.enum.aiDeleteMessageHistory,
        getLabel: stepWithAiName("fields.flows.aiDeleteMessageHistory"),
      },
    ],
  },
  {
    label: "Muse",
    icon: SiMeta,
    providerKey: "muse",
    steps: [
      {
        stepType: stepTypes.enum.aiGenerateText,
        getLabel: stepWithName("flows.aiGenerateText.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateImage,
        getLabel: stepWithName("flows.aiGenerateImage.label"),
      },
      {
        stepType: stepTypes.enum.aiEditImage,
        getLabel: stepWithName("flows.aiEditImage.label"),
      },
      {
        stepType: stepTypes.enum.aiSegmentImage,
        getLabel: stepWithName("flows.aiSegmentImage.label"),
      },
      {
        stepType: stepTypes.enum.aiAnalyzeImage,
        getLabel: stepWithName("flows.aiAnalyzeImage.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateTextAgent,
        getLabel: stepWithAiName("fields.flows.aiGenerateTextAgent"),
      },
      {
        stepType: stepTypes.enum.aiExtractData,
        getLabel: stepWithName("flows.aiExtractData.label"),
      },
      {
        stepType: stepTypes.enum.aiSpeechToText,
        getLabel: stepWithAiName("fields.flows.aiSpeechToText"),
      },
      {
        stepType: stepTypes.enum.aiDeleteMessageHistory,
        getLabel: stepWithAiName("fields.flows.aiDeleteMessageHistory"),
      },
    ],
  },
  {
    label: "Claude",
    icon: SiClaude,
    providerKey: "claude",
    steps: [
      {
        stepType: stepTypes.enum.aiGenerateText,
        getLabel: stepWithName("flows.aiGenerateText.label"),
      },
      {
        stepType: stepTypes.enum.aiAnalyzeImage,
        getLabel: stepWithName("flows.aiAnalyzeImage.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateTextAgent,
        getLabel: stepWithAiName("fields.flows.aiGenerateTextAgent"),
      },
      {
        stepType: stepTypes.enum.aiExtractData,
        getLabel: stepWithName("flows.aiExtractData.label"),
      },
      {
        stepType: stepTypes.enum.aiDeleteMessageHistory,
        getLabel: stepWithAiName("fields.flows.aiDeleteMessageHistory"),
      },
    ],
  },
  {
    label: "Gemini",
    icon: SiGooglegemini,
    providerKey: "gemini",
    steps: [
      {
        stepType: stepTypes.enum.aiGenerateText,
        getLabel: stepWithName("flows.aiGenerateText.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateImage,
        getLabel: stepWithName("flows.aiGenerateImage.label"),
      },
      {
        stepType: stepTypes.enum.aiEditImage,
        getLabel: stepWithName("flows.aiEditImage.label"),
      },
      {
        stepType: stepTypes.enum.aiAnalyzeImage,
        getLabel: stepWithName("flows.aiAnalyzeImage.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateTextAgent,
        getLabel: stepWithAiName("fields.flows.aiGenerateTextAgent"),
      },
      {
        stepType: stepTypes.enum.aiExtractData,
        getLabel: stepWithName("flows.aiExtractData.label"),
      },
      {
        stepType: stepTypes.enum.aiDeleteMessageHistory,
        getLabel: stepWithAiName("fields.flows.aiDeleteMessageHistory"),
      },
    ],
  },
  {
    label: "Deepseek",
    icon: BotIcon,
    providerKey: "deepseek",
    steps: [
      {
        stepType: stepTypes.enum.aiGenerateText,
        getLabel: stepWithName("flows.aiGenerateText.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateTextAgent,
        getLabel: stepWithAiName("fields.flows.aiGenerateTextAgent"),
      },
      {
        stepType: stepTypes.enum.aiDeleteMessageHistory,
        getLabel: stepWithAiName("fields.flows.aiDeleteMessageHistory"),
      },
    ],
  },
  {
    label: "OpenRouter",
    icon: BotIcon,
    providerKey: "openrouter",
    steps: [
      {
        stepType: stepTypes.enum.aiGenerateText,
        getLabel: stepWithName("flows.aiGenerateText.label"),
      },
      {
        stepType: stepTypes.enum.aiAnalyzeImage,
        getLabel: stepWithName("flows.aiAnalyzeImage.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateTextAgent,
        getLabel: stepWithAiName("fields.flows.aiGenerateTextAgent"),
      },
      {
        stepType: stepTypes.enum.aiExtractData,
        getLabel: stepWithName("flows.aiExtractData.label"),
      },
      {
        stepType: stepTypes.enum.aiDeleteMessageHistory,
        getLabel: stepWithAiName("fields.flows.aiDeleteMessageHistory"),
      },
    ],
  },
  {
    label: "OpenAI Compatible",
    icon: BotIcon,
    providerKey: "openaiCompatible",
    steps: [
      {
        stepType: stepTypes.enum.aiGenerateText,
        getLabel: stepWithName("flows.aiGenerateText.label"),
      },
      {
        stepType: stepTypes.enum.aiAnalyzeImage,
        getLabel: stepWithName("flows.aiAnalyzeImage.label"),
      },
      {
        stepType: stepTypes.enum.aiGenerateTextAgent,
        getLabel: stepWithAiName("fields.flows.aiGenerateTextAgent"),
      },
      {
        stepType: stepTypes.enum.aiExtractData,
        getLabel: stepWithName("flows.aiExtractData.label"),
      },
      {
        stepType: stepTypes.enum.aiDeleteMessageHistory,
        getLabel: stepWithAiName("fields.flows.aiDeleteMessageHistory"),
      },
    ],
  },
]

type AiPlatformStepEntry = StepEntry & {
  /** What the active provider needs to offer for the step to be listed. */
  capability: PlatformAiCapability
}

/**
 * The AI Platform's steps. A step is listed only when the active provider has
 * an enabled model for what it needs: Analyze Image needs a model that reads
 * images (DeepSeek has none), the image steps need OpenAI or Gemini, the
 * speech steps OpenAI.
 */
const AI_PLATFORM_STEPS: AiPlatformStepEntry[] = [
  {
    stepType: stepTypes.enum.aiGenerateText,
    getLabel: stepWithName("flows.aiGenerateText.label"),
    capability: "chat",
  },
  {
    stepType: stepTypes.enum.aiAnalyzeImage,
    getLabel: stepWithName("flows.aiAnalyzeImage.label"),
    capability: "imageInput",
  },
  {
    stepType: stepTypes.enum.aiGenerateTextAgent,
    getLabel: stepWithAiName("fields.flows.aiGenerateTextAgent"),
    capability: "chat",
  },
  {
    stepType: stepTypes.enum.aiExtractData,
    getLabel: stepWithName("flows.aiExtractData.label"),
    capability: "chat",
  },
  {
    stepType: stepTypes.enum.aiGenerateImage,
    getLabel: stepWithName("flows.aiGenerateImage.label"),
    capability: "imageGenerate",
  },
  {
    stepType: stepTypes.enum.aiEditImage,
    getLabel: stepWithName("flows.aiEditImage.label"),
    capability: "imageEdit",
  },
  {
    stepType: stepTypes.enum.aiSpeechToText,
    getLabel: stepWithAiName("fields.flows.aiSpeechToText"),
    capability: "speechToText",
  },
  {
    stepType: stepTypes.enum.aiTextToSpeech,
    getLabel: stepWithAiName("fields.flows.aiTextToSpeech"),
    capability: "textToSpeech",
  },
  {
    stepType: stepTypes.enum.aiDeleteMessageHistory,
    getLabel: stepWithAiName("fields.flows.aiDeleteMessageHistory"),
    capability: "chat",
  },
]

const aiPlatformSteps = (platform: NonNullable<MenuAiPlatform>): StepEntry[] =>
  AI_PLATFORM_STEPS.filter(
    (step) =>
      platform.capabilities.includes(step.capability) &&
      (step.capability !== "textToSpeech" || platform.provider === "openai"),
  )

function buildAiPlatformMenu(
  t: TranslationFn,
  aiPlatform: MenuAiPlatform | undefined,
): MenuItem[] {
  if (!aiPlatform) {
    return []
  }
  const label = t("aiProviders.aiPlatform")
  return [
    {
      label,
      icon: SparklesIcon,
      stepType: null,
      children: aiPlatformSteps(aiPlatform).map((step) => ({
        label: step.getLabel(t, label),
        icon: SparklesIcon,
        stepType: step.stepType,
        // "" = the default model of the tenant's provider.
        props:
          step.stepType === stepTypes.enum.aiDeleteMessageHistory
            ? { provider: "aiPlatform" }
            : { provider: "aiPlatform", model: "" },
      })),
    },
  ]
}

function buildProviderStepProps(providerKey: string, stepType: StepType) {
  // SAM always runs on the Muse integration; the step has no provider field.
  if (stepType === stepTypes.enum.aiSegmentImage) {
    return
  }

  if (providerKey !== "openaiCompatible") {
    return { provider: providerKey }
  }

  if (stepType === stepTypes.enum.aiDeleteMessageHistory) {
    return { provider: providerKey }
  }

  return { provider: providerKey, integrationId: "", model: "" }
}

function buildProviderMenus(t: TranslationFn): MenuItem[] {
  return PROVIDER_CONFIGS.map(({ label, icon, providerKey, steps }) => ({
    label,
    icon,
    stepType: null,
    children: steps.map((step) => ({
      label: step.getLabel(t, label),
      icon,
      stepType: step.stepType,
      props: buildProviderStepProps(providerKey, step.stepType),
    })),
  }))
}

/**
 * One entry under the workspace's own name, never a translation: the name is
 * plain text that may hold anything.
 */
function buildLeadConnectorMenu(
  leadConnector: LeadConnectorStatus | undefined,
): MenuItem[] {
  if (!leadConnector?.available) {
    return []
  }
  return [
    {
      label: leadConnector.name,
      icon: ContactIcon,
      stepType: stepTypes.enum.leadConnector,
    },
  ]
}

const allActionMenus = (
  t: TranslationFn,
  aiPlatform?: MenuAiPlatform,
  leadConnector?: LeadConnectorStatus,
): MenuItem[] => [
  {
    label: t("flows.actions.inboxActions"),
    icon: MessagesSquareIcon,
    stepType: null,
    children: [
      {
        label: t("flows.actions.transferConversationToHuman"),
        icon: UserIcon,
        stepType: stepTypes.enum.disableBot,
      },
      {
        label: t("flows.actions.transferConversationToBot"),
        icon: BotIcon,
        stepType: stepTypes.enum.enableBot,
      },
      {
        label: t("flows.actions.threadControl"),
        icon: ArrowRightLeftIcon,
        stepType: stepTypes.enum.threadControl,
      },
      {
        label: t("flows.actions.assignConversation"),
        icon: MessageCirclePlusIcon,
        stepType: stepTypes.enum.assignConversation,
      },
      {
        label: t("flows.actions.autoAssignConversation"),
        icon: MessageCirclePlusIcon,
        stepType: stepTypes.enum.autoAssignConversation,
      },
      {
        label: t("flows.actions.unassignConversation"),
        icon: MessageCircleXIcon,
        stepType: stepTypes.enum.unassignConversation,
      },
      {
        label: t("flows.actions.markConversationAsUnread"),
        icon: MailIcon,
        stepType: stepTypes.enum.markConversationAsUnread,
      },
      {
        label: t("flows.actions.markConversationAsRead"),
        icon: MailOpenIcon,
        stepType: stepTypes.enum.markConversationAsRead,
      },
      {
        label: t("flows.actions.followConversation"),
        icon: StarIcon,
        stepType: stepTypes.enum.followConversation,
      },
      {
        label: t("flows.actions.unfollowConversation"),
        icon: StarOffIcon,
        stepType: stepTypes.enum.unfollowConversation,
      },
      {
        label: t("flows.actions.archiveConversation"),
        icon: ArchiveIcon,
        stepType: stepTypes.enum.archiveConversation,
      },
      {
        label: t("flows.actions.unarchiveConversation"),
        icon: PackageOpenIcon,
        stepType: stepTypes.enum.unarchiveConversation,
      },
    ],
  },
  {
    label: t("flows.actions.contactActions"),
    icon: UserIcon,
    stepType: null,
    children: [
      {
        label: t("flows.actions.addContactNotes"),
        icon: MessageCircleMoreIcon,
        stepType: stepTypes.enum.addContactNotes,
      },
      {
        label: t("flows.actions.addContactTag"),
        icon: TagIcon,
        stepType: stepTypes.enum.addContactTag,
      },
      {
        label: t("flows.actions.removeContactTag"),
        icon: OctagonXIcon,
        stepType: stepTypes.enum.removeContactTag,
      },
      {
        label: t("flows.actions.setCustomField"),
        icon: SaveIcon,
        stepType: stepTypes.enum.setCustomField,
      },
      {
        label: t("flows.actions.clearCustomField"),
        icon: SaveOffIcon,
        stepType: stepTypes.enum.clearCustomField,
      },
      {
        label: t("flows.actions.blockContact"),
        icon: UserRoundXIcon,
        stepType: stepTypes.enum.blockContact,
      },
      {
        label: t("flows.actions.deleteContact"),
        icon: UserRoundXIcon,
        stepType: stepTypes.enum.deleteContact,
      },
    ],
  },
  {
    label: t("flows.actions.broadcastActions"),
    icon: BellRingIcon,
    stepType: null,
    children: [
      {
        label: t("flows.actions.subscribeBroadcast"),
        icon: BellRingIcon,
        stepType: stepTypes.enum.subscribeBroadcast,
      },
      {
        label: t("flows.actions.unsubscribeBroadcast"),
        icon: BellOffIcon,
        stepType: stepTypes.enum.unsubscribeBroadcast,
      },
    ],
  },
  {
    label: t("flows.actions.sequenceActions"),
    icon: Layers,
    stepType: null,
    children: [
      {
        label: t("flows.actions.subscribeSequence"),
        icon: LayersPlus,
        stepType: stepTypes.enum.subscribeSequence,
      },
      {
        label: t("flows.actions.unsubscribeSequence"),
        icon: Layers2,
        stepType: stepTypes.enum.unsubscribeSequence,
      },
    ],
  },
  {
    label: t("flows.actions.emailActions"),
    icon: MailIcon,
    stepType: null,
    children: [
      {
        label: t("flows.actions.markEmailVerified"),
        icon: CircleCheckIcon,
        stepType: stepTypes.enum.markEmailVerified,
      },
      {
        label: t("flows.actions.optInEmail"),
        icon: BellRingIcon,
        stepType: stepTypes.enum.optInEmail,
      },
      {
        label: t("flows.actions.optOutEmail"),
        icon: BellOffIcon,
        stepType: stepTypes.enum.optOutEmail,
      },
      {
        label: t("flows.actions.activeCampaignSyncContact"),
        icon: MailIcon,
        stepType: stepTypes.enum.activeCampaignSyncContact,
      },
      {
        label: t("flows.actions.getResponseAddContact"),
        icon: MailIcon,
        stepType: stepTypes.enum.getResponseAddContact,
      },
      {
        label: t("flows.actions.mailchimpAddMember"),
        icon: MailIcon,
        stepType: stepTypes.enum.mailchimpAddMember,
      },
      {
        label: t("flows.actions.mailerLiteAddSubscriber"),
        icon: MailIcon,
        stepType: stepTypes.enum.mailerLiteAddSubscriber,
      },
      {
        label: t("flows.actions.moosendCreateContact"),
        icon: MailIcon,
        stepType: stepTypes.enum.moosendCreateContact,
      },
      {
        label: t("flows.actions.dripSubscribeSubscriber"),
        icon: MailIcon,
        stepType: stepTypes.enum.dripSubscribeSubscriber,
      },
      {
        label: t("flows.actions.sendGridAddContact"),
        icon: MailIcon,
        stepType: stepTypes.enum.sendGridAddContact,
      },
      {
        label: t("flows.actions.klaviyoSyncProfile"),
        icon: MailIcon,
        stepType: stepTypes.enum.klaviyoSyncProfile,
      },
    ],
  },
  {
    label: t("flows.actions.sms"),
    icon: MessageSquareTextIcon,
    stepType: null,
    children: [
      {
        label: t("flows.actions.optInSms"),
        icon: MessageSquareTextIcon,
        stepType: stepTypes.enum.optInSms,
      },
      {
        label: t("flows.actions.optOutSms"),
        icon: MessageSquareOffIcon,
        stepType: stepTypes.enum.optOutSms,
      },
    ],
  },
  {
    label: t("fields.googleSheets.label"),
    icon: SheetIcon,
    stepType: null,
    children: sheetsMenus(t),
  },
  ...buildLeadConnectorMenu(leadConnector),
  {
    label: t("flows.actions.flowActions"),
    icon: CircleEllipsisIcon,
    stepType: null,
    children: [
      {
        label: t("flows.actions.sendNode"),
        icon: ZapIcon,
        stepType: stepTypes.enum.startAnotherNode,
      },
      {
        label: t("flows.actions.sendExternalFlow"),
        icon: ZapIcon,
        stepType: stepTypes.enum.startExternalFlow,
      },
      {
        label: t("flows.actions.sendExternalNode"),
        icon: ZapIcon,
        stepType: stepTypes.enum.startExternalNode,
      },
    ],
  },
  {
    label: t("flows.actions.appointmentScheduling"),
    icon: CalendarClockIcon,
    stepType: stepTypes.enum.appointmentScheduling,
  },
  {
    label: t("flows.actions.questionnaires"),
    icon: ClipboardListIcon,
    stepType: stepTypes.enum.questionnaires,
  },
  {
    label: t("flows.actions.tools"),
    icon: CogIcon,
    stepType: null,
    children: [
      {
        label: t("coupons.tabs.topicCoupon"),
        icon: TicketPercentIcon,
        stepType: stepTypes.enum.setUpCoupon,
      },
      {
        label: t("flows.actions.changeGamificationScore"),
        icon: TrophyIcon,
        stepType: stepTypes.enum.changeGamificationScore,
      },
      {
        label: t("flows.actions.pipeline"),
        icon: SquareKanbanIcon,
        stepType: stepTypes.enum.pipeline,
      },
      {
        label: t("flows.actions.getDataFromJson"),
        icon: CodeIcon,
        stepType: stepTypes.enum.getDataFromJson,
      },
      {
        label: t("flows.actions.formatDate"),
        icon: ZapIcon,
        stepType: stepTypes.enum.formatDate,
      },
      {
        label: t("flows.actions.generateCode"),
        icon: ShuffleIcon,
        stepType: stepTypes.enum.generateCode,
      },
      {
        label: t("flows.actions.countCharacters"),
        icon: CalculatorIcon,
        stepType: stepTypes.enum.countCharacters,
      },
      {
        label: t("flows.actions.callApi"),
        icon: GlobeIcon,
        stepType: stepTypes.enum.callApi,
      },
      {
        label: t("flows.actions.executeJavascript"),
        icon: CodeIcon,
        stepType: stepTypes.enum.executeJavascript,
      },
      {
        label: t("decision.evaluateDecision"),
        icon: BotIcon,
        stepType: stepTypes.enum.evaluateDecision,
      },
    ],
  },
  {
    label: t("flows.actions.messenger"),
    icon: SiMessenger,
    stepType: null,
    children: [
      {
        label: t("flows.actions.facebookCustomAudience"),
        icon: MegaphoneIcon,
        stepType: stepTypes.enum.facebookCustomAudience,
      },
      {
        label: t("flows.actions.setMessengerUserPersistentMenu"),
        icon: SiMessenger,
        stepType: stepTypes.enum.setMessengerUserPersistentMenu,
      },
      {
        label: t("flows.actions.enableMessengerComposer"),
        icon: KeyboardIcon,
        stepType: stepTypes.enum.enableMessengerComposer,
      },
      {
        label: t("flows.actions.disableMessengerComposer"),
        icon: KeyboardOffIcon,
        stepType: stepTypes.enum.disableMessengerComposer,
      },
      {
        label: t("flows.actions.setMessengerPersona"),
        icon: UserIcon,
        stepType: stepTypes.enum.setMessengerPersona,
      },
      {
        label: t("flows.actions.updateMessengerContactData"),
        icon: CloudDownloadIcon,
        stepType: stepTypes.enum.updateMessengerContactData,
      },
    ],
  },
  {
    label: t("flows.actions.zaloPersonal"),
    icon: SiZalo,
    stepType: null,
    children: [
      {
        label: t("flows.actions.zaloPersonalFindUser"),
        icon: SearchIcon,
        stepType: stepTypes.enum.zaloPersonalFindUser,
      },
      {
        label: t("flows.actions.zaloPersonalFriendRequest"),
        icon: UserPlusIcon,
        stepType: stepTypes.enum.zaloPersonalFriendRequest,
      },
    ],
  },
  {
    label: t("flows.actions.sendMetaCapiEvent"),
    icon: MegaphoneIcon,
    stepType: stepTypes.enum.sendMetaCapiEvent,
  },
  {
    label: t("flows.actions.sendGoogleAdsConversion"),
    icon: MegaphoneIcon,
    stepType: stepTypes.enum.sendGoogleAdsConversion,
  },
  {
    label: t("flows.actions.sendTiktokEvent"),
    icon: MegaphoneIcon,
    stepType: stepTypes.enum.sendTiktokEvent,
  },
  {
    label: t("flows.actions.triggers"),
    icon: WebhookIcon,
    stepType: null,
    children: [
      {
        label: t("flows.actions.make"),
        icon: SiMake,
        stepType: stepTypes.enum.make,
      },
      {
        label: t("flows.actions.triggerN8n"),
        icon: SiN8n,
        stepType: stepTypes.enum.triggerN8n,
      },
    ],
  },
  {
    label: t("flows.actions.moreOptions"),
    icon: EllipsisIcon,
    stepType: null,
    children: [
      {
        label: t("flows.actions.findPlacesNearMe"),
        icon: MapPinIcon,
        stepType: stepTypes.enum.findPlacesNearMe,
      },
    ],
  },
  ...buildAiPlatformMenu(t, aiPlatform),
  ...buildProviderMenus(t),
]

/** Action groups a Voice call may author; every other group is chat-only. */
const VOICE_ACTION_GROUP_LABEL_KEYS = [
  "flows.actions.inboxActions",
  "flows.actions.contactActions",
  "flows.actions.sequenceActions",
  "flows.actions.emailActions",
  "flows.actions.sms",
  "fields.googleSheets.label",
  "flows.actions.flowActions",
  "flows.actions.tools",
  "flows.actions.triggers",
  "flows.actions.moreOptions",
] as const

const voiceActionMenus = (
  t: TranslationFn,
  aiPlatform?: MenuAiPlatform,
  leadConnector?: LeadConnectorStatus,
): MenuItem[] => {
  const allowed = new Set<string>(
    VOICE_ACTION_GROUP_LABEL_KEYS.map((key) => t(key)),
  )
  const providerLabels = new Set(
    [...buildAiPlatformMenu(t, aiPlatform), ...buildProviderMenus(t)].map(
      (m) => m.label,
    ),
  )
  const groups = allActionMenus(t, aiPlatform, leadConnector).filter(
    (item) =>
      allowed.has(item.label) ||
      providerLabels.has(item.label) ||
      // By step type: its label is the workspace's own name.
      item.stepType === stepTypes.enum.leadConnector,
  )

  return [
    ...groups,
    {
      label: t("flows.actions.voice"),
      icon: PhoneIcon,
      stepType: null,
      children: [
        {
          label: t("flows.actions.voiceHangUp"),
          icon: PhoneOffIcon,
          stepType: stepTypes.enum.voiceHangUp,
        },
        {
          label: t("flows.actions.voiceTransferCall"),
          icon: PhoneForwardedIcon,
          stepType: stepTypes.enum.voiceTransferCall,
        },
      ],
    },
  ]
}

export const performActionMenus = (
  t: TranslationFn,
  channel?: ChannelType | string | null,
  aiPlatform?: MenuAiPlatform,
  leadConnector?: LeadConnectorStatus,
): MenuItem[] =>
  channel === channelTypes.enum.voice
    ? voiceActionMenus(t, aiPlatform, leadConnector)
    : // Ad-event steps only where they can run (a Meta step is never offered on Zalo).
      allActionMenus(t, aiPlatform, leadConnector).filter((item) =>
        isAdEventStepAvailable(item.stepType, channel),
      )
