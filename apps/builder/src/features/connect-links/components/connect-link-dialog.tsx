"use client"

import type { IntegrationType } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { CopyIcon, Link2Icon, Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { useClipboard } from "@/hooks/use-clipboard"
import { createConnectLinkAction } from "../actions/create-connect-link-action"
import { providerLabel } from "../lib/provider-label"

const DEFAULT_EXPIRY_DAYS = "7"
const EXPIRY_OPTIONS = ["1", "7", "14", "30"] as const

type ConnectLinkDialogProps = {
  workspaceId: string
  providers: IntegrationType[]
}

type CreatedLink = { url: string; expiresAt: string }

/**
 * Settings → Channels: issue a shareable link so the owner of an Instagram,
 * TikTok, ... account can authorize it into this workspace without a login.
 */
export function ConnectLinkDialog({
  workspaceId,
  providers,
}: ConnectLinkDialogProps) {
  const t = useTranslations("connectLinkDialog")
  const tCommon = useTranslations()
  const formatter = useFormatter()
  const { handleCopy } = useClipboard()

  const [open, setOpen] = useState(false)
  const [provider, setProvider] = useState<IntegrationType | undefined>(
    providers[0],
  )
  const [days, setDays] = useState<string>(DEFAULT_EXPIRY_DAYS)
  const [created, setCreated] = useState<CreatedLink | null>(null)

  const boundCreate = useMemo(
    () => createConnectLinkAction.bind(null, workspaceId),
    [workspaceId],
  )
  const { execute, isPending } = useAction(boundCreate, {
    onSuccess: ({ data }) => {
      if (data) {
        setCreated(data)
      }
    },
    onError: ({ error }) => {
      toast.error(error.serverError ?? tCommon("messages.unknownError"))
    },
  })

  const labelOf = (value: IntegrationType) =>
    value === "instagramFacebook"
      ? t("viaFacebook", { provider: providerLabel(value) })
      : providerLabel(value)

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      // The link is the credential and is shown once; drop it on close.
      setCreated(null)
    }
  }

  if (providers.length === 0) {
    return null
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogTrigger
        render={
          <Button size="sm" variant="outline">
            <Link2Icon />
            {t("button")}
          </Button>
        }
      />
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        {created ? (
          <div className="flex flex-col gap-3">
            <Label htmlFor="connect-link-url">{t("linkLabel")}</Label>
            <div className="flex items-center gap-2">
              <Input
                className="font-mono text-sm"
                id="connect-link-url"
                readOnly
                value={created.url}
              />
              <Button
                aria-label={t("copy")}
                onClick={() => handleCopy(created.url)}
                size="icon"
                type="button"
                variant="outline"
              >
                <CopyIcon className="size-4" />
              </Button>
            </div>
            <p className="text-muted-foreground text-sm">
              {t("shownOnce", {
                date: formatter.dateTime(new Date(created.expiresAt), {
                  dateStyle: "medium",
                }),
              })}
            </p>
            <DialogFooter>
              <Button onClick={() => handleOpenChange(false)} type="button">
                {t("done")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label>{t("providerLabel")}</Label>
              <Select
                items={providers.map((value) => ({
                  label: labelOf(value),
                  value,
                }))}
                onValueChange={(value) => setProvider(value as IntegrationType)}
                value={provider}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="min-w-(--anchor-width)">
                  {providers.map((value) => (
                    <SelectItem key={value} value={value}>
                      {labelOf(value)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-2">
              <Label>{t("expiresLabel")}</Label>
              <Select
                items={EXPIRY_OPTIONS.map((value) => ({
                  label: t("days", { count: Number(value) }),
                  value,
                }))}
                onValueChange={(value) => setDays(String(value))}
                value={days}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="min-w-(--anchor-width)">
                  {EXPIRY_OPTIONS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t("days", { count: Number(value) })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button
                disabled={!provider || isPending}
                onClick={() =>
                  provider && execute({ provider, expiresInDays: Number(days) })
                }
                type="button"
              >
                {isPending ? <Loader2Icon className="animate-spin" /> : null}
                {t("create")}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
