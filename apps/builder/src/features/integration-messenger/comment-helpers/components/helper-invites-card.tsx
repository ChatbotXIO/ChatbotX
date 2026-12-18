"use client"

import type { FacebookPageHelperInviteView } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import {
  createCommentHelperInviteAction,
  revokeCommentHelperInviteAction,
} from "../actions/invite.action"

type CreatedInvite = { url: string; expiresAt: Date }

function CreatedInviteDialog(props: {
  invite: CreatedInvite | null
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("messenger.commentHelpers.invites")
  const format = useFormatter()
  const copy = async () => {
    if (!props.invite) {
      return
    }
    try {
      await navigator.clipboard.writeText(props.invite.url)
      toast.success(t("copied"))
    } catch {
      toast.error(t("copyFailed"))
    }
  }

  return (
    <Dialog onOpenChange={props.onOpenChange} open={props.invite !== null}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("createdTitle")}</DialogTitle>
          <DialogDescription>
            {props.invite
              ? t("createdDescription", {
                  time: format.dateTime(new Date(props.invite.expiresAt), {
                    dateStyle: "short",
                    timeStyle: "short",
                  }),
                })
              : null}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input
            aria-label={t("linkLabel")}
            onFocus={(event) => event.currentTarget.select()}
            readOnly
            value={props.invite?.url ?? ""}
          />
          <Button onClick={copy} type="button">
            {t("copy")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function HelperInvitesCard(props: {
  workspaceId: string
  channelId: string
  invites: FacebookPageHelperInviteView[]
  isFull: boolean
}) {
  const t = useTranslations("messenger.commentHelpers.invites")
  const format = useFormatter()
  const router = useRouter()
  const [created, setCreated] = useState<CreatedInvite | null>(null)

  const create = useAction(
    createCommentHelperInviteAction.bind(
      null,
      props.workspaceId,
      props.channelId,
    ),
    {
      onSuccess: ({ data }) => {
        if (data) {
          setCreated({ url: data.url, expiresAt: data.expiresAt })
        }
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("createFailed"))
      },
    },
  )
  const revoke = useAction(
    revokeCommentHelperInviteAction.bind(
      null,
      props.workspaceId,
      props.channelId,
    ),
    {
      onSuccess: () => {
        toast.success(t("revoked"))
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("createFailed"))
      },
    },
  )

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </div>
        <Button
          disabled={props.isFull || create.isPending}
          onClick={() => create.execute()}
          title={props.isFull ? t("full") : undefined}
          type="button"
        >
          {t("create")}
        </Button>
      </CardHeader>
      <CardContent>
        {props.invites.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("empty")}</p>
        ) : (
          <ul className="divide-y">
            {props.invites.map((invite) => (
              <li
                className="flex items-center justify-between gap-4 py-2 text-sm"
                key={invite.id}
              >
                <span>
                  {t("expiresAt", {
                    time: format.dateTime(new Date(invite.expiresAt), {
                      dateStyle: "short",
                      timeStyle: "short",
                    }),
                  })}
                </span>
                <Button
                  disabled={revoke.isPending}
                  onClick={() => revoke.execute({ inviteId: invite.id })}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t("revoke")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <CreatedInviteDialog
        invite={created}
        onOpenChange={(open) => {
          if (!open) {
            setCreated(null)
          }
        }}
      />
    </Card>
  )
}
