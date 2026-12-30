"use client"

import {
  LEAD_CONNECTOR_ACTION_SPECS,
  type LeadConnectorAction,
} from "@chatbotx.io/flow-config"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  formatJsonPath,
  type JsonPathSegment,
  parseJsonPath,
} from "@chatbotx.io/utils/json-path"
import { containsVariablePlaceholder } from "@chatbotx.io/utils/variables"
import { XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useRef, useState } from "react"
import { useFormContext, useWatch } from "react-hook-form"
import { NoticeAlert } from "@/components/notice-alert"
import { ContactSearchCombobox } from "@/features/contacts/components/contact-search-combobox"
import type { useLeadConnectorStatus } from "@/features/integration-lead-connector/hooks/use-lead-connector-status"
import type { LeadConnectorTestResult } from "@/features/integration-lead-connector/schema"
import { buildDotPropPath } from "../external-request/components/json-path"
import {
  JsonTreeView,
  MAX_VISIBLE_CHILDREN,
} from "../external-request/components/json-tree-view"
import {
  ResponseMeta,
  RunTestButton,
} from "../external-request/components/run-test"
import { buildRequest, type LeadConnectorFormValues } from "./action-fields"
import { leadConnectorActionLabelKeys } from "./action-labels"
import { useFailureMessage } from "./failure-message"

/** Longest name or string the tree writes out. */
const MAX_TREE_TEXT = 200

export type TestInput = ReturnType<typeof buildRequest> & { contactId?: string }
export type TestOutcome =
  | { result: LeadConnectorTestResult }
  | { refusal: string }

const isJsonContainer = (value: unknown): value is object =>
  typeof value === "object" && value !== null

/** The dotted form where it reads back to the same value, else the `$` form. */
const pathOf = (segments: JsonPathSegment[]): string => {
  const dotted = buildDotPropPath(segments)
  const parsed = parseJsonPath(dotted)
  const readsBack =
    parsed?.length === segments.length &&
    parsed.every(
      (segment, index) => String(segment) === String(segments[index]),
    )
  return readsBack ? dotted : formatJsonPath(segments)
}

/** Whether the tree leaves part of the body out. Stops at the first such part. */
const isShortened = (body: object): boolean => {
  const pending: unknown[] = [body]
  while (pending.length > 0) {
    const value = pending.pop()
    if (typeof value === "string" && value.length > MAX_TREE_TEXT) {
      return true
    }
    if (isJsonContainer(value)) {
      const keys = Object.keys(value)
      if (
        keys.length > MAX_VISIBLE_CHILDREN ||
        keys.some((key) => key.length > MAX_TREE_TEXT)
      ) {
        return true
      }
      pending.push(...Object.values(value))
    }
  }
  return false
}

/** A write test whose answer came too late to be shown. */
export type EarlierTest = { action: LeadConnectorAction; succeeded: boolean }

/** Undefined when a test is already running, or the answer is not wanted. */
export type SendTest = (
  input: TestInput,
  /** Asked when the answer arrives: whether it still belongs to the form. */
  isCurrent: () => boolean,
) => Promise<TestOutcome | undefined>

type LeadConnectorTestOptions = { sendTest: SendTest }

/** The shown outcome and the contact, for one opening of the dialog. */
export const useLeadConnectorTest = (
  getInput: () => ReturnType<typeof buildRequest>,
  { sendTest }: LeadConnectorTestOptions,
) => {
  const [outcome, setOutcome] = useState<TestOutcome>()
  const [contact, setContactState] = useState<{ id: string; name: string }>()
  // Read when an answer arrives, where the state above would be an old copy.
  const contactIdRef = useRef<string>(undefined)
  const result = outcome && "result" in outcome ? outcome.result : undefined

  const currentInput = (): TestInput => ({
    ...getInput(),
    ...(contactIdRef.current ? { contactId: contactIdRef.current } : {}),
  })

  return {
    outcome,
    contact,
    currentInput,
    response: isJsonContainer(result?.body) ? result.body : undefined,
    clear: () => setOutcome(undefined),
    setContact: (next: { id: string; name: string } | undefined) => {
      contactIdRef.current = next?.id
      setContactState(next)
    },
    run: async (sent: TestInput) => {
      setOutcome(undefined)
      const answer = await sendTest(
        sent,
        () => JSON.stringify(currentInput()) === JSON.stringify(sent),
      )
      if (answer) {
        setOutcome(answer)
      }
    },
  }
}

type TestPanelProps = {
  test: ReturnType<typeof useLeadConnectorTest>
  status: ReturnType<typeof useLeadConnectorStatus>
  workspaceId: string
  canTestWithContact: boolean
  isRunning: boolean
  earlierTest: EarlierTest | undefined
  onSelectPath: (path: string) => void
}

const hasVariables = ({ request }: TestInput): boolean =>
  Object.values(request.fields).some((value) =>
    containsVariablePlaceholder(value),
  )

export const TestPanel = ({
  test,
  status,
  workspaceId,
  canTestWithContact,
  isRunning,
  earlierTest,
  onSelectPath,
}: TestPanelProps) => {
  const t = useTranslations()
  const { control, trigger } = useFormContext<LeadConnectorFormValues>()
  const [request, keysToRemove] = useWatch({
    control,
    name: ["request", "keysToRemove"],
  })
  const [isConfirming, setIsConfirming] = useState(false)
  // Exactly what is sent once confirmed, whatever the form holds by then.
  const [toConfirm, setToConfirm] = useState<TestInput>()
  // The action the member was asked to pick a contact for.
  const [askedFor, setAskedFor] = useState<LeadConnectorAction>()

  const { action } = request
  const usesVariables = hasVariables(buildRequest({ request, keysToRemove }))
  const lacksContact = usesVariables && !test.contact
  const isDisconnected =
    status.loadState === "loaded" && status.connection !== "connected"
  const isBlocked =
    status.loadState === "loading" ||
    isDisconnected ||
    (usesVariables && !canTestWithContact)

  const handleTest = async () => {
    // Taken with the values `trigger` judges, which may change while it does.
    const input = test.currentInput()
    const isValid = await trigger(["request", "keysToRemove"], {
      shouldFocus: true,
    })
    if (!isValid) {
      return
    }
    if (hasVariables(input) && !input.contactId) {
      setAskedFor(input.request.action)
      return
    }
    if (LEAD_CONNECTOR_ACTION_SPECS[input.request.action].effect === "read") {
      await test.run(input)
      return
    }
    setToConfirm(input)
    setIsConfirming(true)
  }

  return (
    <section className="flex flex-col gap-3">
      {isDisconnected ? (
        <DisconnectedNotice status={status} workspaceId={workspaceId} />
      ) : null}
      {canTestWithContact ? (
        <TestContact
          contact={test.contact}
          onChange={test.setContact}
          workspaceId={workspaceId}
        />
      ) : null}
      {usesVariables && !canTestWithContact ? (
        <p className="text-muted-foreground">
          {t("leadConnector.editor.typedValuesOnly")}
        </p>
      ) : null}

      <RunTestButton
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        disabled={isBlocked}
        focusableWhenDisabled
        isRunning={isRunning}
        onClick={handleTest}
      >
        {t("leadConnector.editor.testRequest")}
      </RunTestButton>

      {/* Always mounted, so a screen reader announces what appears in it. */}
      <div className="flex flex-col gap-1 empty:hidden" role="status">
        {isRunning ? (
          <span className="sr-only">{t("actions.loading")}</span>
        ) : null}
        {askedFor === action && lacksContact && canTestWithContact ? (
          <p className="text-destructive">
            {t("leadConnector.testErrors.contactRequired")}
          </p>
        ) : null}
        {earlierTest ? (
          <p>
            {t(
              earlierTest.succeeded
                ? "leadConnector.editor.earlierTest.succeeded"
                : "leadConnector.editor.earlierTest.failed",
              { action: t(leadConnectorActionLabelKeys[earlierTest.action]) },
            )}
          </p>
        ) : null}
        {test.outcome ? <OutcomeSummary outcome={test.outcome} /> : null}
      </div>
      {test.outcome && "result" in test.outcome ? (
        <ResponseBody onSelectPath={onSelectPath} response={test.response} />
      ) : null}

      {toConfirm ? (
        <ConfirmTest
          action={toConfirm.request.action}
          name={status.name}
          onConfirm={() => test.run(toConfirm)}
          onOpenChange={setIsConfirming}
          open={isConfirming}
        />
      ) : null}
    </section>
  )
}

type DisconnectedNoticeProps = Pick<TestPanelProps, "status" | "workspaceId">

const DisconnectedNotice = ({
  status,
  workspaceId,
}: DisconnectedNoticeProps) => {
  const t = useTranslations()
  return (
    <NoticeAlert
      actions={
        <a
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={`/space/${workspaceId}/settings/integrations/crm`}
          rel="noopener"
          target="_blank"
        >
          {t("leadConnector.editor.openSettings")}
        </a>
      }
      role="status"
      tone="warning"
    >
      {t(
        status.connection === "needsReauth"
          ? "leadConnector.editor.needsReconnect"
          : "leadConnector.editor.notConnected",
        { name: status.name },
      )}
    </NoticeAlert>
  )
}

type TestContactProps = {
  contact: { id: string; name: string } | undefined
  onChange: (contact: { id: string; name: string } | undefined) => void
  workspaceId: string
}

const TestContact = ({ contact, onChange, workspaceId }: TestContactProps) => {
  const t = useTranslations()
  const [isSearching, setIsSearching] = useState(false)
  const openerRef = useRef<HTMLButtonElement>(null)

  /** What had the focus goes away with the choice, so the opener takes it. */
  const change = (next: typeof contact) => {
    onChange(next)
    setIsSearching(false)
    openerRef.current?.focus()
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="font-medium">
          {t("leadConnector.editor.testWith")}
        </span>
        {contact ? <span className="truncate">{contact.name}</span> : null}
        <Button
          aria-expanded={isSearching}
          onClick={() => setIsSearching(!isSearching)}
          ref={openerRef}
          size="sm"
          type="button"
          variant="outline"
        >
          {contact
            ? t("leadConnector.editor.changeContact")
            : t("leadConnector.editor.chooseContact")}
        </Button>
        {contact ? (
          <Button
            aria-label={t("actions.clear")}
            onClick={() => change(undefined)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" className="size-4" />
          </Button>
        ) : null}
      </div>
      {isSearching ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: only keeps Enter in the search from submitting the step's form
        // biome-ignore lint/a11y/noNoninteractiveElementInteractions: same
        <div
          className="max-h-60 overflow-y-auto rounded-md border p-2"
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              event.target instanceof HTMLInputElement
            ) {
              event.preventDefault()
            }
          }}
        >
          <ContactSearchCombobox
            autoFocus
            onSelect={({ id, name }) => change({ id, name })}
            workspaceId={workspaceId}
          />
        </div>
      ) : null}
    </div>
  )
}

const OutcomeSummary = ({ outcome }: { outcome: TestOutcome }) => {
  const t = useTranslations()
  const failureMessage = useFailureMessage()
  if ("refusal" in outcome) {
    return <p className="text-destructive">{outcome.refusal}</p>
  }

  const { status, statusCode, durationMs, nothingFound, partial } =
    outcome.result
  const message = failureMessage(outcome.result)
  const isFailed = status === "failed"
  const headline = () => {
    if (partial) {
      return t("leadConnector.editor.result.tagsNotAdded")
    }
    if (isFailed) {
      return t("fields.status.failed")
    }
    return nothingFound || status === "nothingFound"
      ? t("leadConnector.editor.result.nothingFound")
      : t("states.success")
  }

  return (
    <div className="flex flex-col gap-1 rounded-md border bg-muted/50 p-3 text-xs">
      <p className={isFailed ? "text-destructive" : "font-medium"}>
        {headline()}
      </p>
      {/* Nothing was called at all, e.g. an empty value the CRM would refuse. */}
      {statusCode === null && durationMs === 0 ? null : (
        <ResponseMeta durationMs={durationMs} statusCode={statusCode} />
      )}
      {message ? (
        <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words">
          {message}
        </p>
      ) : null}
    </div>
  )
}

type ResponseBodyProps = Pick<TestPanelProps, "onSelectPath"> & {
  response: object | undefined
}

const ResponseBody = ({ response, onSelectPath }: ResponseBodyProps) => {
  const t = useTranslations()
  const shortened = useMemo(
    () => response !== undefined && isShortened(response),
    [response],
  )
  // Typing in the form re-renders this panel; the tree only follows the body.
  const tree = useMemo(
    () =>
      response ? (
        <JsonTreeView
          data={response}
          formatPath={pathOf}
          maxDepth={Number.POSITIVE_INFINITY}
          maxTextLength={MAX_TREE_TEXT}
          onSelectPath={onSelectPath}
          selectByValue
        />
      ) : null,
    [response, onSelectPath],
  )

  if (!response) {
    return (
      <p className="text-muted-foreground text-xs">
        {t("leadConnector.editor.noJson")}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-xs">
        {t("leadConnector.editor.help.pickValue")}
      </p>
      {shortened ? (
        <p className="text-muted-foreground text-xs">
          {t("leadConnector.editor.shortened")}
        </p>
      ) : null}
      <div className="max-h-64 overflow-auto rounded-md border bg-muted/50 p-2">
        {tree}
      </div>
    </div>
  )
}

type ConfirmTestProps = {
  action: LeadConnectorAction
  name: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}

/** A test of a write is a real write, so it is named and confirmed first. */
const ConfirmTest = ({
  action,
  name,
  open,
  onOpenChange,
  onConfirm,
}: ConfirmTestProps) => {
  const t = useTranslations()
  const actionLabel = t(leadConnectorActionLabelKeys[action])
  const isDelete = LEAD_CONNECTOR_ACTION_SPECS[action].effect === "delete"
  const warning = () => {
    if (!isDelete) {
      return t("leadConnector.editor.confirm.write", { name })
    }
    return action === "deleteContact"
      ? t("leadConnector.editor.confirm.deleteContact", { name })
      : t("leadConnector.editor.confirm.deleteOpportunity", { name })
  }

  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent overlayProps={{ forceRender: true }}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("leadConnector.editor.confirm.title", { action: actionLabel })}
          </AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {warning()}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            className={buttonVariants({
              variant: isDelete ? "destructive" : "default",
            })}
            onClick={onConfirm}
          >
            {actionLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
