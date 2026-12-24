import { AiPlatformShell } from "@/features/ai-platform/components/ai-platform-shell"

export default function AdminAiPlatformLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return <AiPlatformShell scopeKind="platform">{children}</AiPlatformShell>
}
