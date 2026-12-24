"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import type { TiktokPersonalAccountResource } from "../schema/resource"
import {
  TiktokSavedProxies,
  useTiktokProxyList,
} from "./tiktok-personal-proxy-input"
import { useInvalidateTiktokPersonal } from "./use-invalidate-tiktok-personal"

/**
 * Replaces a personal TikTok channel's proxies (one per line, in order of
 * preference). Saved only after a test of exactly what is typed found at
 * least one working. A channel always keeps a list: there is no "remove",
 * since TikTok holds a login from the server's own (foreign) address.
 */
export function TiktokPersonalProxyDialog({
  workspaceId,
  account,
  open,
  onOpenChange,
  onNeedsRescan,
}: {
  workspaceId: string
  account: TiktokPersonalAccountResource
  open: boolean
  onOpenChange: (open: boolean) => void
  /** TikTok signed the account out after the address changed: a QR scan is due. */
  onNeedsRescan?: () => void
}) {
  const t = useTranslations()
  const invalidateAccounts = useInvalidateTiktokPersonal()

  const save = useMutation(
    orpc.tiktokPersonalAPI.setProxy.mutationOptions({
      onSuccess: () => {
        invalidateAccounts()
        toast.success(t("tiktokPersonal.proxy.saved"))
        close()
      },
      onError: (error) => {
        if ("code" in error && error.code === "tiktokPersonalSessionExpired") {
          invalidateAccounts()
          toast.error(t("tiktokPersonal.proxy.needsRescan"))
          close()
          onNeedsRescan?.()
          return
        }
        toast.error(error.message || t("tiktokPersonal.errors.generic"))
      },
    }),
  )
  const proxyList = useTiktokProxyList({
    workspaceId,
    disabled: save.isPending,
  })

  function close() {
    proxyList.reset()
    onOpenChange(false)
  }

  return (
    <Dialog
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      open={open}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("tiktokPersonal.proxy.title")}</DialogTitle>
          <DialogDescription>
            {t("tiktokPersonal.proxy.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-w-0 flex-col gap-4">
          <TiktokSavedProxies account={account} />
          {proxyList.input}
          {account.lastError === "proxy_unreachable" && (
            <Alert variant="destructive">
              <AlertDescription>
                {t("tiktokPersonal.lastError.proxyUnreachable")}
              </AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button
            disabled={
              save.isPending || proxyList.testing || !proxyList.testedOk
            }
            onClick={() =>
              save.mutate({
                workspaceId,
                id: account.id,
                proxyUrls: proxyList.lines,
              })
            }
            title={
              proxyList.testedOk
                ? undefined
                : t("tiktokPersonal.proxy.testFirst")
            }
          >
            {save.isPending && <Loader2Icon className="animate-spin" />}
            {t("tiktokPersonal.proxy.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
