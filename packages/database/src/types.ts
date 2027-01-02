import type { PlatformAiModels } from "./partials/platform-ai"
import type { webhookColumnsWithoutSecrets } from "./repositories/webhook/columns"
import type * as schema from "./schema"

export type IntegrationWebchatModel =
  typeof schema.integrationWebchatModel.$inferSelect
export type IntegrationApiModel = typeof schema.integrationApiModel.$inferSelect
type UserRow = typeof schema.userModel.$inferSelect
/** Secret `User` columns; a read must go through `userColumnsWithoutSecrets`. */
export type UserSecretColumns = Pick<UserRow, "connectionAuthorizations">
/** A `User` row as read for app code: without the secret columns. */
export type UserModel = Omit<UserRow, keyof UserSecretColumns>
export type UserDeviceTokenModel =
  typeof schema.userDeviceTokenModel.$inferSelect
export type MobileRefreshTokenModel =
  typeof schema.mobileRefreshTokenModel.$inferSelect
export type AIAgentModel = typeof schema.aiAgentModel.$inferSelect
export type AIFunctionModel = typeof schema.aiFunctionModel.$inferSelect
export type AIMCPServerModel = typeof schema.aiMCPServerModel.$inferSelect
export type AdsConversionRuleModel =
  typeof schema.adsConversionRuleModel.$inferSelect
export type AdsConversionEventModel =
  typeof schema.adsConversionEventModel.$inferSelect
export type GoogleAdsConversionEventModel =
  typeof schema.googleAdsConversionEventModel.$inferSelect
export type GoogleAdsSettingsModel =
  typeof schema.googleAdsSettingsModel.$inferSelect
export type TiktokEventsConnectionModel =
  typeof schema.tiktokEventsConnectionModel.$inferSelect
export type TiktokConversionEventModel =
  typeof schema.tiktokConversionEventModel.$inferSelect
export type IntegrationGoogleAdsModel =
  typeof schema.integrationGoogleAdsModel.$inferSelect
export type IntegrationTiktokAdsModel =
  typeof schema.integrationTiktokAdsModel.$inferSelect
export type MetaCapiEventModel = typeof schema.metaCapiEventModel.$inferSelect
export type ConversionEventModel =
  typeof schema.conversionEventModel.$inferSelect
export type ConversionDailyStatModel =
  typeof schema.conversionDailyStatModel.$inferSelect
export type ConversionIdempotencyKeyModel =
  typeof schema.conversionIdempotencyKeyModel.$inferSelect
export type ConversionHistoryBackfillModel =
  typeof schema.conversionHistoryBackfillModel.$inferSelect
export type ContactReferralEventModel =
  typeof schema.contactReferralEventModel.$inferSelect
export type PendingAdClickModel = typeof schema.pendingAdClickModel.$inferSelect
export type FieldModel = typeof schema.customFieldModel.$inferSelect
export type AutomatedResponseModel =
  typeof schema.automatedResponseModel.$inferSelect
export type AppointmentModel = typeof schema.appointmentModel.$inferSelect
export type AppointmentCalendarModel =
  typeof schema.appointmentCalendarModel.$inferSelect
export type AppointmentCalendarAvailabilityModel =
  typeof schema.appointmentCalendarAvailabilityModel.$inferSelect
export type AppointmentCalendarReminderModel =
  typeof schema.appointmentCalendarReminderModel.$inferSelect
export type AppointmentReminderDispatchModel =
  typeof schema.appointmentReminderDispatchModel.$inferSelect
export type FlowModel = typeof schema.flowModel.$inferSelect
export type FolderModel = typeof schema.folderModel.$inferSelect
export type TagModel = typeof schema.tagModel.$inferSelect
export type TemplateModel = typeof schema.templateModel.$inferSelect
export type TemplateInstallationModel =
  typeof schema.templateInstallationModel.$inferSelect
export type TemplateInstalledResourceModel =
  typeof schema.templateInstalledResourceModel.$inferSelect
export type EmailTopicModel = typeof schema.emailTopicModel.$inferSelect
export type AnalyticsEmailTopicModel =
  typeof schema.analyticsEmailTopicModel.$inferSelect
export type TagChannelModel = typeof schema.tagChannelModel.$inferSelect
export type TelegramChatModel = typeof schema.telegramChatModel.$inferSelect
export type ContactToTagChannelModel =
  typeof schema.contactToTagChannelModel.$inferSelect
export type FlowVersionModel = typeof schema.flowVersionModel.$inferSelect
export type InvitationModel = typeof schema.invitationModel.$inferSelect
export type BroadcastModel = typeof schema.broadcastModel.$inferSelect
export type BroadcastRecurrenceModel =
  typeof schema.broadcastRecurrenceModel.$inferSelect
export type BroadcastRecurrenceOccurrenceModel =
  typeof schema.broadcastRecurrenceOccurrenceModel.$inferSelect
export type BroadcastTargetModel =
  typeof schema.broadcastTargetModel.$inferSelect
export type WorkspaceMemberModel =
  typeof schema.workspaceMemberModel.$inferSelect
export type WorkspaceApiTokenModel =
  typeof schema.workspaceApiTokenModel.$inferSelect
export type AccountApiTokenModel =
  typeof schema.accountApiTokenModel.$inferSelect
export type OAuthClientModel = typeof schema.oauthClientModel.$inferSelect
export type UserQuotaModel = typeof schema.userQuotaModel.$inferSelect
export type WorkspaceUsageModel = typeof schema.workspaceUsageModel.$inferSelect
export type ContactModel = typeof schema.contactModel.$inferSelect
export type ConnectionModel = typeof schema.connectionModel.$inferSelect
export type ConnectLinkModel = typeof schema.connectLinkModel.$inferSelect
export type ConnectLinkBundleModel =
  typeof schema.connectLinkBundleModel.$inferSelect
export type ConnectLinkBundleAccountModel =
  typeof schema.connectLinkBundleAccountModel.$inferSelect
export type ConnectSessionModel = typeof schema.connectSessionModel.$inferSelect
export type ConversationModel = typeof schema.conversationModel.$inferSelect
export type CouponTopicModel = typeof schema.couponTopicModel.$inferSelect
export type CouponModel = typeof schema.couponModel.$inferSelect
export type InboxModel = typeof schema.inboxModel.$inferSelect
export type IntegrationSmtpModel =
  typeof schema.integrationSmtpModel.$inferSelect
export type IntegrationClaudeModel =
  typeof schema.integrationClaudeModel.$inferSelect
export type IntegrationDeepseekModel =
  typeof schema.integrationDeepseekModel.$inferSelect
export type IntegrationMuseModel =
  typeof schema.integrationMuseModel.$inferSelect
export type IntegrationElevenLabsModel =
  typeof schema.integrationElevenLabsModel.$inferSelect
export type IntegrationSeedanceModel =
  typeof schema.integrationSeedanceModel.$inferSelect
export type IntegrationGeminiModel =
  typeof schema.integrationGeminiModel.$inferSelect
export type IntegrationOpenrouterModel =
  typeof schema.integrationOpenrouterModel.$inferSelect
export type IntegrationOpenaiCompatibleModel =
  typeof schema.integrationOpenaiCompatibleModel.$inferSelect
export type IntegrationGetResponseModel =
  typeof schema.integrationGetResponseModel.$inferSelect
export type IntegrationModel = typeof schema.integrationModel.$inferSelect
export type IntegrationActiveCampaignModel =
  typeof schema.integrationActiveCampaignModel.$inferSelect
export type IntegrationGoogleSheetsModel =
  typeof schema.integrationGoogleSheetsModel.$inferSelect
export type IntegrationGoogleCalendarModel =
  typeof schema.integrationGoogleCalendarModel.$inferSelect
export type IntegrationMailchimpModel =
  typeof schema.integrationMailchimpModel.$inferSelect
export type IntegrationMailerLiteModel =
  typeof schema.integrationMailerLiteModel.$inferSelect
export type IntegrationMoosendModel =
  typeof schema.integrationMoosendModel.$inferSelect
export type IntegrationDripModel =
  typeof schema.integrationDripModel.$inferSelect
export type IntegrationSendGridModel =
  typeof schema.integrationSendGridModel.$inferSelect
export type IntegrationMessengerModel =
  typeof schema.integrationMessengerModel.$inferSelect
export type IntegrationOpenAIModel =
  typeof schema.integrationOpenaiModel.$inferSelect
export type IntegrationOutlookCalendarModel =
  typeof schema.integrationOutlookCalendarModel.$inferSelect
export type IntegrationWhatsappModel =
  typeof schema.integrationWhatsappModel.$inferSelect
export type WhatsappBusinessAccountModel =
  typeof schema.whatsappBusinessAccountModel.$inferSelect
export type IntegrationZaloModel =
  typeof schema.integrationZaloModel.$inferSelect
export type IntegrationLineModel =
  typeof schema.integrationLineModel.$inferSelect
export type IntegrationZaloPersonalModel =
  typeof schema.integrationZaloPersonalModel.$inferSelect
export type IntegrationTiktokPersonalModel =
  typeof schema.integrationTiktokPersonalModel.$inferSelect
export type IntegrationTelegramModel =
  typeof schema.integrationTelegramModel.$inferSelect
export type IntegrationSmsModel = typeof schema.integrationSmsModel.$inferSelect
export type IntegrationSmsServiceModel =
  typeof schema.integrationSmsServiceModel.$inferSelect
export type IntegrationVoiceModel =
  typeof schema.integrationVoiceModel.$inferSelect
export type VoiceAudioCodesEndpointModel =
  typeof schema.voiceAudioCodesEndpointModel.$inferSelect
export type IntegrationTiktokModel =
  typeof schema.integrationTiktokModel.$inferSelect
export type MessageModel = typeof schema.messageModel.$inferSelect
export type MessengerWelcomeMessageFlowModel =
  typeof schema.messengerWelcomeMessageFlowModel.$inferSelect
export type AttachmentModel = typeof schema.attachmentModel.$inferSelect
export type SpreadsheetModel = typeof schema.spreadsheetModel.$inferSelect
export type SystemFieldModel = typeof schema.systemFieldModel.$inferSelect
export type AIConversationSourceModel =
  typeof schema.aiConversationSourceModel.$inferSelect
export type AIConversationEmbeddingModel =
  typeof schema.aiConversationEmbeddingModel.$inferSelect
export type AIEmbeddingModel = typeof schema.aiEmbeddingModel.$inferSelect
export type AIFileModel = typeof schema.aiFileModel.$inferSelect
export type FileModel = typeof schema.fileModel.$inferSelect
export type ContactCustomFieldModel =
  typeof schema.contactCustomFieldModel.$inferSelect
export type WorkspaceModel = typeof schema.workspaceModel.$inferSelect
export type CustomDomainModel = typeof schema.customDomainModel.$inferSelect
export type DecisionConnectionModel =
  typeof schema.decisionConnectionModel.$inferSelect
export type DecisionProfileModel =
  typeof schema.decisionProfileModel.$inferSelect
export type TenantModel = typeof schema.tenantModel.$inferSelect
export type DeploymentQuotaModel =
  typeof schema.deploymentQuotaModel.$inferSelect
export type DeploymentUsagePeriodModel =
  typeof schema.deploymentUsagePeriodModel.$inferSelect
export type LicenseModel = typeof schema.licenseModel.$inferSelect
export type PlatformAdminModel = typeof schema.platformAdminModel.$inferSelect
export type TenantHelpItemModel = typeof schema.tenantHelpItemModel.$inferSelect
export type TenantDefaultTemplateModel =
  typeof schema.tenantDefaultTemplateModel.$inferSelect
export type TenantDefaultTemplateEventModel =
  typeof schema.tenantDefaultTemplateEventModel.$inferSelect
export type PlatformCredentialModel =
  typeof schema.platformCredentialModel.$inferSelect
export type PlatformAiChargeModel =
  typeof schema.platformAiChargeModel.$inferSelect
export type PlatformAiModelRow = typeof schema.platformAiModel.$inferSelect
export type PlatformAiProviderModel =
  typeof schema.platformAiProviderModel.$inferSelect
/** Provider configuration projected from its live, priced model rows. */
export type PlatformAiCredentialModel = PlatformAiProviderModel & {
  models: PlatformAiModels
  disabledModels: PlatformAiModels
}
export type PlatformAiUsageDailyModel =
  typeof schema.platformAiUsageDailyModel.$inferSelect
export type ContactNoteModel = typeof schema.contactNoteModel.$inferSelect
export type InboxTeamModel = typeof schema.inboxTeamModel.$inferSelect
export type ResponseSlaPolicyModel =
  typeof schema.responseSlaPolicyModel.$inferSelect
export type WorkingHoursModel = typeof schema.workingHoursModel.$inferSelect
export type WorkingHoursDateOverrideModel =
  typeof schema.workingHoursDateOverrideModel.$inferSelect
export type WorkingHoursIntervalModel =
  typeof schema.workingHoursIntervalModel.$inferSelect
export type WorkingHoursMemberModel =
  typeof schema.workingHoursMemberModel.$inferSelect
export type AnalyticsAgentResponseEventModel =
  typeof schema.analyticsAgentResponseEventModel.$inferSelect
export type InboxTeamMemberModel =
  typeof schema.inboxTeamMemberModel.$inferSelect
export type ErrorLogModel = typeof schema.errorLogModel.$inferSelect
export type FacebookLeadAdsAutomationModel =
  typeof schema.facebookLeadAdsAutomationModel.$inferSelect
export type FacebookLeadAdsLeadModel =
  typeof schema.facebookLeadAdsLeadModel.$inferSelect
export type FacebookMarketingMessageModel =
  typeof schema.facebookMarketingMessageModel.$inferSelect
export type FacebookMarketingMessageAudienceModel =
  typeof schema.facebookMarketingMessageAudienceModel.$inferSelect
export type FacebookMarketingMessageRecipientModel =
  typeof schema.facebookMarketingMessageRecipientModel.$inferSelect
export type NewFacebookMarketingMessageRecipient =
  typeof schema.facebookMarketingMessageRecipientModel.$inferInsert
export type FacebookMarketingMessagesAuthModel =
  typeof schema.facebookMarketingMessagesAuthModel.$inferSelect
export type FacebookPageHelperAccountModel =
  typeof schema.facebookPageHelperAccountModel.$inferSelect
export type FacebookPageHelperInviteModel =
  typeof schema.facebookPageHelperInviteModel.$inferSelect
export type CommentAutomationModel =
  typeof schema.commentAutomationModel.$inferSelect
export type CommentAutomationReplyModel =
  typeof schema.commentAutomationReplyModel.$inferSelect
export type CommentAutomationEventModel =
  typeof schema.commentAutomationEventModel.$inferSelect
export type CommentAutomationEventInsert =
  typeof schema.commentAutomationEventModel.$inferInsert
export type CommentAutomationMissModel =
  typeof schema.commentAutomationMissModel.$inferSelect
export type CommentAutomationMissInsert =
  typeof schema.commentAutomationMissModel.$inferInsert
export type CommentModerationLogModel =
  typeof schema.commentModerationLogModel.$inferSelect
export type CommentModerationLogInsert =
  typeof schema.commentModerationLogModel.$inferInsert
export type IgStoryAutomationModel =
  typeof schema.igStoryAutomationModel.$inferSelect
export type AuditLogModel = typeof schema.auditLogModel.$inferSelect
export type SequenceModel = typeof schema.sequenceModel.$inferSelect
export type SequenceStepModel = typeof schema.sequenceStepModel.$inferSelect
export type ContactsOnSequenceModel =
  typeof schema.contactsOnSequenceModel.$inferSelect
export type SequenceDispatchModel =
  typeof schema.sequenceDispatchModel.$inferSelect
export type TriggerModel = typeof schema.triggerModel.$inferSelect
type WebhookRow = typeof schema.webhookModel.$inferSelect
/** A `Webhook` row as read for app code: without the secret columns (`webhookColumnsWithoutSecrets`). */
export type WebhookModel = Omit<
  WebhookRow,
  keyof typeof webhookColumnsWithoutSecrets
>
export type WebhookDeliveryModel =
  typeof schema.webhookDeliveryModel.$inferSelect
export type InboundWebhookModel = typeof schema.inboundWebhookModel.$inferSelect
export type InboundWebhookRequestModel =
  typeof schema.inboundWebhookRequestModel.$inferSelect
export type ConditionModel = typeof schema.conditionModel.$inferSelect
export type TriggerStatsModel = typeof schema.triggerStatsModel.$inferSelect
export type TriggerContactHistoryModel =
  typeof schema.triggerContactHistoryModel.$inferSelect
export type TriggerExecutionModel =
  typeof schema.triggerExecutionModel.$inferSelect
export type WebhookExecutionModel =
  typeof schema.webhookExecutionModel.$inferSelect
export type ExternalAgentConnectorModel =
  typeof schema.externalAgentConnectorModel.$inferSelect
export type TemporaryFileModel = typeof schema.temporaryFileModel.$inferSelect
export type ExternalWebhookModel =
  typeof schema.externalWebhookModel.$inferSelect
export type ContactInboxModel = typeof schema.contactInboxModel.$inferSelect
export type ContactActivityModel =
  typeof schema.contactActivityModel.$inferSelect
export type ContactActivityTextReferenceModel =
  typeof schema.contactActivityTextReferenceModel.$inferSelect
export type ContactKeywordMessageModel =
  typeof schema.contactKeywordMessageModel.$inferSelect
export type ContactStateModel = typeof schema.contactStateModel.$inferSelect
export type AdsSettingsModel = typeof schema.adsSettingsModel.$inferSelect
export type AdsTrackingLinkModel =
  typeof schema.adsTrackingLinkModel.$inferSelect
export type AdsCostEntryModel = typeof schema.adsCostEntryModel.$inferSelect
export type AdsSavedViewModel = typeof schema.adsSavedViewModel.$inferSelect
export type AdsDismissedAdviceModel =
  typeof schema.adsDismissedAdviceModel.$inferSelect
export type AdsStagedChangeModel =
  typeof schema.adsStagedChangeModel.$inferSelect
export type AdsChangeRequestModel =
  typeof schema.adsChangeRequestModel.$inferSelect
export type AdsChangeModel = typeof schema.adsChangeModel.$inferSelect
export type AdsCreateRequestModel =
  typeof schema.adsCreateRequestModel.$inferSelect
export type AdsCreateStepModel = typeof schema.adsCreateStepModel.$inferSelect
export type AdsSpendCommitmentModel =
  typeof schema.adsSpendCommitmentModel.$inferSelect
export type AdsViewPreferenceModel =
  typeof schema.adsViewPreferenceModel.$inferSelect
export type AdsAttentionItemModel =
  typeof schema.adsAttentionItemModel.$inferSelect
export type AdsAttentionAccountModel =
  typeof schema.adsAttentionAccountModel.$inferSelect
export type AdsAttentionChangeModel =
  typeof schema.adsAttentionChangeModel.$inferSelect
export type AdsAttentionEventModel =
  typeof schema.adsAttentionEventModel.$inferSelect
export type AdsAttentionWebhookSummaryModel =
  typeof schema.adsAttentionWebhookSummaryModel.$inferSelect
export type AdsAttentionWebhookSummaryMemberModel =
  typeof schema.adsAttentionWebhookSummaryMemberModel.$inferSelect
export type AdvertisingAttributionFactModel =
  typeof schema.advertisingAttributionFactModel.$inferSelect
export type ContactInfoCaptureModel =
  typeof schema.contactInfoCaptureModel.$inferSelect
export type ContactInboxPostModel =
  typeof schema.contactInboxPostModel.$inferSelect
export type ChannelPostModel = typeof schema.channelPostModel.$inferSelect
export type PostTopicModel = typeof schema.postTopicModel.$inferSelect
export type ChannelPostSyncModel =
  typeof schema.channelPostSyncModel.$inferSelect
export type SocialPostModel = typeof schema.socialPostModel.$inferSelect
export type SocialPostTargetModel =
  typeof schema.socialPostTargetModel.$inferSelect
export type SocialPostMediaModel =
  typeof schema.socialPostMediaModel.$inferSelect
export type SocialPostTargetMediaModel =
  typeof schema.socialPostTargetMediaModel.$inferSelect
export type SocialPostTargetPartModel =
  typeof schema.socialPostTargetPartModel.$inferSelect
export type SocialPostRecurrenceModel =
  typeof schema.socialPostRecurrenceModel.$inferSelect
export type SocialPostRecurrenceOccurrenceModel =
  typeof schema.socialPostRecurrenceOccurrenceModel.$inferSelect
export type SocialPostAiSettingsModel =
  typeof schema.socialPostAiSettingsModel.$inferSelect
export type SocialPostFeedModel = typeof schema.socialPostFeedModel.$inferSelect
export type SocialPostFeedDestinationModel =
  typeof schema.socialPostFeedDestinationModel.$inferSelect
export type SocialPostFeedItemModel =
  typeof schema.socialPostFeedItemModel.$inferSelect
export type SocialPostPlanModel = typeof schema.socialPostPlanModel.$inferSelect
export type WorkspaceOccasionModel =
  typeof schema.workspaceOccasionModel.$inferSelect
export type SocialPostPlanItemModel =
  typeof schema.socialPostPlanItemModel.$inferSelect
export type SocialPostSnippetModel =
  typeof schema.socialPostSnippetModel.$inferSelect
export type SocialPostTargetSetModel =
  typeof schema.socialPostTargetSetModel.$inferSelect
export type SocialPostTargetSetDestinationModel =
  typeof schema.socialPostTargetSetDestinationModel.$inferSelect
export type SocialAccountModel = typeof schema.socialAccountModel.$inferSelect
export type PublishDestinationModel =
  typeof schema.publishDestinationModel.$inferSelect
export type PublishDestinationScheduleModel =
  typeof schema.publishDestinationScheduleModel.$inferSelect
export type PublishDestinationProfileModel =
  typeof schema.publishDestinationProfileModel.$inferSelect
export type SocialAccountDestinationModel =
  typeof schema.socialAccountDestinationModel.$inferSelect
export type ContactInboxOperationalModel = Omit<
  ContactInboxModel,
  "sourceIdentityHistory"
>
export type CustomFieldModel = typeof schema.customFieldModel.$inferSelect
export type BotFieldModel = typeof schema.botFieldModel.$inferSelect
export type ReflinkModel = typeof schema.reflinkModel.$inferSelect
export type DynamicImageModel = typeof schema.dynamicImageModel.$inferSelect
export type MiniAppModel = typeof schema.miniAppModel.$inferSelect
export type MiniAppPublicationModel =
  typeof schema.miniAppPublicationModel.$inferSelect
export type MiniAppSubmissionModel =
  typeof schema.miniAppSubmissionModel.$inferSelect
export type MiniAppUploadModel = typeof schema.miniAppUploadModel.$inferSelect
export type MinigameModel = typeof schema.minigameModel.$inferSelect
export type MinigameContactModel =
  typeof schema.minigameContactModel.$inferSelect
export type MinigamePlayModel = typeof schema.minigamePlayModel.$inferSelect
export type PollModel = typeof schema.pollModel.$inferSelect
export type PollCandidateModel = typeof schema.pollCandidateModel.$inferSelect
export type PollVoteModel = typeof schema.pollVoteModel.$inferSelect
export type LeaderboardModel = typeof schema.leaderboardModel.$inferSelect
export type LeaderboardParticipantModel =
  typeof schema.leaderboardParticipantModel.$inferSelect
export type LeaderboardScoreEventModel =
  typeof schema.leaderboardScoreEventModel.$inferSelect
export type LeaderboardAuditLogModel =
  typeof schema.leaderboardAuditLogModel.$inferSelect
export type ShortLinkModel = typeof schema.shortLinkModel.$inferSelect
export type MagicLinkModel = typeof schema.magicLinkModel.$inferSelect
export type IntegrationInstagramModel =
  typeof schema.integrationInstagramModel.$inferSelect
export type IntegrationThreadsModel =
  typeof schema.integrationThreadsModel.$inferSelect
export type WhatsappMessageTemplateModel =
  typeof schema.whatsappMessageTemplateModel.$inferSelect
export type AiHandoverBulkRunModel =
  typeof schema.aiHandoverBulkRunModel.$inferSelect
export type ContactSyncRunModel = typeof schema.contactSyncRunModel.$inferSelect
export type ContactSyncRunItemModel =
  typeof schema.contactSyncRunItemModel.$inferSelect
export type ContactSyncMappingModel =
  typeof schema.contactSyncMappingModel.$inferSelect
export type AiHandoverSettingsModel =
  typeof schema.aiHandoverSettingsModel.$inferSelect
export type AiMediaJobModel = typeof schema.aiMediaJobModel.$inferSelect
export type InboxTranslationSettingsModel =
  typeof schema.inboxTranslationSettingsModel.$inferSelect
export type MessageTranslationModel =
  typeof schema.messageTranslationModel.$inferSelect
export type MessengerMessageTemplateModel =
  typeof schema.messengerMessageTemplateModel.$inferSelect
export type WhatsappFlowModel = typeof schema.whatsappFlowModel.$inferSelect
export type WhatsappCallModel = typeof schema.whatsappCallModel.$inferSelect
export type WhatsappCallPermissionModel =
  typeof schema.whatsappCallPermissionModel.$inferSelect
export type FlowAnalyticsSessionModel =
  typeof schema.flowAnalyticsSessionModel.$inferSelect
export type FlowNodeStatModel = typeof schema.flowNodeStatModel.$inferSelect
export type MagicLinkStatModel = typeof schema.magicLinkStatModel.$inferSelect
export type RefLinkStatModel = typeof schema.refLinkStatModel.$inferSelect
export type ResourceDeletionLogModel =
  typeof schema.resourceDeletionLogModel.$inferSelect
export type WhatsappCoexistStagingModel =
  typeof schema.whatsappCoexistStagingModel.$inferSelect
export type CoexistSyncRunModel = typeof schema.coexistSyncRunModel.$inferSelect
export type WhatsappSignupSessionModel =
  typeof schema.whatsappSignupSessionModel.$inferSelect

export type InboxWithIntegrations = InboxModel & {
  integrationApi?: IntegrationApiModel | null
  integrationInstagram?: IntegrationInstagramModel | null
  integrationThreads?: IntegrationThreadsModel | null
  integrationMessenger?: IntegrationMessengerModel | null
  integrationTelegram?: IntegrationTelegramModel | null
  /** `service` (the number's Messaging Service row, which holds the credentials) is loaded only by `inboxService.listWithIntegrationsByWorkspace` for workspace teardown; never send it to a client. */
  integrationSms?:
    | (IntegrationSmsModel & { service?: IntegrationSmsServiceModel })
    | null
  integrationVoice?: IntegrationVoiceModel | null
  integrationWebchat?: IntegrationWebchatModel | null
  integrationWhatsapp?: IntegrationWhatsappModel | null
  integrationZalo?: IntegrationZaloModel | null
  integrationLine?: IntegrationLineModel | null
  integrationZaloPersonal?: IntegrationZaloPersonalModel | null
  integrationTiktokPersonal?: IntegrationTiktokPersonalModel | null
  integrationSmtp?: IntegrationSmtpModel | null
  integrationTiktok?: IntegrationTiktokModel | null
}

export type ContactOnSmartDelayModel =
  typeof schema.contactOnSmartDelayModel.$inferSelect
export type MessageCleanupModel = typeof schema.messageCleanupModel.$inferSelect
export type MessagingAdOperationModel =
  typeof schema.messagingAdOperationModel.$inferSelect
export type MessagingAdsConnectionModel =
  typeof schema.messagingAdsConnectionModel.$inferSelect
export type AnalyticsContactEventModel =
  typeof schema.analyticsContactEventModel.$inferSelect
export type AnalyticsBotMessageEventModel =
  typeof schema.analyticsBotMessageEventModel.$inferSelect
export type AnalyticsConversationEventModel =
  typeof schema.analyticsConversationEventModel.$inferSelect
export type ProductModel = typeof schema.productModel.$inferSelect
export type VendorModel = typeof schema.vendorModel.$inferSelect
export type PlaceCategoryModel = typeof schema.placeCategoryModel.$inferSelect
export type PlaceLocationModel = typeof schema.placeLocationModel.$inferSelect
export type CartModel = typeof schema.cartModel.$inferSelect
export type DiscountCodeModel = typeof schema.discountCodeModel.$inferSelect
export type DiscountCodeRedemptionModel =
  typeof schema.discountCodeRedemptionModel.$inferSelect
export type EcommerceOpenHoursModel =
  typeof schema.ecommerceOpenHoursModel.$inferSelect
export type EcommercePaymentProviderModel =
  typeof schema.ecommercePaymentProviderModel.$inferSelect
export type IntegrationShopifyModel =
  typeof schema.integrationShopifyModel.$inferSelect
export type IntegrationWoocommerceModel =
  typeof schema.integrationWoocommerceModel.$inferSelect
export type OrderPaymentModel = typeof schema.orderPaymentModel.$inferSelect
export type EcommerceSettingsModel =
  typeof schema.ecommerceSettingsModel.$inferSelect
export type OrderModel = typeof schema.orderModel.$inferSelect
export type OrderItemModel = typeof schema.orderItemModel.$inferSelect
export type OrderStatusHistoryModel =
  typeof schema.orderStatusHistoryModel.$inferSelect
export type ProductCategoryModel =
  typeof schema.productCategoryModel.$inferSelect
export type IntegrationMetaCatalogModel =
  typeof schema.integrationMetaCatalogModel.$inferSelect
export type MetaCatalogItemModel =
  typeof schema.metaCatalogItemModel.$inferSelect
export type MetaCatalogSyncRunModel =
  typeof schema.metaCatalogSyncRunModel.$inferSelect
export type ProductVariantOptionModel =
  typeof schema.productVariantOptionModel.$inferSelect
export type ProductVariantModel = typeof schema.productVariantModel.$inferSelect
export type ProductAddonModel = typeof schema.productAddonModel.$inferSelect
export type QuestionnaireModel = typeof schema.questionnaireModel.$inferSelect
export type QuestionnaireQuestionModel =
  typeof schema.questionnaireQuestionModel.$inferSelect
export type QuestionnaireSubmissionModel =
  typeof schema.questionnaireSubmissionModel.$inferSelect
export type QuestionnaireAnswerModel =
  typeof schema.questionnaireAnswerModel.$inferSelect
export type WorkspaceMacModel = typeof schema.workspaceMacModel.$inferSelect
export type WorkspaceBotMessageUsageModel =
  typeof schema.workspaceBotMessageUsageModel.$inferSelect
export type WorkspaceDeletionRecordModel =
  typeof schema.workspaceDeletionRecordModel.$inferSelect
export type ContactActiveHourlyModel =
  typeof schema.contactActiveHourlyModel.$inferSelect
export type AutomationThrottleModel =
  typeof schema.automationThrottleModel.$inferSelect
export type MediaLibraryFolderModel =
  typeof schema.mediaLibraryFolderModel.$inferSelect
export type MediaLibraryFileModel =
  typeof schema.mediaLibraryFileModel.$inferSelect
export type SavedReplyImageModel =
  typeof schema.savedReplyImageModel.$inferSelect
export type PipelineModel = typeof schema.pipelineModel.$inferSelect
export type PipelineStageModel = typeof schema.pipelineStageModel.$inferSelect
export type PipelineItemModel = typeof schema.pipelineItemModel.$inferSelect
export type PipelineItemAssigneeModel =
  typeof schema.pipelineItemAssigneeModel.$inferSelect
export type PipelineItemCommentModel =
  typeof schema.pipelineItemCommentModel.$inferSelect
export type PipelineItemAttachmentModel =
  typeof schema.pipelineItemAttachmentModel.$inferSelect
export type PipelineItemActivityModel =
  typeof schema.pipelineItemActivityModel.$inferSelect
export type PipelineFieldModel = typeof schema.pipelineFieldModel.$inferSelect
export type PipelineMemberModel = typeof schema.pipelineMemberModel.$inferSelect
export type TemplateStoreCategoryModel =
  typeof schema.templateStoreCategoryModel.$inferSelect
export type TemplateStoreListingModel =
  typeof schema.templateStoreListingModel.$inferSelect
export type TemplateStoreListingCategoryModel =
  typeof schema.templateStoreListingCategoryModel.$inferSelect
export type CacheVersionModel = typeof schema.cacheVersionModel.$inferSelect
export type ConversationIntelligenceReportLayoutModel =
  typeof schema.conversationIntelligenceReportLayoutModel.$inferSelect
export type ConversationIntelligenceSettingModel =
  typeof schema.conversationIntelligenceSettingModel.$inferSelect
export type ConversationEpisodeModel =
  typeof schema.conversationEpisodeModel.$inferSelect
export type ConversationAnalysisModel =
  typeof schema.conversationAnalysisModel.$inferSelect

export type CustomerIssueModel = typeof schema.customerIssueModel.$inferSelect
export type CustomerIssueOccurrenceModel =
  typeof schema.customerIssueOccurrenceModel.$inferSelect
export type CustomerCommitmentModel =
  typeof schema.customerCommitmentModel.$inferSelect
export type CustomerIssueEventModel =
  typeof schema.customerIssueEventModel.$inferSelect
