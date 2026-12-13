"use client"

import type { OrderAdSignalsView } from "@chatbotx.io/business"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type ReactNode, useState } from "react"
import { toast } from "sonner"
import { useInvalidateGoogleAds } from "@/features/integration-google-ads/hooks/use-invalidate-google-ads"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { updateOrderAdSignalsAction } from "../actions/update-ad-signals.action"
import type { UpdateOrderAdSignalsRequest } from "../schema/ad-signals"

type AdSignalsState = {
  meta: boolean
  googleAds: boolean
  googleConversionActionId: string | null
  tiktok: boolean
  tiktokSendAllOrders: boolean
}

const stateOf = (view: OrderAdSignalsView): AdSignalsState => ({
  meta: view.meta.enabled,
  googleAds: view.googleAds.enabled,
  googleConversionActionId:
    view.googleAds.conversionActionId ??
    view.googleAds.suggestedConversionActionId,
  tiktok: view.tiktok.enabled,
  tiktokSendAllOrders: view.tiktok.sendAllOrders,
})

/** Only the platforms the member changed, so a platform left alone keeps its permission check out of the way. */
const changesOf = (
  saved: AdSignalsState,
  next: AdSignalsState,
): UpdateOrderAdSignalsRequest => ({
  ...(next.meta === saved.meta ? {} : { meta: { enabled: next.meta } }),
  ...(next.googleAds === saved.googleAds &&
  next.googleConversionActionId === saved.googleConversionActionId
    ? {}
    : {
        googleAds: {
          enabled: next.googleAds,
          conversionActionId: next.googleConversionActionId,
        },
      }),
  ...(next.tiktok === saved.tiktok &&
  next.tiktokSendAllOrders === saved.tiktokSendAllOrders
    ? {}
    : {
        tiktok: {
          enabled: next.tiktok,
          sendAllOrders: next.tiktokSendAllOrders,
        },
      }),
})

/** One platform: its name and state, the switch, and what it sends. */
function PlatformRow({
  title,
  status,
  description,
  control,
  children,
}: {
  title: string
  status: ReactNode
  description: string
  control: ReactNode
  children?: ReactNode
}) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-3 pt-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-semibold text-sm">{title}</p>
              {status}
            </div>
            <p className="text-muted-foreground text-sm">{description}</p>
          </div>
          {control}
        </div>
        {children}
      </CardContent>
    </Card>
  )
}

function ConnectLink({ href, label }: { href: string; label: string }) {
  return (
    <Link className="text-primary text-sm underline" href={href}>
      {label}
    </Link>
  )
}

/**
 * Store settings → Report orders to ads: which ad platforms hear of a
 * member's confirmed, paid Inbox order, each once. A platform that is not
 * connected cannot be switched on and links to where it is connected. The
 * same change as `ecommerceSettings.updateAdSignals`.
 */
export function AdSignalsSettingsForm({
  workspaceId,
  adSignals,
}: {
  workspaceId: string
  adSignals: OrderAdSignalsView
}) {
  const t = useTranslations("ecommerceSettings.adSignals")
  const tSettings = useTranslations("ecommerceSettings")
  const router = useRouter()
  const invalidateGoogleAds = useInvalidateGoogleAds()
  const saved = stateOf(adSignals)
  const [state, setState] = useState(saved)
  const save = useAction(updateOrderAdSignalsAction.bind(null, workspaceId), {
    onSuccess: async () => {
      toast.success(tSettings("saved"))
      await invalidateGoogleAds()
      router.refresh()
    },
    onError: toastActionError(tSettings("saveError")),
  })

  const set = <K extends keyof AdSignalsState>(
    key: K,
    value: AdSignalsState[K],
  ) => setState((current) => ({ ...current, [key]: value }))

  const metaConnected = adSignals.meta.connectedDestinations > 0
  const googleReady = adSignals.googleAds.accountReady
  const tiktokConnected = adSignals.tiktok.connected
  const changes = changesOf(saved, state)
  const googleIncomplete = state.googleAds && !state.googleConversionActionId
  const canSave = Object.keys(changes).length > 0 && !googleIncomplete

  const integrationsHref = `/space/${workspaceId}/settings/integrations`
  const googleActions = adSignals.googleAds.conversionActions.map((action) => ({
    value: action.id,
    label: action.category
      ? `${action.name} · ${action.category}`
      : action.name,
  }))

  const connectedBadge = (connected: boolean, label?: string) =>
    connected ? (
      <Badge variant="secondary">{label ?? t("connected")}</Badge>
    ) : (
      <Badge variant="outline">{t("notConnected")}</Badge>
    )

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-sm">{t("description")}</p>

      <PlatformRow
        control={
          <Switch
            aria-label={t("meta.title")}
            checked={state.meta}
            onCheckedChange={(value) => set("meta", value === true)}
          />
        }
        description={t("meta.description")}
        status={connectedBadge(
          metaConnected,
          t("meta.destinations", {
            count: adSignals.meta.connectedDestinations,
          }),
        )}
        title={t("meta.title")}
      >
        {metaConnected ? null : (
          <ConnectLink
            href={`/space/${workspaceId}/conversions/destinations`}
            label={t("meta.connect")}
          />
        )}
      </PlatformRow>

      <PlatformRow
        control={
          <Switch
            aria-label={t("googleAds.title")}
            checked={state.googleAds}
            disabled={!googleReady}
            onCheckedChange={(value) => set("googleAds", value === true)}
          />
        }
        description={t("googleAds.description")}
        status={connectedBadge(googleReady)}
        title={t("googleAds.title")}
      >
        {googleReady ? (
          <div className="flex flex-col gap-2">
            <Label className="font-normal">
              {t("googleAds.conversionAction")}
            </Label>
            <Select
              items={googleActions}
              onValueChange={(next) => {
                if (typeof next === "string") {
                  set("googleConversionActionId", next)
                }
              }}
              value={state.googleConversionActionId}
            >
              <SelectTrigger
                aria-label={t("googleAds.conversionAction")}
                className="w-full max-w-md"
                disabled={googleActions.length === 0}
              >
                <SelectValue
                  placeholder={t("googleAds.conversionActionPlaceholder")}
                />
              </SelectTrigger>
              <SelectContent>
                {googleActions.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-xs">
              {t("googleAds.hint")}
            </p>
          </div>
        ) : (
          <ConnectLink
            href={`${integrationsHref}/google-ads`}
            label={t("googleAds.connect")}
          />
        )}
      </PlatformRow>

      <PlatformRow
        control={
          <Switch
            aria-label={t("tiktok.title")}
            checked={tiktokConnected && state.tiktok}
            disabled={!tiktokConnected}
            onCheckedChange={(value) => set("tiktok", value === true)}
          />
        }
        description={t("tiktok.description")}
        status={
          adSignals.tiktok.status === "reconnectNeeded" ? (
            <Badge variant="destructive">{t("tiktok.reconnectNeeded")}</Badge>
          ) : (
            connectedBadge(
              tiktokConnected,
              adSignals.tiktok.status === "testMode"
                ? t("tiktok.testMode")
                : undefined,
            )
          )
        }
        title={t("tiktok.title")}
      >
        {tiktokConnected ? (
          <div className="flex items-center justify-between gap-4">
            <Label className="font-normal" htmlFor="tiktok-send-all-orders">
              {t("tiktok.sendAllOrders")}
            </Label>
            <Switch
              checked={state.tiktokSendAllOrders}
              disabled={!state.tiktok}
              id="tiktok-send-all-orders"
              onCheckedChange={(value) =>
                set("tiktokSendAllOrders", value === true)
              }
            />
          </div>
        ) : (
          <ConnectLink
            href={`${integrationsHref}/tiktok-events`}
            label={t("tiktok.connect")}
          />
        )}
      </PlatformRow>

      <p className="text-muted-foreground text-sm">
        {t("eventsHint")}{" "}
        <Link
          className="text-primary underline"
          href={`/space/${workspaceId}/conversions/events`}
        >
          {t("eventsLink")}
        </Link>
      </p>

      <div className="sticky bottom-0 flex justify-end bg-background/80 py-3 backdrop-blur">
        <Button
          disabled={!canSave || save.isPending}
          onClick={() => save.execute(changes)}
          type="button"
        >
          {save.isPending ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : null}
          {tSettings("save")}
        </Button>
      </div>
    </div>
  )
}
