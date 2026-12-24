"use client"

import type {
  CostEntry,
  TrackingLink,
} from "@chatbotx.io/business/ads-tracking-link/schema"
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
import { parseMoneyInput } from "@chatbotx.io/utils/money"
import { zodResolver } from "@hookform/resolvers/zod"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"
import { orpc } from "@/lib/orpc/query"
import { trackingLinkErrorKey } from "../lib/tracking-link-errors"

const CURRENCIES = ["VND", "USD"] as const
const CURRENCY_OPTIONS = CURRENCIES.map((value) => ({ value, label: value }))

/** A calendar day (YYYY-MM-DD), as a date input gives it. */
const isoDay = z.iso.date()

/** The form's rules, with the messages a person reads: a real day each, the end not before the start. */
const formSchemaOf = (messages: {
  invalidDate: string
  invalidDates: string
}) =>
  z
    .object({
      fromDate: isoDay.or(z.literal("")).refine(Boolean, messages.invalidDate),
      toDate: isoDay.or(z.literal("")).refine(Boolean, messages.invalidDate),
      amount: z.string().trim().min(1),
      currency: z.enum(CURRENCIES),
    })
    .refine((values) => values.toDate >= values.fromDate, {
      message: messages.invalidDates,
      path: ["toDate"],
    })
type FormValues = z.infer<ReturnType<typeof formSchemaOf>>

/** Digits, spaces and `.`/`,` separators only: a sign, a letter or a symbol is refused, never dropped ("-5" is not 5). */
const AMOUNT_TEXT = /^[\d\s.,]+$/

/** The typed amount as the plain decimal string the API takes, or null when it is not a positive number. */
export const toApiAmount = (text: string, currency: string): string | null => {
  if (!AMOUNT_TEXT.test(text.trim())) {
    return null
  }
  const amount = parseMoneyInput(text, currency)
  return amount !== null && amount > 0 && amount < 1e15 ? String(amount) : null
}

/** Enter what an ad cost over some days; the report splits it evenly over them. */
export function AdsTrackingLinkCostDialog({
  link,
  onOpenChange,
  onSaved,
  workspaceId,
}: {
  link: TrackingLink
  onOpenChange: (open: boolean) => void
  onSaved?: (entry: CostEntry) => void
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const form = useForm<FormValues>({
    resolver: zodResolver(
      formSchemaOf({
        invalidDate: t("ads.trackingLinks.errors.invalidDate"),
        invalidDates: t("ads.trackingLinks.errors.invalidDates"),
      }),
    ),
    mode: "onChange",
    defaultValues: { fromDate: "", toDate: "", amount: "", currency: "VND" },
  })
  const save = useMutation(
    orpc.adsAPI.createCostEntry.mutationOptions({
      onSuccess: (entry) => {
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
        toast.success(t("ads.trackingLinks.cost.saved"))
        onSaved?.(entry)
        onOpenChange(false)
      },
      onError: (error) => toast.error(t(trackingLinkErrorKey(error))),
    }),
  )
  const submit = form.handleSubmit((values) => {
    const amount = toApiAmount(values.amount, values.currency)
    if (amount === null) {
      form.setError("amount", {
        message: t("ads.trackingLinks.errors.invalidAmount"),
      })
      return
    }
    save.mutate({
      workspaceId,
      trackingLinkId: link.id,
      fromDate: values.fromDate,
      toDate: values.toDate,
      amount,
      currency: values.currency,
    })
  })
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ads.trackingLinks.cost.title")}</DialogTitle>
          <DialogDescription>{link.name}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="space-y-4" onSubmit={submit}>
            <div className="grid gap-4 sm:grid-cols-2">
              <InputField
                label={t("ads.trackingLinks.cost.from")}
                name="fromDate"
                required
                type="date"
              />
              <InputField
                label={t("ads.trackingLinks.cost.to")}
                name="toDate"
                required
                type="date"
              />
              <InputField
                inputMode="decimal"
                label={t("ads.trackingLinks.cost.amount")}
                name="amount"
                required
              />
              <SelectField<FormValues>
                label={t("ads.trackingLinks.cost.currency")}
                name="currency"
                options={CURRENCY_OPTIONS}
                required
              />
            </div>
            <p className="text-muted-foreground text-sm">
              {t("ads.trackingLinks.cost.hint")}
            </p>
            <DialogFooter>
              <Button
                onClick={() => onOpenChange(false)}
                type="button"
                variant="ghost"
              >
                {t("actions.cancel")}
              </Button>
              <Button
                disabled={!form.formState.isValid || save.isPending}
                type="submit"
              >
                {save.isPending ? (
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
