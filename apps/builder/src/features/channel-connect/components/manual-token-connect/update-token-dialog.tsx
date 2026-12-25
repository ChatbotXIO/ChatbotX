"use client"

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
import { useRouter } from "next/navigation"
import { useState } from "react"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import {
  useBrandedTranslator,
  useManualTokenMessages,
} from "../../hooks/use-manual-token-messages"
import type { ManualTokenConnectConfig } from "../../lib/manual-token-connect"
import { TokenField } from "./token-field"
import { DryRunResult, SavedResult } from "./update-token-result"

type UpdateTokenDialogProps = {
  config: ManualTokenConnectConfig
  workspaceId: string
  integration: { id: string; name: string }
  /** `switch`: the account is connected by login and moves onto a pasted token; `update`: its pasted token is replaced. */
  mode: "update" | "switch"
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Replaces the token of an account (or switches it from login): paste, verify
 * with a dry run (same app, account still assigned, permission changes), then
 * save. The token owner's other accounts can opt in.
 */
export function UpdateTokenDialog({
  config,
  workspaceId,
  integration,
  mode,
  open,
  onOpenChange,
}: UpdateTokenDialogProps) {
  const t = useBrandedTranslator()
  const tm = useManualTokenMessages(config)
  const router = useRouter()
  const invalidateInboxes = useInvalidateInboxes()
  const [token, setToken] = useState("")
  const [alsoOthers, setAlsoOthers] = useState(false)
  const verify = useMutation({ mutationFn: config.updateToken })
  const save = useMutation({
    mutationFn: config.updateToken,
    onSuccess: (result) => {
      invalidateInboxes()
      router.refresh()
      if (result.items.every((item) => item.updated)) {
        toast.success(tm("update.saved"))
        close()
      }
    },
    onError: (error) => toast.error(config.updateErrorMessage(error, t)),
  })

  function close() {
    setToken("")
    setAlsoOthers(false)
    verify.reset()
    save.reset()
    onOpenChange(false)
  }

  const dryRun = verify.data
  // Only a save that left accounts unchanged shows its per-account results; a clean one closes the dialog.
  const saved = save.data?.items.some((item) => !item.updated)
    ? save.data
    : undefined
  const target = dryRun?.items.find((item) => item.id === integration.id)
  const canSave = target?.updated === true && !save.isPending
  const request = {
    workspaceId,
    id: integration.id,
    accessToken: token.trim(),
  }
  const isSwitch = mode === "switch"

  return (
    <Dialog
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      open={open}
    >
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {tm(isSwitch ? "update.switchTitle" : "update.title")}
          </DialogTitle>
          <DialogDescription>
            {tm(isSwitch ? "update.switchDescription" : "update.description", {
              page: integration.name,
            })}
          </DialogDescription>
        </DialogHeader>
        {saved ? (
          <SavedResult result={saved} />
        ) : (
          <div className="space-y-4">
            <TokenField
              config={config}
              error={
                verify.error ? config.updateErrorMessage(verify.error, t) : null
              }
              hint={tm("update.moreFeaturesHint")}
              isVerifying={verify.isPending}
              onChange={(value) => {
                setToken(value)
                verify.reset()
              }}
              onVerify={() =>
                verify.mutate({ ...request, alsoOthers: true, dryRun: true })
              }
              value={token}
            />
            {dryRun ? (
              <DryRunResult
                alsoOthers={alsoOthers}
                config={config}
                onAlsoOthersChange={setAlsoOthers}
                result={dryRun}
                target={target}
              />
            ) : null}
          </div>
        )}
        <DialogFooter>
          <Button onClick={close} size="sm" type="button" variant="ghost">
            {saved ? tm("update.close") : t("actions.cancel")}
          </Button>
          {saved ? null : (
            <Button
              disabled={!canSave}
              onClick={() =>
                save.mutate({ ...request, alsoOthers, dryRun: false })
              }
              size="sm"
              type="button"
            >
              {save.isPending ? <Loader2Icon className="animate-spin" /> : null}
              {tm("update.save")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
