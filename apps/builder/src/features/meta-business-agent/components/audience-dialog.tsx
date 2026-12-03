"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  RadioGroup,
  RadioGroupItem,
} from "@chatbotx.io/ui/components/ui/radio-group"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery } from "@tanstack/react-query"
import { ExternalLinkIcon, Trash2Icon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import type { z } from "zod"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import {
  getErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import { formatDisplayPhone } from "../lib/format-display-phone"
import type { MetaLinks } from "../lib/meta-links"
import type { audienceResource, audienceSchema } from "../schema/audience"
import {
  ConfirmRemoveDialog,
  type RemovalTarget,
} from "./confirm-remove-dialog"

type AudienceDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  canManage: boolean
  /**
   * The agent is on but its routing was not checked yet: "Everyone" must go
   * through the same check as the go-live steps (`isEveryoneUnlocked`).
   */
  isEveryoneLocked: boolean
  links: Pick<MetaLinks, "billing">
  /** Opens the go-live steps where the routing is checked. */
  onCheckRouting: () => void
}

type Audience = z.infer<typeof audienceSchema>
type TestNumber = z.infer<typeof audienceResource>["testNumbers"][number]

const AUDIENCE_COPY = {
  testNumbersOnly: {
    label: "metaBusinessAgent.audience.testNumbersOnly",
    hint: "metaBusinessAgent.audience.testNumbersOnlyHint",
  },
  everyone: {
    label: "metaBusinessAgent.audience.everyone",
    hint: "metaBusinessAgent.audience.everyoneHint",
  },
} as const satisfies Record<Audience, { label: string; hint: string }>

const AUDIENCE_ORDER = [
  "testNumbersOnly",
  "everyone",
] as const satisfies readonly Audience[]

const isAudience = (value: unknown): value is Audience =>
  AUDIENCE_ORDER.some((audience) => audience === value)

/** Who the AI answers, and the phone numbers it answers while that is "test numbers only". */
export function AudienceDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  canManage,
  isEveryoneLocked,
  links,
  onCheckRouting,
}: AudienceDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [staged, setStaged] = useState<Audience | null>(null)
  const [phone, setPhone] = useState("")
  const [info, setInfo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<RemovalTarget | null>(null)
  const [isPaymentError, setIsPaymentError] = useState(false)

  const audience = useQuery(
    orpc.metaBusinessAgentAPIs.getAudience.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
    }),
  )
  const displayOf = (entry: TestNumber) =>
    entry.phoneNumber
      ? formatDisplayPhone(entry.phoneNumber)
      : t("metaBusinessAgent.audience.noPhoneNumber")
  const reportFailure = async (failure: Error) => {
    setInfo(null)
    setError(errorMessage(failure))
    setIsPaymentError(
      getErrorCode(failure) === "metaBusinessAgentPaymentRequired",
    )
    // The change may have reached Meta even though the call failed.
    await invalidate("audience")
  }
  const updateAudience = useMutation({
    ...orpc.metaBusinessAgentAPIs.updateAudience.mutationOptions(),
    onSuccess: async () => {
      await invalidate("audience")
      toast.success(t("messages.savedSuccessfully"))
      setStaged(null)
      onOpenChange(false)
    },
    onError: reportFailure,
  })
  const addTestNumber = useMutation({
    ...orpc.metaBusinessAgentAPIs.addTestNumber.mutationOptions(),
    onSuccess: async (added) => {
      await invalidate("audience")
      setError(null)
      setPhone("")
      setInfo(
        added.alreadyPresent
          ? t("metaBusinessAgent.audience.alreadyPresent", {
              phone: displayOf(added.testNumber),
            })
          : null,
      )
    },
    onError: reportFailure,
  })
  const removeTestNumber = useMutation({
    ...orpc.metaBusinessAgentAPIs.removeTestNumber.mutationOptions(),
    onSuccess: async () => {
      await invalidate("audience")
      setError(null)
      setInfo(null)
    },
    onError: reportFailure,
  })

  const isBusy =
    updateAudience.isPending ||
    addTestNumber.isPending ||
    removeTestNumber.isPending
  const data = audience.data
  const chosen = staged ?? data?.audience ?? null
  // Already answering everyone is not a change: only a switch to it is locked.
  const isEveryoneBlocked = isEveryoneLocked && data?.audience !== "everyone"
  const isFull = data ? data.testNumbers.length >= data.maxTestNumbers : false
  const canAdd = phone.trim().length > 0 && !isFull && !isBusy
  const canSave = staged !== null && staged !== data?.audience && !isBusy

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setStaged(null)
      setPhone("")
      setInfo(null)
      setError(null)
      setIsPaymentError(false)
    }
    onOpenChange(next)
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("metaBusinessAgent.audience.title")}</DialogTitle>
          <DialogDescription>
            {t("metaBusinessAgent.audience.description")}
          </DialogDescription>
        </DialogHeader>
        {audience.isPending ? <Skeleton className="h-48 w-full" /> : null}
        {audience.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(audience.error)}
          </p>
        ) : null}
        {data && chosen ? (
          <>
            {canManage ? (
              <section className="space-y-2">
                <Label id="mba-audience-label">
                  {t("metaBusinessAgent.audience.answer")}
                </Label>
                <RadioGroup
                  aria-labelledby="mba-audience-label"
                  disabled={isBusy}
                  onValueChange={(value) => {
                    if (isAudience(value)) {
                      setStaged(value)
                    }
                  }}
                  value={chosen}
                >
                  {AUDIENCE_ORDER.map((option) => (
                    <div className="flex items-start gap-2" key={option}>
                      <RadioGroupItem
                        className="mt-0.5"
                        disabled={option === "everyone" && isEveryoneBlocked}
                        id={`mba-audience-${option}`}
                        value={option}
                      />
                      <Label
                        className="flex-col items-start gap-0.5 font-normal"
                        htmlFor={`mba-audience-${option}`}
                      >
                        <span className="font-medium">
                          {t(AUDIENCE_COPY[option].label)}
                        </span>
                        <span className="text-muted-foreground text-xs">
                          {t(AUDIENCE_COPY[option].hint)}
                        </span>
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
                {isEveryoneBlocked ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                    <span className="text-muted-foreground">
                      {t("metaBusinessAgent.audience.everyoneLocked")}
                    </span>
                    <Button
                      onClick={() => {
                        handleOpenChange(false)
                        onCheckRouting()
                      }}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {t("metaBusinessAgent.goLive.next.checkRouting")}
                    </Button>
                  </div>
                ) : null}
              </section>
            ) : (
              <p className="text-sm">
                <span className="font-medium">
                  {t("metaBusinessAgent.audience.answer")}
                </span>{" "}
                {t(AUDIENCE_COPY[chosen].label)}
              </p>
            )}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-medium text-sm">
                  {t("metaBusinessAgent.audience.testNumbers")}
                </h3>
                <span className="text-muted-foreground text-xs">
                  {t("metaBusinessAgent.audience.count", {
                    count: data.testNumbers.length,
                    max: data.maxTestNumbers,
                  })}
                </span>
              </div>
              <ul className="space-y-1">
                {data.testNumbers.map((entry) => (
                  <li
                    className="flex items-center gap-2 rounded-md border px-2 py-1.5"
                    key={entry.id}
                  >
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {displayOf(entry)}
                    </span>
                    {canManage ? (
                      <Button
                        aria-label={t("metaBusinessAgent.audience.remove", {
                          phone: displayOf(entry),
                        })}
                        disabled={isBusy}
                        onClick={() =>
                          setRemoving({ id: entry.id, name: displayOf(entry) })
                        }
                        size="icon"
                        type="button"
                        variant="ghost"
                      >
                        <Trash2Icon />
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              {canManage ? (
                <form
                  className="space-y-1"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (canAdd) {
                      setInfo(null)
                      setError(null)
                      addTestNumber.mutate({
                        workspaceId,
                        inboxId,
                        phoneNumber: phone.trim(),
                      })
                    }
                  }}
                >
                  <Label htmlFor="mba-audience-phone">
                    {t("metaBusinessAgent.audience.addNumber")}
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      autoComplete="off"
                      disabled={isFull || isBusy}
                      id="mba-audience-phone"
                      inputMode="tel"
                      onChange={(event) => setPhone(event.target.value)}
                      value={phone}
                    />
                    <Button disabled={!canAdd} type="submit">
                      {t("actions.add")}
                    </Button>
                  </div>
                  <p className="text-muted-foreground text-xs">
                    {isFull
                      ? t("metaBusinessAgent.audience.full")
                      : t("metaBusinessAgent.audience.addNumberHint")}
                  </p>
                </form>
              ) : null}
            </section>
            {canManage ? null : (
              <p className="text-muted-foreground text-xs">
                {t("metaBusinessAgent.adminOnly")}
              </p>
            )}
          </>
        ) : null}
        {info ? (
          <p className="text-muted-foreground text-sm" role="status">
            {info}
          </p>
        ) : null}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
            {isPaymentError ? (
              <>
                {" "}
                <Link
                  className="font-medium underline underline-offset-4"
                  href={links.billing}
                  rel="noopener"
                  target="_blank"
                >
                  {t("metaBusinessAgent.enable.addBilling")}
                  <ExternalLinkIcon
                    aria-hidden
                    className="ml-1 inline size-3.5 align-text-bottom"
                  />
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
        <ConfirmRemoveDialog
          onClose={() => setRemoving(null)}
          onConfirm={(testNumberId) =>
            removeTestNumber.mutate({ workspaceId, inboxId, testNumberId })
          }
          target={removing}
        />
        <DialogFooter>
          <Button
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="outline"
          >
            {canManage ? t("actions.cancel") : t("metaBusinessAgent.done")}
          </Button>
          {canManage ? (
            <Button
              disabled={!canSave}
              onClick={() => {
                if (staged) {
                  setError(null)
                  updateAudience.mutate({
                    workspaceId,
                    inboxId,
                    audience: staged,
                  })
                }
              }}
              type="button"
            >
              {t("actions.save")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
