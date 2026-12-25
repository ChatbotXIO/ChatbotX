"use client"

import {
  createTrackingLinkInputSchema,
  type TrackingLink,
} from "@chatbotx.io/business/ads-tracking-link/schema"
import {
  ADS_TRACKING_LINK_CAMPAIGN_MAX_LENGTH,
  ADS_TRACKING_LINK_GREETING_MAX_LENGTH,
  ADS_TRACKING_LINK_NAME_MAX_LENGTH,
  type AdsTrackingLinkNetwork,
} from "@chatbotx.io/database/partials"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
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
import { useEffect, useMemo, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"
import { useClipboard } from "@/hooks/use-clipboard"
import { orpc } from "@/lib/orpc/query"
import { trackingLinkErrorKey } from "../lib/tracking-link-errors"
import {
  type AdsTrackingLinkInboxOption,
  CHANNEL_LABEL_KEY,
  NETWORK_OPTIONS,
} from "../lib/tracking-link-options"
import { TrackingLinkGreetingField } from "./ads-tracking-link-greeting-field"

/**
 * The campaign and the greeting are typed text ("" for none); the API takes
 * null for no campaign and no greeting for the default one.
 */
const formSchema = createTrackingLinkInputSchema.extend({
  campaignName: z.string().max(ADS_TRACKING_LINK_CAMPAIGN_MAX_LENGTH),
  greeting: z.string().max(ADS_TRACKING_LINK_GREETING_MAX_LENGTH),
})
type FormValues = z.infer<typeof formSchema>

/** The ad's name and its optional campaign: what creating and editing a link share. */
export function TrackingLinkNameFields() {
  const t = useTranslations()
  return (
    <>
      <InputField
        label={t("ads.trackingLinks.form.name")}
        maxLength={ADS_TRACKING_LINK_NAME_MAX_LENGTH}
        name="name"
        placeholder={t("ads.trackingLinks.form.namePlaceholder")}
        required
      />
      <InputField
        label={t("ads.trackingLinks.form.campaign")}
        maxLength={ADS_TRACKING_LINK_CAMPAIGN_MAX_LENGTH}
        name="campaignName"
      />
    </>
  )
}

/** Telegram Ads links only to a bot on Telegram (ads.telegram.org/guidelines): its links open Telegram inboxes only. */
export const inboxesForNetwork = (
  inboxOptions: readonly AdsTrackingLinkInboxOption[],
  network: AdsTrackingLinkNetwork,
): readonly AdsTrackingLinkInboxOption[] =>
  network === "telegram"
    ? inboxOptions.filter((option) => option.channel === "telegram")
    : inboxOptions

/** WhatsApp and LINE carry the code as a visible `/ref-…` text. */
const VISIBLE_REF_CHANNELS: ReadonlySet<string> = new Set(["whatsapp", "line"])

function LinkReady({
  link,
  onDone,
}: {
  link: TrackingLink
  onDone: () => void
}) {
  const t = useTranslations()
  const { handleCopy } = useClipboard()
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("ads.trackingLinks.ready.title")}</DialogTitle>
        <DialogDescription>
          {t("ads.trackingLinks.ready.paste")}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3 text-sm">
        {link.url ? (
          <code className="break-all rounded-md bg-muted px-3 py-2">
            {link.url}
          </code>
        ) : (
          <p className="text-destructive" role="alert">
            {t("ads.trackingLinks.linkUnavailable")}
          </p>
        )}
        <p className="text-muted-foreground">
          {t("ads.trackingLinks.ready.counted")}
        </p>
        {VISIBLE_REF_CHANNELS.has(link.channel) ? (
          <p className="text-muted-foreground">
            {t("ads.trackingLinks.ready.visibleRef")}
          </p>
        ) : null}
        {link.network === "telegram" ? (
          <p className="text-muted-foreground">
            {t("ads.trackingLinks.ready.telegramBot")}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button onClick={onDone} type="button" variant="ghost">
          {t("ads.trackingLinks.ready.done")}
        </Button>
        {link.url ? (
          <Button
            onClick={() => link.url && handleCopy(link.url)}
            type="button"
          >
            {t("ads.trackingLinks.actions.copy")}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  )
}

function CreateForm({
  inboxOptions,
  onCancel,
  onCreated,
  workspaceId,
}: {
  inboxOptions: readonly AdsTrackingLinkInboxOption[]
  onCancel: () => void
  onCreated: (link: TrackingLink) => void
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    mode: "onChange",
    defaultValues: {
      name: "",
      network: "zalo",
      inboxId: inboxOptions[0]?.id ?? "",
      campaignName: "",
      greeting: "",
    },
  })
  const network = useWatch({ control: form.control, name: "network" })
  const inboxId = useWatch({ control: form.control, name: "inboxId" })
  const choices = useMemo(
    () => inboxesForNetwork(inboxOptions, network),
    [inboxOptions, network],
  )
  const hasInbox = choices.length > 0
  // The greeting is a Zalo link's `prefill_text`; no other channel has one.
  const isZaloInbox =
    choices.find((option) => option.id === inboxId)?.channel === "zalo"
  // A network that narrows the inboxes drops a choice it no longer lists.
  useEffect(() => {
    if (!choices.some((option) => option.id === inboxId)) {
      form.setValue("inboxId", choices[0]?.id ?? "", { shouldValidate: true })
    }
  }, [choices, inboxId, form])
  const create = useMutation(
    orpc.adsAPI.createTrackingLink.mutationOptions({
      onSuccess: (link) => {
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
        onCreated(link)
      },
      onError: (error) => toast.error(t(trackingLinkErrorKey(error))),
    }),
  )
  const submit = form.handleSubmit(({ greeting, ...values }) =>
    create.mutate({
      ...values,
      workspaceId,
      campaignName: values.campaignName.trim() || null,
      greeting: isZaloInbox ? greeting.trim() || undefined : undefined,
    }),
  )
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("ads.trackingLinks.form.title")}</DialogTitle>
        <DialogDescription>
          {t("ads.trackingLinks.form.description")}
        </DialogDescription>
      </DialogHeader>
      <Form {...form}>
        <form className="space-y-4" onSubmit={submit}>
          <TrackingLinkNameFields />
          <SelectField<FormValues>
            label={t("ads.trackingLinks.form.network")}
            name="network"
            options={NETWORK_OPTIONS}
            required
          />
          {hasInbox ? (
            <SelectField<FormValues>
              description={
                network === "telegram"
                  ? t("ads.trackingLinks.ready.telegramBot")
                  : undefined
              }
              label={t("ads.trackingLinks.form.inbox")}
              name="inboxId"
              options={choices.map((option) => ({
                value: option.id,
                label: `${option.name} · ${t(CHANNEL_LABEL_KEY[option.channel])}`,
              }))}
              placeholder={t("ads.trackingLinks.form.inboxPlaceholder")}
              required
            />
          ) : (
            <p className="text-destructive text-sm" role="alert">
              {t(
                network === "telegram" && inboxOptions.length > 0
                  ? "ads.trackingLinks.form.noTelegramInbox"
                  : "ads.trackingLinks.form.noInbox",
              )}
            </p>
          )}
          {isZaloInbox ? <TrackingLinkGreetingField /> : null}
          <DialogFooter>
            <Button onClick={onCancel} type="button" variant="ghost">
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={
                !(hasInbox && form.formState.isValid) || create.isPending
              }
              type="submit"
            >
              {create.isPending ? (
                <Loader2Icon className="animate-spin" />
              ) : null}
              {t("ads.trackingLinks.create")}
            </Button>
          </DialogFooter>
        </form>
      </Form>
    </>
  )
}

/** Create a tracking link, then show it ready to copy. */
export function AdsTrackingLinkCreateDialog({
  inboxOptions,
  onOpenChange,
  open,
  workspaceId,
}: {
  inboxOptions: readonly AdsTrackingLinkInboxOption[]
  onOpenChange: (open: boolean) => void
  open: boolean
  workspaceId: string
}) {
  const [created, setCreated] = useState<TrackingLink | null>(null)
  const close = () => {
    onOpenChange(false)
    setCreated(null)
  }
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : close())} open={open}>
      <DialogContent>
        {created ? (
          <LinkReady link={created} onDone={close} />
        ) : (
          <CreateForm
            inboxOptions={inboxOptions}
            onCancel={close}
            onCreated={setCreated}
            workspaceId={workspaceId}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
