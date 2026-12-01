import {
  type AiPlatformCredentialAdminView,
  aiPlatformCredentialService,
} from "@chatbotx.io/business"
import type {
  AiPlatformAgentProvider,
  AiPlatformRouterProvider,
} from "@chatbotx.io/database/partials"
import { getTranslations } from "next-intl/server"
import type { CredentialScope } from "@/features/platform-credentials/scope"
import { AiProviderSettings } from "./ai-provider/ai-provider-settings"
import { AiRouterSettings } from "./ai-router/ai-router-settings"
import type { PlatformKeySlotView } from "./platform-key-settings-card"

const agentTitleKeyByProvider = {
  openai: "aiProviders.openai",
  gemini: "aiProviders.gemini",
  claude: "aiProviders.claude",
  deepseek: "aiProviders.deepseek",
  muse: "aiProviders.muse",
} as const satisfies Record<AiPlatformAgentProvider, string>

const routerTitleKeyByProvider = {
  typesafe: "decision.providers.typesafe",
} as const satisfies Record<AiPlatformRouterProvider, string>

const toView = async (
  slot: AiPlatformCredentialAdminView,
  userId: string | undefined,
): Promise<PlatformKeySlotView> => ({
  configured: slot.configured,
  enabled: slot.enabled,
  modelCount: slot.modelCount,
  policy: slot.configured
    ? (
        await aiPlatformCredentialService.getPolicy({
          kind: slot.kind,
          provider: slot.provider,
          userId,
        })
      ).rows
    : [],
})

/**
 * AI keys: five AI Agent cards and one AI Router card. `userId` undefined is
 * the platform key (super admin, `/admin/ai-providers`); a user id is that
 * reseller's own key (`/manage/ai-providers`). Separate from
 * `ManagePlatformCredentials` (channel / payment apps), which never shows them.
 */
export async function ManageAiProviders({
  userId,
}: {
  userId: string | undefined
}) {
  const t = await getTranslations()
  const scope: CredentialScope = userId === undefined ? "platform" : "user"
  const slots = await aiPlatformCredentialService.listSettings({ userId })
  const views = new Map(
    await Promise.all(
      slots.map(
        async (slot) =>
          [
            `${slot.kind}:${slot.provider}`,
            await toView(slot, userId),
          ] as const,
      ),
    ),
  )
  const viewOf = (slot: AiPlatformCredentialAdminView) =>
    views.get(`${slot.kind}:${slot.provider}`) as PlatformKeySlotView

  const agentSlots = slots.filter(
    (
      slot,
    ): slot is AiPlatformCredentialAdminView & {
      provider: AiPlatformAgentProvider
    } => slot.kind === "agent",
  )
  const routerSlots = slots.filter(
    (
      slot,
    ): slot is AiPlatformCredentialAdminView & {
      provider: AiPlatformRouterProvider
    } => slot.kind === "router",
  )

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="space-y-1">
          <h4 className="font-semibold">
            {t("platformAiProviders.agentSection.title")}
          </h4>
          <p className="text-muted-foreground text-sm">
            {t(
              scope === "user"
                ? "platformAiProviders.agentSection.ownerDescription"
                : "platformAiProviders.agentSection.description",
            )}
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {agentSlots.map((slot) => (
            <AiProviderSettings
              key={slot.provider}
              provider={slot.provider}
              scope={scope}
              title={t(agentTitleKeyByProvider[slot.provider])}
              view={viewOf(slot)}
            />
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div className="space-y-1">
          <h4 className="font-semibold">
            {t("platformAiProviders.routerSection.title")}
          </h4>
          <p className="text-muted-foreground text-sm">
            {t(
              scope === "user"
                ? "platformAiProviders.routerSection.ownerDescription"
                : "platformAiProviders.routerSection.description",
            )}
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {routerSlots.map((slot) => (
            <AiRouterSettings
              key={slot.provider}
              providerKind={slot.provider}
              scope={scope}
              title={t(routerTitleKeyByProvider[slot.provider])}
              view={viewOf(slot)}
            />
          ))}
        </div>
      </section>
    </div>
  )
}
