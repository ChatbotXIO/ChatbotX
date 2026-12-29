"use client"

import type { IntegrationType } from "@chatbotx.io/database/partials"
import { CONNECT_LINK_BUNDLE_NAME_MAX_LENGTH } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery } from "@tanstack/react-query"
import { ArrowLeftIcon, CopyIcon, Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { useClipboard } from "@/hooks/use-clipboard"
import { orpc } from "@/lib/orpc/query"
import { relativeToNow } from "../lib/relative-to-now"
import {
  useInvalidateConnectLinks,
  useReportConnectLinkError,
} from "../lib/use-connect-link-feedback"
import { useConnectLinkProviderLabel } from "../lib/use-provider-label"
import type { ConnectLinkBundlePrivateDetail } from "../schema/bundle-private"
import { NewLinkButton, TurnOffLinkButton } from "./connect-link-actions"

type ConnectLinkDetailProps = {
  workspaceId: string
  linkId: string
  onBack: () => void
}

/**
 * Channels to show: everything connectable now, the offered ones that still
 * need setting up (shown disabled, with the reason), then the ones still on
 * the link that are neither (so they can be removed).
 */
const channelOptions = (link: ConnectLinkBundlePrivateDetail) => [
  ...link.connectableProviders,
  ...link.notSetUpProviders,
  ...link.providers.filter(
    (provider) =>
      !(
        link.connectableProviders.includes(provider) ||
        link.notSetUpProviders.includes(provider)
      ),
  ),
]

/** The name saves when the field is left or Enter is pressed, never on every keystroke. */
function LinkNameField({
  value,
  disabled,
  onCommit,
}: {
  value: string
  disabled: boolean
  onCommit: (name: string) => void
}) {
  const tCommon = useTranslations()
  const [draft, setDraft] = useState(value)
  const commit = () => {
    const name = draft.trim()
    if (!name) {
      setDraft(value)
      return
    }
    if (name !== value) {
      onCommit(name)
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="connect-link-name">{tCommon("fields.name.label")}</Label>
      <Input
        disabled={disabled}
        id="connect-link-name"
        maxLength={CONNECT_LINK_BUNDLE_NAME_MAX_LENGTH}
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur()
          }
        }}
        value={draft}
      />
    </div>
  )
}

function ChannelCheckboxes({
  link,
  isSaving,
  onChange,
}: {
  link: ConnectLinkBundlePrivateDetail
  isSaving: boolean
  onChange: (providers: IntegrationType[]) => void
}) {
  const t = useTranslations("connectLinkDialog")
  const providerLabel = useConnectLinkProviderLabel()
  const isActive = link.status === "active"
  const isLastTicked = link.providers.length === 1

  const toggle = (provider: IntegrationType, ticked: boolean) => {
    if (isSaving || (!ticked && isLastTicked)) {
      return
    }
    onChange(
      channelOptions(link).filter((option) =>
        option === provider ? ticked : link.providers.includes(option),
      ),
    )
  }

  return (
    <fieldset className="flex flex-col gap-2" disabled={!isActive}>
      <legend className="font-medium text-sm">{t("channelsTitle")}</legend>
      <p className="text-muted-foreground text-sm">
        {isLastTicked ? t("channelsLastHint") : t("channelsHint")}
      </p>
      <ul className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        {channelOptions(link).map((provider) => {
          const isTicked = link.providers.includes(provider)
          const isUnavailable = link.unavailableProviders.includes(provider)
          // A channel that cannot be connected yet cannot be added, but one already on the link can still be removed.
          const needsSetUp =
            !isTicked && link.notSetUpProviders.includes(provider)
          const isLocked = isTicked && isLastTicked
          return (
            <li key={provider}>
              <Label className="flex min-h-9 items-start gap-3 py-1.5 font-normal text-sm">
                <Checkbox
                  checked={isTicked}
                  className="mt-0.5"
                  disabled={!isActive || isSaving || isLocked || needsSetUp}
                  onCheckedChange={(next) => toggle(provider, next)}
                />
                <span className="flex min-w-0 flex-col">
                  {providerLabel(provider)}
                  {needsSetUp || isUnavailable ? (
                    <span className="text-muted-foreground text-xs">
                      {t(needsSetUp ? "channelNotSetUp" : "channelUnavailable")}
                    </span>
                  ) : null}
                </span>
              </Label>
            </li>
          )
        })}
      </ul>
    </fieldset>
  )
}

function ConnectLinkDetailBody({
  workspaceId,
  link,
  onBack,
}: {
  workspaceId: string
  link: ConnectLinkBundlePrivateDetail
  onBack: () => void
}) {
  const t = useTranslations("connectLinkDialog")
  const tCommon = useTranslations()
  const format = useFormatter()
  const { handleCopy } = useClipboard()
  const invalidate = useInvalidateConnectLinks()
  const reportError = useReportConnectLinkError()
  const isActive = link.status === "active"

  // Returning the refetch keeps the save "pending" until the new revision is
  // on screen, so a quick second click cannot send the old one.
  const update = useMutation(
    orpc.connectLinkBundlesAPI.update.mutationOptions({
      onSuccess: () => invalidate(),
      onError: reportError,
    }),
  )
  const save = (changes: { name?: string; providers?: IntegrationType[] }) =>
    update.mutate({
      workspaceId,
      id: link.id,
      expectedRevision: link.revision,
      ...changes,
    })
  // While a channel change saves, show what was just ticked.
  const shown: ConnectLinkBundlePrivateDetail = {
    ...link,
    providers:
      (update.isPending && update.variables?.providers) || link.providers,
  }

  return (
    <div className="flex flex-col gap-5">
      <Button
        className="-ms-2 self-start"
        onClick={onBack}
        size="sm"
        type="button"
        variant="ghost"
      >
        <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
        {t("allLinks")}
      </Button>

      {isActive ? null : (
        <p className="rounded-lg border bg-muted/50 p-3 text-sm" role="status">
          {t(
            link.status === "expired"
              ? "statusExpiredNotice"
              : "statusTurnedOffNotice",
          )}
        </p>
      )}

      <LinkNameField
        disabled={!isActive || update.isPending}
        key={link.name}
        onCommit={(name) => save({ name })}
        value={link.name}
      />

      {link.url ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor="connect-link-url">{t("linkLabel")}</Label>
          <div className="flex items-center gap-2">
            <Input
              className="font-mono text-sm"
              id="connect-link-url"
              onFocus={(event) => event.currentTarget.select()}
              readOnly
              value={link.url}
            />
            <Button
              onClick={() => link.url && handleCopy(link.url)}
              type="button"
            >
              <CopyIcon aria-hidden />
              {tCommon("actions.copy")}
            </Button>
          </div>
        </div>
      ) : null}

      <p className="text-muted-foreground text-sm">
        {t("lastOpened")}{" "}
        <span className="font-medium text-foreground">
          {link.lastOpenedAt
            ? relativeToNow(format, link.lastOpenedAt)
            : t("never")}
        </span>
        {isActive ? (
          <>
            {" · "}
            {link.expiresAt
              ? t("validUntil", {
                  date: format.dateTime(new Date(link.expiresAt), {
                    dateStyle: "medium",
                  }),
                })
              : t("noExpiry")}
          </>
        ) : null}
      </p>

      <ChannelCheckboxes
        isSaving={update.isPending}
        link={shown}
        onChange={(providers) => save({ providers })}
      />

      {isActive ? (
        <div className="flex flex-wrap items-center gap-2">
          <NewLinkButton
            disabled={update.isPending}
            link={link}
            workspaceId={workspaceId}
          />
          <TurnOffLinkButton
            disabled={update.isPending}
            link={link}
            onTurnedOff={onBack}
            workspaceId={workspaceId}
          />
          {update.isPending ? (
            <span
              className="ms-auto flex items-center gap-1.5 text-muted-foreground text-sm"
              role="status"
            >
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
              {t("saving")}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function ConnectLinkDetail({
  workspaceId,
  linkId,
  onBack,
}: ConnectLinkDetailProps) {
  const t = useTranslations("connectLinkDialog")
  const tCommon = useTranslations()
  const detail = useQuery(
    orpc.connectLinkBundlesAPI.get.queryOptions({
      input: { workspaceId, id: linkId },
    }),
  )

  if (detail.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-4">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  }

  if (!detail.data) {
    return (
      <div className="flex flex-col items-start gap-3" role="alert">
        <p className="text-sm">{t("detailError")}</p>
        <div className="flex gap-2">
          <Button onClick={onBack} size="sm" type="button" variant="outline">
            {t("allLinks")}
          </Button>
          <Button
            onClick={() => detail.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {tCommon("actions.retry")}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <ConnectLinkDetailBody
      link={detail.data}
      onBack={onBack}
      workspaceId={workspaceId}
    />
  )
}
