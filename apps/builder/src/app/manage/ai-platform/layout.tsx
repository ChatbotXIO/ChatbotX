import { getTranslations } from "next-intl/server"
import { AiPlatformShell } from "@/features/ai-platform/components/ai-platform-shell"
import { canShowResellerAiSettings } from "@/features/ai-platform/scope"

export default async function ManageAiPlatformLayout({
  children,
}: {
  children: React.ReactNode
}) {
  if (!(await canShowResellerAiSettings())) {
    // The full shell reads provider configuration and links to its editor.
    const t = await getTranslations()
    return (
      <div className="space-y-4">
        <h3 className="font-bold text-lg sm:text-xl">
          {t("aiPlatform.tabs.transactions")}
        </h3>
        {children}
      </div>
    )
  }
  return <AiPlatformShell scopeKind="reseller">{children}</AiPlatformShell>
}
