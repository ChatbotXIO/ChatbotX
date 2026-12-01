"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { useMutation, useQuery } from "@tanstack/react-query"
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  InfoIcon,
  TriangleAlertIcon,
} from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import {
  getErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import type { MetaLinks } from "../lib/meta-links"

type EnableAgentDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  integrationWhatsappId: string
  /** Display form of the number; empty when unknown. */
  phoneNumber: string
  links: MetaLinks
}

/** What Meta still needs from the business, and where to do it. */
type FixLink = "billing" | "routing"

type RolloutBlocker = {
  messageKey: string
  fix: { link: FixLink; linkKey: string } | null
}

const ROLLOUT_BLOCKERS = {
  metaBusinessAgentPaymentRequired: {
    messageKey: "metaBusinessAgent.enable.payment",
    fix: {
      link: "billing",
      linkKey: "metaBusinessAgent.enable.addBilling",
    },
  },
  metaBusinessAgentRoutingSetupRequired: {
    messageKey: "metaBusinessAgent.enable.routing",
    fix: {
      link: "routing",
      linkKey: "metaBusinessAgent.enable.openBusinessSuite",
    },
  },
  metaBusinessAgentReviewRequired: {
    messageKey: "metaBusinessAgent.enable.review",
    fix: null,
  },
} as const satisfies Record<string, RolloutBlocker>

type BlockerCode = keyof typeof ROLLOUT_BLOCKERS

const isBlockerCode = (code: string | null): code is BlockerCode =>
  code !== null && Object.hasOwn(ROLLOUT_BLOCKERS, code)

const ExternalLink = ({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) => (
  <Link
    className="font-medium text-primary underline-offset-4 hover:underline"
    href={href}
    rel="noopener"
    target="_blank"
  >
    {children}
    <ExternalLinkIcon
      aria-hidden
      className="ml-1 inline size-3.5 align-text-bottom"
    />
  </Link>
)

type LineProps = { tone: "ok" | "warn"; children: ReactNode }

const Line = ({ tone, children }: LineProps) => (
  <li className="flex items-start gap-2 text-sm">
    {tone === "ok" ? (
      <CheckCircle2Icon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400"
      />
    ) : (
      <TriangleAlertIcon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400"
      />
    )}
    <span className="flex flex-col items-start gap-2">{children}</span>
  </li>
)

export function EnableAgentDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  integrationWhatsappId,
  phoneNumber,
  links,
}: EnableAgentDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [blocker, setBlocker] = useState<BlockerCode | null>(null)
  const roles = useQuery(
    orpc.integrationWhatsappAPIs.getWhatsappRoutingRolesAPI.queryOptions({
      enabled: open,
      input: { workspaceId, integrationWhatsappId },
    }),
  )
  // Nothing about visibility is claimed until Meta answered.
  const visibility = roles.data ? roles.data.isStandby : null

  const enable = useMutation(
    orpc.metaBusinessAgentAPIs.enable.mutationOptions({
      onSuccess: async () => {
        setBlocker(null)
        await invalidate("agent")
        toast.success(t("messages.savedSuccessfully"))
        onOpenChange(false)
      },
      // A rollout that Meta accepted but whose overview read failed still
      // changed the agent: the card must re-read the real status.
      onError: async (error) => {
        const code = getErrorCode(error)
        if (isBlockerCode(code)) {
          setBlocker(code)
        } else {
          toast.error(errorMessage(error))
        }
        await invalidate("agent")
      },
    }),
  )

  const blockerCopy = blocker ? ROLLOUT_BLOCKERS[blocker] : null

  return (
    <ConfirmDialog
      confirmLabel={t("metaBusinessAgent.status.goLive")}
      description={
        phoneNumber
          ? t.rich("metaBusinessAgent.enable.descriptionForNumber", {
              phoneNumber,
              phone: (chunks) => (
                <span className="whitespace-nowrap">{chunks}</span>
              ),
              strong: (chunks) => (
                <strong className="font-semibold text-foreground">
                  {chunks}
                </strong>
              ),
            })
          : t("metaBusinessAgent.enable.description")
      }
      isPending={enable.isPending}
      onConfirm={() => enable.mutate({ workspaceId, inboxId })}
      onOpenChange={(next) => {
        if (!next) {
          setBlocker(null)
        }
        onOpenChange(next)
      }}
      open={open}
      title={t("metaBusinessAgent.enable.title")}
    >
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col gap-2">
          <Line tone="ok">{t("metaBusinessAgent.enable.takeOver")}</Line>
          {visibility === true ? (
            <Line tone="ok">{t("metaBusinessAgent.enable.visible")}</Line>
          ) : null}
          {visibility === false ? (
            <Line tone="warn">
              <span>
                {t("metaBusinessAgent.enable.notVisible")}{" "}
                <ExternalLink href={links.routing}>
                  {t("metaBusinessAgent.enable.turnOnVisibility")}
                </ExternalLink>
              </span>
              <span className="text-muted-foreground text-xs">
                {t("metaBusinessAgent.enable.routingPath")}
              </span>
            </Line>
          ) : null}
          <Line tone="ok">{t("metaBusinessAgent.enable.pauses")}</Line>
        </ul>
        <p className="flex items-start gap-2 text-muted-foreground text-sm">
          <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{t("metaBusinessAgent.enable.billing")}</span>
        </p>
        {blockerCopy ? (
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>
              <p>
                {t(blockerCopy.messageKey)}{" "}
                {blockerCopy.fix ? (
                  <ExternalLink href={links[blockerCopy.fix.link]}>
                    {t(blockerCopy.fix.linkKey)}
                  </ExternalLink>
                ) : null}
              </p>
              {blockerCopy.fix?.link === "routing" ? (
                <span className="text-muted-foreground text-xs">
                  {t("metaBusinessAgent.enable.routingPath")}
                </span>
              ) : null}
              <p>{t("metaBusinessAgent.enable.afterFixing")}</p>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    </ConfirmDialog>
  )
}
