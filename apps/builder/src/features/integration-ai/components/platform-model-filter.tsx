"use client"

import type { PlatformAiCapability } from "@chatbotx.io/database/partials"
import {
  SelectField,
  type SelectOption,
} from "@chatbotx.io/ui/components/form/select-field"
import { useTranslations } from "next-intl"
import { useEffect, useMemo } from "react"
import { useFormContext, useWatch } from "react-hook-form"
import {
  type AiProviderPathParam,
  aiProviderPathParam,
} from "@/features/integrations/schema/ai-provider"
import { useAiPlatformProvider } from "./ai-credential-source-fields"

/**
 * What a model picker may offer for one provider + capability: when the
 * workspace runs the provider on the platform key, only the models the key's
 * policy enabled; otherwise everything (own key, OpenAI-compatible).
 * `allowed` is `undefined` when nothing is restricted.
 */
export function usePlatformModelFilter(
  provider: string | undefined,
  capability: PlatformAiCapability,
): { allowed: ReadonlySet<string> | undefined } {
  const parsed = aiProviderPathParam.safeParse(provider)
  const platform = useAiPlatformProvider(
    (parsed.success ? parsed.data : "openai") as AiProviderPathParam,
  )
  const restricted = parsed.success && Boolean(platform?.usesPlatformKey)
  const models = platform?.models
  const allowed = useMemo(
    () =>
      restricted
        ? new Set(
            (models ?? [])
              .filter((entry) => entry.capability === capability)
              .map((entry) => entry.model),
          )
        : undefined,
    [restricted, models, capability],
  )
  return { allowed }
}

/** The options a picker keeps under `usePlatformModelFilter`. */
export function filterPlatformModelOptions<T extends SelectOption>(
  options: readonly T[],
  allowed: ReadonlySet<string> | undefined,
): T[] {
  return allowed
    ? options.filter((option) => allowed.has(String(option.value)))
    : [...options]
}

/**
 * Warns that a saved model is not enabled for the platform key: the flow
 * still opens, but the step fails at run time until another model is chosen
 * (publishing is refused).
 */
export function PlatformModelNotice({
  model,
  allowed,
}: {
  model: string | undefined | null
  allowed: ReadonlySet<string> | undefined
}) {
  const t = useTranslations("integrations.platformSource")
  if (!allowed) {
    return null
  }
  if (allowed.size === 0) {
    return (
      <p className="text-amber-700 text-xs dark:text-amber-500">
        {t("noModelEnabled")}
      </p>
    )
  }
  if (!model || allowed.has(model)) {
    return null
  }
  return (
    <p className="text-amber-700 text-xs dark:text-amber-500">
      {t("modelNotEnabled", { model })}
    </p>
  )
}

/**
 * `PlatformModelNotice` for a step dialog's own form (must render inside its
 * `<Form>`): reads the step's `model`, or takes a fixed one (Segment image
 * always runs SAM).
 */
export function StepPlatformModelNotice({
  provider,
  capability,
  fixedModel,
}: {
  provider: string | undefined
  capability: PlatformAiCapability
  fixedModel?: string
}) {
  const { allowed } = usePlatformModelFilter(provider, capability)
  const watched = useWatch({ name: "model" }) as string | undefined
  return <PlatformModelNotice allowed={allowed} model={fixedModel ?? watched} />
}

/**
 * A chat model `SelectField` restricted to the platform key's enabled models
 * when the workspace runs `provider` on it (AI Agent model per provider).
 *
 * `autoSelectFirstAllowed` is for create forms only: when the form's default
 * model is not enabled for the platform key, it switches to the first enabled
 * model in the list. Edit forms keep the saved model and show the warning
 * instead, so a saved setting is never changed silently.
 */
export function PlatformChatModelSelectField({
  provider,
  options,
  label,
  name,
  required,
  autoSelectFirstAllowed,
}: {
  provider: string
  options: readonly SelectOption[]
  label: string
  name: string
  required?: boolean
  autoSelectFirstAllowed?: boolean
}) {
  const { allowed } = usePlatformModelFilter(provider, "chat")
  const { setValue } = useFormContext()
  const model = useWatch({ name }) as string | undefined
  const filtered = useMemo(
    () => filterPlatformModelOptions(options, allowed),
    [options, allowed],
  )
  const firstAllowed = filtered[0]?.value
  useEffect(() => {
    if (
      autoSelectFirstAllowed &&
      allowed &&
      firstAllowed !== undefined &&
      !(model && allowed.has(model))
    ) {
      setValue(name, String(firstAllowed), { shouldDirty: true })
    }
  }, [autoSelectFirstAllowed, allowed, firstAllowed, model, name, setValue])
  return (
    <div className="space-y-1">
      <SelectField
        label={label}
        name={name}
        options={filtered}
        required={required}
      />
      <PlatformModelNotice allowed={allowed} model={model} />
    </div>
  )
}
