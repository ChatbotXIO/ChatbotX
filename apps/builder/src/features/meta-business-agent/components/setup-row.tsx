"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { ExternalLinkIcon, Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { SUCCESS_PILL_CLASS, WARNING_PILL_CLASS } from "../lib/pill-classes"
import type { RowSpec, RowTone } from "../lib/setup-rows"
import { OptionalBadge } from "./optional-badge"

type PillStyle = {
  className: string | undefined
  variant: "secondary" | "destructive" | undefined
}

const PILL_BY_TONE = {
  success: { className: SUCCESS_PILL_CLASS, variant: undefined },
  warning: { className: WARNING_PILL_CLASS, variant: undefined },
  neutral: { className: undefined, variant: "secondary" },
  destructive: { className: undefined, variant: "destructive" },
} as const satisfies Record<RowTone, PillStyle>

type RowActionKind = RowSpec["actions"][number]["kind"]

type SetupRowProps = {
  spec: RowSpec
  inboxUrl: string
  /** Where each `metaLink` of a row leads. */
  metaLinks: Record<NonNullable<RowSpec["metaLink"]>["target"], string>
  onAction: (kind: RowActionKind) => void
}

/** One line of the setup sections: a status pill, a title and summary, and its buttons. */
export function SetupRow({
  spec,
  inboxUrl,
  metaLinks,
  onAction,
}: SetupRowProps) {
  const t = useTranslations()
  const pill = PILL_BY_TONE[spec.tone]

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t py-3 first:border-t-0">
      {spec.pill === null ? (
        <Skeleton className="h-5 w-16 shrink-0" />
      ) : (
        <Badge
          className={`shrink-0 ${pill.className ?? ""}`}
          variant={pill.variant}
        >
          {spec.pill}
        </Badge>
      )}
      <div className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-sm">
          {spec.id === "connections" ? (
            <Button
              className="h-auto min-w-0 max-w-full shrink whitespace-normal p-0 text-start font-medium text-sm"
              onClick={() => onAction("open")}
              type="button"
              variant="link"
            >
              {t(spec.titleKey)}
            </Button>
          ) : (
            t(spec.titleKey)
          )}
          {spec.isOptional ? <OptionalBadge /> : null}
        </span>
        {spec.summary === null ? (
          <Skeleton className="mt-1 h-4 w-48 max-w-full" />
        ) : (
          <span className="break-words text-muted-foreground text-xs">
            {spec.summary}
          </span>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {spec.hasInboxLink ? (
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={inboxUrl}
          >
            {t("metaBusinessAgent.setup.noReply.openInbox")}
          </Link>
        ) : null}
        {spec.metaLink ? (
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={metaLinks[spec.metaLink.target]}
            rel="noopener"
            target="_blank"
          >
            {t(spec.metaLink.labelKey)}
            <ExternalLinkIcon aria-hidden className="size-3.5" />
          </Link>
        ) : null}
        {spec.actions.map((action) => (
          <Button
            disabled={action.isDisabled}
            key={action.labelKey}
            onClick={() => onAction(action.kind)}
            size="sm"
            type="button"
            variant="outline"
          >
            {action.isBusy ? (
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
            ) : null}
            {t(action.labelKey)}
          </Button>
        ))}
      </div>
    </li>
  )
}
