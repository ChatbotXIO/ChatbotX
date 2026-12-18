"use client"

import type {
  FacebookPageHelperInviteView,
  FacebookPageHelperOverview,
} from "@chatbotx.io/business"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { removeCommentHelperAction } from "../actions/remove-helper.action"
import { updateCommentHelperSettingsAction } from "../actions/update-settings.action"
import { HelperInvitesCard } from "./helper-invites-card"

type Settings = FacebookPageHelperOverview["settings"]
type HelperAccount = FacebookPageHelperOverview["items"][number]

const SETTING_KEYS = [
  "commentHelperEnabled",
  "commentHelperForInboxReplies",
  "commentHelperFallbackToMainToken",
] as const satisfies readonly (keyof Settings)[]

type Translate = ReturnType<typeof useTranslations<"messenger.commentHelpers">>

/**
 * Each outcome the connect flow sends back, with its message. Keys are written
 * out in full (no template literal) so the i18n check can verify every one.
 */
const connectResultMessage = (
  t: Translate,
  result: string,
): { ok: boolean; message: string } => {
  switch (result) {
    case "connected":
      return { ok: true, message: t("connectResult.connected") }
    case "sessionExpired":
      return { ok: false, message: t("connectResult.sessionExpired") }
    case "notPageMember":
      return { ok: false, message: t("connectResult.notPageMember") }
    case "missingPageTask":
      return { ok: false, message: t("connectResult.missingPageTask") }
    case "helperAccountLimitReached":
      return {
        ok: false,
        message: t("connectResult.helperAccountLimitReached"),
      }
    case "workspaceLocked":
      return { ok: false, message: t("connectResult.workspaceLocked") }
    case "helperIsPageAdmin":
      return { ok: false, message: t("connectResult.helperIsPageAdmin") }
    default:
      return { ok: false, message: t("connectResult.failed") }
  }
}

const settingText = (
  t: Translate,
  key: (typeof SETTING_KEYS)[number],
): { label: string; description: string } => {
  switch (key) {
    case "commentHelperEnabled":
      return {
        label: t("settings.commentHelperEnabled.label"),
        description: t("settings.commentHelperEnabled.description"),
      }
    case "commentHelperForInboxReplies":
      return {
        label: t("settings.commentHelperForInboxReplies.label"),
        description: t("settings.commentHelperForInboxReplies.description"),
      }
    default:
      return {
        label: t("settings.commentHelperFallbackToMainToken.label"),
        description: t("settings.commentHelperFallbackToMainToken.description"),
      }
  }
}

const statusLabel = (t: Translate, status: HelperAccount["status"]) => {
  switch (status) {
    case "active":
      return t("status.active")
    case "cooling":
      return t("status.cooling")
    case "revoked":
      return t("status.revoked")
    default:
      return t("status.error")
  }
}

const STATUS_VARIANT: Record<
  HelperAccount["status"],
  "default" | "secondary" | "destructive"
> = {
  active: "default",
  cooling: "secondary",
  revoked: "destructive",
  error: "destructive",
}

function useConnectResultToast(connectResult: string | undefined) {
  const t = useTranslations("messenger.commentHelpers")
  const router = useRouter()
  const shown = useRef(false)
  useEffect(() => {
    if (!connectResult || shown.current) {
      return
    }
    shown.current = true
    const { ok, message } = connectResultMessage(t, connectResult)
    if (ok) {
      toast.success(message)
    } else {
      toast.error(message)
    }
    // Drop the outcome from the URL so a refresh does not show it again.
    const url = new URL(window.location.href)
    url.searchParams.delete("helperConnect")
    router.replace(`${url.pathname}${url.search}`)
  }, [connectResult, router, t])
}

function SettingsCard(props: {
  workspaceId: string
  channelId: string
  settings: Settings
}) {
  const t = useTranslations("messenger.commentHelpers")
  const [settings, setSettings] = useState(props.settings)
  const { execute, isPending } = useAction(
    updateCommentHelperSettingsAction.bind(
      null,
      props.workspaceId,
      props.channelId,
    ),
    {
      onSuccess: ({ data }) => {
        if (data) {
          setSettings(data)
        }
        toast.success(t("settingsSaved"))
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("connectResult.failed"))
      },
    },
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {SETTING_KEYS.map((key) => (
          <div className="flex items-start gap-3" key={key}>
            <Switch
              checked={settings[key]}
              disabled={
                isPending ||
                (key !== "commentHelperEnabled" &&
                  !settings.commentHelperEnabled)
              }
              id={key}
              onCheckedChange={(checked) => execute({ [key]: checked })}
            />
            <div className="space-y-1">
              <Label htmlFor={key}>{settingText(t, key).label}</Label>
              <p className="text-muted-foreground text-sm">
                {settingText(t, key).description}
              </p>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function RemoveHelperDialog(props: {
  workspaceId: string
  channelId: string
  helper: HelperAccount | null
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("messenger.commentHelpers")
  const tActions = useTranslations("actions")
  const router = useRouter()
  const { execute, isPending } = useAction(
    removeCommentHelperAction.bind(null, props.workspaceId, props.channelId),
    {
      onSuccess: () => {
        toast.success(t("removed"))
        props.onOpenChange(false)
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("connectResult.failed"))
      },
    },
  )

  return (
    <ConfirmDialog
      confirmLabel={tActions("remove")}
      description={t("removeDescription")}
      destructive
      isPending={isPending}
      onConfirm={() => {
        if (props.helper) {
          execute({ helperId: props.helper.id })
        }
      }}
      onOpenChange={props.onOpenChange}
      open={props.helper !== null}
      title={t("removeTitle", { name: props.helper?.facebookUserName ?? "" })}
    />
  )
}

function HelperAccountsCard(props: {
  workspaceId: string
  channelId: string
  connectPath: string
  limit: number
  items: HelperAccount[]
}) {
  const t = useTranslations("messenger.commentHelpers")
  const format = useFormatter()
  const [removing, setRemoving] = useState<HelperAccount | null>(null)
  const isFull = props.items.length >= props.limit

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1.5">
          <CardTitle>
            {t("accountsTitle", {
              count: props.items.length,
              limit: props.limit,
            })}
          </CardTitle>
          <CardDescription>{t("loginHint")}</CardDescription>
        </div>
        {isFull ? (
          <span
            className={buttonVariants({ variant: "default" })}
            data-disabled
            title={t("limitReached")}
          >
            {t("add")}
          </span>
        ) : (
          <a
            className={buttonVariants({ variant: "default" })}
            href={props.connectPath}
          >
            {t("add")}
          </a>
        )}
      </CardHeader>
      <CardContent>
        {props.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.name")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
                <TableHead>{t("columns.lastUsed")}</TableHead>
                <TableHead>{t("columns.useCount")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {props.items.map((helper) => (
                <TableRow key={helper.id}>
                  <TableCell>{helper.facebookUserName}</TableCell>
                  <TableCell>
                    <div className="space-y-1">
                      <Badge variant={STATUS_VARIANT[helper.status]}>
                        {statusLabel(t, helper.status)}
                      </Badge>
                      {helper.status === "cooling" && helper.cooldownUntil ? (
                        <p className="text-muted-foreground text-xs">
                          {t("coolingUntil", {
                            time: format.dateTime(
                              new Date(helper.cooldownUntil),
                              { dateStyle: "short", timeStyle: "short" },
                            ),
                          })}
                        </p>
                      ) : null}
                      {helper.lastError && helper.status !== "active" ? (
                        <p className="max-w-xs truncate text-muted-foreground text-xs">
                          {helper.lastError}
                        </p>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    {helper.lastUsedAt
                      ? format.dateTime(new Date(helper.lastUsedAt), {
                          dateStyle: "short",
                          timeStyle: "short",
                        })
                      : "—"}
                  </TableCell>
                  <TableCell>{helper.useCount}</TableCell>
                  <TableCell className="space-x-2 text-right">
                    <a
                      className={buttonVariants({
                        size: "sm",
                        variant: "outline",
                      })}
                      href={`${props.connectPath}?reconnect=1`}
                    >
                      {t("reconnect")}
                    </a>
                    <button
                      className={buttonVariants({
                        size: "sm",
                        variant: "destructive",
                      })}
                      onClick={() => setRemoving(helper)}
                      type="button"
                    >
                      {t("remove")}
                    </button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <RemoveHelperDialog
        channelId={props.channelId}
        helper={removing}
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(null)
          }
        }}
        workspaceId={props.workspaceId}
      />
    </Card>
  )
}

export function CommentHelpersPanel(props: {
  workspaceId: string
  channelId: string
  connectPath: string
  connectResult: string | undefined
  overview: FacebookPageHelperOverview
  invites: FacebookPageHelperInviteView[]
}) {
  useConnectResultToast(props.connectResult)
  return (
    <div className="space-y-4">
      <SettingsCard
        channelId={props.channelId}
        settings={props.overview.settings}
        workspaceId={props.workspaceId}
      />
      <HelperAccountsCard
        channelId={props.channelId}
        connectPath={props.connectPath}
        items={props.overview.items}
        limit={props.overview.limit}
        workspaceId={props.workspaceId}
      />
      <HelperInvitesCard
        channelId={props.channelId}
        invites={props.invites}
        isFull={props.overview.items.length >= props.overview.limit}
        workspaceId={props.workspaceId}
      />
    </div>
  )
}
