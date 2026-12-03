"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"
import type { ToolResource, ToolTestResult } from "../lib/connection-types"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { SUCCESS_PILL_CLASS, WARNING_PILL_CLASS } from "../lib/pill-classes"
import { CONVERSATION_FIELD_LABEL_KEYS } from "../lib/tool-labels"
import {
  buildTestInput,
  prettyBody,
  type TestField,
  type TestInputProblemCode,
  testFieldsOf,
} from "../lib/tool-test-input"

const PROBLEM_KEYS = {
  missing: "metaBusinessAgent.toolEditor.test.missing",
  notInteger: "metaBusinessAgent.toolEditor.test.notInteger",
  notNumber: "metaBusinessAgent.toolEditor.test.notNumber",
  notBoolean: "metaBusinessAgent.toolEditor.test.notBoolean",
  notJson: "metaBusinessAgent.toolEditor.test.notJson",
} as const satisfies Record<TestInputProblemCode, string>

const RESULT_BOX = "rounded-md px-2 py-1.5 text-sm"

type TestResultViewProps = { result: ToolTestResult }

function TestResultView({ result }: TestResultViewProps) {
  const t = useTranslations()
  const status = result.upstreamHttpStatus
  if (result.outcome === "unknown") {
    return (
      <p className={`${RESULT_BOX} ${WARNING_PILL_CLASS}`} role="status">
        {t("metaBusinessAgent.toolEditor.test.unknown")}
      </p>
    )
  }
  const answered =
    status === null
      ? t("metaBusinessAgent.toolEditor.test.answeredNoStatus")
      : t("metaBusinessAgent.toolEditor.test.answered", { status })
  const failedText = result.failureMessage
    ? t("metaBusinessAgent.toolEditor.test.failed", {
        message: result.failureMessage,
      })
    : answered
  return (
    <div className="flex flex-col gap-2">
      <p
        className={`${RESULT_BOX} ${
          result.outcome === "succeeded"
            ? SUCCESS_PILL_CLASS
            : "bg-destructive/10 text-destructive"
        }`}
        role="status"
      >
        {result.outcome === "succeeded" ? answered : failedText}
      </p>
      {result.body ? (
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md border bg-background p-2 text-xs">
          {prettyBody(result.body)}
        </pre>
      ) : null}
      {result.truncated ? (
        <p className="text-muted-foreground text-xs">
          {t("metaBusinessAgent.toolEditor.test.truncated")}
        </p>
      ) : null}
    </div>
  )
}

type TestFieldInputProps = {
  field: TestField
  value: string
  onChange: (value: string) => void
  disabled: boolean
}

function TestFieldInput({
  field,
  value,
  onChange,
  disabled,
}: TestFieldInputProps) {
  const t = useTranslations()
  const id = `mba-test-${field.name}`
  const isFixed = field.fixedValue !== null
  return (
    <div className="flex flex-col gap-1">
      <Label className="flex-wrap font-medium text-sm" htmlFor={id}>
        {field.name}
        {field.conversationField ? (
          <span className="font-normal text-muted-foreground text-xs">
            {t("metaBusinessAgent.toolEditor.test.sample", {
              field: t(CONVERSATION_FIELD_LABEL_KEYS[field.conversationField]),
            })}
          </span>
        ) : null}
        {isFixed ? (
          <span className="font-normal text-muted-foreground text-xs">
            {t("metaBusinessAgent.toolEditor.test.fixed")}
          </span>
        ) : null}
      </Label>
      {field.kind === "json" ? (
        <Textarea
          className="font-mono text-xs"
          disabled={disabled}
          id={id}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t("metaBusinessAgent.toolEditor.test.jsonPlaceholder")}
          rows={3}
          value={value}
        />
      ) : (
        <Input
          disabled={disabled || isFixed}
          id={id}
          onChange={(event) => onChange(event.target.value)}
          placeholder={
            field.kind === "boolean"
              ? t("metaBusinessAgent.toolEditor.test.booleanPlaceholder")
              : undefined
          }
          value={field.fixedValue ?? value}
        />
      )}
    </div>
  )
}

type ToolTestPanelProps = {
  workspaceId: string
  inboxId: string
  connectorId: string
  /** The saved action: a test always runs what is saved, never the draft. */
  tool: ToolResource
  hasUnsavedChanges: boolean
}

/**
 * Runs the saved action once with sample values. The result lives in this
 * component's state only: it is never put in the query cache, never saved and
 * never re-run on its own (an unknown outcome is not retried).
 */
export function ToolTestPanel({
  workspaceId,
  inboxId,
  connectorId,
  tool,
  hasUnsavedChanges,
}: ToolTestPanelProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const fields = testFieldsOf(tool.request)
  const [values, setValues] = useState<Record<string, string>>({})
  const [result, setResult] = useState<ToolTestResult | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const run = useMutation(
    orpc.metaBusinessAgentAPIs.runToolTest.mutationOptions({
      onSuccess: (outcome) => {
        setResult(outcome)
      },
      onError: (error) => {
        setProblem(errorMessage(error))
      },
    }),
  )

  const submit = () => {
    setResult(null)
    setProblem(null)
    const built = buildTestInput(fields, values)
    if (!built.ok) {
      setProblem(t(PROBLEM_KEYS[built.code], { name: built.name }))
      return
    }
    run.mutate({
      workspaceId,
      inboxId,
      connectorId,
      toolId: tool.id,
      input: built.input,
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="font-semibold text-sm">
        {t("metaBusinessAgent.toolEditor.test.title")}
      </p>
      {fields.map((field) => (
        <TestFieldInput
          disabled={run.isPending}
          field={field}
          key={field.name}
          onChange={(value) =>
            setValues((previous) => ({ ...previous, [field.name]: value }))
          }
          value={values[field.name] ?? ""}
        />
      ))}
      {hasUnsavedChanges ? (
        <p className="text-muted-foreground text-xs">
          {t("metaBusinessAgent.toolEditor.test.unsaved")}
        </p>
      ) : null}
      <Button
        className="self-start"
        disabled={run.isPending}
        onClick={submit}
        size="sm"
        type="button"
      >
        {run.isPending ? <Loader2Icon className="animate-spin" /> : null}
        {t("metaBusinessAgent.toolEditor.test.run")}
      </Button>
      {problem ? (
        <p className="text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      {result ? <TestResultView result={result} /> : null}
      <p className="text-amber-700 text-xs dark:text-amber-400">
        {t("metaBusinessAgent.toolEditor.test.sensitive")}
      </p>
    </div>
  )
}
