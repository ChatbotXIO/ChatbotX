"use client"

import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { toast } from "sonner"
import { saveAiPlatformMarkupAction } from "../../actions/save-markup.action"
import {
  AI_CREDIT_MARKUP_PERCENT_MAX,
  type AiPlatformScopeKind,
  markupPercentToBps,
  type SaveAiPlatformMarkupInput,
  saveAiPlatformMarkupSchema,
} from "../../schema/action"

/** The cost price the live example is worked out for. */
const EXAMPLE_COST_USD = 100
/** 1 credit = $0.001. */
const CREDITS_PER_USD = 1000
const BPS_PER_UNIT = 10_000

/**
 * The tenant's markup, typed as a percentage (stored in basis points). Saving
 * applies it at once (no confirmation); the example line under the field shows
 * what it means while the admin types.
 */
export function MarkupCard({
  scopeKind,
  markupBps,
}: {
  scopeKind: AiPlatformScopeKind
  markupBps: number
}) {
  const t = useTranslations()
  const format = useFormatter()
  const router = useRouter()

  const { form, handleSubmitWithAction } = useHookFormAction(
    saveAiPlatformMarkupAction.bind(null, scopeKind),
    zodResolver(saveAiPlatformMarkupSchema),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(t("messages.savedSuccessfully"))
          router.refresh()
        },
        onError: ({ error }) => {
          toast.error(error.serverError ?? t("aiPlatform.errors.generic"))
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: {
          markupPercent: markupBps / 100,
        } satisfies SaveAiPlatformMarkupInput,
      },
    },
  )

  const percent = form.watch("markupPercent")
  const parsed = saveAiPlatformMarkupSchema.safeParse({
    markupPercent: percent,
  })
  const exampleBps = parsed.success
    ? markupPercentToBps(parsed.data.markupPercent)
    : undefined
  const usd = (value: number) =>
    format.number(value, { style: "currency", currency: "USD" })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          {t("aiPlatform.markup.title")}
          <Badge variant="secondary">
            {t("aiPlatform.markup.current", {
              percent: format.number(markupBps / BPS_PER_UNIT, {
                style: "percent",
                maximumFractionDigits: 2,
              }),
            })}
          </Badge>
        </CardTitle>
        <CardDescription>{t("aiPlatform.markup.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form
            className="flex flex-col gap-3"
            onSubmit={handleSubmitWithAction}
          >
            <div className="flex flex-wrap items-end gap-3">
              <InputNumberField<SaveAiPlatformMarkupInput>
                className="w-32"
                decimalScale={2}
                label={t("aiPlatform.markup.label")}
                max={AI_CREDIT_MARKUP_PERCENT_MAX}
                min={0}
                name="markupPercent"
                required
                suffix="%"
              />
              <Button
                disabled={
                  !(parsed.success && form.formState.isDirty) ||
                  form.formState.isSubmitting
                }
                type="submit"
              >
                {form.formState.isSubmitting && (
                  <Loader2Icon className="size-4 animate-spin" />
                )}
                {t("actions.save")}
              </Button>
            </div>
            {exampleBps === undefined ? (
              <p className="text-destructive text-sm">
                {t("aiPlatform.markup.invalid")}
              </p>
            ) : (
              <div className="space-y-1 rounded-md bg-muted px-3 py-2 text-sm">
                <p>
                  {t.rich("aiPlatform.markup.example", {
                    cost: usd(EXAMPLE_COST_USD),
                    charged: usd(
                      (EXAMPLE_COST_USD * (BPS_PER_UNIT + exampleBps)) /
                        BPS_PER_UNIT,
                    ),
                    credits: format.number(
                      (EXAMPLE_COST_USD *
                        CREDITS_PER_USD *
                        (BPS_PER_UNIT + exampleBps)) /
                        BPS_PER_UNIT,
                    ),
                    strong: (chunks) => (
                      <strong className="font-semibold">{chunks}</strong>
                    ),
                  })}
                </p>
                <p>
                  {t.rich("aiPlatform.markup.margin", {
                    margin: usd((EXAMPLE_COST_USD * exampleBps) / BPS_PER_UNIT),
                    cost: usd(EXAMPLE_COST_USD),
                    strong: (chunks) => (
                      <strong className="font-semibold">{chunks}</strong>
                    ),
                  })}
                </p>
              </div>
            )}
            <p className="text-muted-foreground text-xs">
              {t("aiPlatform.markup.appliesNext")}
            </p>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}
