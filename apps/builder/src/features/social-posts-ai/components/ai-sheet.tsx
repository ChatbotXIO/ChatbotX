"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ChevronDownIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import {
  AI_TONES,
  type AiTone,
  useAiToneLabels,
} from "@/features/social-posts/hooks/use-ai-assist-labels"
import { PROVIDER_LABELS } from "@/features/social-posts/lib/composer-state"
import type { SheetVariant, useAiSheetRun } from "../hooks/use-ai-sheet-run"
import type { SheetAction, SheetIntent } from "../lib/ai-sheet-request"
import { AiChip } from "./ai-chip"
import { AiFailureAlert } from "./ai-failure-alert"
import { AiInUseLine } from "./ai-in-use-line"
import { AiSheetContent } from "./ai-sheet-content"

const TITLES = {
  better: "socialPostsAi.sheet.titleBetter",
  opening: "socialPostsAi.sheet.titleOpening",
  perChannel: "socialPostsAi.sheet.titlePerChannel",
} as const satisfies Record<SheetIntent, string>

const SKELETONS = [0, 1]
const QUICK_ACTIONS: { action: SheetAction; labelKey: string }[] = [
  { action: "again", labelKey: "socialPostsAi.sheet.again" },
  { action: "shorter", labelKey: "socialPostsAi.sheet.shorter" },
  { action: "playful", labelKey: "socialPostsAi.sheet.playful" },
  { action: "hashtags", labelKey: "socialPostsAi.sheet.hashtags" },
]

const Options = ({ run }: { run: ReturnType<typeof useAiSheetRun> }) => {
  const t = useTranslations()
  const toneLabels = useAiToneLabels()
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-2">
      <button
        aria-controls="ai-sheet-options"
        aria-expanded={open}
        className="flex min-h-8 pointer-coarse:min-h-11 w-full items-center justify-between rounded-lg text-start font-semibold text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => setOpen(!open)}
        type="button"
      >
        {t("socialPostsAi.sheet.options")}
        <ChevronDownIcon
          aria-hidden
          className={cn("size-4 transition-transform", open && "rotate-180")}
        />
      </button>
      {open ? (
        <div className="space-y-2" id="ai-sheet-options">
          <label className="flex min-h-8 pointer-coarse:min-h-11 items-center justify-between gap-3 text-sm">
            {t("composer.aiTone")}
            <select
              className="h-11 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onChange={(event) =>
                run.remember({
                  tone:
                    AI_TONES.find((item) => item === event.target.value) ??
                    undefined,
                })
              }
              value={run.tone ?? ""}
            >
              <option value="">{t("socialPostsAi.sheet.toneAuto")}</option>
              {AI_TONES.map((item: AiTone) => (
                <option key={item} value={item}>
                  {toneLabels[item]}
                </option>
              ))}
            </select>
          </label>
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the Switch renders the control */}
          <label className="flex min-h-8 pointer-coarse:min-h-11 items-center justify-between gap-3 text-sm">
            {t("composer.aiEmoji")}
            <Switch
              checked={run.emoji}
              onCheckedChange={(emoji) => run.remember({ emoji })}
            />
          </label>
        </div>
      ) : null}
    </div>
  )
}

const VersionText = ({ text }: { text: string }) => (
  <span className="whitespace-pre-wrap text-foreground text-sm leading-normal">
    {text}
  </span>
)

const Versions = ({ run }: { run: ReturnType<typeof useAiSheetRun> }) => {
  const { variants } = run
  // One text per channel is applied together: nothing to choose between.
  if (variants.some((variant) => variant.provider)) {
    return (
      <div className="space-y-2.5">
        {variants.map((variant) => (
          <div
            className="flex flex-col items-start gap-1 rounded-xl bg-primary/10 px-3.5 py-3"
            key={variant.provider ?? variant.text}
          >
            {variant.provider ? (
              <span className="font-semibold text-[11px] text-primary">
                {PROVIDER_LABELS[variant.provider]}
              </span>
            ) : null}
            <VersionText text={variant.text} />
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="space-y-2.5">
      {variants.map((variant, index) => (
        <button
          aria-pressed={index === run.selected}
          className={cn(
            "flex min-h-8 pointer-coarse:min-h-11 w-full cursor-pointer flex-col items-start gap-1 rounded-xl border-2 bg-primary/10 px-3.5 py-3 text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
            index === run.selected ? "border-primary" : "border-transparent",
          )}
          key={variant.text}
          onClick={() => run.select(index)}
          type="button"
        >
          <VersionText text={variant.text} />
        </button>
      ))}
    </div>
  )
}

/**
 * "Write it better": the seller's words, two versions to choose from (or one per
 * channel), quick changes and a collapsed Options. Nothing changes in the post
 * until "Use this version"; one bottom sheet on a phone, a centred dialog from `sm` up.
 */
export const AiSheet = ({
  onUse,
  replacesOwnText,
  run,
  stale,
  workspaceId,
}: {
  onUse: (variants: SheetVariant[]) => void
  /** A destination has words of its own that "Use this version" replaces too. */
  replacesOwnText: boolean
  run: ReturnType<typeof useAiSheetRun>
  /** The post's text changed since the sheet opened: its versions no longer fit. */
  stale: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const { session } = run
  const { variants } = run
  const perChannel = variants.some((variant) => variant.provider)
  const chosen = perChannel
    ? variants
    : variants.slice(run.selected, run.selected + 1)
  const hasResult = variants.length > 0
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          run.close()
        }
      }}
      open={session !== null}
    >
      <AiSheetContent className="sm:max-w-4xl">
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <DialogTitle className="font-bold text-xl leading-tight">
            {session ? t(TITLES[session.intent]) : null}
          </DialogTitle>
          <Button
            aria-label={t("socialPostsAi.sheet.close")}
            className="size-11 shrink-0"
            onClick={run.close}
            size="icon"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden />
          </Button>
          <DialogDescription className="sr-only">
            {t("socialPostsAi.sheet.description")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <h3 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
            {t("socialPostsAi.sheet.youWrote")}
          </h3>
          <p className="whitespace-pre-wrap text-sm leading-normal">
            {session?.text}
          </p>
        </div>
        {run.isPending ? (
          <div aria-busy="true" className="space-y-2.5">
            {SKELETONS.map((key) => (
              <Skeleton className="h-[72px] w-full rounded-xl" key={key} />
            ))}
          </div>
        ) : null}
        {run.error ? (
          <AiFailureAlert
            error={run.error}
            onRetry={run.retry}
            workspaceId={workspaceId}
          />
        ) : null}
        {hasResult && !run.isPending ? <Versions run={run} /> : null}
        <div className="flex flex-wrap gap-2">
          {QUICK_ACTIONS.filter(
            (item) =>
              !(
                (run.error && item.action === "again") ||
                (session?.intent === "opening" &&
                  (item.action === "shorter" || item.action === "playful")) ||
                (item.action === "hashtags" && perChannel)
              ),
          ).map((item) => (
            <AiChip
              disabled={run.isPending}
              key={item.action}
              onClick={() => run.quick(item.action)}
            >
              {t(item.labelKey)}
            </AiChip>
          ))}
        </div>
        <Options run={run} />
        <AiInUseLine task="write" workspaceId={workspaceId} />
        {replacesOwnText ? (
          <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[13px] text-amber-700 dark:text-amber-400">
            {t("socialPostsAi.sheet.replacesOwn")}
          </p>
        ) : null}
        {stale ? (
          <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[13px] text-amber-700 dark:text-amber-400">
            {t("socialPostsAi.sheet.stale")}
          </p>
        ) : null}
        {/* Long versions scroll under the actions: the main button is always in view. */}
        <div className="sticky -bottom-5 -mx-5 -mb-5 flex justify-end gap-2 border-t bg-popover px-5 py-3">
          <Button onClick={run.close} type="button" variant="outline">
            {t("socialPostsAi.sheet.keep")}
          </Button>
          <Button
            disabled={!hasResult || run.isPending || stale}
            onClick={() => onUse(chosen)}
            type="button"
          >
            {t("socialPostsAi.sheet.use")}
          </Button>
        </div>
      </AiSheetContent>
    </Dialog>
  )
}
