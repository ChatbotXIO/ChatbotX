"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  CircleHelpIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  RotateCwIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { AdminOnly } from "@/components/admin-only"
import { ConfirmDialog } from "@/components/confirm-dialog"
import {
  revealWebhookSigningSecretAction,
  rotateWebhookSigningSecretAction,
} from "./actions/webhook-signing-secret-actions"

type WebhookSecurityCardProps = {
  workspaceId: string
  webhookId: string
  /** Only a workspace admin may see or replace the secret. */
  canManage: boolean
}

/** The signing secret: hidden until asked for, copyable, and replaceable with a 24-hour overlap. */
export function WebhookSecurityCard({
  workspaceId,
  webhookId,
  canManage,
}: WebhookSecurityCardProps) {
  const t = useTranslations()
  const [secret, setSecret] = useState<string | null>(null)
  const [isRotateOpen, setIsRotateOpen] = useState(false)

  const reveal = useAction(
    revealWebhookSigningSecretAction.bind(null, workspaceId, webhookId),
    {
      onSuccess: ({ data }) => setSecret(data.signingSecret),
      onError: ({ error }) =>
        toast.error(error.serverError ?? t("webhooks.security.revealFailed")),
    },
  )
  const rotate = useAction(
    rotateWebhookSigningSecretAction.bind(null, workspaceId, webhookId),
    {
      onSuccess: ({ data }) => {
        setSecret(data.signingSecret)
        setIsRotateOpen(false)
        toast.success(t("webhooks.security.rotated"))
      },
      onError: ({ error }) =>
        toast.error(error.serverError ?? t("webhooks.security.rotateFailed")),
    },
  )

  const copySecret = async () => {
    if (!secret) {
      return
    }
    try {
      await navigator.clipboard.writeText(secret)
      toast.success(t("messages.copiedToClipboard"))
    } catch {
      toast.error(t("messages.copyFailed"))
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          {t("webhooks.security.title")}
          <Popover>
            <PopoverTrigger
              aria-label={t("webhooks.security.helpLabel")}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              closeDelay={100}
              delay={100}
              openOnHover
              type="button"
            >
              <CircleHelpIcon aria-hidden="true" className="size-4" />
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="w-[min(28rem,calc(100vw-2rem))] gap-0 p-3 text-muted-foreground text-xs leading-relaxed"
            >
              {t.rich("webhooks.security.help", {
                h: (chunks) => (
                  <p className="mb-1 font-medium text-foreground text-sm">
                    {chunks}
                  </p>
                ),
                p: (chunks) => <p className="mb-3 last:mb-0">{chunks}</p>,
                ol: (chunks) => (
                  <ol className="mb-3 list-decimal space-y-1 pl-4">{chunks}</ol>
                ),
                li: (chunks) => <li>{chunks}</li>,
                code: (chunks) => (
                  <code className="whitespace-nowrap rounded bg-muted px-1 py-0.5 font-mono text-foreground">
                    {chunks}
                  </code>
                ),
                b: (chunks) => (
                  <strong className="text-foreground">{chunks}</strong>
                ),
              })}
            </PopoverContent>
          </Popover>
        </CardTitle>
        <CardDescription>{t("webhooks.security.description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {secret ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              aria-label={t("webhooks.security.title")}
              className="font-mono"
              onFocus={(event) => event.currentTarget.select()}
              readOnly
              value={secret}
            />
            <Button onClick={copySecret} type="button" variant="outline">
              <CopyIcon />
              {t("actions.copy")}
            </Button>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <AdminOnly
            isDisabled={!canManage}
            tooltip={t("webhooks.security.adminOnly")}
          >
            {secret ? (
              <Button
                onClick={() => setSecret(null)}
                type="button"
                variant="outline"
              >
                <EyeOffIcon />
                {t("webhooks.security.hide")}
              </Button>
            ) : (
              <Button
                disabled={!canManage || reveal.isPending}
                onClick={() => reveal.execute()}
                type="button"
                variant="outline"
              >
                <EyeIcon />
                {t("webhooks.security.reveal")}
              </Button>
            )}
          </AdminOnly>
          <AdminOnly
            isDisabled={!canManage}
            tooltip={t("webhooks.security.adminOnly")}
          >
            <Button
              disabled={!canManage}
              onClick={() => setIsRotateOpen(true)}
              type="button"
              variant="outline"
            >
              <RotateCwIcon />
              {t("webhooks.security.rotate")}
            </Button>
          </AdminOnly>
        </div>
      </CardContent>
      <ConfirmDialog
        confirmLabel={t("webhooks.security.rotateConfirm")}
        description={t("webhooks.security.rotateBody")}
        isPending={rotate.isPending}
        onConfirm={() => rotate.execute()}
        onOpenChange={setIsRotateOpen}
        open={isRotateOpen}
        title={t("webhooks.security.rotateTitle")}
      />
    </Card>
  )
}
