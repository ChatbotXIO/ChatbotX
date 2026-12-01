"use client"

import type {
  BusinessInfoField,
  BusinessInfoPatch,
} from "@chatbotx.io/business/meta-business-agent/schema"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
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
import { useMutation, useQuery } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import {
  getErrorCode,
  type KnownErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import {
  type BusinessInfoResource,
  businessInfoResource,
  MAX_INFO_LENGTH,
} from "../schema/knowledge"

type BusinessInfoDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
}

type BusinessInfoForm = Record<BusinessInfoField, string>

const FIELDS = businessInfoResource.keyof().options
const fromFields = (fieldValue: (field: BusinessInfoField) => string) => {
  const values = {} as BusinessInfoForm
  for (const field of FIELDS) {
    values[field] = fieldValue(field)
  }
  return values
}

const EMPTY_FORM = fromFields(() => "")
const FIELD_LABEL_KEYS = {
  description: "metaBusinessAgent.businessInfo.fields.description",
  openingHours: "metaBusinessAgent.businessInfo.fields.openingHours",
  address: "metaBusinessAgent.businessInfo.fields.address",
  email: "metaBusinessAgent.businessInfo.fields.email",
  paymentMethods: "metaBusinessAgent.businessInfo.fields.paymentMethods",
  deliveryAndShipping:
    "metaBusinessAgent.businessInfo.fields.deliveryAndShipping",
  returnPolicy: "metaBusinessAgent.businessInfo.fields.returnPolicy",
  howToOrder: "metaBusinessAgent.businessInfo.fields.howToOrder",
} as const satisfies Record<BusinessInfoField, string>

/** Failures after which Meta's value may differ from the last read. */
const RESTORE_ALL_CODES: readonly KnownErrorCode[] = [
  "metaBusinessAgentBusinessInfoReset",
  "metaBusinessAgentOutcomeUnknown",
]

const toForm = (info: BusinessInfoResource): BusinessInfoForm =>
  fromFields((field) => info[field] ?? "")

/** Only the fields that changed are sent; an emptied field is cleared (`null`). */
export const buildBusinessInfoPatch = (
  saved: BusinessInfoResource,
  next: BusinessInfoForm,
): BusinessInfoPatch => {
  const patch: BusinessInfoPatch = {}
  for (const field of FIELDS) {
    const value = next[field].trim() || null
    if (value !== (saved[field] ?? null)) {
      patch[field] = value
    }
  }
  return patch
}

export function BusinessInfoDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
}: BusinessInfoDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const form = useForm<BusinessInfoForm>({ defaultValues: EMPTY_FORM })
  const info = useQuery(
    orpc.metaBusinessAgentAPIs.getBusinessInfo.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
    }),
  )
  const saved = info.data

  // The form is filled once per opening, from the saved value read after the
  // dialog opened. Later refetches (e.g. after a failed save) only update the
  // `saved` the diff is built from; they never overwrite what the user typed.
  const [isHydrated, setIsHydrated] = useState(false)
  const baseline = useRef<BusinessInfoForm>(EMPTY_FORM)
  // After a reset or an unknown outcome Meta's value may differ from what was
  // read, so the form on screen is the source of truth: every field is compared
  // with the latest `saved`, not only the ones edited since filling. An
  // ordinary failure keeps the baseline filter. Cleared (with `failedAt`) when
  // the dialog closes.
  const [restoreAll, setRestoreAll] = useState(false)
  // When the last save failed. Until a read SUCCEEDS after that moment, `saved`
  // may still be the pre-failure value (a failed refetch keeps the old data),
  // so another submit would diff against stale data.
  const [failedAt, setFailedAt] = useState<number | null>(null)
  useEffect(() => {
    if (!open) {
      setIsHydrated(false)
      setFailedAt(null)
      setRestoreAll(false)
      return
    }
    if (saved && !info.isFetching && !isHydrated) {
      baseline.current = toForm(saved)
      form.reset(baseline.current)
      setIsHydrated(true)
    }
  }, [open, saved, info.isFetching, isHydrated, form])

  const update = useMutation(
    orpc.metaBusinessAgentAPIs.updateBusinessInfo.mutationOptions({
      onSuccess: async () => {
        await invalidate("businessInfo")
        toast.success(t("messages.savedSuccessfully"))
        onOpenChange(false)
      },
      // A failed save may still have changed what Meta holds (a reset that
      // could not be written back): the next diff must start from the real value.
      onError: async (error) => {
        toast.error(errorMessage(error))
        const code = getErrorCode(error)
        if (
          code !== null &&
          RESTORE_ALL_CODES.some((restoreCode) => restoreCode === code)
        ) {
          setRestoreAll(true)
        }
        setFailedAt(Date.now())
        await invalidate("businessInfo")
      },
    }),
  )

  const isReadStale = failedAt !== null && info.dataUpdatedAt <= failedAt
  // Also locked while the refetch after a failed save runs, or when it failed:
  // the diff is never built from a stale `saved`. The draft stays as typed.
  const isSaveLocked =
    !isHydrated || update.isPending || info.isFetching || isReadStale

  const onSubmit = form.handleSubmit((values) => {
    // Enter must not bypass the disabled Save button.
    if (!saved || isSaveLocked) {
      return
    }
    // `saved` is the latest read (a refetch after a failed save is the base).
    // Normally only fields the user changed since the form was filled are
    // compared, so a field they left alone never overwrites a newer value from
    // Meta. After a reset or unknown outcome every field is compared.
    const next = toForm(saved)
    for (const name of FIELDS) {
      if (restoreAll || values[name] !== baseline.current[name]) {
        next[name] = values[name]
      }
    }
    const patch = buildBusinessInfoPatch(saved, next)
    if (Object.keys(patch).length === 0) {
      onOpenChange(false)
      return
    }
    update.mutate({ workspaceId, inboxId, ...patch })
  })

  const field = (name: BusinessInfoField) => ({
    // Locked until the saved value filled the form (typing would be
    // overwritten) and while saving (success closes the dialog).
    disabled: !isHydrated || update.isPending,
    label: t(FIELD_LABEL_KEYS[name]),
    maxLength: MAX_INFO_LENGTH,
    name,
  })

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("metaBusinessAgent.businessInfo.title")}</DialogTitle>
          <DialogDescription>
            {t("metaBusinessAgent.businessInfo.description")}
          </DialogDescription>
        </DialogHeader>
        {info.isError ? (
          <div className="flex items-center justify-between gap-2">
            <p className="text-destructive text-sm" role="alert">
              {errorMessage(info.error)}
            </p>
            <Button
              disabled={info.isFetching}
              onClick={() => info.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("metaBusinessAgent.checkAgain")}
            </Button>
          </div>
        ) : null}
        <Form {...form}>
          <form className="flex flex-col gap-4" onSubmit={onSubmit}>
            <TextareaField {...field("description")} rows={3} />
            <div className="grid gap-4 sm:grid-cols-2">
              <InputField {...field("openingHours")} />
              <InputField {...field("email")} type="email" />
            </div>
            <InputField {...field("address")} />
            <InputField {...field("paymentMethods")} />
            <TextareaField {...field("deliveryAndShipping")} rows={2} />
            <TextareaField {...field("returnPolicy")} rows={2} />
            <InputField {...field("howToOrder")} />
            <DialogFooter className="gap-2">
              <Button
                onClick={() => onOpenChange(false)}
                type="button"
                variant="outline"
              >
                {t("actions.cancel")}
              </Button>
              <Button disabled={isSaveLocked} type="submit">
                {update.isPending ? (
                  <Loader2Icon aria-hidden className="animate-spin" />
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
