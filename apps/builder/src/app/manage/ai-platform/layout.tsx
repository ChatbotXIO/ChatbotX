import { AiPlatformShell } from "@/features/ai-platform/components/ai-platform-shell"
import { requireActiveReseller } from "../reseller-guard"

export default async function ManageAiPlatformLayout({
  children,
}: {
  children: React.ReactNode
}) {
  await requireActiveReseller()
  return <AiPlatformShell scopeKind="reseller">{children}</AiPlatformShell>
}
