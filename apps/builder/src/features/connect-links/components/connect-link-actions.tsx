"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  CopyIcon,
  Loader2Icon,
  PowerOffIcon,
  RefreshCwIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { useClipboard } from "@/hooks/use-clipboard"
import { orpc } from "@/lib/orpc/query"
import {
  useInvalidateConnectLinks,
  useReportConnectLinkError,
} from "../lib/use-connect-link-feedback"
import type { ConnectLinkBundleResource } from "../schema/bundle-resource"

/** What an action needs to name and address a link: `revision` makes a stale tab fail instead of overwrite. */
type ConnectLinkTarget = Pick<
  ConnectLinkBundleResource,
  "id" | "name" | "revision"
>

type ConnectLinkActionProps = {
  workspaceId: string
  link: ConnectLinkTarget
  /** In a list every row repeats the same words, so a screen reader also hears whose link it is. */
  nameInLabel?: boolean
  /** A save is still running: the revision on screen is about to change. */
  disabled?: boolean
}

const useActionLabel = ({ link, nameInLabel }: ConnectLinkActionProps) => {
  const t = useTranslations("connectLinkDialog")
  return (action: string) =>
    nameInLabel ? t("actionFor", { action, name: link.name }) : undefined
}

/** The URL is a credential, so a list never holds it: it is read when Copy is pressed. */
export function CopyLinkButton(props: ConnectLinkActionProps) {
  const { workspaceId, link } = props
  const t = useTranslations("connectLinkDialog")
  const tCommon = useTranslations()
  const queryClient = useQueryClient()
  const { handleCopyLater } = useClipboard()
  const invalidate = useInvalidateConnectLinks()
  const reportError = useReportConnectLinkError()
  const ariaLabel = useActionLabel(props)
  const [isPending, setIsPending] = useState(false)

  const copy = async () => {
    setIsPending(true)
    try {
      // Started inside the click: Safari needs the clipboard write to begin here, not after the fetch.
      const detail = queryClient.fetchQuery(
        orpc.connectLinkBundlesAPI.get.queryOptions({
          input: { workspaceId, id: link.id },
          staleTime: 0,
        }),
      )
      const settled = detail.then(
        (found) => ({ found }),
        (error: unknown) => ({ error }),
      )
      const copied = await handleCopyLater(detail.then((found) => found.url))
      if (copied) {
        return
      }
      const result = await settled
      if ("error" in result) {
        await reportError(result.error)
      } else if (result.found.url) {
        toast.error(t("copyFailed"))
      } else {
        // Turned off or expired meanwhile: this row is out of date.
        toast.error(t("errorUnavailable"))
        await invalidate()
      }
    } finally {
      setIsPending(false)
    }
  }

  return (
    <Button
      aria-label={ariaLabel(tCommon("actions.copy"))}
      disabled={isPending}
      onClick={copy}
      size="sm"
      type="button"
      variant="outline"
    >
      {isPending ? (
        <Loader2Icon aria-hidden className="animate-spin" />
      ) : (
        <CopyIcon aria-hidden />
      )}
      {tCommon("actions.copy")}
    </Button>
  )
}

/** The open state and the success / error handling both confirmed actions share. */
const useConfirmedAction = (doneMessage: string, onDone?: () => void) => {
  const [open, setOpen] = useState(false)
  const invalidate = useInvalidateConnectLinks()
  const reportError = useReportConnectLinkError()
  return {
    open,
    setOpen,
    callbacks: {
      onSuccess: async () => {
        setOpen(false)
        toast.success(doneMessage)
        onDone?.()
        await invalidate()
      },
      onError: async (error: Error) => {
        setOpen(false)
        await reportError(error)
      },
    },
  }
}

export function NewLinkButton(props: ConnectLinkActionProps) {
  const { workspaceId, link } = props
  const t = useTranslations("connectLinkDialog")
  const ariaLabel = useActionLabel(props)
  const { open, setOpen, callbacks } = useConfirmedAction(t("newLinkDone"))
  const rotate = useMutation(
    orpc.connectLinkBundlesAPI.rotate.mutationOptions(callbacks),
  )

  return (
    <>
      <Button
        aria-label={ariaLabel(t("newLink"))}
        disabled={props.disabled}
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
        variant="outline"
      >
        <RefreshCwIcon aria-hidden />
        {t("newLink")}
      </Button>
      <ConfirmDialog
        confirmLabel={t("newLinkConfirm")}
        description={t("newLinkDescription")}
        destructive
        isPending={rotate.isPending}
        onConfirm={() =>
          rotate.mutate({
            workspaceId,
            id: link.id,
            expectedRevision: link.revision,
          })
        }
        onOpenChange={setOpen}
        open={open}
        title={t("newLinkTitle", { name: link.name })}
      />
    </>
  )
}

export function TurnOffLinkButton({
  onTurnedOff,
  ...props
}: ConnectLinkActionProps & { onTurnedOff?: () => void }) {
  const { workspaceId, link } = props
  const t = useTranslations("connectLinkDialog")
  const ariaLabel = useActionLabel(props)
  const { open, setOpen, callbacks } = useConfirmedAction(
    t("turnedOff"),
    onTurnedOff,
  )
  const revoke = useMutation(
    orpc.connectLinkBundlesAPI.revoke.mutationOptions(callbacks),
  )

  return (
    <>
      <Button
        aria-label={ariaLabel(t("turnOff"))}
        className="text-destructive hover:text-destructive"
        disabled={props.disabled}
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
        variant="ghost"
      >
        <PowerOffIcon aria-hidden />
        {t("turnOff")}
      </Button>
      <ConfirmDialog
        confirmLabel={t("turnOffConfirm")}
        description={t("turnOffDescription")}
        destructive
        isPending={revoke.isPending}
        onConfirm={() => revoke.mutate({ workspaceId, id: link.id })}
        onOpenChange={setOpen}
        open={open}
        title={t("turnOffTitle", { name: link.name })}
      />
    </>
  )
}
