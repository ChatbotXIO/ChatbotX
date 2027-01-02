"use client"
import {
  type AIAgentModelConfig,
  intelligenceDefaultExamples,
  intelligenceIdleSeconds,
  intelligenceReasoning,
} from "@chatbotx.io/database/partials"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { zodResolver } from "@hookform/resolvers/zod"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeftIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import {
  useIntelligenceSettings,
  useInvalidateIntelligence,
} from "../hooks/use-intelligence"
import { intelligenceErrorKey } from "../lib/error-key"
import type { IntelligenceSettingsResource } from "../schema/resource"
import {
  connectedIntelligenceModels,
  ModelPriorityField,
} from "./model-priority-field"

const delimiters = /[,،、，]/u
const schema = z.object({
  enabled: z.boolean(),
  idleSeconds: z.string(),
  intents: z.string(),
  reasoning: intelligenceReasoning,
})
const reasoningKeys = {
  none: "none",
  low: "low",
  medium: "medium",
  high: "high",
} as const
export function IntelligenceSettingsPage({
  workspaceId,
}: {
  workspaceId: string
}) {
  const query = useIntelligenceSettings(workspaceId)
  const t = useTranslations("conversationIntelligence")
  if (
    query.isError &&
    (!query.data || intelligenceErrorKey(query.error) === "forbidden")
  ) {
    return (
      <div role="alert">
        {t(intelligenceErrorKey(query.error))}{" "}
        <Button onClick={() => query.refetch()}>{t("reload")}</Button>
      </div>
    )
  }
  if (!query.data) {
    return <Skeleton className="h-64 w-full" />
  }
  return (
    <IntelligenceSettingsForm settings={query.data} workspaceId={workspaceId} />
  )
}
function IntelligenceSettingsForm({
  workspaceId,
  settings,
}: {
  workspaceId: string
  settings: IntelligenceSettingsResource
}) {
  const t = useTranslations("conversationIntelligence")
  const tc = useTranslations("actions")
  const catalog = useQuery(
    orpc.conversationIntelligenceAPI.listModels.queryOptions({
      input: { workspaceId },
    }),
  )
  const defaults = (source = settings) => ({
    enabled: source.enabled,
    idleSeconds: String(source.idleSeconds),
    intents:
      source.intents.length &&
      JSON.stringify(source.intents) !==
        JSON.stringify(intelligenceDefaultExamples)
        ? source.intents.join(", ")
        : t("defaultIntents"),
    reasoning: source.reasoning,
  })
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: defaults(),
  })
  const enabled = useWatch({ control: form.control, name: "enabled" })
  const [models, setModels] = useState<AIAgentModelConfig[]>(
    settings.orderedModels,
  )
  const [version, setVersion] = useState(settings.version)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const invalidate = useInvalidateIntelligence(workspaceId)
  const reset = () => {
    form.reset(defaults())
    setModels(settings.orderedModels)
    setVersion(settings.version)
    setError(null)
  }
  const reload = async () => {
    setSaving(true)
    try {
      const fresh = await client.conversationIntelligenceAPI.getSettings({
        workspaceId,
      })
      form.reset(defaults(fresh))
      setModels(fresh.orderedModels)
      setVersion(fresh.version)
      setError(null)
      await invalidate()
    } catch (failure) {
      setError(t(intelligenceErrorKey(failure)))
    } finally {
      setSaving(false)
    }
  }
  const submit = form.handleSubmit(async (values) => {
    setSaving(true)
    setError(null)
    try {
      const intents =
        values.intents === t("defaultIntents")
          ? []
          : values.intents
              .split(delimiters)
              .map((value) => value.trim())
              .filter(Boolean)
      if (intents.length > 50 || intents.some((value) => value.length > 80)) {
        setError(t("intentLimit"))
        return
      }
      const result =
        !values.enabled &&
        settings.enabled &&
        values.intents === defaults().intents &&
        Number(values.idleSeconds) === settings.idleSeconds &&
        values.reasoning === settings.reasoning &&
        JSON.stringify(models) === JSON.stringify(settings.orderedModels)
          ? await client.conversationIntelligenceAPI.disable({
              workspaceId,
              expectedVersion: version,
            })
          : await client.conversationIntelligenceAPI.updateSettings({
              workspaceId,
              expectedVersion: version,
              enabled: values.enabled,
              idleSeconds: Number(values.idleSeconds),
              intents,
              orderedModels: connectedIntelligenceModels(
                catalog.data ?? [],
                models,
              ),
              reasoning: values.reasoning,
            })
      setVersion(result.version)
      setModels(result.orderedModels)
      form.reset(defaults(result))
      toast.success(t("saved"))
      await invalidate()
    } catch (error) {
      setError(t(intelligenceErrorKey(error)))
    } finally {
      setSaving(false)
    }
  })
  return (
    <div className="mx-auto w-full max-w-[960px] space-y-6 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-semibold text-base">{t("title")}</h1>
        <Link
          className={buttonVariants({ size: "sm", variant: "ghost" })}
          href={`/space/${workspaceId}/settings/general`}
        >
          <ArrowLeftIcon className="size-4 rtl:rotate-180" />
          {t("backToGeneral")}
        </Link>
      </div>
      {!settings.canManage && (
        <p className="text-muted-foreground text-sm" role="status">
          {t("readOnly")}
        </p>
      )}
      <Form {...form}>
        <form className="space-y-6" onSubmit={submit}>
          <Card>
            <CardContent className="space-y-6 pt-6">
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <label className="font-semibold text-sm" htmlFor="ci-enabled">
                    {t("activation")}
                  </label>
                  <p className="text-muted-foreground text-sm">
                    {t("activationHint")}
                  </p>
                </div>
                <Switch
                  checked={enabled}
                  disabled={!settings.canManage || saving}
                  id="ci-enabled"
                  onCheckedChange={(checked) =>
                    form.setValue("enabled", checked, { shouldDirty: true })
                  }
                />
              </div>
              <SelectField
                description={t("idleHint")}
                descriptionType="tooltip"
                disabled={!settings.canManage || saving}
                label={t("idle")}
                name="idleSeconds"
                options={intelligenceIdleSeconds.map((seconds) => ({
                  value: String(seconds),
                  label:
                    seconds < 3600
                      ? t("minutes", { count: seconds / 60 })
                      : t("hours", { count: seconds / 3600 }),
                }))}
                required
              />
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <TextareaField
                description={t("intentHint")}
                disabled={!settings.canManage || saving}
                label={t("examples")}
                name="intents"
                placeholder={t("intentPlaceholder")}
                rows={3}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("models")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground text-sm">{t("modelsHint")}</p>
              {catalog.isPending && <Skeleton className="h-20" />}
              {!(
                catalog.isPending ||
                catalog.isError ||
                catalog.data?.some((entry) => entry.available)
              ) && (
                <p className="text-muted-foreground text-sm" role="status">
                  {t("connectIntegrations")}
                </p>
              )}
              {catalog.isError ? (
                <div role="alert">
                  {t("error")}{" "}
                  <Button onClick={() => catalog.refetch()} type="button">
                    {t("reload")}
                  </Button>
                </div>
              ) : (
                <ModelPriorityField
                  catalog={catalog.data ?? []}
                  disabled={!settings.canManage || saving}
                  onChange={setModels}
                  value={models}
                />
              )}
              <div className="border-t pt-6">
                <SelectField
                  description={t("reasoningHint")}
                  disabled={!settings.canManage || saving}
                  label={t("reasoning")}
                  name="reasoning"
                  options={intelligenceReasoning.options.map((value) => ({
                    value,
                    label: t(reasoningKeys[value]),
                  }))}
                  required
                />
              </div>
            </CardContent>
          </Card>
          {error && (
            <p className="text-destructive text-sm" role="alert">
              {error}{" "}
              <Button
                disabled={saving}
                onClick={reload}
                type="button"
                variant="link"
              >
                {t("reload")}
              </Button>
            </p>
          )}
          {settings.canManage && (
            <div className="sticky bottom-0 flex justify-end gap-2 border-t bg-background py-3">
              <Button
                disabled={saving}
                onClick={reset}
                type="button"
                variant="outline"
              >
                {tc("cancel")}
              </Button>
              <Button
                disabled={saving || catalog.isPending || catalog.isError}
                type="submit"
              >
                {saving ? t("saving") : tc("save")}
              </Button>
            </div>
          )}
        </form>
      </Form>
    </div>
  )
}
