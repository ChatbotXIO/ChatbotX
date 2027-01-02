"use client"

import { supportedAudiencesByChannel } from "@chatbotx.io/business/ads-conversion/rule-audience"
import { MAX_BATCH_RULE_DESTINATIONS } from "@chatbotx.io/business/ads-conversion/schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import {
  batchCreateConversionRulesAction,
  createConversionRuleAction,
  updateConversionRuleAction,
} from "../actions/rule"
import {
  useConversionDestination,
  useInvalidateRules,
} from "../hooks/use-conversions"
import { useRuleTriggerLabels } from "../hooks/use-sources"
import { disabledReasonFor } from "../lib/access"
import {
  describeDestination,
  describeDestinationRef,
} from "../lib/destination-label"
import { integrationOfRule } from "../lib/destination-rules"
import { type BatchRuleResult, summarizeBatch } from "../lib/rule-apply"
import {
  batchRejectionLabelKey,
  ruleRefusalMessageKey,
} from "../lib/rule-errors"
import {
  draftIssue,
  draftOf,
  newDraft,
  type RuleDraft,
  type RuleListItem,
  ruleFieldsOf,
  updateFieldsOf,
  withTrigger,
} from "../lib/rule-form"
import { describeRule } from "../lib/rule-sentence"
import { triggerNamesOf } from "../lib/rule-trigger-labels"
import { useConversionsAccess } from "./conversions-access-provider"
import { DestinationMultiSelect } from "./destination-multi-select"
import type { DestinationPick } from "./destination-search-list"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { RuleAudienceField } from "./rule-audience-field"
import { RuleTriggerFields } from "./rule-trigger-fields"
import { RuleValueFields } from "./rule-value-fields"

type ChannelOfRule = NonNullable<
  ReturnType<typeof integrationOfRule>
>["channel"]

type Props = {
  /** The rule being edited; none creates one. */
  rule?: RuleListItem
  /** A new rule starts on this destination (the page is narrowed to it). */
  presetDestinationKey?: string
  onClose: () => void
}

type Phase =
  | { kind: "edit" }
  | { kind: "preview"; results: BatchRuleResult[] }
  | { kind: "result"; results: BatchRuleResult[] }
  | { kind: "warnings"; count: number }

/** The channel and integration of a destination picked for a new rule; none for a Google Ads account. */
const integrationOfDestination = (
  destination:
    | { channel: ChannelOfRule | null; integrationId: string }
    | undefined,
) =>
  destination?.channel
    ? {
        channel: destination.channel,
        integrationId: destination.integrationId,
      }
    : null

const APPLY_LABEL_ID = "conversions-rule-apply-to"

/**
 * Creates or edits one Auto send rule. A new rule goes to the named destinations
 * the seller picks in one field: one is created at once; for several, the server
 * first says which ones already have an equivalent rule (they are skipped) and
 * only the confirm button creates anything. There is deliberately no "all
 * destinations": it would read as "and every one I connect later".
 */
export function RuleDialog({ rule, presetDestinationKey, onClose }: Props) {
  const t = useTranslations()
  const format = useFormatter()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const invalidate = useInvalidateRules()
  const reason = disabledReasonFor(access, "write")
  const [draft, setDraft] = useState<RuleDraft>(() =>
    rule ? draftOf(rule) : newDraft(access.defaultCurrency.chat),
  )
  // A rule opened from one destination starts on it; its name is read below.
  const [chosen, setChosen] = useState<DestinationPick[]>(() =>
    presetDestinationKey ? [{ key: presetDestinationKey, label: "" }] : [],
  )
  const [phase, setPhase] = useState<Phase>({ kind: "edit" })
  const editing = rule !== undefined
  const isBatch = chosen.length > 1
  const singleKey = chosen.length === 1 ? (chosen[0]?.key ?? null) : null

  // The one destination of a new rule: its channel and integration offer its templates.
  const single = useConversionDestination(editing ? null : singleKey).data
  const preset = useConversionDestination(
    editing ? null : (presetDestinationKey ?? null),
  ).data
  // The preset destination was not picked from the list, so it has no name until it is read.
  const picked = chosen.map((pick) =>
    pick.label === "" && preset?.destinationKey === pick.key
      ? { ...pick, label: describeDestination(t, preset) }
      : pick,
  )
  // An edit keeps the rule's channel; a new rule takes the one destination's.
  const channel = rule ? rule.channel : single?.channel
  const adCustomersOnlyLocked = channel
    ? !supportedAudiencesByChannel[channel].has("everyone")
    : false
  // A destination that takes only ad customers overrides an unticked box.
  const submitted: RuleDraft = adCustomersOnlyLocked
    ? { ...draft, audience: "adAttributed" }
    : draft
  const issue = draftIssue(draft)
  // An edit keeps the rule's own destination; only a new rule needs one picked.
  const ready =
    reason === null && issue === null && (editing || chosen.length > 0)

  const changeDestinations = (next: DestinationPick[]) => {
    // A template belongs to one destination: picking several drops it.
    if (next.length > 1 && draft.trigger.type === "templateSent") {
      setDraft((current) => ({
        ...newDraft(access.defaultCurrency.chat),
        audience: current.audience,
      }))
    }
    setChosen(next)
  }

  const fail = () => toast.error(t("conversions.error.actionFailed"))
  // A refusal comes back as data, worded here; any other failure is `onError`.
  const saved = ({
    data,
  }: {
    data?: Awaited<ReturnType<typeof createConversionRuleAction>>["data"]
  }) => {
    if (!data) {
      return
    }
    if (data.success) {
      finish(data.data.duplicateWarnings.length)
    } else {
      toast.error(t(ruleRefusalMessageKey[data.refusal]))
    }
  }
  const create = useAction(createConversionRuleAction.bind(null, workspaceId), {
    onSuccess: saved,
    onError: fail,
  })
  const update = useAction(updateConversionRuleAction.bind(null, workspaceId), {
    onSuccess: saved,
    onError: fail,
  })
  const preview = useAction(
    batchCreateConversionRulesAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) =>
        data && setPhase({ kind: "preview", results: data.results }),
      onError: fail,
    },
  )
  const apply = useAction(
    batchCreateConversionRulesAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (data) {
          setPhase({ kind: "result", results: data.results })
          invalidate()
        }
      },
      onError: fail,
    },
  )
  const isBusy =
    create.isPending || update.isPending || preview.isPending || apply.isPending

  const finish = (duplicates: number) => {
    invalidate()
    if (duplicates > 0) {
      setPhase({ kind: "warnings", count: duplicates })
      return
    }
    toast.success(t("conversions.rule.saved"))
    onClose()
  }

  const save = () => {
    if (rule) {
      update.execute({
        id: rule.id,
        // A rule someone else changed meanwhile is refused instead of overwritten.
        expectedUpdatedAt: rule.updatedAt,
        ...updateFieldsOf(submitted),
      })
    } else if (singleKey) {
      create.execute({
        destinationKey: singleKey,
        ...ruleFieldsOf(submitted),
      })
    } else {
      preview.execute({
        rule: ruleFieldsOf(submitted),
        destinationKeys: chosen.map(({ key }) => key),
        dryRun: true,
      })
    }
  }

  const triggerNames = useRuleTriggerLabels([draft.trigger])
  const sentence = describeRule(t, format, {
    ...submitted,
    value: draft.value === "" ? null : draft.value,
    currency: draft.currency === "" ? null : draft.currency,
  })
  // Where the rule's templates come from: its own integration, or the one picked.
  const integration = rule
    ? integrationOfRule(rule)
    : integrationOfDestination(single)
  const destinationLabel = (() => {
    if (rule) {
      return rule.destination
        ? describeDestinationRef(t, rule.destination)
        : t("conversions.events.destinationRemoved")
    }
    return single ? describeDestination(t, single) : null
  })()

  const body = (() => {
    if (phase.kind === "warnings") {
      return (
        <p className="text-sm" role="status">
          {t("conversions.rule.warnings", { count: phase.count })}
        </p>
      )
    }
    if (phase.kind === "preview" || phase.kind === "result") {
      return (
        <BatchOutcome
          chosen={picked}
          done={phase.kind === "result"}
          results={phase.results}
        />
      )
    }
    return (
      <div className="flex flex-col gap-5">
        {editing ? null : (
          <div className="flex flex-col gap-1.5">
            <Label id={APPLY_LABEL_ID}>
              {t("conversions.rule.apply.label")}
            </Label>
            <DestinationMultiSelect
              disabled={isBusy}
              labelId={APPLY_LABEL_ID}
              max={MAX_BATCH_RULE_DESTINATIONS}
              onChange={changeDestinations}
              value={picked}
            />
          </div>
        )}
        <RuleTriggerFields
          allowTemplates={!isBatch}
          destination={integration}
          disabled={isBusy}
          onChange={(trigger) =>
            setDraft((current) => withTrigger(current, trigger))
          }
          trigger={draft.trigger}
        />
        <RuleValueFields disabled={isBusy} draft={draft} onChange={setDraft} />
        <RuleAudienceField
          adCustomersOnly={draft.audience === "adAttributed"}
          disabled={isBusy}
          locked={adCustomersOnlyLocked}
          onAdCustomersOnlyChange={(adCustomersOnly) =>
            setDraft((current) => ({
              ...current,
              audience: adCustomersOnly ? "adAttributed" : "everyone",
            }))
          }
        />
        <p className="rounded-lg bg-muted/50 p-3 text-sm">
          {sentence}
          <span className="block truncate text-muted-foreground text-xs">
            {triggerNamesOf(draft.trigger, triggerNames.data)}
          </span>
        </p>
      </div>
    )
  })()

  // Back from the preview returns to the form; every other phase ends the dialog.
  const leave = () =>
    phase.kind === "preview" ? setPhase({ kind: "edit" }) : onClose()
  const primaryLabelKey = (() => {
    if (editing) {
      return "actions.save"
    }
    return isBatch ? "conversions.rule.apply.review" : "actions.create"
  })()
  const leaveLabelKey = {
    edit: "actions.cancel",
    preview: "actions.back",
    result: "conversions.rule.dialog.done",
    warnings: "conversions.rule.dialog.done",
  }[phase.kind]

  const wouldCreate =
    phase.kind === "preview" ? summarizeBatch(phase.results).create.length : 0

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t(
              editing
                ? "conversions.rule.dialog.editTitle"
                : "conversions.rule.dialog.createTitle",
            )}
          </DialogTitle>
          {destinationLabel ? (
            <DialogDescription>{destinationLabel}</DialogDescription>
          ) : null}
        </DialogHeader>
        {body}
        <DialogFooter className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-end">
          <DisabledReasonHint reason={reason} />
          <Button
            disabled={isBusy}
            onClick={leave}
            type="button"
            variant="outline"
          >
            {t(leaveLabelKey)}
          </Button>
          {phase.kind === "edit" ? (
            <Button disabled={!ready || isBusy} onClick={save} type="button">
              {isBusy ? <Loader2Icon className="animate-spin" /> : null}
              {t(primaryLabelKey)}
            </Button>
          ) : null}
          {phase.kind === "preview" ? (
            <Button
              disabled={wouldCreate === 0 || apply.isPending}
              onClick={() =>
                apply.execute({
                  rule: ruleFieldsOf(submitted),
                  destinationKeys: chosen.map(({ key }) => key),
                })
              }
              type="button"
            >
              {apply.isPending ? (
                <Loader2Icon className="animate-spin" />
              ) : null}
              {t("conversions.rule.apply.confirm", {
                rules: wouldCreate,
                destinations: wouldCreate,
              })}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Per destination: what the call did (or would do), with the reason for the ones left out. */
function BatchOutcome({
  chosen,
  results,
  done,
}: {
  chosen: DestinationPick[]
  results: BatchRuleResult[]
  done: boolean
}) {
  const t = useTranslations()
  const groups = summarizeBatch(results)
  const rows = [
    {
      key: "create",
      label: t(
        done
          ? "conversions.rule.apply.created"
          : "conversions.rule.apply.willCreate",
      ),
      items: groups.create,
      variant: "secondary" as const,
    },
    {
      key: "existing",
      label: t("conversions.rule.apply.skipped"),
      items: groups.existing,
      variant: "outline" as const,
    },
    {
      key: "rejected",
      label: t("conversions.rule.apply.rejectedTitle"),
      items: groups.rejected,
      variant: "destructive" as const,
    },
  ].filter(({ items }) => items.length > 0)

  return (
    <div className="flex flex-col gap-4">
      {rows.map(({ key, label, items, variant }) => (
        <section className="flex flex-col gap-1.5" key={key}>
          <h4 className="flex items-center gap-2 font-medium text-sm">
            <Badge variant={variant}>{items.length}</Badge>
            {label}
          </h4>
          <ul className="flex flex-col gap-1 text-sm">
            {items.map((item) => {
              const label = chosen.find(
                ({ key }) => key === item.destinationKey,
              )?.label
              return (
                <li
                  className="flex flex-col rounded-md border px-3 py-1.5"
                  key={item.destinationKey}
                >
                  <span>{label ?? item.destinationKey}</span>
                  {item.error ? (
                    <span className="text-muted-foreground text-xs">
                      {t(batchRejectionLabelKey(item.error.code))}
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
