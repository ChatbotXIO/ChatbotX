"use client"

import { metaMajorToMinor } from "@chatbotx.io/integration-facebook-ads/messaging-ads/currency"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { MultiSelectField } from "@chatbotx.io/ui/components/form/multi-select-field"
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
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { zodResolver } from "@hookform/resolvers/zod"
import { ORPCError } from "@orpc/client"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"
import { adAccountItems } from "@/features/ads/lib/ad-account-items"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { useAdAccountBlocker } from "../hooks/use-ad-account-blocker"
import { useLegacyPartnershipBudget } from "../hooks/use-legacy-partnership-budget"
import { usePartnershipDraft } from "../hooks/use-partnership-draft"
import {
  ADS_BLOCKER_MESSAGE_KEYS,
  adAccountNotReadyReason,
} from "../lib/ad-account-blocker"
import { adsErrorMessage } from "../lib/ads-reconnect-required"
import { messagingAdCountryOptions } from "../lib/country-options"
import {
  defaultPartnershipAdName,
  MAX_PARTNERSHIP_AD_NAME_LENGTH,
} from "../lib/partnership-ad-name"
import {
  clearPartnershipDraft,
  newPartnershipDraft,
  type PartnershipDraft,
  partnershipDraftSchema,
} from "../lib/partnership-draft-storage"
import type { PartnershipLookup } from "../lib/partnership-lookup"
import { AdAccountBlockerAlert } from "./ad-account-blocker-alert"
import { PartnershipContentList } from "./partnership-content-list"
import { PartnershipLookupField } from "./partnership-lookup-field"

type Props = {
  workspaceId: string
  integrationId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: () => void
  onReconnect: () => void
  isReconnecting: boolean
}

const partnershipFormSchemaOf = (t: ReturnType<typeof useTranslations>) =>
  partnershipDraftSchema.extend({
    idempotencyKey: z.string().min(1),
    adAccountId: z
      .string()
      .min(1, t("adsCampaign.partnership.validation.adAccountRequired")),
    name: z
      .string()
      .trim()
      .min(1, t("adsCampaign.partnership.validation.nameRequired"))
      .max(120, t("adsCampaign.partnership.validation.nameTooLong")),
    contentId: z.string().min(1, t("adsCampaign.partnership.postRequired")),
    // Optional in the type (an empty field is `undefined`), required here.
    dailyBudgetAmount: z
      .number()
      .optional()
      .refine(
        (amount) => amount !== undefined && amount > 0,
        t("adsCampaign.partnership.validation.budgetRequired"),
      ),
    countries: z
      .array(z.string())
      .min(1, t("adsCampaign.partnership.validation.countriesRequired")),
  })

/**
 * More decimals than any Meta currency has, so a budget typed or pasted with
 * too many (10.999 USD, 50000.5 VND) reaches the budgetDecimals check and is
 * shown as an error instead of being cut silently by the input.
 */
const BUDGET_INPUT_DECIMALS = 6

export function PartnershipAdDialog({
  workspaceId,
  integrationId,
  open,
  onOpenChange,
  onCreated,
  onReconnect,
  isReconnecting,
}: Props) {
  const t = useTranslations()
  const [lookup, setLookup] = useState<PartnershipLookup | null>(null)
  const lookupInputId = useId()
  const identity = { workspaceId, integrationId }
  const form = useForm<PartnershipDraft>({
    resolver: zodResolver(partnershipFormSchemaOf(t)),
    defaultValues: newPartnershipDraft(),
  })
  const contentId = form.watch("contentId")

  usePartnershipDraft({ form, open, workspaceId, integrationId })

  const adAccounts = useQuery(
    orpc.adsCampaignAPI.listAdAccounts.queryOptions({
      input: { workspaceId, channel: "instagram", integrationId },
      enabled: open,
    }),
  )
  const adAccountId = form.watch("adAccountId")
  const accountInput = {
    workspaceId,
    channel: "instagram",
    integrationId,
    adAccountId,
  } as const
  const {
    details: accountDetails,
    blocker,
    recheck,
    reportBlocker,
    isRechecking,
  } = useAdAccountBlocker(accountInput, open)
  const currency = accountDetails.data?.currency
  useLegacyPartnershipBudget({ form, currency })
  const isLegacyBudgetPending =
    form.watch("legacyBudgetMinorUnits") !== undefined
  // Typing waits for the currency (its precision) and for a saved minor-unit
  // budget to be converted: neither can then overwrite or round what was typed.
  const isBudgetLocked = !currency || isLegacyBudgetPending
  const close = () => onOpenChange(false)

  const showBudgetDecimalsError = () =>
    form.setError("dailyBudgetAmount", {
      message: t("adsCampaign.partnership.validation.budgetDecimals", {
        currency: currency ?? "",
      }),
    })

  /** A picked post names an unnamed ad after its creator and today's date. */
  const selectPost = (post: { contentId: string; creator?: string }) => {
    form.setValue("contentId", post.contentId, { shouldValidate: true })
    if (post.creator && !form.getValues("name").trim()) {
      form.setValue(
        "name",
        defaultPartnershipAdName({
          creator: post.creator,
          translate: (values) =>
            t("adsCampaign.partnership.defaultName", values),
        }),
        { shouldValidate: true },
      )
    }
  }

  const onSubmit = form.handleSubmit(async (draft) => {
    const amount = draft.dailyBudgetAmount
    if (amount === undefined) {
      // The form schema already shows "enter a budget"; this narrows the type.
      return
    }
    // The server's rule (Meta's offsets), checked here so the seller sees it on the field.
    if (currency && metaMajorToMinor(String(amount), currency) === null) {
      showBudgetDecimalsError()
      return
    }
    try {
      await client.adsCampaignAPI.createPartnershipAd({
        workspaceId,
        integrationId,
        idempotencyKey: draft.idempotencyKey,
        adAccountId: draft.adAccountId,
        name: draft.name,
        contentId: draft.contentId,
        campaign: { specialAdCategories: ["NONE"] },
        adSet: {
          dailyBudgetAmount: String(amount),
          targeting: { countries: draft.countries },
        },
      })
      clearPartnershipDraft(identity)
      form.reset(newPartnershipDraft())
      toast.success(t("adsCampaign.partnership.created"))
      close()
    } catch (error) {
      if (
        error instanceof ORPCError &&
        error.code === "partnershipBudgetInvalid"
      ) {
        showBudgetDecimalsError()
        return
      }
      const notReady = adAccountNotReadyReason(error)
      if (notReady) {
        // Nothing was created on Meta; the alert shows now and stays until a re-read clears it.
        toast.error(t(ADS_BLOCKER_MESSAGE_KEYS[notReady]))
        reportBlocker(notReady)
        return
      }
      // The draft may exist on Meta even though the call failed: show it.
      toast.error(
        adsErrorMessage(error, {
          reconnectRequired: t("ads.errors.reconnectRequired"),
          fallback: t("messages.error"),
        }),
      )
    } finally {
      onCreated()
    }
  })

  return (
    <Dialog onOpenChange={(next) => !next && close()} open={open}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("adsCampaign.partnership.title")}</DialogTitle>
          <DialogDescription>
            {t("adsCampaign.partnership.description")}
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="space-y-4" onSubmit={onSubmit}>
            <SelectField
              disabled={adAccounts.isPending}
              label={t("adsCampaign.fields.adAccount.label")}
              name="adAccountId"
              options={adAccountItems(adAccounts.data?.data ?? [])}
              placeholder={t("adsCampaign.fields.adAccount.label")}
              required
            />
            {blocker && (
              <AdAccountBlockerAlert
                blocker={blocker}
                isRechecking={isRechecking}
                onRecheck={recheck}
              />
            )}
            {adAccountId && (
              // Same label and gap as the form fields (FormItem: grid gap-2).
              <div className="grid gap-2">
                <Label htmlFor={lookupInputId}>
                  {t("adsCampaign.partnership.postsLabel")}
                </Label>
                <PartnershipLookupField
                  inputId={lookupInputId}
                  lookup={lookup}
                  onClear={() => setLookup(null)}
                  onFind={setLookup}
                />
                <PartnershipContentList
                  adAccountId={adAccountId}
                  integrationId={integrationId}
                  isReconnecting={isReconnecting}
                  lookup={lookup}
                  onReconnect={onReconnect}
                  onSelect={selectPost}
                  selectedContentId={contentId}
                  workspaceId={workspaceId}
                />
                {form.formState.errors.contentId && (
                  <p className="text-destructive text-sm">
                    {form.formState.errors.contentId.message}
                  </p>
                )}
              </div>
            )}
            <InputField
              label={t("fields.name.label")}
              maxLength={MAX_PARTNERSHIP_AD_NAME_LENGTH}
              name="name"
              required
            />
            <InputNumberField
              decimalScale={BUDGET_INPUT_DECIMALS}
              disabled={isBudgetLocked}
              inputMode="decimal"
              label={t("adsCampaign.fields.dailyBudget.label")}
              min={0}
              name="dailyBudgetAmount"
              required
              suffix={currency}
            />
            <MultiSelectField
              // Same height as the other fields here: the shared trigger grows to 48 px on phones.
              className="min-h-9 text-sm"
              label={t("adsCampaign.fields.countries.label")}
              name="countries"
              options={messagingAdCountryOptions}
              placeholder={t("adsCampaign.fields.countries.label")}
              required
              searchable
            />
            <DialogFooter>
              <Button onClick={close} type="button" variant="outline">
                {t("actions.cancel")}
              </Button>
              <Button
                disabled={form.formState.isSubmitting || Boolean(blocker)}
                type="submit"
              >
                {t("adsCampaign.partnership.createDraft")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
