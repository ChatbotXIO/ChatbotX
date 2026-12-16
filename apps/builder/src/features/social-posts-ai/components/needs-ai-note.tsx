import Link from "next/link"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { integrationsPath } from "../lib/integrations-path"
import { NeedsInputNote } from "./needs-input-note"

/** Shown where a screen needs an AI that writes and none is connected: why, and where to connect one. */
export const NeedsAiNote = ({
  children,
  workspaceId,
}: {
  children: ReactNode
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi.prompt")
  return (
    <NeedsInputNote
      trailing={
        <Link
          className="min-h-8 pointer-coarse:min-h-11 content-center font-semibold underline"
          href={integrationsPath(workspaceId)}
        >
          {t("connectAi")}
        </Link>
      }
    >
      {children}
    </NeedsInputNote>
  )
}
