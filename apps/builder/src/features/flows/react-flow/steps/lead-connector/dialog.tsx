"use client"

import {
  LEAD_CONNECTOR_ACTION_SPECS,
  LEAD_CONNECTOR_MAX_LIMIT,
  type LeadConnectorFieldKey,
  type LeadConnectorStepSchema,
  leadConnectorRequestSchema,
} from "@chatbotx.io/flow-config"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Separator } from "@chatbotx.io/ui/components/ui/separator"
import { toNestErrors } from "@hookform/resolvers"
import { useTranslations } from "next-intl"
import { useCallback, useRef, useState } from "react"
import {
  type FieldError,
  type FieldErrors,
  FormProvider,
  type ResolverOptions,
  type ResolverResult,
  useForm,
  useFormContext,
} from "react-hook-form"
import { testLeadConnectorRequestAction } from "@/features/integration-lead-connector/actions/test-request.action"
import { useLeadConnectorStatus } from "@/features/integration-lead-connector/hooks/use-lead-connector-status"
import { useWorkspaceId } from "@/hooks/routing"
import { useStepStore } from "../../stores/step-store-provider"
import { useParentStepCommit } from "../base/use-parent-step-commit"
import {
  ActionFields,
  buildRequest,
  type LeadConnectorFormValues,
  toRequestFormValues,
} from "./action-fields"
import {
  buildMapping,
  MappingSection,
  toMappingFormValues,
  useMappingDraft,
  useMappingRowErrors,
} from "./mapping-section"
import {
  type EarlierTest,
  type SendTest,
  type TestInput,
  type TestOutcome,
  TestPanel,
  useLeadConnectorTest,
} from "./test-panel"

type SavedValues = Pick<
  LeadConnectorStepSchema,
  "request" | "keysToRemove" | "mapping"
>

/** Judges what would be saved by the step's own schema, in the member's words. */
const useStepResolver = () => {
  const t = useTranslations()
  const mappingRowErrors = useMappingRowErrors()

  const requestError = (
    { request }: LeadConnectorFormValues,
    key: LeadConnectorFieldKey,
  ): string => {
    const { requireOneOf } = LEAD_CONNECTOR_ACTION_SPECS[request.action]
    if (requireOneOf?.includes(key)) {
      return t("leadConnector.editor.help.emailOrPhone")
    }
    if (request.fields[key].trim() !== "") {
      if (key === "limit") {
        return t("leadConnector.editor.errors.limit", {
          max: String(LEAD_CONNECTOR_MAX_LIMIT),
        })
      }
      if (key === "monetaryValue") {
        return t("leadConnector.editor.errors.monetaryValue")
      }
      if (key === "status") {
        return t("leadConnector.editor.errors.status")
      }
    }
    return t("validation.form.required")
  }

  return (
    values: LeadConnectorFormValues,
    _context: unknown,
    options: ResolverOptions<LeadConnectorFormValues>,
  ): ResolverResult<LeadConnectorFormValues, SavedValues> => {
    const { request, keysToRemove } = buildRequest(values)
    const parsed = leadConnectorRequestSchema.safeParse(request)
    const errors: Record<string, FieldError> = {}
    for (const issue of parsed.error?.issues ?? []) {
      const key = issue.path.at(-1) as LeadConnectorFieldKey
      errors[`request.fields.${key}`] = {
        type: "validate",
        message: requestError(values, key),
      }
    }
    for (const [index, row] of values.mapping.entries()) {
      for (const [key, message] of Object.entries(mappingRowErrors(row))) {
        errors[`mapping.${index}.${key}`] = { type: "validate", message }
      }
    }
    if (!parsed.success || Object.keys(errors).length > 0) {
      return { values: {}, errors: toNestErrors(errors, options) }
    }
    return {
      values: {
        request: parsed.data,
        keysToRemove,
        mapping: buildMapping(values.mapping),
      },
      errors: {},
    }
  }
}

/**
 * Edits the step on a copy, tests it, and commits on Save. Each opening starts
 * from the saved step; a running test outlives a close, so reopening cannot
 * start a second one.
 */
export const LeadConnectorDialog = ({ parentName }: { parentName: string }) => {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const { name } = useLeadConnectorStatus()
  const [open, setOpen] = useState(false)
  const [session, setSession] = useState(0)
  const [isRunning, setIsRunning] = useState(false)
  const [earlierTest, setEarlierTest] = useState<EarlierTest>()
  const runningRef = useRef(false)
  // Changes with every opening and closing, so an answer can tell it is late.
  const visitRef = useRef(0)

  const changeOpen = (next: boolean) => {
    visitRef.current += 1
    if (next) {
      setSession((current) => current + 1)
    }
    setOpen(next)
  }

  const requestTest = async (input: TestInput): Promise<TestOutcome> => {
    const failure = { refusal: t("leadConnector.editor.testFailed") }
    try {
      const { data, serverError } =
        (await testLeadConnectorRequestAction.bind(null, workspaceId)(input)) ??
        {}
      if (data) {
        return { result: data }
      }
      return serverError ? { refusal: serverError } : failure
    } catch {
      return failure
    }
  }

  const sendTest: SendTest = async (input, isCurrent) => {
    if (runningRef.current) {
      return
    }
    const visit = visitRef.current
    runningRef.current = true
    setIsRunning(true)
    setEarlierTest(undefined)
    const outcome = await requestTest(input)
    runningRef.current = false
    setIsRunning(false)
    if (visit === visitRef.current && isCurrent()) {
      return outcome
    }
    const { action } = input.request
    // The answer belongs to another request, but what a write did must be
    // known: repeating a create would make a duplicate.
    if (LEAD_CONNECTOR_ACTION_SPECS[action].effect !== "read") {
      setEarlierTest({
        action,
        succeeded: "result" in outcome && outcome.result.status !== "failed",
      })
    }
  }

  return (
    <Dialog onOpenChange={changeOpen} open={open}>
      <DialogTrigger
        render={
          <Button
            className="self-center"
            size="sm"
            type="button"
            variant="outline"
          >
            {t("actions.edit")}
          </Button>
        }
      />
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-2xl grid-cols-1 overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words pe-8">
            {name || t("actions.loading")}
          </DialogTitle>
        </DialogHeader>
        <LeadConnectorForm
          earlierTest={earlierTest}
          isRunning={isRunning}
          key={session}
          onSaved={() => changeOpen(false)}
          parentName={parentName}
          sendTest={sendTest}
          workspaceId={workspaceId}
        />
      </DialogContent>
    </Dialog>
  )
}

type LeadConnectorFormProps = {
  parentName: string
  workspaceId: string
  isRunning: boolean
  earlierTest: EarlierTest | undefined
  sendTest: SendTest
  onSaved: () => void
}

const LeadConnectorForm = ({
  parentName,
  workspaceId,
  isRunning,
  earlierTest,
  sendTest,
  onSaved,
}: LeadConnectorFormProps) => {
  const t = useTranslations()
  const status = useLeadConnectorStatus()
  const canTestWithContact = useStepStore((state) => state.canTestWithContact)
  const { getValues } = useFormContext()
  const commitStep = useParentStepCommit<LeadConnectorStepSchema>(parentName)
  const resolver = useStepResolver()

  const [defaultValues] = useState((): LeadConnectorFormValues => {
    const step: LeadConnectorStepSchema = getValues(parentName)
    return {
      ...toRequestFormValues(step),
      mapping: toMappingFormValues(step.mapping),
    }
  })

  const form = useForm<LeadConnectorFormValues, unknown, SavedValues>({
    resolver,
    defaultValues,
    mode: "onChange",
    // `focusFirstError` does it: the unfinished mapping sits between the fields.
    shouldFocusError: false,
  })
  const draft = useMappingDraft()
  const test = useLeadConnectorTest(() => buildRequest(form.getValues()), {
    sendTest,
  })

  const { setValue: setDraftValue, clearErrors: clearDraftErrors } = draft.form
  const handleSelectPath = useCallback(
    (path: string) => {
      setDraftValue("jsonPath", path)
      clearDraftErrors("jsonPath")
    },
    [setDraftValue, clearDraftErrors],
  )

  const handleValid = (values: SavedValues) => {
    if (draft.isBlank()) {
      draft.form.clearErrors()
      commitStep(values)
      onSaved()
      return
    }
    // Not added to the form: a save that stops must not leave a second copy.
    const row = draft.read()
    if (row) {
      commitStep({
        ...values,
        mapping: [...values.mapping, ...buildMapping([row])],
      })
      onSaved()
    }
  }

  const handleInvalid = (errors: FieldErrors<LeadConnectorFormValues>) => {
    const { action } = form.getValues("request")
    const field = LEAD_CONNECTOR_ACTION_SPECS[action].fields.find(
      (key) => errors.request?.fields?.[key],
    )
    if (field) {
      form.setFocus(`request.fields.${field}`)
    }
    if (draft.isBlank()) {
      draft.form.clearErrors()
    } else if (!draft.read({ shouldFocus: !field })) {
      return
    }
    const index = form
      .getValues("mapping")
      .findIndex((_row, position) => errors.mapping?.[position])
    if (!field && index !== -1) {
      const key = errors.mapping?.[index]?.jsonPath ? "jsonPath" : "fallback"
      form.setFocus(`mapping.${index}.${key}`)
    }
  }

  return (
    <FormProvider {...form}>
      <form
        className="flex min-w-0 flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          // React bubbles this out of the portal into the flow's own form.
          event.stopPropagation()
          form.handleSubmit(handleValid, handleInvalid)(event)
        }}
      >
        <ActionFields
          onActionChange={() => {
            form.clearErrors("request")
            test.clear()
          }}
        />
        <Separator />
        <TestPanel
          canTestWithContact={canTestWithContact}
          earlierTest={earlierTest}
          isRunning={isRunning}
          onSelectPath={handleSelectPath}
          status={status}
          test={test}
          workspaceId={workspaceId}
        />
        <Separator />
        <MappingSection draft={draft} response={test.response} />
        <DialogFooter>
          <DialogClose
            render={
              <Button size="sm" type="button" variant="ghost">
                {t("actions.cancel")}
              </Button>
            }
          />
          <Button size="sm" type="submit">
            {t("actions.save")}
          </Button>
        </DialogFooter>
      </form>
    </FormProvider>
  )
}
