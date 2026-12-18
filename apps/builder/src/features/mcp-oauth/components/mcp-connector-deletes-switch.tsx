"use client"

import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { setMcpConnectorDeletesAction } from "../actions/set-mcp-connector-deletes.action"

type McpConnectorDeletesSwitchProps = {
  allowed: boolean
  /** Only workspace admins (owner, superAdmin) can change the setting. */
  canChange: boolean
  workspaceId: string
}

export const McpConnectorDeletesSwitch = ({
  allowed,
  canChange,
  workspaceId,
}: McpConnectorDeletesSwitchProps) => {
  const t = useTranslations("chatbotxMcp.deletes")
  const common = useTranslations()
  const router = useRouter()
  const [checked, setChecked] = useState(allowed)
  const { execute, isPending } = useAction(
    setMcpConnectorDeletesAction.bind(null, workspaceId),
    {
      onError: ({ error }) => {
        setChecked(allowed)
        const message =
          error.serverError ?? error.validationErrors?._errors?.[0]
        toast.error(message ?? common("messages.unknownError"))
        router.refresh()
      },
      onSuccess: ({ input }) => {
        toast.success(
          input.allowed ? t("enabledSuccess") : t("disabledSuccess"),
        )
        router.refresh()
      },
    },
  )

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-semibold text-lg">{t("title")}</h2>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
          <p className="text-muted-foreground text-sm">{t("warning")}</p>
          {canChange ? null : (
            <p className="text-muted-foreground text-sm">{t("adminOnly")}</p>
          )}
        </div>
        <Switch
          aria-label={t("title")}
          checked={checked}
          disabled={!canChange || isPending}
          onCheckedChange={(next) => {
            setChecked(next)
            execute({ allowed: next })
          }}
        />
      </div>
    </section>
  )
}
