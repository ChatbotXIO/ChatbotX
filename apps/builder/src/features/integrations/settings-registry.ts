import {
  SiFacebook,
  SiGoogleads,
  SiMake,
  SiMeta,
  SiPaypal,
  SiStripe,
  SiTiktok,
} from "@icons-pack/react-simple-icons"
import {
  AudioLinesIcon,
  BotIcon,
  CodeIcon,
  ContactIcon,
  MailIcon,
  PlugIcon,
  SparklesIcon,
  TableIcon,
  VideoIcon,
} from "lucide-react"
import type { ComponentType } from "react"

/**
 * Ordered registry of the workspace-settings integration providers, following
 * the `CHANNEL_CAPABILITIES` pattern in `@chatbotx.io/utils`.
 *
 * `slug` is the single source of truth for BOTH the route directory name
 * (`settings/integrations/<slug>/page.tsx`) and the accordion's active-segment
 * matching (`useSelectedLayoutSegment()`), so a mismatch between a row and its
 * page cannot silently happen — the row simply 404s. Adding a provider means
 * adding one entry here plus one `page.tsx`; the shared settings route no
 * longer grows with each provider.
 *
 * `titleKey` values are existing message keys in `apps/builder/messages/*` —
 * do not add new keys here without adding the translations first.
 */
export type IntegrationSettingsEntry = {
  /** Kebab-case route segment under `settings/integrations/`. */
  slug: string
  /** `next-intl` message key for the row title (must already exist). */
  titleKey: string
  icon: ComponentType<{ size?: number | string }>
  /**
   * Shown only when the workspace's platform offers it; the layout resolves
   * this on the server and passes the hidden slugs to the shell.
   */
  onlyWhen?: "aiPlatformAvailable" | "leadConnectorAvailable"
}

export const INTEGRATION_SETTINGS_REGISTRY: readonly IntegrationSettingsEntry[] =
  [
    {
      slug: "workspace-token",
      titleKey: "workspaceToken.title",
      icon: CodeIcon,
    },
    { slug: "mcp", titleKey: "chatbotxMcp.title", icon: PlugIcon },
    {
      slug: "ai-platform",
      titleKey: "aiPlatform.title",
      icon: SparklesIcon,
      onlyWhen: "aiPlatformAvailable",
    },
    { slug: "openai", titleKey: "openai.title", icon: BotIcon },
    { slug: "muse", titleKey: "muse.title", icon: SiMeta },
    { slug: "elevenlabs", titleKey: "elevenlabs.title", icon: AudioLinesIcon },
    { slug: "seedance", titleKey: "seedance.title", icon: VideoIcon },
    { slug: "gemini", titleKey: "gemini.title", icon: BotIcon },
    { slug: "claude", titleKey: "claude.title", icon: BotIcon },
    { slug: "deepseek", titleKey: "deepseek.title", icon: BotIcon },
    { slug: "openrouter", titleKey: "openrouter.title", icon: BotIcon },
    {
      slug: "openai-compatible",
      titleKey: "openaiCompatible.title",
      icon: BotIcon,
    },
    {
      slug: "decision-connections",
      titleKey: "decision.title",
      icon: BotIcon,
    },
    { slug: "google-sheets", titleKey: "googleSheets.title", icon: TableIcon },
    {
      // Neutral slug and icon; the layout replaces the title with the
      // workspace's own name for this integration.
      slug: "crm",
      titleKey: "leadConnector.title",
      icon: ContactIcon,
      onlyWhen: "leadConnectorAvailable",
    },
    { slug: "facebook-ads", titleKey: "facebookAds.title", icon: SiFacebook },
    { slug: "google-ads", titleKey: "googleAds.title", icon: SiGoogleads },
    {
      slug: "tiktok-events",
      titleKey: "tiktokEvents.title",
      icon: SiTiktok,
    },
    { slug: "make", titleKey: "make.title", icon: SiMake },
    { slug: "stripe", titleKey: "stripe.title", icon: SiStripe },
    { slug: "paypal", titleKey: "paypal.title", icon: SiPaypal },
    {
      slug: "active-campaign",
      titleKey: "activeCampaign.title",
      icon: MailIcon,
    },
    { slug: "get-response", titleKey: "getResponse.title", icon: MailIcon },
    { slug: "mailchimp", titleKey: "mailchimp.title", icon: MailIcon },
    { slug: "mailer-lite", titleKey: "mailerLite.title", icon: MailIcon },
    { slug: "moosend", titleKey: "moosend.title", icon: MailIcon },
    { slug: "drip", titleKey: "drip.title", icon: MailIcon },
    { slug: "sendgrid", titleKey: "sendGrid.title", icon: MailIcon },
    { slug: "klaviyo", titleKey: "klaviyo.title", icon: MailIcon },
  ]
