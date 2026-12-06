"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  CONVERSION_IMPORT_FIRST_DATA_ROW,
  CONVERSION_IMPORT_SAMPLE_SCAN_ROWS,
  metaCapiTestEventCodeSchema,
} from "@chatbotx.io/utils/meta-capi"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import type { z } from "zod"
import { useWorkspaceId } from "@/hooks/routing"
import { testConversionImportRowAction } from "../actions/import"
import { disabledReasonFor } from "../lib/access"
import { importErrorText } from "../lib/import-error-text"
import {
  type ImportRefusal,
  importRefusalMessageKey,
} from "../lib/import-refusal"
import type { testConversionEventImportRowRequest } from "../schema/import"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { TestCodeField } from "./test-code-field"

type SampleRequest = Omit<
  z.input<typeof testConversionEventImportRowRequest>,
  "testEventCode"
>

type Outcome =
  | { kind: "sent"; row: number; matchedAs: "chat" | "inStore"; event: string }
  | { kind: "refused"; refusal: ImportRefusal; rowCode?: string }

const matchedAsKey = {
  chat: "conversions.imports.sample.matchedChat",
  inStore: "conversions.imports.sample.matchedInStore",
} as const satisfies Record<"chat" | "inStore", string>

/**
 * "Send 1 sample row as a test": one row of the file (the first of its first
 * `CONVERSION_IMPORT_SAMPLE_SCAN_ROWS` that can be imported) goes to Meta Test
 * events with the code typed here, so the seller sees one event arrive before the
 * real import. The same reading and matching as the import; nothing is stored
 * and the code is never kept.
 */
export function ImportSampleTest({ request }: { request: SampleRequest }) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const reason = disabledReasonFor(access, "import")
  const [code, setCode] = useState("")
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const send = useAction(
    testConversionImportRowAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (!data) {
          return
        }
        setOutcome(
          data.success
            ? {
                kind: "sent",
                row: data.rowNumber,
                matchedAs: data.matchedAs,
                event: data.event,
              }
            : {
                kind: "refused",
                refusal: data.refusal,
                rowCode: data.rowCode,
              },
        )
      },
      onError: () => setOutcome({ kind: "refused", refusal: "generic" }),
    },
  )
  const canSend =
    reason === null &&
    metaCapiTestEventCodeSchema.safeParse(code.trim()).success

  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3">
      <h4 className="font-medium text-sm">
        {t("conversions.imports.sample.title")}
      </h4>
      <p className="text-muted-foreground text-xs">
        {t("conversions.imports.sample.description", {
          scanned: CONVERSION_IMPORT_SAMPLE_SCAN_ROWS,
        })}
      </p>
      <TestCodeField
        channel="either"
        disabled={send.isPending}
        onChange={(next) => {
          setCode(next)
          setOutcome(null)
        }}
        value={code}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={!canSend || send.isPending}
          onClick={() => {
            setOutcome(null)
            send.execute({ ...request, testEventCode: code.trim() })
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {send.isPending ? <Loader2Icon className="animate-spin" /> : null}
          {t("conversions.imports.sample.button")}
        </Button>
        <DisabledReasonHint reason={reason} />
      </div>
      {outcome?.kind === "sent" ? (
        <p
          className="text-emerald-700 text-sm dark:text-emerald-400"
          role="status"
        >
          {t("conversions.imports.sample.sent", {
            row: outcome.row,
            event: outcome.event,
            matched: t(matchedAsKey[outcome.matchedAs]),
          })}
        </p>
      ) : null}
      {outcome?.kind === "refused" ? (
        <p className="text-destructive text-sm" role="alert">
          {outcome.refusal === "sampleRowRefused"
            ? t(
                outcome.rowCode
                  ? "conversions.imports.sample.rowRefused"
                  : importRefusalMessageKey.sampleRowRefused,
                {
                  scanned: CONVERSION_IMPORT_SAMPLE_SCAN_ROWS,
                  row: request.rowNumber ?? CONVERSION_IMPORT_FIRST_DATA_ROW,
                  reason: importErrorText(t, {
                    code: outcome.rowCode,
                    reason: t("conversions.error.actionFailed"),
                  }),
                },
              )
            : t(importRefusalMessageKey[outcome.refusal])}
        </p>
      ) : null}
    </section>
  )
}
