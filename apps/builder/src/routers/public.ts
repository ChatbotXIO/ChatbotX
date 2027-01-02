import { inboxTeamsPublicRouter } from "@/enterprise/features/inbox-teams/api/public"
import { adsPublicRouter } from "@/features/ads/api/public"
import { aiAgentsPublicRouter } from "@/features/ai-agents/api/public"
import { accountAiCreditUsagePublicRouter } from "@/features/ai-credit-usage/api/public"
import { aiFilesPublicRouter } from "@/features/ai-files/api/public"
import { aiFunctionsPublicRouter } from "@/features/ai-functions/api/public"
import { aiMcpServersPublicRouter } from "@/features/ai-mcp-servers/api/public"
import { aiPlatformPublicRouter } from "@/features/ai-platform/api/public"
import { analyticsPublicRouter } from "@/features/analytics/api/public"
import { appointmentCalendarsPublicRouter } from "@/features/appointment-calendars/api/public"
import { appointmentRemindersPublicRouter } from "@/features/appointment-management/api/public"
import { appointmentsPublicRouter } from "@/features/appointments/api/public"
import { keywordsPublicRouter } from "@/features/automated-response/api/public"
import { botFieldsPublicRouter } from "@/features/bot-fields/api/public"
import { botSimulatorPublicRouter } from "@/features/bot-simulator/api/public"
import { broadcastsPublicRouter } from "@/features/broadcasts/api/public"
import {
  capabilitiesPublicRouter,
  schemasPublicRouter,
} from "@/features/capabilities/api/public"
import {
  channelIntegrationsPublicRouter,
  createCapiRoutes,
  createChannelReadRoutes,
  createCoexistRoute,
  createHandoverResumeFlowRoute,
  createWhatsappRoutingRolesRoutes,
} from "@/features/channel-integrations/api/public"
import { channelPostManagementPublicRouter } from "@/features/channel-posts/api/management-public"
import { channelPostsPublicRouter } from "@/features/channel-posts/api/public"
import { connectLinkBundlesPublicRouter } from "@/features/connect-links/api/bundle-public"
import { connectLinksPublicRouter } from "@/features/connect-links/api/public"
import {
  connectionProvidersPublicRouter,
  connectionsPublicRouter,
  connectSessionsPublicRouter,
} from "@/features/connections/api/public"
import { contactScanPublicRouter } from "@/features/contact-scan/api/public"
import { contactSyncPublicRouter } from "@/features/contact-sync/api/public"
import { contactsPublicRouter } from "@/features/contacts/api/public"
import { conversationIntelligencePublicRouter } from "@/features/conversation-intelligence/api/public"
import { conversationsPublicRouter } from "@/features/conversations/api/public"
import {
  conversionDestinationsPublicRouter,
  conversionEventsPublicRouter,
  conversionSettingsPublicRouter,
  conversionsPublicRouter,
} from "@/features/conversions/api/public"
import { couponsPublicRouter } from "@/features/coupons/api/public"
import { customFieldsPublicRouter } from "@/features/custom-fields/api/public"
import { decisionConnectionsPublicRouter } from "@/features/decision-connections/api/public"
import { decisionProfilesPublicRouter } from "@/features/decision-profiles/api/public"
import { discountCodesPublicRouter } from "@/features/discount-codes/api/public"
import { dynamicImagesPublicRouter } from "@/features/dynamic-images/api/public"
import { ecommerceAnalyticsPublicRouter } from "@/features/ecommerce-analytics/api/public"
import { openHoursPublicRouter } from "@/features/ecommerce-open-hours/api/public"
import { ecommerceSettingsPublicRouter } from "@/features/ecommerce-settings/api/public"
import { emailTopicsPublicRouter } from "@/features/email-topics/api/public"
import { errorLogsPublicRouter } from "@/features/error-logs/api/public"
import { appointmentExternalCalendarsPublicRouter } from "@/features/external-calendars/api/public"
import { externalWebhooksPublicRouter } from "@/features/external-webhooks/api/public"
import { facebookLeadAdsPublicRouter } from "@/features/facebook-lead-ad-automation/api/public"
import { facebookMarketingMessagesPublicRouter } from "@/features/facebook-marketing-messages/api/public"
import { fbCommentsPublicRouter } from "@/features/fb-comments/api/public"
import { flowsPublicRouter } from "@/features/flows/api/public"
import { foldersPublicRouter } from "@/features/folders/api/public"
import { igCommentsPublicRouter } from "@/features/ig-comments/api/public"
import { igStoriesPublicRouter } from "@/features/ig-stories/api/public"
import {
  inboundWebhookChannelsPublicRouter,
  inboundWebhooksPublicRouter,
} from "@/features/inbound-webhooks/api/public"
import { inboxesPublicRouter } from "@/features/inboxes/api/public"
import { aiHandoverPublicRouter } from "@/features/integration-ai-handover/api/public"
import { channelsPublicRouter } from "@/features/integration-api/api/public"
import { elevenlabsPublicRouter } from "@/features/integration-elevenlabs/api/public"
import { googleAdsPublicRouter } from "@/features/integration-google-ads/api/public"
import { instagramChannelsPublicRouter } from "@/features/integration-instagram/api/public"
import { lineChannelsPublicRouter } from "@/features/integration-line/api/public"
import { messengerChannelsPublicRouter } from "@/features/integration-messenger/api/public"
import { messengerTemplatesPublicRouter } from "@/features/integration-messenger/message-templates/api/public"
import { smsPublicRouter } from "@/features/integration-sms/api/public"
import { smtpIntegrationsPublicRouter } from "@/features/integration-smtp/api/public"
import { tiktokChannelsPublicRouter } from "@/features/integration-tiktok/api/public"
import { tiktokPersonalPublicRouter } from "@/features/integration-tiktok-personal/api/public"
import { voicePublicRouter } from "@/features/integration-voice/api/public"
import { webchatsPublicRouter } from "@/features/integration-webchat/api/public"
import { whatsappCallingPublicRouter } from "@/features/integration-whatsapp/calling/api/public"
import { whatsappFlowsPublicRouter } from "@/features/integration-whatsapp/flows/api/public"
import {
  templateMessagesPublicRouter,
  whatsappTemplatesPublicRouter,
} from "@/features/integration-whatsapp/message-templates/api/public"
import { whatsappPaymentPublicRouter } from "@/features/integration-whatsapp/payment/api/public"
import { zaloChannelsPublicRouter } from "@/features/integration-zalo/api/public"
import { zaloPersonalPublicRouter } from "@/features/integration-zalo-personal/api/public"
import { integrationsPublicRouter } from "@/features/integrations/api/public"
import { leaderboardsPublicRouter } from "@/features/leaderboards/api/public"
import { magicLinksPublicRouter } from "@/features/magic-links/api/public"
import { mePublicRouter } from "@/features/me/api/public"
import { mediaLibraryPublicRouter } from "@/features/media-library/api/public"
import { messagesPublicRouter } from "@/features/messages/api/public"
import { metaBusinessAgentPublicRouter } from "@/features/meta-business-agent/api/public"
import { metaCapiEventsPublicRouter } from "@/features/meta-conversions/api/public"
import { miniAppsPublicRouter } from "@/features/mini-apps/api/public"
import { minigamesPublicRouter } from "@/features/minigames/api/public"
import { ordersPublicRouter } from "@/features/orders/api/public"
import { paymentProvidersPublicRouter } from "@/features/payment-providers/api/public"
import { messengerPersonasPublicRouter } from "@/features/personas/api/public"
import { pipelinesPublicRouter } from "@/features/pipelines/api/public"
import {
  placeCategoriesPublicRouter,
  placeLocationsPublicRouter,
} from "@/features/places-near-me/api/public"
import { pollsPublicRouter } from "@/features/polls/api/public"
import { postAnalyticsPublicRouter } from "@/features/post-analytics/api/public"
import { postTopicsPublicRouter } from "@/features/post-topics/api/public"
import { productCategoriesPublicRouter } from "@/features/product-categories/api/public"
import { productVendorsPublicRouter } from "@/features/product-vendors/api/public"
import { productsPublicRouter } from "@/features/products/api/public"
import { publishDestinationsPublicRouter } from "@/features/publish-destinations/api/public"
import { qrCodesPublicRouter } from "@/features/qr-codes/api/public"
import { questionnairesPublicRouter } from "@/features/questionnaires/api/public"
import { realtimePublicRouter } from "@/features/realtime/api/public"
import { reflinksPublicRouter } from "@/features/reflinks/api/public"
import { responseSlaPublicRouter } from "@/features/response-sla/api/public"
import { reviewsPublicRouter } from "@/features/reviews/api/public"
import { savedRepliesPublicRouter } from "@/features/saved-replies/api/public"
import { sequencesPublicRouter } from "@/features/sequences/api/public"
import { commentAutomationsPublicRouter } from "@/features/shared/comment-automation/api/public"
import { shopifyPublicRouter } from "@/features/shopify/api/public"
import { socialAccountsPublicRouter } from "@/features/social-accounts/api/public"
import { postFeedsPublicRouter } from "@/features/social-post-feeds/api/public"
import {
  postSnippetsPublicRouter,
  postTargetSetsPublicRouter,
} from "@/features/social-post-snippets/api/public"
import { socialPostsAiSeriesPublicRouter } from "@/features/social-posts/api/ai-series-public"
import { socialPostsPublicRouter } from "@/features/social-posts/api/public"
import { socialPostsAiPublicRouter } from "@/features/social-posts-ai/api/public"
import { spreadsheetsPublicRouter } from "@/features/spreadsheets/api/public"
import { tagsPublicRouter } from "@/features/tags/api/public"
import {
  templateInstallationsPublicRouter,
  templatePreviewsPublicRouter,
  templateStorePublicRouter,
  templatesPublicRouter,
} from "@/features/templates/api/public"
import { threadsCommentsPublicRouter } from "@/features/threads-comments/api/public"
import { tiktokCommentsPublicRouter } from "@/features/tiktok-comments/api/public"
import { tiktokEventsPublicRouter } from "@/features/tiktok-events/api/public"
import { tokenPublicRouter } from "@/features/token/api/public"
import { translationPublicRouter } from "@/features/translation/api/public"
import { triggersPublicRouter } from "@/features/triggers/api/public"
import { userPersistentMenusPublicRouter } from "@/features/user-persistent-menus/api/public"
import { webhooksPublicRouter } from "@/features/webhooks/api/public"
import {
  cartsPublicRouter,
  webshopPublicRouter,
} from "@/features/webshop/api/public"
import { whatsappCallsPublicRouter } from "@/features/whatsapp-calls/api/public"
import { wooCommercePublicRouter } from "@/features/woocommerce/api/public"
import { workingHoursPublicRouter } from "@/features/working-hours/api/public"
import { workspaceMembersPublicRouter } from "@/features/workspace-members/api/public"
import { workspacesPublicRouter } from "@/features/workspaces/api/account-public"
import { workspaceSettingsPublicRouter } from "@/features/workspaces/api/public"

export const publicRouter = {
  conversationIntelligence: conversationIntelligencePublicRouter,
  ads: adsPublicRouter,
  aiAgents: aiAgentsPublicRouter,
  aiFiles: aiFilesPublicRouter,
  aiHandover: aiHandoverPublicRouter,
  metaBusinessAgent: metaBusinessAgentPublicRouter,
  translation: translationPublicRouter,
  aiFunctions: aiFunctionsPublicRouter,
  aiMcpServers: aiMcpServersPublicRouter,
  aiPlatform: aiPlatformPublicRouter,
  accountAiCreditUsage: accountAiCreditUsagePublicRouter,
  analytics: analyticsPublicRouter,
  appointmentCalendars: appointmentCalendarsPublicRouter,
  appointmentExternalCalendars: appointmentExternalCalendarsPublicRouter,
  appointmentReminders: appointmentRemindersPublicRouter,
  appointments: appointmentsPublicRouter,
  botFields: botFieldsPublicRouter,
  botSimulator: botSimulatorPublicRouter,
  broadcasts: broadcastsPublicRouter,
  capabilities: capabilitiesPublicRouter,
  channelPostManagement: channelPostManagementPublicRouter,
  publishDestinations: publishDestinationsPublicRouter,
  socialAccounts: socialAccountsPublicRouter,
  socialPostsAi: socialPostsAiPublicRouter,
  socialPosts: {
    ...socialPostsPublicRouter,
    ...socialPostsAiSeriesPublicRouter,
  },
  postFeeds: postFeedsPublicRouter,
  postSnippets: postSnippetsPublicRouter,
  postTargetSets: postTargetSetsPublicRouter,
  channelPosts: channelPostsPublicRouter,
  carts: cartsPublicRouter,
  channels: channelsPublicRouter,
  commentAutomations: commentAutomationsPublicRouter,
  connectionProviders: connectionProvidersPublicRouter,
  connections: connectionsPublicRouter,
  connectLinkBundles: connectLinkBundlesPublicRouter,
  connectLinks: connectLinksPublicRouter,
  connectSessions: connectSessionsPublicRouter,
  contactScans: contactScanPublicRouter,
  contactSyncs: contactSyncPublicRouter,
  contacts: contactsPublicRouter,
  conversations: conversationsPublicRouter,
  coupons: couponsPublicRouter,
  customFields: customFieldsPublicRouter,
  decisionConnections: decisionConnectionsPublicRouter,
  decisionProfiles: decisionProfilesPublicRouter,
  discountCodes: discountCodesPublicRouter,
  dynamicImages: dynamicImagesPublicRouter,
  ecommerceAnalytics: ecommerceAnalyticsPublicRouter,
  ecommerceSettings: ecommerceSettingsPublicRouter,
  emailTopics: emailTopicsPublicRouter,
  errorLogs: errorLogsPublicRouter,
  externalWebhooks: externalWebhooksPublicRouter,
  facebookLeadAds: facebookLeadAdsPublicRouter,
  facebookMarketingMessages: facebookMarketingMessagesPublicRouter,
  fbComments: fbCommentsPublicRouter,
  flows: flowsPublicRouter,
  folders: foldersPublicRouter,
  googleAds: googleAdsPublicRouter,
  tiktokEvents: tiktokEventsPublicRouter,
  igComments: igCommentsPublicRouter,
  igStories: igStoriesPublicRouter,
  channelIntegrations: channelIntegrationsPublicRouter,
  conversionDestinations: conversionDestinationsPublicRouter,
  conversionSettings: conversionSettingsPublicRouter,
  conversionEvents: conversionEventsPublicRouter,
  conversions: conversionsPublicRouter,
  instagramChannels: {
    ...createChannelReadRoutes("instagram"),
    ...createCoexistRoute("instagram"),
    ...createCapiRoutes("instagram"),
    ...instagramChannelsPublicRouter,
  },
  inboundWebhookChannels: inboundWebhookChannelsPublicRouter,
  inboundWebhooks: inboundWebhooksPublicRouter,
  inboxTeams: inboxTeamsPublicRouter,
  inboxes: inboxesPublicRouter,
  integrations: integrationsPublicRouter,
  keywords: keywordsPublicRouter,
  magicLinks: magicLinksPublicRouter,
  me: mePublicRouter,
  mediaLibrary: mediaLibraryPublicRouter,
  messages: messagesPublicRouter,
  metaCapiEvents: metaCapiEventsPublicRouter,
  messengerChannels: messengerChannelsPublicRouter,
  messengerPersonas: messengerPersonasPublicRouter,
  messengerTemplates: messengerTemplatesPublicRouter,
  miniApps: miniAppsPublicRouter,
  minigames: minigamesPublicRouter,
  leaderboards: leaderboardsPublicRouter,
  pipelines: pipelinesPublicRouter,
  templateInstallations: templateInstallationsPublicRouter,
  templatePreviews: templatePreviewsPublicRouter,
  templateStore: templateStorePublicRouter,
  templates: templatesPublicRouter,
  openHours: openHoursPublicRouter,
  orders: ordersPublicRouter,
  paymentProviders: paymentProvidersPublicRouter,
  placeCategories: placeCategoriesPublicRouter,
  placeLocations: placeLocationsPublicRouter,
  polls: pollsPublicRouter,
  postTopics: postTopicsPublicRouter,
  postAnalytics: postAnalyticsPublicRouter,
  productCategories: productCategoriesPublicRouter,
  products: productsPublicRouter,
  productVendors: productVendorsPublicRouter,
  qrCodes: qrCodesPublicRouter,
  questionnaires: questionnairesPublicRouter,
  realtime: realtimePublicRouter,
  reflinks: reflinksPublicRouter,
  reviews: reviewsPublicRouter,
  savedReplies: savedRepliesPublicRouter,
  schemas: schemasPublicRouter,
  sequences: sequencesPublicRouter,
  shopify: shopifyPublicRouter,
  elevenlabs: elevenlabsPublicRouter,
  smtpIntegrations: smtpIntegrationsPublicRouter,
  spreadsheets: spreadsheetsPublicRouter,
  tags: tagsPublicRouter,
  templateMessages: templateMessagesPublicRouter,
  threadsComments: threadsCommentsPublicRouter,
  tiktokComments: tiktokCommentsPublicRouter,
  token: tokenPublicRouter,
  tiktokChannels: {
    ...createChannelReadRoutes("tiktok"),
    ...tiktokChannelsPublicRouter,
  },
  triggers: triggersPublicRouter,
  userPersistentMenus: userPersistentMenusPublicRouter,
  webchats: webchatsPublicRouter,
  webshop: webshopPublicRouter,
  webhooks: webhooksPublicRouter,
  whatsappCalls: whatsappCallsPublicRouter,
  whatsappFlows: whatsappFlowsPublicRouter,
  whatsappChannels: {
    ...createChannelReadRoutes("whatsapp"),
    ...createHandoverResumeFlowRoute("whatsapp"),
    ...createWhatsappRoutingRolesRoutes(),
    ...createCoexistRoute("whatsapp"),
    ...createCapiRoutes("whatsapp"),
    ...whatsappCallingPublicRouter,
    ...whatsappPaymentPublicRouter,
  },
  whatsappTemplates: whatsappTemplatesPublicRouter,
  woocommerce: wooCommercePublicRouter,
  responseSla: responseSlaPublicRouter,
  workingHours: workingHoursPublicRouter,
  workspaceMembers: workspaceMembersPublicRouter,
  workspaces: workspacesPublicRouter,
  workspaceSettings: workspaceSettingsPublicRouter,
  lineChannels: lineChannelsPublicRouter,
  zaloPersonal: zaloPersonalPublicRouter,
  tiktokPersonal: tiktokPersonalPublicRouter,
  zaloChannels: zaloChannelsPublicRouter,
  smsChannels: smsPublicRouter,
  voiceChannels: voicePublicRouter,
}
