"use client"

import type { TiktokEventsConnectionView } from "@chatbotx.io/business"
import type { TiktokConversionEventModel } from "@chatbotx.io/database/types"
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { Loader2Icon, TriangleAlertIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import {
  connectTiktokEventsAction,
  disconnectTiktokEventsAction,
  sendTiktokTestEventAction,
  updateTiktokEventsAction,
} from "../actions/tiktok-events.action"

type TiktokEventsSettingsProps = {
  workspaceId: string
  connection: TiktokEventsConnectionView
  events: TiktokConversionEventModel[]
}

const CONNECTION_BADGE_VARIANT = {
  connected: "default",
  testMode: "secondary",
  reconnectNeeded: "destructive",
  notConnected: "outline",
} as const

const STATUS_VARIANT = {
  pending: "secondary",
  sent: "default",
  failed: "destructive",
  skipped: "outline",
} as const

/**
 * TikTok Events: the pixel and token only. Whether paid Inbox orders are
 * reported is switched in the store settings (Report orders to ads).
 */
export function TiktokEventsSettings({
  workspaceId,
  connection,
  events,
}: TiktokEventsSettingsProps) {
  const t = useTranslations("tiktokEvents")
  const router = useRouter()
  const format = useFormatter()
  const [pixelCode, setPixelCode] = useState(connection.pixelCode ?? "")
  const [accessToken, setAccessToken] = useState("")
  const [testEventCode, setTestEventCode] = useState(
    connection.testEventCode ?? "",
  )
  /** Why TikTok refused the token, shown under the field. */
  const [tokenError, setTokenError] = useState<string | null>(null)

  const onSaved = () => {
    toast.success(t("saved"))
    setAccessToken("")
    setTokenError(null)
    router.refresh()
  }
  const onError = ({ error }: { error: { serverError?: string } }) => {
    toast.error(error.serverError ?? t("saveFailed"))
  }

  const connect = useAction(connectTiktokEventsAction.bind(null, workspaceId), {
    onSuccess: ({ data }) => {
      onSaved()
      if (data?.tokenVerified === false) {
        toast.warning(t("tokenUnverified"))
      }
    },
    onError: ({ error }) => {
      setTokenError(error.serverError ?? t("saveFailed"))
    },
  })
  const update = useAction(updateTiktokEventsAction.bind(null, workspaceId), {
    onSuccess: onSaved,
    onError,
  })
  const disconnect = useAction(
    disconnectTiktokEventsAction.bind(null, workspaceId),
    {
      onSuccess: () => {
        toast.success(t("disconnected"))
        router.refresh()
      },
      onError,
    },
  )
  const sendTest = useAction(
    sendTiktokTestEventAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (data?.ok) {
          toast.success(t("testSent"))
        } else {
          toast.error(t("testRefused", { message: data?.message ?? "" }))
        }
      },
      onError,
    },
  )

  const isBusy =
    connect.isPending ||
    update.isPending ||
    disconnect.isPending ||
    sendTest.isPending

  const save = () => {
    if (
      !connection.connected ||
      accessToken.trim() ||
      pixelCode !== connection.pixelCode
    ) {
      connect.execute({
        pixelCode,
        accessToken,
        testEventCode: testEventCode || null,
      })
      return
    }
    update.execute({ testEventCode: testEventCode || null })
  }

  const needsToken = !connection.connected || pixelCode !== connection.pixelCode

  return (
    <div className="flex flex-col gap-4">
      {connection.status === "reconnectNeeded" ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>{t("reconnectTitle")}</AlertTitle>
          <AlertDescription>{t("reconnectDescription")}</AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {t("title")}
            <Badge variant={CONNECTION_BADGE_VARIANT[connection.status]}>
              {t(`connectionStatus.${connection.status}`)}
            </Badge>
          </CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="tiktok-pixel-code">{t("pixelCode")}</Label>
            <Input
              autoComplete="off"
              className="max-w-md"
              id="tiktok-pixel-code"
              onChange={(event) => setPixelCode(event.target.value)}
              placeholder="C4ABCDEF12345GHIJ"
              value={pixelCode}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="tiktok-access-token">{t("accessToken")}</Label>
            <Input
              aria-describedby={
                tokenError ? "tiktok-access-token-error" : undefined
              }
              aria-invalid={tokenError ? true : undefined}
              autoComplete="off"
              className="max-w-md"
              id="tiktok-access-token"
              onChange={(event) => {
                setAccessToken(event.target.value)
                setTokenError(null)
              }}
              placeholder={
                connection.connected ? t("accessTokenSaved") : undefined
              }
              type="password"
              value={accessToken}
            />
            {tokenError ? (
              <p
                className="text-destructive text-sm"
                id="tiktok-access-token-error"
              >
                {tokenError}
              </p>
            ) : null}
            <p className="text-muted-foreground text-xs">
              {t("accessTokenHint")}
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="tiktok-test-event-code">{t("testEventCode")}</Label>
            <Input
              autoComplete="off"
              className="max-w-md"
              id="tiktok-test-event-code"
              onChange={(event) => setTestEventCode(event.target.value)}
              value={testEventCode}
            />
            <p className="text-muted-foreground text-xs">
              {t("testEventCodeHint")}
            </p>
          </div>
          <p className="text-muted-foreground text-xs">{t("matchingNote")}</p>
          <p className="text-muted-foreground text-sm">
            {t("ordersHint")}{" "}
            <Link
              className="text-primary underline"
              href={`/space/${workspaceId}/ecommerce-settings/adSignals`}
            >
              {t("openAdSignals")}
            </Link>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={
                isBusy ||
                !pixelCode.trim() ||
                (needsToken && !accessToken.trim())
              }
              onClick={save}
              type="button"
            >
              {connect.isPending || update.isPending ? (
                <Loader2Icon className="size-4 animate-spin" />
              ) : null}
              {connection.connected ? t("save") : t("connect")}
            </Button>
            {connection.connected ? (
              <>
                <Button
                  disabled={isBusy || !testEventCode.trim()}
                  onClick={() =>
                    sendTest.execute({ testEventCode: testEventCode || null })
                  }
                  type="button"
                  variant="outline"
                >
                  {sendTest.isPending ? (
                    <Loader2Icon className="size-4 animate-spin" />
                  ) : null}
                  {t("sendTest")}
                </Button>
                <Button
                  disabled={isBusy}
                  onClick={() => disconnect.execute()}
                  type="button"
                  variant="destructive"
                >
                  {t("disconnect")}
                </Button>
              </>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("eventsTitle")}</CardTitle>
          <CardDescription>{t("eventsDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("noEvents")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.time")}</TableHead>
                  <TableHead>{t("columns.event")}</TableHead>
                  <TableHead>{t("columns.value")}</TableHead>
                  <TableHead>{t("columns.status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((event) => (
                  <TableRow key={event.id}>
                    <TableCell className="whitespace-nowrap">
                      {format.dateTime(event.createdAt, {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </TableCell>
                    <TableCell>
                      <div>{event.eventName}</div>
                      <div className="text-muted-foreground text-xs">
                        {event.eventId}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {event.value === null || !event.currency
                        ? "—"
                        : format.number(event.value, {
                            style: "currency",
                            currency: event.currency,
                          })}
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[event.status]}>
                        {t(`status.${event.status}`)}
                      </Badge>
                      {event.error ? (
                        <div className="mt-1 break-words text-muted-foreground text-xs">
                          {event.error}
                        </div>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
