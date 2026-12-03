"use client"

import type { RoutingRolesSnapshot } from "@chatbotx.io/database/partials"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  InfoIcon,
  TriangleAlertIcon,
} from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { routingRoleLabel } from "@/features/integration-whatsapp/components/routing-roles-section"
import {
  MISSING_PREREQUISITE_KEYS,
  type RoutingReadiness,
  type RoutingVerification,
  resolveRoutingWarning,
} from "../lib/go-live"
import type { MetaLinks } from "../lib/meta-links"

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
    <span className="flex flex-col items-start gap-1">{children}</span>
  </li>
)

type RoleListProps = { roles: readonly string[] }

const RoleList = ({ roles }: RoleListProps) => {
  const t = useTranslations()
  return <>{roles.map((role) => routingRoleLabel(t, role)).join(", ")}</>
}

type RoutingReadinessPanelProps = {
  /** `undefined` while it loads, `null` when never checked. */
  snapshot: RoutingRolesSnapshot | null | undefined
  readiness: RoutingReadiness
  links: MetaLinks
}

/** Step 3, before turning on: the roles ChatbotX holds now, standby, and who gets no reply. */
export function RoutingReadinessPanel({
  snapshot,
  readiness,
  links,
}: RoutingReadinessPanelProps) {
  const t = useTranslations()
  const warning = resolveRoutingWarning(readiness)
  const roles = snapshot?.enabled ? snapshot.roles : []

  return (
    <div className="flex flex-col gap-2 rounded-md border px-3 py-2">
      <span className="font-medium text-xs">
        {t("metaBusinessAgent.goLive.routing.heading")}
      </span>
      <ul className="flex flex-col gap-2">
        {snapshot === undefined ? null : (
          <Line tone="ok">
            {roles.length > 0 ? (
              <span>
                {t("metaBusinessAgent.goLive.routing.answers")}{" "}
                <RoleList roles={roles} />
              </span>
            ) : (
              t("metaBusinessAgent.goLive.routing.noRoles")
            )}
          </Line>
        )}
        {snapshot?.enabled ? (
          <Line tone={snapshot.isStandby ? "ok" : "warn"}>
            {snapshot.isStandby ? (
              t("metaBusinessAgent.enable.visible")
            ) : (
              <>
                <span>
                  {t("metaBusinessAgent.enable.notVisible")}{" "}
                  <ExternalLink href={links.routing}>
                    {t("metaBusinessAgent.enable.turnOnVisibility")}
                  </ExternalLink>
                </span>
                <span className="text-muted-foreground text-xs">
                  {t("metaBusinessAgent.enable.routingPath")}
                </span>
              </>
            )}
          </Line>
        ) : null}
        {readiness.escalation === "held" ? (
          <Line tone="ok">
            {t("metaBusinessAgent.goLive.routing.escalationHeld")}
          </Line>
        ) : (
          <Line tone="warn">
            <span>
              {t("metaBusinessAgent.goLive.routing.escalationMissing")}{" "}
              <ExternalLink href={links.routing}>
                {t("metaBusinessAgent.goLive.routing.fix")}
              </ExternalLink>
            </span>
            <span className="text-muted-foreground text-xs">
              {t("metaBusinessAgent.enable.routingPath")}
            </span>
          </Line>
        )}
      </ul>
      <Alert variant="warning">
        <TriangleAlertIcon aria-hidden />
        <AlertDescription>
          {t(warning.messageKey, {
            reasons: warning.missing
              .map((item) => t(MISSING_PREREQUISITE_KEYS[item]))
              .join(", "),
          })}
        </AlertDescription>
      </Alert>
    </div>
  )
}

type VerificationPanelProps = {
  verification: RoutingVerification
  links: MetaLinks
}

/** Step 4, after turning on: what changed in the routing, generated from Meta's answer. */
export function VerificationPanel({
  verification,
  links,
}: VerificationPanelProps) {
  const t = useTranslations()
  if (verification.status === "notChecked") {
    return null
  }
  return (
    <div className="flex flex-col gap-1 rounded-md border px-3 py-2">
      <span className="font-medium text-xs">
        {t("metaBusinessAgent.goLive.verify.heading")}
      </span>
      {verification.status === "checking" ? (
        <span className="text-muted-foreground text-sm">
          {t("metaBusinessAgent.goLive.verify.checking")}
        </span>
      ) : null}
      {verification.status === "failed" ? (
        <div className="flex flex-col gap-1 text-sm" role="alert">
          <p className="text-destructive">
            {t("metaBusinessAgent.goLive.verify.failed")}
          </p>
          <p className="text-muted-foreground">
            {t("metaBusinessAgent.goLive.verify.failedWhy")}{" "}
            <ExternalLink href={links.routing}>
              {t("metaBusinessAgent.goLive.routing.fix")}
            </ExternalLink>
          </p>
          <span className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.enable.routingPath")}
          </span>
        </div>
      ) : null}
      {verification.status === "passed" ? (
        <ul className="flex flex-col gap-1 text-sm">
          {verification.lost !== null && verification.lost.length > 0 ? (
            <li>
              {t("metaBusinessAgent.goLive.verify.lost")}{" "}
              <RoleList roles={verification.lost} />
            </li>
          ) : null}
          <li>
            {verification.held.length > 0 ? (
              <>
                {t("metaBusinessAgent.goLive.verify.held")}{" "}
                <RoleList roles={verification.held} />
              </>
            ) : (
              t("metaBusinessAgent.goLive.verify.heldNone")
            )}
          </li>
        </ul>
      ) : null}
    </div>
  )
}

type EveryoneNoteProps = { isLocked: boolean; billingUrl: string }

/** Step 6: locked until routing was confirmed, then the payment note. */
export function EveryoneNote({ isLocked, billingUrl }: EveryoneNoteProps) {
  const t = useTranslations()
  if (isLocked) {
    return (
      <p className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-muted-foreground text-sm">
        <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t("metaBusinessAgent.goLive.everyone.locked")}
      </p>
    )
  }
  return (
    <p className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-muted-foreground text-sm">
      <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        {t("metaBusinessAgent.goLive.everyone.payment")}{" "}
        <ExternalLink href={billingUrl}>
          {t("metaBusinessAgent.goLive.everyone.openBilling")}
        </ExternalLink>
      </span>
    </p>
  )
}

type AddTestNumbersProps = { count: number | null; onOpen: () => void }

/** Step 2: how many test numbers there are, and the way to add them. */
export function AddTestNumbers({ count, onOpen }: AddTestNumbersProps) {
  const t = useTranslations()
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button onClick={onOpen} size="sm" type="button" variant="outline">
        {t("metaBusinessAgent.actions.addTestNumber")}
      </Button>
      {count === null ? null : (
        <span className="text-muted-foreground text-xs">
          {t("metaBusinessAgent.goLive.testNumbers.count", { count })}
        </span>
      )}
    </div>
  )
}
