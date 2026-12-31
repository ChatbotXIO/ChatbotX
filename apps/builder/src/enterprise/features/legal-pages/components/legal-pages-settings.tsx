"use client"

import type { TenantLegalPagesState } from "@chatbotx.io/business/tenant-legal-pages"
import {
  type LegalPagesDetailField,
  type UpdateLegalPagesInput,
  updateLegalPagesSchema,
} from "@chatbotx.io/business/tenant-legal-pages/schema"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { FormOptionalLabelProvider } from "@chatbotx.io/ui/components/form/optional-label-context"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@chatbotx.io/ui/components/ui/form"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon, TriangleAlertIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type FormEvent, useState } from "react"
import { type FieldNamesMarkedBoolean, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { useCountryOptions } from "@/hooks/use-country-options"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { useValidationErrorMap } from "@/lib/validation/use-validation-error-map"
import { updateLegalPagesAction } from "../actions/update-legal-pages.action"
import { LegalPagesHostedBox } from "./legal-pages-hosted-box"
import { LegalPagesPreviewDialog } from "./legal-pages-preview-dialog"

const CUSTOM_DOMAIN_PATH = "/portal/custom-domain"

const toFormValues = (state: TenantLegalPagesState): UpdateLegalPagesInput => ({
  legalName: state.details.legalName ?? "",
  registeredAddress: state.details.registeredAddress ?? "",
  countryCode: state.details.countryCode ?? "",
  registrationNumber: state.details.registrationNumber ?? "",
  contactEmail: state.details.contactEmail ?? "",
  published: state.published,
})

/** Only the changed fields: a tab opened before another editor's save cannot put old values back. */
const changedValues = (
  values: UpdateLegalPagesInput,
  dirtyFields: Partial<FieldNamesMarkedBoolean<UpdateLegalPagesInput>>,
): UpdateLegalPagesInput => {
  const changed: UpdateLegalPagesInput = {}
  for (const name of Object.keys(values) as (keyof UpdateLegalPagesInput)[]) {
    if (dirtyFields[name]) {
      Object.assign(changed, { [name]: values[name] })
    }
  }
  return changed
}

/** The first inline message a refused link change carries, else the generic one. */
const refusalMessage = (error: {
  serverError?: string
  validationErrors?: { linkedOnSignUp?: { _errors?: string[] } }
}) => error.validationErrors?.linkedOnSignUp?._errors?.[0] ?? error.serverError

/** The "Legal pages" card on the Branding page; every save replaces its state with the one the service returned. */
export const LegalPagesSettings = ({
  initialState,
}: {
  initialState: TenantLegalPagesState
}) => {
  const t = useTranslations()
  const countryOptions = useCountryOptions()
  const connectionError = t("messages.sendConnectionError")
  const router = useRouter()
  const errorMap = useValidationErrorMap()
  const [state, setState] = useState(initialState)
  const [reviewed, setReviewed] = useState(false)
  const [confirmUnpublish, setConfirmUnpublish] = useState(false)
  const [previewDetails, setPreviewDetails] = useState<
    UpdateLegalPagesInput | undefined
  >()

  const { form, action } = useHookFormAction(
    updateLegalPagesAction,
    zodResolver(updateLegalPagesSchema, { error: errorMap }),
    {
      actionProps: {
        onSuccess: ({ data }) => {
          setState(data)
          form.reset(toFormValues(data))
          setReviewed(false)
          setConfirmUnpublish(false)
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("legalPages.settings.title"),
            }),
          )
          router.refresh()
        },
        onError: ({ error }) => {
          setConfirmUnpublish(false)
          // A refusal on a field is already written under that field.
          if (!error.validationErrors) {
            toastActionError(connectionError)({ error })
          }
        },
      },
      formProps: { defaultValues: toFormValues(initialState) },
    },
  )

  const { execute: changeLink, isPending: isLinkPending } = useAction(
    updateLegalPagesAction,
    {
      onSuccess: ({ data }) => {
        setState(data)
        toast.success(
          t("messages.updatedSuccess", {
            feature: t("legalPages.settings.title"),
          }),
        )
        router.refresh()
      },
      onError: ({ error }) =>
        toastActionError(connectionError)({
          error: { serverError: refusalMessage(error) },
        }),
    },
  )

  // Each detail field reads label, hint above the control, no "(optional)".
  const cardField = (name: LegalPagesDetailField) => ({
    name,
    label: t(`legalPages.settings.fields.${name}.label`),
    description: t(`legalPages.settings.fields.${name}.description`),
    descriptionPosition: "above" as const,
  })

  const publish = useWatch({ control: form.control, name: "published" })
  const isTurningOn = Boolean(publish) && !state.published
  const isTurningOff = !publish && state.published
  const hasDomain = state.customDomain !== null
  const canPublish = state.published || hasDomain
  const { dirtyFields, isSubmitting: isSaving } = form.formState
  const canSave =
    form.formState.isDirty && !isSaving && (!isTurningOn || reviewed)

  const saveChanges = form.handleSubmit(
    async (values) =>
      await action.executeAsync(changedValues(values, dirtyFields)),
  )

  // A wrong value shows on its field before any dialog opens.
  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    if (!isTurningOff) {
      await saveChanges(event)
      return
    }
    event.preventDefault()
    if (await form.trigger()) {
      setConfirmUnpublish(true)
    }
  }

  const openPreview = async () => {
    if (await form.trigger()) {
      setPreviewDetails(form.getValues())
    }
  }

  return (
    <Form {...form}>
      <FormOptionalLabelProvider value="">
        <form onSubmit={handleSubmit}>
          <Card>
            <CardHeader className="gap-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1.5">
                  <CardTitle>{t("legalPages.settings.title")}</CardTitle>
                  <CardDescription>
                    {t("legalPages.settings.description")}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={openPreview} type="button" variant="outline">
                    {t("legalPages.settings.previewAndDownload")}
                  </Button>
                  <Button disabled={!canSave} type="submit">
                    {isSaving ? <Loader2Icon className="animate-spin" /> : null}
                    {t("actions.save")}
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div
                className="flex gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950 text-sm dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100"
                role="note"
              >
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
                <div>
                  <p className="font-medium">
                    {t("legalPages.settings.disclaimer.title")}
                  </p>
                  <p>{t("legalPages.settings.disclaimer.body")}</p>
                </div>
              </div>

              {/* A save resets the form to the response, so a field stays read-only until it ends. */}
              <fieldset
                className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
                disabled={isSaving}
              >
                <InputField<UpdateLegalPagesInput>
                  {...cardField("legalName")}
                />
                <TextareaField<UpdateLegalPagesInput>
                  {...cardField("registeredAddress")}
                  rows={3}
                />
                <ComboboxField<UpdateLegalPagesInput>
                  {...cardField("countryCode")}
                  allowClear
                  emptyText={t("actions.noRecordFound")}
                  emptyValue=""
                  options={countryOptions}
                  placeholder={t("actions.pleaseSelect")}
                  searchPlaceholder={t("actions.search")}
                />
                <InputField<UpdateLegalPagesInput>
                  {...cardField("registrationNumber")}
                />
                <InputField<UpdateLegalPagesInput>
                  {...cardField("contactEmail")}
                  type="email"
                />

                <div className="flex flex-col gap-2">
                  <FormField
                    control={form.control}
                    name="published"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-start justify-between gap-4">
                        <div className="grid min-w-0 gap-2">
                          {/* The label's default line height is 1: a label that wraps (375 px, vi) would touch itself. */}
                          <FormLabel className="leading-5">
                            {t("legalPages.settings.publish.label")}
                          </FormLabel>
                          <FormDescription>
                            {t("legalPages.settings.publish.description")}
                          </FormDescription>
                          <FormMessage />
                        </div>
                        <FormControl>
                          <Switch
                            checked={field.value ?? false}
                            className="shrink-0"
                            disabled={!canPublish || isSaving}
                            name={field.name}
                            onBlur={field.onBlur}
                            onCheckedChange={field.onChange}
                          />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                  {hasDomain ? null : (
                    <p className="text-muted-foreground text-sm">
                      {t(
                        state.published
                          ? "legalPages.settings.publish.domainGone"
                          : "legalPages.settings.publish.needsDomain",
                      )}{" "}
                      {/* The domain page is in the portal zone, so a plain link. */}
                      <a className="underline" href={CUSTOM_DOMAIN_PATH}>
                        {t("legalPages.settings.publish.setUpDomain")}
                      </a>
                    </p>
                  )}
                  {isTurningOn ? (
                    <div className="flex items-center gap-2">
                      <Checkbox
                        checked={reviewed}
                        disabled={isSaving}
                        id="legal-pages-reviewed"
                        onCheckedChange={(checked) =>
                          setReviewed(checked === true)
                        }
                      />
                      <Label htmlFor="legal-pages-reviewed">
                        {t("legalPages.settings.publish.review")}
                      </Label>
                    </div>
                  ) : null}
                </div>
              </fieldset>

              {state.urls.terms ? (
                <LegalPagesHostedBox
                  isPending={isLinkPending}
                  onLinkChange={(linkedOnSignUp) =>
                    changeLink({ linkedOnSignUp })
                  }
                  state={state}
                />
              ) : null}
            </CardContent>
          </Card>
        </form>
      </FormOptionalLabelProvider>

      <ConfirmDialog
        confirmLabel={t("legalPages.settings.unpublish.confirm")}
        description={t("legalPages.settings.unpublish.description")}
        destructive
        isPending={isSaving}
        onConfirm={() => saveChanges()}
        onOpenChange={setConfirmUnpublish}
        open={confirmUnpublish}
        title={t("legalPages.settings.unpublish.title")}
      />
      {previewDetails ? (
        <LegalPagesPreviewDialog
          details={previewDetails}
          onClose={() => setPreviewDetails(undefined)}
        />
      ) : null}
    </Form>
  )
}
