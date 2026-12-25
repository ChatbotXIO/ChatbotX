/** The feature a permission unlocks, as a message key; a scope with none is shown by name alone. */
export const SYSTEM_USER_SCOPE_FEATURE_KEYS: Readonly<Record<string, string>> =
  {
    pages_read_user_content: "messenger.systemUser.features.readComments",
    pages_manage_engagement: "messenger.systemUser.features.manageComments",
    pages_manage_posts: "messenger.systemUser.features.publishPosts",
    pages_manage_ads: "messenger.systemUser.features.pageAds",
    pages_utility_messaging: "messenger.systemUser.features.utilityMessages",
    business_management: "messenger.systemUser.features.businessAssets",
    leads_retrieval: "messenger.systemUser.features.leadAds",
    page_events: "messenger.systemUser.features.conversionsApi",
    marketing_messages_messenger:
      "messenger.systemUser.features.marketingMessages",
    catalog_management: "messenger.systemUser.features.catalog",
  }

/** What a webhook of the person's own Meta app must subscribe to (the Page subscription itself is done by ChatbotX). */
export const OWN_APP_WEBHOOK_FIELDS = [
  "messages",
  "messaging_postbacks",
  "message_echoes",
  "message_reads",
  "messaging_referrals",
  "feed",
] as const
