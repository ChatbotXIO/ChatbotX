"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ChevronLeftIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { TOUCH_HEIGHT } from "@/features/social-posts/lib/segment-styles"
import type { GuidedStep } from "../lib/guided-flow-state"

const STEPS = [1, 2, 3, 4, 5] as const satisfies readonly GuidedStep[]

type AiStepHeaderProps = {
  step: GuidedStep
  onBack: () => void
  /** Saves the draft and leaves the flow; absent when there is nothing to keep yet. */
  onSaveDraft?: () => void
  /** Replaces the "Save as draft" button (the review step offers "Edit more"). */
  trailing?: ReactNode
}

export const AiStepHeader = ({
  step,
  onBack,
  onSaveDraft,
  trailing,
}: AiStepHeaderProps) => {
  const t = useTranslations()
  return (
    <div className="flex flex-col gap-2.5 px-5 pt-3 pb-2">
      <div className="flex items-center justify-between gap-2">
        {/* Step 1 has nothing before it; from md up the step list goes back. */}
        {step === 1 ? (
          <span
            aria-hidden
            className="pointer-coarse:size-11 size-8 md:hidden"
          />
        ) : (
          <Button
            aria-label={t("actions.back")}
            className="pointer-coarse:size-11 md:invisible"
            onClick={onBack}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <ChevronLeftIcon aria-hidden className="size-5 rtl:rotate-180" />
          </Button>
        )}
        {/* From md up the step list on the left says where you are. */}
        <span className="font-medium text-[13px] text-muted-foreground md:hidden">
          {t("socialPostsAi.stepOf", { step, total: STEPS.length })}
        </span>
        {trailing ??
          (onSaveDraft ? (
            <Button
              className={TOUCH_HEIGHT}
              onClick={onSaveDraft}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.saveAsDraft")}
            </Button>
          ) : (
            <span aria-hidden />
          ))}
      </div>
      <div className="flex gap-1 md:hidden">
        {STEPS.map((segment) => (
          <i
            className={cn(
              "h-1 flex-1 rounded-full",
              segment <= step ? "bg-primary" : "bg-border",
            )}
            data-slot="step-segment"
            key={segment}
          />
        ))}
      </div>
    </div>
  )
}
