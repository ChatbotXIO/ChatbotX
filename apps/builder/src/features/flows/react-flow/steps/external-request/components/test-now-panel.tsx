"use client"

import type { ExternalRequestStepSchema } from "@chatbotx.io/flow-config"
import { useTranslations } from "next-intl"
import { useFormContext } from "react-hook-form"
import { useJsonSourceContext } from "./json-source-context"
import { ResponseMeta, RunTestButton } from "./run-test"

export const TestNowPanel = () => {
  const t = useTranslations()
  const { getValues } = useFormContext<ExternalRequestStepSchema>()
  const { execute, isPending, testResult } = useJsonSourceContext()

  const handleTestNow = () => {
    const { method, url, headers, body } = getValues()
    execute({ method, url, headers, body })
  }

  return (
    <div className="flex flex-col gap-2">
      <RunTestButton isRunning={isPending} onClick={handleTestNow}>
        {t("actions.testNow")}
      </RunTestButton>

      {testResult && (
        <div className="flex flex-col gap-1 rounded-md border bg-muted/50 p-3 text-xs">
          <ResponseMeta
            durationMs={testResult.durationMs}
            statusCode={testResult.statusCode}
          />
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all">
            {testResult.responseBody}
          </pre>
        </div>
      )}
    </div>
  )
}
