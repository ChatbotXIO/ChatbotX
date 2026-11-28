"use client"

import { getChannelFlowPolicy } from "@chatbotx.io/flow-config"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { SharePostPicker } from "@/features/channel-posts/components/share-post-picker"
import { useInboxList } from "@/features/inboxes/provider/inbox-hook"

type ChannelPostDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The post already picked, shown as selected. */
  selectedPostId: string | null
  /** The inbox of that post: the dialog starts on it while it is offered. */
  selectedPostInboxId: string | null
  /** The node's channel; when it is a real channel, only that channel's inboxes are offered. */
  nodeChannel: string
  onPick: (postId: string) => void
}

/**
 * Picks the post of a `sendChannelPost` step. A flow has no inbox of its own,
 * so the author names one first; only inboxes whose channel declares it can
 * send posts are offered, and the node's own channel narrows them further.
 * Reopened on a step that already has a post, it starts on that post's inbox.
 */
export function ChannelPostDialog({
  open,
  onOpenChange,
  selectedPostId,
  selectedPostInboxId,
  nodeChannel,
  onPick,
}: ChannelPostDialogProps) {
  const t = useTranslations()
  const inboxes = useInboxList()
  // The author's choice lasts for one opening: each reopen starts again on
  // the picked post's inbox.
  const [chosenInboxId, setChosenInboxId] = useState<string | null>(null)
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setChosenInboxId(null)
    }
    onOpenChange(nextOpen)
  }
  const eligible = useMemo(
    () =>
      inboxes.filter(
        (inbox) =>
          Boolean(getChannelFlowPolicy(inbox.channel)?.channelPostShare) &&
          (nodeChannel === "omnichannel" || inbox.channel === nodeChannel),
      ),
    [inboxes, nodeChannel],
  )
  const isEligible = (id: string | null): id is string =>
    eligible.some((inbox) => inbox.id === id)
  const onlyInboxId = eligible.length === 1 ? (eligible[0]?.id ?? null) : null
  // The author's choice first, then the picked post's inbox, then the only one.
  const inboxId =
    [chosenInboxId, selectedPostInboxId].find(isEligible) ?? onlyInboxId

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("flows.sendChannelPost.title")}</DialogTitle>
          <DialogDescription>
            {t("flows.sendChannelPost.description")}
          </DialogDescription>
        </DialogHeader>
        {eligible.length === 0 ? (
          <p className="py-6 text-center text-muted-foreground text-sm">
            {t("flows.sendChannelPost.noInboxes")}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="send-channel-post-inbox">
                {t("flows.sendChannelPost.inbox")}
              </Label>
              <Select
                onValueChange={(value) =>
                  setChosenInboxId(typeof value === "string" ? value : null)
                }
                value={inboxId}
              >
                <SelectTrigger id="send-channel-post-inbox">
                  <SelectValue
                    placeholder={t("flows.sendChannelPost.inboxPlaceholder")}
                  >
                    {eligible.find((inbox) => inbox.id === inboxId)?.name}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {eligible.map((inbox) => (
                    <SelectItem key={inbox.id} value={inbox.id}>
                      {inbox.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {inboxId && (
              <SharePostPicker
                inboxId={inboxId}
                onSelect={(post) => {
                  onPick(post.id)
                  handleOpenChange(false)
                }}
                selectedId={selectedPostId}
              />
            )}
          </div>
        )}
        <div className="flex justify-end">
          <Button
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="ghost"
          >
            {t("actions.cancel")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
