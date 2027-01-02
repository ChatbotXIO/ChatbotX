import { analyticsRoutes } from "@chatbotx.io/analytics-nextjs/routes"
import { lazy } from "@orpc/server"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

// Every feature branch is a lazy router: the feature's api module (and its
// import graph) only loads on the first call that targets it, instead of all
// ~58 feature api modules loading with the route handler. Keeps server cold
// start and the rpc/api route chunks small. See .agents/rules/no-dynamic-import.md
// — dynamic import() is allowed in apps/builder (Next.js-built).
export const router = {
  conversationIntelligenceAPI: lazy(() =>
    import("@/features/conversation-intelligence/api").then((m) => ({
      default: m.conversationIntelligenceAPI,
    })),
  ),
  adsAPI: lazy(() =>
    import("@/features/ads/api").then((m) => ({ default: m.adsAPI })),
  ),
  adsCampaignAPI: lazy(() =>
    import("@/features/ads-campaign/api").then((m) => ({
      default: m.adsCampaignAPI,
    })),
  ),
  googleAdsAPI: lazy(() =>
    import("@/features/integration-google-ads/api").then((m) => ({
      default: m.googleAdsAPI,
    })),
  ),
  tiktokPersonalAPI: lazy(() =>
    import("@/features/integration-tiktok-personal/api").then((m) => ({
      default: m.tiktokPersonalAPI,
    })),
  ),
  zaloPersonalAPI: lazy(() =>
    import("@/features/integration-zalo-personal/api").then((m) => ({
      default: m.zaloPersonalAPI,
    })),
  ),
  connectLinkBundlesAPI: lazy(() =>
    import("@/features/connect-links/api").then((m) => ({
      default: m.connectLinkBundlesAPI,
    })),
  ),
  appointmentCalendarsAPI: lazy(() =>
    import("@/features/appointment-calendars/api").then((m) => ({
      default: m.appointmentCalendarsAPI,
    })),
  ),
  appointmentsAPI: lazy(() =>
    import("@/features/appointments/api").then((m) => ({
      default: m.appointmentsAPI,
    })),
  ),
  aiMcpServerAPIs: lazy(() =>
    import("@/features/ai-mcp-servers/api").then((m) => ({
      default: m.aiMcpServerAPIs,
    })),
  ),
  aiAgentsAPI: lazy(() =>
    import("@/features/ai-agents/api").then((m) => ({
      default: m.aiAgentsAPI,
    })),
  ),
  decisionConnectionsAPI: lazy(() =>
    import("@/features/decision-connections/api").then((m) => ({
      default: m.decisionConnectionsAPI,
    })),
  ),
  decisionProfilesAPI: lazy(() =>
    import("@/features/decision-profiles/api").then((m) => ({
      default: m.decisionProfilesAPI,
    })),
  ),
  broadcastAPIs: lazy(() =>
    import("@/features/broadcasts/api").then((m) => ({
      default: m.broadcastAPIs,
    })),
  ),
  conversionsAPI: lazy(() =>
    import("@/features/conversions/api").then((m) => ({
      default: m.conversionsAPI,
    })),
  ),
  conversationsAPI: lazy(() =>
    import("@/features/conversations/api").then((m) => ({
      default: m.conversationsAPI,
    })),
  ),
  miniAppsAPI: lazy(() =>
    import("@/features/mini-apps/api").then((m) => ({
      default: m.miniAppsAPI,
    })),
  ),
  couponsAPI: lazy(() =>
    import("@/features/coupons/api").then((m) => ({ default: m.couponsAPI })),
  ),
  pipelinesAPI: lazy(() =>
    import("@/features/pipelines/api").then((m) => ({
      default: m.pipelinesAPI,
    })),
  ),
  metaConversionsAPI: lazy(() =>
    import("@/features/meta-conversions/api").then((m) => ({
      default: m.metaConversionsAPI,
    })),
  ),
  pollsAPI: lazy(() =>
    import("@/features/polls/api").then((m) => ({ default: m.pollsAPI })),
  ),
  placesNearMeAPI: lazy(() =>
    import("@/features/places-near-me/api").then((m) => ({
      default: m.placesNearMeAPI,
    })),
  ),
  leaderboardsAPI: lazy(() =>
    import("@/features/leaderboards/api").then((m) => ({
      default: m.leaderboardsAPI,
    })),
  ),
  deviceTokensAPI: lazy(() =>
    import("@/features/device-tokens/api").then((m) => ({
      default: m.deviceTokensAPI,
    })),
  ),
  dynamicImagesAPI: lazy(() =>
    import("@/features/dynamic-images/api").then((m) => ({
      default: m.dynamicImagesAPI,
    })),
  ),
  connectionsAPI: lazy(() =>
    import("@/features/connections/api").then((m) => ({
      default: m.connectionsAPI,
    })),
  ),
  connectSessionsAPI: lazy(() =>
    import("@/features/connections/api").then((m) => ({
      default: m.connectSessionsAPI,
    })),
  ),
  emailTopicsAPI: lazy(() =>
    import("@/features/email-topics/api").then((m) => ({
      default: m.emailTopicsAPI,
    })),
  ),
  tagsAPI: lazy(() =>
    import("@/features/tags/api").then((m) => ({ default: m.tagsAPI })),
  ),
  contactFilterAPI: lazy(() =>
    import("@/features/contact-filter/api").then((m) => ({
      default: m.contactFilterAPI,
    })),
  ),
  customFieldsAPI: lazy(() =>
    import("@/features/custom-fields/api").then((m) => ({
      default: m.customFieldsAPI,
    })),
  ),
  flowsAPI: lazy(() =>
    import("@/features/flows/api").then((m) => ({ default: m.flowsAPI })),
  ),
  contactsAPIs: lazy(() =>
    import("@/features/contacts/api").then((m) => ({
      default: m.contactsAPIs,
    })),
  ),
  contactNotesAPI: lazy(() =>
    import("@/features/contact-notes/api/private").then((m) => ({
      default: m.contactNotesAuthenticatedAPI,
    })),
  ),
  contactSequencesAPI: lazy(() =>
    import("@/features/contact-sequences/api/private").then((m) => ({
      default: m.contactSequencesAuthenticatedAPI,
    })),
  ),
  contactScanAPIs: lazy(() =>
    import("@/features/contact-scan/api").then((m) => ({
      default: m.contactScanAPIs,
    })),
  ),
  translationAPI: lazy(() =>
    import("@/features/translation/api").then((m) => ({
      default: m.translationAPI,
    })),
  ),
  contactSyncAPIs: lazy(() =>
    import("@/features/contact-sync/api").then((m) => ({
      default: m.contactSyncAPIs,
    })),
  ),
  aiHandoverAPIs: lazy(() =>
    import("@/features/integration-ai-handover/api").then((m) => ({
      default: m.aiHandoverAPIs,
    })),
  ),
  metaBusinessAgentAPIs: lazy(() =>
    import("@/features/meta-business-agent/api").then((m) => ({
      default: m.metaBusinessAgentAPIs,
    })),
  ),
  channelPostAPIs: lazy(() =>
    import("@/features/channel-posts/api").then((m) => ({
      default: m.channelPostAPIs,
    })),
  ),
  socialPostsAPIs: lazy(() =>
    import("@/features/social-posts/api/private").then((m) => ({
      default: m.socialPostsAPIs,
    })),
  ),
  socialPostsApprovalAPIs: lazy(() =>
    import("@/features/social-posts/api/approval-private").then((m) => ({
      default: m.socialPostsApprovalAPIs,
    })),
  ),
  socialPostsAiSeriesAPIs: lazy(() =>
    import("@/features/social-posts/api/ai-series-private").then((m) => ({
      default: m.socialPostsAiSeriesAPIs,
    })),
  ),
  elevenlabsAPIs: lazy(() =>
    import("@/features/integration-elevenlabs/api/private").then((m) => ({
      default: m.elevenlabsAPIs,
    })),
  ),
  socialPostsAiAPIs: lazy(() =>
    import("@/features/social-posts-ai/api/private").then((m) => ({
      default: m.socialPostsAiAPIs,
    })),
  ),
  postSnippetsAPIs: lazy(() =>
    import("@/features/social-post-snippets/api/private").then((m) => ({
      default: m.postSnippetsAPIs,
    })),
  ),
  postFeedsAPIs: lazy(() =>
    import("@/features/social-post-feeds/api/private").then((m) => ({
      default: m.postFeedsAPIs,
    })),
  ),
  publishDestinationsAPIs: lazy(() =>
    import("@/features/publish-destinations/api/private").then((m) => ({
      default: m.publishDestinationsAPIs,
    })),
  ),
  socialAccountsAPIs: lazy(() =>
    import("@/features/social-accounts/api/private").then((m) => ({
      default: m.socialAccountsAPIs,
    })),
  ),
  channelPostManagementAPIs: lazy(() =>
    import("@/features/channel-posts/api/management-private").then((m) => ({
      default: m.channelPostManagementAPIs,
    })),
  ),
  postAnalyticsAPIs: lazy(() =>
    import("@/features/post-analytics/api/private").then((m) => ({
      default: m.postAnalyticsAPIs,
    })),
  ),
  botFieldAPIs: lazy(() =>
    import("@/features/bot-fields/api").then((m) => ({
      default: m.botFieldAPIs,
    })),
  ),
  integrationActiveCampaignAPI: lazy(() =>
    import("@/features/integration-active-campaign/api").then((m) => ({
      default: m.integrationActiveCampaignAPI,
    })),
  ),
  integrationFacebookAdsAPI: lazy(() =>
    import("@/features/integration-facebook-ads/api").then((m) => ({
      default: m.integrationFacebookAdsAPI,
    })),
  ),
  aiCreditUsageAPI: lazy(() =>
    import("@/features/ai-credit-usage/api").then((m) => ({
      default: m.aiCreditUsageAPI,
    })),
  ),
  aiPlatformAPI: lazy(() =>
    import("@/features/ai-platform/api").then((m) => ({
      default: m.aiPlatformAPI,
    })),
  ),
  integrationDripAPI: lazy(() =>
    import("@/features/integration-drip/api").then((m) => ({
      default: m.integrationDripAPI,
    })),
  ),
  integrationGetResponseAPI: lazy(() =>
    import("@/features/integration-get-response/api").then((m) => ({
      default: m.integrationGetResponseAPI,
    })),
  ),
  integrationInstagramAPIs: lazy(() =>
    import("@/features/integration-instagram/api").then((m) => ({
      default: m.integrationInstagramAPIs,
    })),
  ),
  integrationKlaviyoAPI: lazy(() =>
    import("@/features/integration-klaviyo/api").then((m) => ({
      default: m.integrationKlaviyoAPI,
    })),
  ),
  integrationMailchimpAPI: lazy(() =>
    import("@/features/integration-mailchimp/api").then((m) => ({
      default: m.integrationMailchimpAPI,
    })),
  ),
  integrationMailerLiteAPI: lazy(() =>
    import("@/features/integration-mailer-lite/api").then((m) => ({
      default: m.integrationMailerLiteAPI,
    })),
  ),
  integrationMessengerAPIs: lazy(() =>
    import("@/features/integration-messenger/api").then((m) => ({
      default: m.integrationMessengerAPIs,
    })),
  ),
  integrationMoosendAPI: lazy(() =>
    import("@/features/integration-moosend/api").then((m) => ({
      default: m.integrationMoosendAPI,
    })),
  ),
  integrationSmtpAPI: lazy(() =>
    import("@/features/integration-smtp/api").then((m) => ({
      default: m.integrationSmtpAPI,
    })),
  ),
  integrationSendGridAPI: lazy(() =>
    import("@/features/integration-sendgrid/api").then((m) => ({
      default: m.integrationSendGridAPI,
    })),
  ),
  integrationWhatsappAPIs: lazy(() =>
    import("@/features/integration-whatsapp/api").then((m) => ({
      default: m.integrationWhatsappAPIs,
    })),
  ),
  sms: lazy(() =>
    import("@/features/integration-sms/api").then((m) => ({
      default: m.smsAPIs,
    })),
  ),
  voice: lazy(() =>
    import("@/features/integration-voice/api").then((m) => ({
      default: m.voiceAPIs,
    })),
  ),
  whatsappMessageTemplateAPIs: lazy(() =>
    import("@/features/integration-whatsapp/message-templates/api").then(
      (m) => ({ default: m.whatsappMessageTemplateAPIs }),
    ),
  ),
  whatsappFlowAPIs: lazy(() =>
    import("@/features/integration-whatsapp/flows/api").then((m) => ({
      default: m.whatsappFlowAPIs,
    })),
  ),
  messengerMessageTemplateAPIs: lazy(() =>
    import("@/features/integration-messenger/message-templates/api").then(
      (m) => ({ default: m.messengerMessageTemplateAPIs }),
    ),
  ),
  savedRepliesAPI: lazy(() =>
    import("@/features/saved-replies/api").then((m) => ({
      default: m.savedRepliesAPI,
    })),
  ),
  commentAutomationsAPI: lazy(() =>
    import("@/features/shared/comment-automation/api").then((m) => ({
      default: m.commentAutomationsAPI,
    })),
  ),
  fbCommentsAPI: lazy(() =>
    import("@/features/fb-comments/api").then((m) => ({
      default: m.fbCommentsAPI,
    })),
  ),
  igCommentsAPI: lazy(() =>
    import("@/features/ig-comments/api").then((m) => ({
      default: m.igCommentsAPI,
    })),
  ),
  threadsCommentsAPI: lazy(() =>
    import("@/features/threads-comments/api").then((m) => ({
      default: m.threadsCommentsAPI,
    })),
  ),
  igStoriesAPI: lazy(() =>
    import("@/features/ig-stories/api").then((m) => ({
      default: m.igStoriesAPI,
    })),
  ),
  facebookLeadAdsAPI: lazy(() =>
    import("@/features/facebook-lead-ad-automation/api").then((m) => ({
      default: m.facebookLeadAdsAPI,
    })),
  ),
  facebookMarketingMessagesAPI: lazy(() =>
    import("@/features/facebook-marketing-messages/api").then((m) => ({
      default: m.facebookMarketingMessagesAPI,
    })),
  ),
  responseSlaAPI: lazy(() =>
    import("@/features/response-sla/api/private").then((m) => ({
      default: m.responseSlaAPI,
    })),
  ),
  workingHoursAPI: lazy(() =>
    import("@/features/working-hours/api/private").then((m) => ({
      default: m.workingHoursAPI,
    })),
  ),
  sequencesAPI: lazy(() =>
    import("@/features/sequences/api").then((m) => ({
      default: m.sequencesAPI,
    })),
  ),
  aiFilesAPI: lazy(() =>
    import("@/features/ai-files/api").then((m) => ({ default: m.aiFilesAPI })),
  ),
  inboxesAPI: lazy(() =>
    import("@/features/inboxes/api").then((m) => ({ default: m.inboxesAPI })),
  ),
  spreadsheetsAPI: lazy(() =>
    import("@/features/spreadsheets/api").then((m) => ({
      default: m.spreadsheetsAPI,
    })),
  ),
  workspaceMembersAPI: lazy(() =>
    import("@/features/workspace-members/api").then((m) => ({
      default: m.workspaceMembersAPI,
    })),
  ),
  inboxTeamsAPI: lazy(() =>
    import("@/enterprise/features/inbox-teams/api").then((m) => ({
      default: m.inboxTeamsAPI,
    })),
  ),
  foldersAPI: lazy(() =>
    import("@/features/folders/api").then((m) => ({ default: m.foldersAPI })),
  ),
  messagesAPI: lazy(() =>
    import("@/features/messages/api").then((m) => ({ default: m.messagesAPI })),
  ),
  personasAPIs: lazy(() =>
    import("@/features/personas/api").then((m) => ({
      default: m.personasAPIs,
    })),
  ),
  workspacesAPI: lazy(() =>
    import("@/features/workspaces/api").then((m) => ({
      default: m.workspacesAPI,
    })),
  ),
  aiFunctionsAPI: lazy(() =>
    import("@/features/ai-functions/api").then((m) => ({
      default: m.aiFunctionsAPI,
    })),
  ),
  platformCredentialsAPI: lazy(() =>
    import("@/features/platform-credentials/api").then((m) => ({
      default: m.platformCredentialsAPI,
    })),
  ),
  ordersAPI: lazy(() =>
    import("@/features/orders/api").then((m) => ({ default: m.ordersAPI })),
  ),
  productsAPI: lazy(() =>
    import("@/features/products/api").then((m) => ({ default: m.productsAPI })),
  ),
  productCategoriesAPI: lazy(() =>
    import("@/features/product-categories/api").then((m) => ({
      default: m.productCategoriesAPI,
    })),
  ),
  questionnairesAPI: lazy(() =>
    import("@/features/questionnaires/api").then((m) => ({
      default: m.questionnairesAPI,
    })),
  ),
  refLinksAPI: lazy(() =>
    import("@/features/reflinks/api").then((m) => ({ default: m.refLinksAPI })),
  ),
  realtimeAPI: lazy(() =>
    import("@/features/realtime/api").then((m) => ({
      default: m.realtimeAPI,
    })),
  ),
  userPersistentMenusAPI: lazy(() =>
    import("@/features/user-persistent-menus/api").then((m) => ({
      default: m.userPersistentMenusAPI,
    })),
  ),
  templatesAPI: lazy(() =>
    import("@/features/templates/api").then((m) => ({
      default: m.templatesAPI,
    })),
  ),
  webhooksAPI: lazy(() =>
    import("@/features/webhooks/api/private").then((m) => ({
      default: m.webhooksAuthenticatedAPI,
    })),
  ),
  analyticsRoutes: authorizedAPI
    // `workspaceAuthorizedMidddleware` (middlewares/auth.ts) takes an
    // `(input) => input.workspaceId` mapper. Every other call site applies it
    // to a single procedure whose `.input()` is already declared, so the
    // mapper typechecks against a known input type. Here it's applied to the
    // whole `analyticsRoutes` router before `.router()`, where oRPC has no
    // single input type to infer from — `input` is `unknown`. The mapper is
    // correct at runtime because every internal analytics route declares
    // `workspaceId` in its own `.input()`. Real fix: per-procedure `.use()`
    // across all 30 internal routes (orthogonal refactor, doubles this PR's
    // blast radius) — deferred. The new public analytics router
    // (features/analytics/api/public.ts) is independently typed and needs no
    // such suppression.
    // @ts-expect-error
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .router(analyticsRoutes),
  mediaLibraryAPI: lazy(() =>
    import("@/features/media-library/api").then((m) => ({
      default: m.mediaLibraryAPI,
    })),
  ),
}
