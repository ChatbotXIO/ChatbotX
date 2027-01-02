"use client"
import {
  type IssueCommand,
  intelligenceOutcome,
  intelligencePriority,
} from "@chatbotx.io/database/partials"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { z } from "zod"
import { OptionRow } from "@/features/conversations/components/filters/filter-rows"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateIntelligence } from "../hooks/use-intelligence"
import { intelligenceErrorKey } from "../lib/error-key"
import { commandKeys, outcomes, priorities } from "../lib/labels"
import { EvidenceLinks } from "./evidence-links"

const formSchema = z.object({
  command: z.enum([
    "CORRECT",
    "REOPEN",
    "MERGE",
    "SPLIT",
    "MOVE",
    "REVIEW",
    "VERIFY",
    "REOPEN_COMMITMENT",
  ]),
  title: z.string().max(200),
  reason: z.string().trim().min(1).max(2000),
  targetId: z.string(),
  outcome: intelligenceOutcome,
  priority: intelligencePriority,
  state: z.enum(["OPEN", "CLOSED"]),
  referenceId: z.string(),
  reviewId: z.string(),
  acceptMatch: z.enum(["yes", "no"]),
})
type Detail = Awaited<
  ReturnType<typeof client.conversationIntelligenceAPI.getIssue>
>
type Commitment = Detail["commitments"][number]

type EditorProps = {
  workspaceId: string
  conversationId: string
  detail?: Detail
  commitment?: Commitment
  options: Awaited<
    ReturnType<typeof client.conversationIntelligenceAPI.listIssues>
  >["items"]
  onDone: (id: string | null) => void
}

/**
 * What a correction sends: only what the person changed, because every field
 * sent is pinned against later analyses. A new outcome takes the state with it,
 * so the two cannot drift apart. Saved with nothing changed, it confirms the
 * values shown.
 */
function correction(
  issue: Detail["issue"] | undefined,
  values: Pick<
    z.infer<typeof formSchema>,
    "title" | "state" | "outcome" | "priority"
  >,
) {
  const sameOutcome = values.outcome === issue?.outcome
  const edited = {
    title: values.title && values.title !== issue?.title ? values.title : null,
    state: sameOutcome && values.state === issue?.state ? null : values.state,
    outcome: sameOutcome ? null : values.outcome,
    priority: values.priority === issue?.priority ? null : values.priority,
  }
  return Object.values(edited).some(Boolean)
    ? edited
    : { ...values, title: null }
}

function editorTitle(commitment?: Commitment) {
  if (!commitment) {
    return "editIssues"
  }
  return commitment.state === "VERIFIED"
    ? "reopenCommitment"
    : "verifyCommitments"
}
function defaultCommand(commitment?: Commitment) {
  if (!commitment) {
    return "CORRECT"
  }
  return commitment.state === "VERIFIED" ? "REOPEN_COMMITMENT" : "VERIFY"
}

export function IssueEditor(props: EditorProps) {
  const t = useTranslations("conversationIntelligence")
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button onClick={() => setOpen(true)} type="button" variant="outline">
        {t(editorTitle(props.commitment))}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        {open && <IssueDraft {...props} close={() => setOpen(false)} />}
      </Dialog>
    </>
  )
}

function IssueDraft({
  workspaceId,
  conversationId,
  detail: liveDetail,
  commitment: liveCommitment,
  options,
  onDone,
  close,
}: EditorProps & { close: () => void }) {
  const t = useTranslations("conversationIntelligence")
  const actions = useTranslations("actions")
  const [detail] = useState(liveDetail)
  const [commitment] = useState(liveCommitment)
  const [target, setTarget] = useState<EditorProps["options"][number]>()
  const [analysisId, setAnalysisId] = useState<string>()
  const [error, setError] = useState<string | null>(null)
  const [occurrenceIds, setOccurrences] = useState<string[]>([])
  const [commitmentIds, setCommitments] = useState<string[]>([])
  const retry = useRef<{ payload: string; operationId: string } | null>(null)
  const invalidate = useInvalidateIntelligence(workspaceId, conversationId)
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      command: defaultCommand(commitment),
      title: detail?.issue.title ?? "",
      reason: "",
      targetId: "",
      outcome: detail?.issue.outcome ?? "UNKNOWN",
      priority: detail?.issue.priority ?? "NONE",
      state: detail?.issue.state ?? "OPEN",
      referenceId: "",
      reviewId: "",
      acceptMatch: "yes",
    },
  })
  const acceptMatch = useWatch({ control: form.control, name: "acceptMatch" })
  const referenceId = useWatch({ control: form.control, name: "referenceId" })
  const command = useWatch({ control: form.control, name: "command" })
  const reviewId = useWatch({ control: form.control, name: "reviewId" })
  const accepting = command === "REVIEW" && acceptMatch === "yes"
  const proposedId = accepting
    ? detail?.occurrences.find((item) => item.id === reviewId)?.proposedIssueId
    : null
  const proposed = useQuery(
    orpc.conversationIntelligenceAPI.getIssue.queryOptions({
      input: { workspaceId, id: conversationId, issueId: proposedId ?? "0" },
      enabled: !!proposedId,
    }),
  )
  const destination = accepting ? proposed.data?.issue : target
  const missingProposal =
    accepting &&
    (!proposedId || destination?.id !== proposedId || proposed.isError)
  const verifying = command === "VERIFY"
  const latest = useQuery(
    orpc.conversationIntelligenceAPI.get.queryOptions({
      input: { workspaceId, id: conversationId },
      enabled: verifying,
    }),
  )
  const changed =
    liveDetail?.issue.version !== detail?.issue.version ||
    liveCommitment?.version !== commitment?.version ||
    (target &&
      options.find((item) => item.id === target.id)?.version !==
        target.version) ||
    (analysisId && analysisId !== latest.data?.analysis?.id)
  const submit = form.handleSubmit(async (values) => {
    if (missingProposal) {
      return
    }
    setError(null)
    const needsTarget =
      values.command === "MOVE" ||
      values.command === "MERGE" ||
      (values.command === "REVIEW" && values.acceptMatch === "yes")
    const { title, state, outcome, priority } = values
    const corrected =
      values.command === "CORRECT"
        ? correction(detail?.issue, { title, state, outcome, priority })
        : {
            title: values.command === "SPLIT" ? title || null : null,
            state: null,
            outcome: null,
            priority: null,
          }
    const body: Omit<IssueCommand, "operationId"> = {
      command: values.command,
      issueId: detail?.issue.id ?? commitment?.issueId ?? null,
      expectedVersion: commitment?.version ?? detail?.issue.version ?? 1,
      targetId: needsTarget ? (destination?.id ?? null) : null,
      targetVersion: needsTarget ? (destination?.version ?? null) : null,
      occurrenceIds,
      commitmentIds,
      commitmentId: commitment?.id ?? null,
      reviewId: values.reviewId || null,
      acceptMatch: values.acceptMatch === "yes",
      ...corrected,
      reason: values.reason,
      evidence:
        values.command === "VERIFY" && analysisId && values.referenceId
          ? {
              analysisId,
              referenceId: values.referenceId,
            }
          : null,
    }
    const payload = JSON.stringify(body)
    if (retry.current?.payload !== payload) {
      retry.current = { payload, operationId: crypto.randomUUID() }
    }
    try {
      const result = await client.conversationIntelligenceAPI.commandIssue({
        ...body,
        operationId: retry.current.operationId,
        workspaceId,
        id: conversationId,
      })
      await invalidate()
      onDone(result.issueId)
      close()
    } catch (failure) {
      setError(t(intelligenceErrorKey(failure)))
      // Keep the current form mounted if a network retry fails.
      if (intelligenceErrorKey(failure) === "conflict") {
        await invalidate()
      }
    }
  })
  const toggle = (values: string[], id: string) =>
    values.includes(id)
      ? values.filter((value) => value !== id)
      : [...values, id]
  return (
    <DialogContent className="max-h-[85vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{t(editorTitle(commitment))}</DialogTitle>
      </DialogHeader>
      <Form {...form}>
        <form className="space-y-3" onSubmit={submit}>
          {!commitment && (
            <SelectField
              label={t("action")}
              name="command"
              options={(
                [
                  "CORRECT",
                  "REOPEN",
                  "MERGE",
                  "SPLIT",
                  "MOVE",
                  "REVIEW",
                ] as const
              ).map((value) => ({ value, label: t(commandKeys[value]) }))}
              required
              triggerValueChange={() => {
                setOccurrences([])
                setCommitments([])
                setTarget(undefined)
                form.setValue("targetId", "")
              }}
            />
          )}
          {["CORRECT", "SPLIT"].includes(command) && (
            <InputField label={t("issueTitle")} name="title" required />
          )}
          {command === "CORRECT" && (
            <>
              <SelectField
                label={t("outcome")}
                name="outcome"
                options={intelligenceOutcome.options.map((value) => ({
                  value,
                  label: t(outcomes[value]),
                }))}
                required
                triggerValueChange={(value) => {
                  if (value === "RESOLVED") {
                    form.setValue("state", "CLOSED")
                  } else if (detail?.issue.outcome === "RESOLVED") {
                    form.setValue("state", "OPEN")
                  }
                }}
              />
              <SelectField
                label={t("priority")}
                name="priority"
                options={intelligencePriority.options.map((value) => ({
                  value,
                  label: t(priorities[value]),
                }))}
                required
              />
              <SelectField
                label={t("state")}
                name="state"
                options={[
                  { value: "OPEN", label: t("openIssues") },
                  { value: "CLOSED", label: t("closedIssues") },
                ]}
                required
              />
            </>
          )}
          {accepting && proposedId && (
            <p>
              {t("targetIssue")} ·{" "}
              {proposed.isError ? t("sourceUnavailable") : destination?.title}
            </p>
          )}
          {["MERGE", "MOVE"].includes(command) && (
            <SelectField
              label={t("targetIssue")}
              name="targetId"
              options={options
                .filter((issue) => issue.id !== detail?.issue.id)
                .map((issue) => ({ value: issue.id, label: issue.title }))}
              required
              triggerValueChange={(id) =>
                setTarget(options.find((issue) => issue.id === id))
              }
            />
          )}
          {["MOVE", "SPLIT"].includes(command) &&
            detail?.occurrences.map((item, index) => (
              <OptionRow
                checked={occurrenceIds.includes(item.id)}
                key={item.id}
                onCheckedChange={() =>
                  setOccurrences(toggle(occurrenceIds, item.id))
                }
              >
                {t("occurrence", { number: index + 1 })}
              </OptionRow>
            ))}
          {(["MOVE", "SPLIT"].includes(command) ||
            (command === "REVIEW" && acceptMatch === "yes")) &&
            detail?.commitments.map((item) => (
              <OptionRow
                checked={commitmentIds.includes(item.id)}
                key={item.id}
                onCheckedChange={() =>
                  setCommitments(toggle(commitmentIds, item.id))
                }
              >
                {item.description}
              </OptionRow>
            ))}
          {command === "REVIEW" && (
            <>
              <SelectField
                label={t("reviewMatch")}
                name="reviewId"
                options={(detail?.occurrences ?? [])
                  .filter((item) => item.proposedIssueId)
                  .map((item, index) => ({
                    value: item.id,
                    label: t("occurrence", { number: index + 1 }),
                  }))}
                required
              />
              <SelectField
                label={t("action")}
                name="acceptMatch"
                options={[
                  { value: "yes", label: t("acceptMatch") },
                  { value: "no", label: t("keepMatch") },
                ]}
                required
              />
            </>
          )}
          {verifying && (
            <SelectField
              label={t("evidence")}
              name="referenceId"
              options={(latest.data?.analysis?.sources ?? []).map(
                (_, index) => ({
                  value: `m${index + 1}`,
                  label: t("source", { number: index + 1 }),
                }),
              )}
              required
              triggerValueChange={() =>
                setAnalysisId(latest.data?.analysis?.id)
              }
            />
          )}
          {verifying && analysisId && referenceId && !latest.isError && (
            <EvidenceLinks
              analysisId={analysisId}
              conversationId={conversationId}
              refs={[referenceId]}
              workspaceId={workspaceId}
            />
          )}
          <TextareaField label={t("reason")} name="reason" required />
          {(changed || error) && (
            <div role="alert">
              {error ?? t("conflict")}
              <Button
                onClick={async () => {
                  try {
                    await invalidate(true)
                    close()
                  } catch {
                    setError(t("error"))
                  }
                }}
                type="button"
                variant="link"
              >
                {t("reload")}
              </Button>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button
              disabled={form.formState.isSubmitting}
              onClick={close}
              type="button"
              variant="outline"
            >
              {actions("cancel")}
            </Button>
            <Button
              disabled={form.formState.isSubmitting || missingProposal}
              type="submit"
            >
              {actions("save")}
            </Button>
          </div>
        </form>
      </Form>
    </DialogContent>
  )
}
