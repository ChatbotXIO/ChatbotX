"use client"

import {
  ZALO_DEFAULT_GREETING,
  zaloDynamicParamLink,
} from "@chatbotx.io/business/ads-tracking-link/zalo-link"
import { ADS_TRACKING_LINK_GREETING_MAX_LENGTH } from "@chatbotx.io/database/partials"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { useTranslations } from "next-intl"
import { useFormContext, useWatch } from "react-hook-form"
import { CharacterCounter } from "@/components/character-counter"

/** Shown until the link exists: the real OA id and ref are only known after creating it. */
const PREVIEW_OA_ID = "OA_ID"
const PREVIEW_REF = "at_CODE"

/** The form value a Zalo greeting field holds ("" for the default). */
export interface GreetingFormValues {
  greeting: string
}

/**
 * The Zalo greeting the seller types, with the link as it will be built
 * (`zaloDynamicParamLink`, the function the service calls). `oaId` and `linkRef`
 * are those of an existing link; without them the preview shows placeholders.
 */
export function TrackingLinkGreetingField({
  oaId = PREVIEW_OA_ID,
  linkRef = PREVIEW_REF,
}: {
  oaId?: string
  linkRef?: string
}) {
  const t = useTranslations()
  const { control } = useFormContext<GreetingFormValues>()
  const greeting = useWatch({ control, name: "greeting" })
  const preview = zaloDynamicParamLink({
    oaId,
    greeting: greeting.trim() || ZALO_DEFAULT_GREETING,
    ref: linkRef,
  })
  return (
    <>
      <InputField<GreetingFormValues>
        description={t("ads.trackingLinks.form.greetingHint", {
          max: ADS_TRACKING_LINK_GREETING_MAX_LENGTH,
        })}
        label={t("ads.trackingLinks.form.greeting")}
        maxLength={ADS_TRACKING_LINK_GREETING_MAX_LENGTH}
        name="greeting"
        placeholder={ZALO_DEFAULT_GREETING}
      />
      <CharacterCounter
        className="-mt-3 self-end"
        max={ADS_TRACKING_LINK_GREETING_MAX_LENGTH}
        value={greeting}
      />
      <div className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">
          {t("ads.trackingLinks.form.greetingPreview")}
        </span>
        <code className="break-all rounded-md bg-muted px-3 py-2">
          {preview}
        </code>
      </div>
    </>
  )
}
