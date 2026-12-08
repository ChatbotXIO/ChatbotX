"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckIcon, Loader2Icon, TriangleAlertIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import type { GoLiveProgress } from "../hooks/use-go-live-progress"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import {
  getErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import {
  diffRoles,
  GO_LIVE_STEP_IDS,
  GO_LIVE_STEP_INDEX,
  type GoLiveStepId,
  isEveryoneUnlocked,
  type NextKind,
  type RoutingReadiness,
  resolveNextAction,
} from "../lib/go-live"
import type { MetaLinks } from "../lib/meta-links"
import type { SetupSummary } from "../lib/setup-rows"
import {
  AddTestNumbers,
  EveryoneNote,
  RoutingReadinessPanel,
  VerificationPanel,
} from "./go-live-step-panels"

type GoLiveStepsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  integrationWhatsappId: string
  /** Display form of the number; empty when unknown. */
  phoneNumber: string
  links: MetaLinks
  /** The agent is on (for test numbers or everyone). */
  isOn: boolean
  summary: SetupSummary | undefined
  progress: GoLiveProgress
  onOpenAudience: () => void
  onTryTestChat: () => void
}

type StepCopy = { titleKey: string; bodyKey: string }

const STEP_COPY = {
  testChat: {
    titleKey: "metaBusinessAgent.goLive.steps.testChat.title",
    bodyKey: "metaBusinessAgent.goLive.steps.testChat.body",
  },
  testNumbers: {
    titleKey: "metaBusinessAgent.goLive.steps.testNumbers.title",
    bodyKey: "metaBusinessAgent.goLive.steps.testNumbers.body",
  },
  routing: {
    titleKey: "metaBusinessAgent.goLive.steps.routing.title",
    bodyKey: "metaBusinessAgent.goLive.steps.routing.body",
  },
  turnOn: {
    titleKey: "metaBusinessAgent.goLive.steps.turnOn.title",
    bodyKey: "metaBusinessAgent.goLive.steps.turnOn.body",
  },
  testPhone: {
    titleKey: "metaBusinessAgent.goLive.steps.testPhone.title",
    bodyKey: "metaBusinessAgent.goLive.steps.testPhone.body",
  },
  everyone: {
    titleKey: "metaBusinessAgent.goLive.steps.everyone.title",
    bodyKey: "metaBusinessAgent.goLive.steps.everyone.body",
  },
  confirmReply: {
    titleKey: "metaBusinessAgent.goLive.steps.confirmReply.title",
    bodyKey: "metaBusinessAgent.goLive.steps.confirmReply.body",
  },
} as const satisfies Record<GoLiveStepId, StepCopy>

/** What Meta still needs from the business before the agent can be turned on. */
const BLOCKER_COPY = {
  metaBusinessAgentPaymentRequired: {
    messageKey: "metaBusinessAgent.enable.payment",
    fixLink: "billing",
    fixKey: "metaBusinessAgent.enable.addBilling",
  },
  metaBusinessAgentRoutingSetupRequired: {
    messageKey: "metaBusinessAgent.enable.routing",
    fixLink: "routing",
    fixKey: "metaBusinessAgent.enable.openBusinessSuite",
  },
  metaBusinessAgentReviewRequired: {
    messageKey: "metaBusinessAgent.enable.review",
    fixLink: null,
    fixKey: null,
  },
} as const satisfies Record<
  string,
  {
    messageKey: string
    fixLink: "billing" | "routing" | null
    fixKey: string | null
  }
>

const stepBadgeClass = (isDone: boolean, isCurrent: boolean): string => {
  if (isDone) {
    return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
  }
  return isCurrent
    ? "bg-primary text-primary-foreground"
    : "bg-muted text-muted-foreground"
}

type BlockerCode = keyof typeof BLOCKER_COPY

const isBlockerCode = (code: string | null): code is BlockerCode =>
  code !== null && Object.hasOwn(BLOCKER_COPY, code)

export function GoLiveStepsDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  integrationWhatsappId,
  phoneNumber,
  links,
  isOn,
  summary,
  progress,
  onOpenAudience,
  onTryTestChat,
}: GoLiveStepsDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const queryClient = useQueryClient()
  const [blocker, setBlocker] = useState<BlockerCode | null>(null)
  // The roles read before turning on; `null` when no genuine snapshot exists.
  const rolesBefore = useRef<readonly string[] | null>(null)
  const { step, verification, goTo, setVerification } = progress
  const stepId = GO_LIVE_STEP_IDS[step] ?? GO_LIVE_STEP_IDS[0]
  const ids = { workspaceId, inboxId }
  const rolesInput = { workspaceId, integrationWhatsappId }

  const roles = useQuery(
    orpc.integrationWhatsappAPIs.getWhatsappRoutingRolesAPI.queryOptions({
      enabled: open && step >= GO_LIVE_STEP_INDEX.routing,
      input: rolesInput,
    }),
  )

  const testNumbers = summary?.testNumbers
  const testNumberCount =
    testNumbers?.state === "ready" ? testNumbers.count : null
  const readiness: RoutingReadiness = {
    escalation: ((): RoutingReadiness["escalation"] => {
      if (!roles.data?.enabled) {
        return roles.data === undefined ? "unknown" : "missing"
      }
      return roles.data.roles.includes("escalation") ? "held" : "missing"
    })(),
    monitoring:
      summary?.noReplySeen.state === "ready" &&
      summary.noReplySeen.monitoring === "available"
        ? "available"
        : "unavailable",
    testList: testNumbers?.state === "ready" ? "readable" : "unreadable",
  }

  const sync = useMutation(
    orpc.integrationWhatsappAPIs.syncWhatsappRoutingRolesAPI.mutationOptions({
      onMutate: () => setVerification({ status: "checking" }),
      onSuccess: async (snapshot) => {
        setVerification({
          status: "passed",
          ...diffRoles(rolesBefore.current, snapshot.roles),
        })
        await queryClient.invalidateQueries({
          queryKey:
            orpc.integrationWhatsappAPIs.getWhatsappRoutingRolesAPI.key(),
        })
      },
      onError: () => setVerification({ status: "failed" }),
    }),
  )

  // Turning the agent off ends that cycle: its "before" snapshot is stale.
  useEffect(() => {
    if (!isOn) {
      rolesBefore.current = null
    }
  }, [isOn])

  const verify = () => sync.mutate(rolesInput)

  const enable = useMutation(
    orpc.metaBusinessAgentAPIs.enable.mutationOptions({
      onSuccess: async () => {
        setBlocker(null)
        await invalidate("audience")
        verify()
      },
      // Meta may have accepted the change before the read failed.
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

  const everyone = useMutation(
    orpc.metaBusinessAgentAPIs.updateAudience.mutationOptions({
      onSuccess: async () => {
        await invalidate("audience")
        toast.success(t("messages.savedSuccessfully"))
        goTo(step + 1)
      },
      onError: async (error) => {
        const code = getErrorCode(error)
        // Meta refuses "everyone" without a payment method: say so with the fix, not as a toast.
        if (isBlockerCode(code)) {
          setBlocker(code)
        } else {
          toast.error(errorMessage(error))
        }
        await invalidate("audience")
      },
    }),
  )

  const next = resolveNextAction(stepId, {
    isOn,
    verification,
    testNumberCount,
  })
  const isPending = enable.isPending || everyone.isPending
  // Turning on needs the roles read first: they are the "before" of the change.
  const isWaitingForRoles =
    next.kind === "turnOn" && (roles.isPending || roles.isFetching)

  const run: Record<NextKind, () => void> = {
    advance: () => goTo(step + 1),
    turnOn: () => {
      rolesBefore.current = roles.data?.enabled ? roles.data.roles : null
      enable.mutate({ ...ids, audience: "testNumbersOnly" })
    },
    verify,
    answerEveryone: () => everyone.mutate({ ...ids, audience: "everyone" }),
    finish: () => onOpenChange(false),
  }

  const blockerCopy = blocker ? BLOCKER_COPY[blocker] : null

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setBlocker(null)
        }
        onOpenChange(nextOpen)
      }}
      open={open}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("metaBusinessAgent.goLive.title")}</DialogTitle>
          <DialogDescription>
            {t("metaBusinessAgent.goLive.description")}
          </DialogDescription>
        </DialogHeader>
        <ol className="flex flex-col gap-3">
          {GO_LIVE_STEP_IDS.map((id, index) => {
            const isDone = index < step
            const isCurrent = index === step
            return (
              <li className="flex items-start gap-3" key={id}>
                <span
                  className={`flex size-6 shrink-0 items-center justify-center rounded-full font-semibold text-xs ${stepBadgeClass(isDone, isCurrent)}`}
                >
                  {isDone ? (
                    <CheckIcon aria-hidden className="size-3.5" />
                  ) : (
                    index + 1
                  )}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <span
                    aria-current={isCurrent ? "step" : undefined}
                    className={`text-sm ${isCurrent ? "font-semibold" : "text-muted-foreground"}`}
                  >
                    {t(STEP_COPY[id].titleKey)}
                  </span>
                  {isCurrent ? (
                    <>
                      <p className="whitespace-pre-line text-muted-foreground text-sm">
                        {t(STEP_COPY[id].bodyKey, { phoneNumber })}
                      </p>
                      {id === "testChat" ? (
                        <div>
                          <Button
                            onClick={() => {
                              onOpenChange(false)
                              onTryTestChat()
                            }}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            {t("metaBusinessAgent.actions.tryTestChat")}
                          </Button>
                        </div>
                      ) : null}
                      {id === "testNumbers" ? (
                        <AddTestNumbers
                          count={testNumberCount}
                          onOpen={onOpenAudience}
                        />
                      ) : null}
                      {id === "routing" ? (
                        <RoutingReadinessPanel
                          links={links}
                          readiness={readiness}
                          snapshot={roles.data}
                        />
                      ) : null}
                      {id === "turnOn" ? (
                        <VerificationPanel
                          links={links}
                          verification={verification}
                        />
                      ) : null}
                      {id === "everyone" ? (
                        <EveryoneNote
                          billingUrl={links.billing}
                          isLocked={!isEveryoneUnlocked(isOn, verification)}
                        />
                      ) : null}
                    </>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ol>
        {blockerCopy ? (
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>
              <p>
                {t(blockerCopy.messageKey)}{" "}
                {blockerCopy.fixLink ? (
                  <Link
                    className="font-medium text-primary underline-offset-4 hover:underline"
                    href={links[blockerCopy.fixLink]}
                    rel="noopener"
                    target="_blank"
                  >
                    {t(blockerCopy.fixKey)}
                  </Link>
                ) : null}
              </p>
              <p>
                {t("metaBusinessAgent.enable.afterFixing", {
                  action: t(next.labelKey),
                })}
              </p>
            </AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button
            disabled={step === 0 || isPending}
            onClick={() => goTo(step - 1)}
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.goLive.back")}
          </Button>
          <Button
            disabled={next.isDisabled || isPending || isWaitingForRoles}
            onClick={run[next.kind]}
            type="button"
          >
            {isPending ? (
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
            ) : null}
            {t(next.labelKey)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
