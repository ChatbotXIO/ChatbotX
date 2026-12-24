"use client"

import {
  createTrackingLinkInputSchema,
  type TrackingLink,
} from "@chatbotx.io/business/ads-tracking-link/schema"
import { ZALO_DEFAULT_GREETING } from "@chatbotx.io/business/ads-tracking-link/zalo-link"
import {
  ADS_TRACKING_LINK_CAMPAIGN_MAX_LENGTH,
  ADS_TRACKING_LINK_GREETING_MAX_LENGTH,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"
import { orpc } from "@/lib/orpc/query"
import { trackingLinkErrorKey } from "../lib/tracking-link-errors"
import { TrackingLinkNameFields } from "./ads-tracking-link-create-dialog"
import { TrackingLinkGreetingField } from "./ads-tracking-link-greeting-field"

/** What `ads.updateTrackingLink` changes: the name, the campaign (typed text, "" for none) and a Zalo link's greeting. */
const formSchema = createTrackingLinkInputSchema.pick({ name: true }).extend({
  campaignName: z.string().max(ADS_TRACKING_LINK_CAMPAIGN_MAX_LENGTH),
  greeting: z.string().max(ADS_TRACKING_LINK_GREETING_MAX_LENGTH),
})
type FormValues = z.infer<typeof formSchema>

/** Renames a link's ad or campaign, or changes a Zalo link's greeting. Its network and inbox never change: its clicks would move. */
export function AdsTrackingLinkEditDialog({
  link,
  onOpenChange,
  workspaceId,
}: {
  link: TrackingLink
  onOpenChange: (open: boolean) => void
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    mode: "onChange",
    defaultValues: {
      name: link.name,
      campaignName: link.campaignName ?? "",
      greeting: link.greeting ?? "",
    },
  })
  const isZalo = link.channel === "zalo"
  // The OA id is the first path segment of the link the service built.
  const oaId = link.url
    ? decodeURIComponent(new URL(link.url).pathname.slice(1))
    : undefined
  const update = useMutation(
    orpc.adsAPI.updateTrackingLink.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
        toast.success(t("ads.trackingLinks.edit.saved"))
        onOpenChange(false)
      },
      onError: (error) => toast.error(t(trackingLinkErrorKey(error))),
    }),
  )
  const submit = form.handleSubmit((values) =>
    update.mutate({
      workspaceId,
      id: link.id,
      name: values.name,
      campaignName: values.campaignName.trim() || null,
      greeting: isZalo
        ? values.greeting.trim() || ZALO_DEFAULT_GREETING
        : undefined,
    }),
  )
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ads.trackingLinks.edit.title")}</DialogTitle>
          <DialogDescription>{link.name}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="space-y-4" onSubmit={submit}>
            <TrackingLinkNameFields />
            {isZalo ? (
              <TrackingLinkGreetingField linkRef={link.ref} oaId={oaId} />
            ) : null}
            <DialogFooter>
              <Button
                onClick={() => onOpenChange(false)}
                type="button"
                variant="ghost"
              >
                {t("actions.cancel")}
              </Button>
              <Button
                disabled={!form.formState.isValid || update.isPending}
                type="submit"
              >
                {update.isPending ? (
                  <Loader2Icon className="animate-spin" />
                ) : null}
                {t("actions.save")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
