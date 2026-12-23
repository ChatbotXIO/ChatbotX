"use client"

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
import { zodResolver } from "@hookform/resolvers/zod"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"
import { adAccountItems } from "@/features/ads/lib/ad-account-items"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { usePartnershipDraft } from "../hooks/use-partnership-draft"
import { adsErrorMessage } from "../lib/ads-reconnect-required"
import { messagingAdCountryOptions } from "../lib/country-options"
import {
  clearPartnershipDraft,
  newPartnershipDraft,
  type PartnershipDraft,
  partnershipDraftSchema,
} from "../lib/partnership-draft-storage"
import { PartnershipContentList } from "./partnership-content-list"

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
    dailyBudgetMinorUnits: z
      .number({ error: t("adsCampaign.partnership.validation.budgetRequired") })
      .int(t("adsCampaign.partnership.validation.budgetRequired"))
      .positive(t("adsCampaign.partnership.validation.budgetRequired")),
    countries: z
      .array(z.string())
      .min(1, t("adsCampaign.partnership.validation.countriesRequired")),
  })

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
  const accountDetails = useQuery(
    orpc.adsCampaignAPI.getAdAccountDetails.queryOptions({
      input: {
        workspaceId,
        channel: "instagram",
        integrationId,
        adAccountId,
      },
      enabled: open && Boolean(adAccountId),
    }),
  )
  const close = () => onOpenChange(false)

  const onSubmit = form.handleSubmit(async (draft) => {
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
          dailyBudgetMinorUnits: draft.dailyBudgetMinorUnits,
          targeting: { countries: draft.countries },
        },
      })
      clearPartnershipDraft(identity)
      form.reset(newPartnershipDraft())
      toast.success(t("adsCampaign.partnership.created"))
      close()
    } catch (error) {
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
            {adAccountId && (
              <div className="space-y-2">
                <span className="font-medium text-sm">
                  {t("adsCampaign.partnership.postsLabel")}
                </span>
                <PartnershipContentList
                  adAccountId={adAccountId}
                  integrationId={integrationId}
                  isReconnecting={isReconnecting}
                  onReconnect={onReconnect}
                  onSelect={(contentId) =>
                    form.setValue("contentId", contentId, {
                      shouldValidate: true,
                    })
                  }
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
              maxLength={120}
              name="name"
              required
            />
            <InputNumberField
              description={t("adsCampaign.fields.dailyBudget.description")}
              label={t("adsCampaign.fields.dailyBudget.label")}
              min={accountDetails.data?.minDailyBudgetMinorUnits ?? 1}
              name="dailyBudgetMinorUnits"
              required
              suffix={accountDetails.data?.currency}
            />
            <MultiSelectField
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
              <Button disabled={form.formState.isSubmitting} type="submit">
                {t("adsCampaign.partnership.createDraft")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
