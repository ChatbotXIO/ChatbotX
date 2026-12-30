"use client"

import { DateTimePickerField } from "@chatbotx.io/ui/components/form/date-picker-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { CONTACT_SCAN_CHANNELS } from "@chatbotx.io/utils/channel"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { HistoryIcon, Loader2 } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { toast } from "sonner"
import { useInboxOptionsForChannels } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"
import { pollUntilSettled } from "@/lib/query/poll-until-settled"
import { scheduleContactScanAction } from "../actions/schedule-contact-scan.action"
import { DATE_TIME_FORMAT_OPTIONS } from "../lib/constants"
import { scheduleContactScanRequest } from "../schema/action"
import type { GetContactScanStatusResponse } from "../schema/query"
import { CancelContactScanButton } from "./cancel-contact-scan-button"
import { ContactScanStatusPanel } from "./contact-scan-status-panel"

/** The panel keeps polling until the run settles — or there was never one. */
const SETTLED_STATUSES: GetContactScanStatusResponse["status"][] = [
  "succeeded",
  "partial",
  "cancelled",
  "failed",
  "idle",
]

/**
 * `scanFromAt`'s form value is the ISO instant the picker saves
 * (`saveFormat="iso"`), even though the schema's inferred type says `Date`
 * (`z.coerce.date()`'s output type) — read it defensively so the dynamic
 * description below works with either shape.
 */
function parseScanFromAt(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value !== "string" || value.length === 0) {
    return null
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/**
 * Page-embedded form for the Automatic Customer Scan
 * (`app/space/[workspaceId]/contacts/scan/page.tsx`) — inbox picker,
 * "scan from" date picker, polled status panel, and submit wiring, with no
 * Dialog shell. A successful submit stays on the page (there is no dialog to
 * close) and lets the polled status query pick up the freshly scheduled run.
 */
export function ContactScanForm({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const formatter = useFormatter()
  const queryClient = useQueryClient()

  const inboxOptions = useInboxOptionsForChannels(CONTACT_SCAN_CHANNELS)

  const { form, handleSubmitWithAction } = useHookFormAction(
    scheduleContactScanAction.bind(null, workspaceId),
    zodResolver(scheduleContactScanRequest),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.createdSuccess", {
              feature: t("contactScan.title"),
            }),
          )
          queryClient.invalidateQueries({
            queryKey:
              orpc.contactScanAPIs.getContactScanStatusAuthenticatedAPI.key({
                input: { workspaceId, inboxId },
              }),
          })
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        mode: "onChange",
      },
      errorMapProps: {},
    },
  )

  const inboxId = form.watch("inboxId")
  const scanFromAt = parseScanFromAt(form.watch("scanFromAt"))

  const { data } = useQuery(
    orpc.contactScanAPIs.getContactScanStatusAuthenticatedAPI.queryOptions({
      input: { workspaceId, inboxId: inboxId ?? "" },
      enabled: Boolean(inboxId),
      refetchInterval:
        pollUntilSettled<GetContactScanStatusResponse>(SETTLED_STATUSES),
    }),
  )

  const canScan = data ? data.availability.canScan : true

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-semibold text-lg leading-none">
            {t("contactScan.title")}
          </h1>
        </div>

        <Link
          className="inline-flex shrink-0 items-center gap-1 text-blue-600 text-sm hover:underline"
          href={`/space/${workspaceId}/contacts/scan/histories`}
        >
          <HistoryIcon size={16} />
          {t("contactScan.histories.title")}
        </Link>
      </div>

      <Form {...form}>
        <form className="space-y-4" onSubmit={handleSubmitWithAction}>
          <SelectField
            label={t("contactScan.fields.inbox")}
            name="inboxId"
            options={inboxOptions}
            required
          />

          <DateTimePickerField
            disabled={canScan ? { after: new Date() } : true}
            displayFormat={{ hour24: "yyyy-MM-dd HH:mm" }}
            granularity="minute"
            label={t("contactScan.fields.scanFrom")}
            name="scanFromAt"
            required
            // ISO instant, not a bare wall-clock string: `scanFromAt` is the
            // walk ceiling compared against Graph's `updated_time`, so a value
            // re-read in the server's zone would move the scan window by the
            // operator's UTC offset.
            saveFormat="iso"
          />

          <p className="text-muted-foreground text-xs">
            {scanFromAt
              ? t("contactScan.hint.range", {
                  from: formatter.dateTime(
                    scanFromAt,
                    DATE_TIME_FORMAT_OPTIONS,
                  ),
                })
              : t("contactScan.hint.beforeChoose")}
          </p>
          <p className="text-muted-foreground text-xs">
            {t("contactScan.hint.phoneEmail")}
          </p>

          <ContactScanStatusPanel data={data} />

          {/* A running scan can be cancelled; the button disappears once it settles. */}
          {inboxId &&
            (data?.status === "init" || data?.status === "running") && (
              <div className="flex justify-end">
                <CancelContactScanButton
                  inboxId={inboxId}
                  workspaceId={workspaceId}
                />
              </div>
            )}

          {/* Only actionable state gets a button: a centered "Automatic Scan"
              submit when a new scan is allowed. When a scan is already running
              or the 24h cooldown is active, the status panel above explains
              why and no button is shown. */}
          {canScan && (
            <div className="flex justify-end">
              <Button
                disabled={
                  !form.formState.isValid || form.formState.isSubmitting
                }
                type="submit"
              >
                {form.formState.isSubmitting && (
                  <Loader2 className="animate-spin" />
                )}
                {t("contactScan.submit")}
              </Button>
            </div>
          )}
        </form>
      </Form>
    </div>
  )
}
