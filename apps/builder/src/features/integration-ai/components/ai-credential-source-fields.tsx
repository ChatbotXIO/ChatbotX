"use client"

import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { type FieldValues, type Path, useFormContext } from "react-hook-form"
import type {
  AiProviderPathParam,
  PublicAiPlatformProvider,
} from "@/features/integrations/schema/ai-provider"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { PlatformKeySwitch } from "./platform-key-switch"

export const aiPlatformProvidersQueryOptions = (workspaceId: string) =>
  orpc.integrationAiAPI.listAiPlatformProviders.queryOptions({
    input: { workspaceId },
  })

/**
 * The platform-key availability of one provider for the current workspace.
 * `undefined` for a provider with no platform key (OpenRouter).
 */
export function useAiPlatformProvider(
  provider: AiProviderPathParam,
): PublicAiPlatformProvider | undefined {
  const workspaceId = useWorkspaceId()
  const { data } = useQuery(aiPlatformProvidersQueryOptions(workspaceId))
  return data?.data.find((entry) => entry.provider === provider)
}

type AiCredentialSourceFieldsProps = {
  provider: AiProviderPathParam
  credentialLabel?: string
}

/**
 * The key-source part of an AI provider's Connect form: "Use the platform key"
 * / "Use my own API key" (the choice only appears while the platform key is
 * available) as an ON/OFF switch that asks for confirmation when turned on,
 * and the API key field for an own key. Must render
 * inside a `<Form>` whose schema went through `withCredentialSource`.
 */
export function AiCredentialSourceFields<TForm extends FieldValues>({
  provider,
  credentialLabel,
}: AiCredentialSourceFieldsProps) {
  const t = useTranslations()
  const form = useFormContext<TForm>()
  const platform = useAiPlatformProvider(provider)
  const source = form.watch("credentialSource" as Path<TForm>) as
    | "own"
    | "platform"
    | undefined
  const canUsePlatform = Boolean(platform?.available)
  const usePlatform = canUsePlatform && source === "platform"

  // The platform key became unavailable while the dialog was open: fall back
  // to an own key so the form never submits an unusable choice.
  useEffect(() => {
    if (source === "platform" && !canUsePlatform) {
      form.setValue("credentialSource" as Path<TForm>, "own" as never, {
        shouldValidate: true,
      })
    }
  }, [source, canUsePlatform, form])

  const setPlatform = (on: boolean) => {
    form.setValue(
      "credentialSource" as Path<TForm>,
      (on ? "platform" : "own") as never,
      {
        shouldValidate: true,
      },
    )
    form.setValue(
      "acceptedPlatformKey" as Path<TForm>,
      (on ? true : undefined) as never,
      {
        shouldValidate: true,
      },
    )
  }

  return (
    <div className="space-y-4">
      {canUsePlatform && (
        <PlatformKeySwitch
          checked={usePlatform}
          onCheckedChange={setPlatform}
        />
      )}

      {!usePlatform && (
        <InputField
          label={credentialLabel ?? t("fields.apiKey.label")}
          name={"apiKey" as Path<TForm>}
          required
        />
      )}
    </div>
  )
}
