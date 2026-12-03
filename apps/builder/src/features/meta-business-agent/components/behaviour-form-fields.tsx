"use client"

import { FOLLOW_UP_DELAYS } from "@chatbotx.io/business/meta-business-agent/constants"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  RadioGroup,
  RadioGroupItem,
} from "@chatbotx.io/ui/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type FormEvent, type ReactNode, useState } from "react"
import {
  type BehaviourDraft,
  type BehaviourDraftIssue,
  DEFAULT_FOLLOW_UP_DELAY,
  describeInterval,
  type FollowUpDelay,
  type HandoffMode,
  type IntervalUnit,
  isFollowUpDelay,
  isHandoffMode,
} from "../lib/behaviour-draft"
import { updateBehaviourShape } from "../schema/behaviour"
import { MAX_INFO_LENGTH } from "../schema/knowledge"

const HANDOFF_MODE_LABEL_KEYS = {
  default: "metaBusinessAgent.behaviour.handoffModes.default",
  aiWritten: "metaBusinessAgent.behaviour.handoffModes.aiWritten",
  custom: "metaBusinessAgent.behaviour.handoffModes.custom",
} as const satisfies Record<HandoffMode, string>

const HANDOFF_MODES = [
  "default",
  "aiWritten",
  "custom",
] as const satisfies readonly HandoffMode[]

const FOLLOW_UP_DELAY_LABEL_KEYS = {
  "5m": "metaBusinessAgent.behaviour.delays.5m",
  "15m": "metaBusinessAgent.behaviour.delays.15m",
  "30m": "metaBusinessAgent.behaviour.delays.30m",
  "1h": "metaBusinessAgent.behaviour.delays.1h",
  "2h": "metaBusinessAgent.behaviour.delays.2h",
  "8h": "metaBusinessAgent.behaviour.delays.8h",
  "24h": "metaBusinessAgent.behaviour.delays.24h",
} as const satisfies Record<FollowUpDelay, string>

const INTERVAL_LABEL_KEYS = {
  hours: "metaBusinessAgent.behaviour.interval.hours",
  minutes: "metaBusinessAgent.behaviour.interval.minutes",
  seconds: "metaBusinessAgent.behaviour.interval.seconds",
} as const satisfies Record<IntervalUnit, string>

const ISSUE_KEYS = {
  customMessageRequired: "metaBusinessAgent.behaviour.customMessageRequired",
  followUpDelayRequired: "metaBusinessAgent.behaviour.followUpDelayRequired",
} as const satisfies Record<BehaviourDraftIssue, string>

// The phrase limits live in the schema the server checks: ask it, never copy them.
const phraseSchema = updateBehaviourShape.neverSayPhrases.unwrap().element
const PHRASE_MAX_LENGTH = phraseSchema.maxLength ?? undefined
const canHoldPhrases = (phrases: readonly string[]) =>
  updateBehaviourShape.neverSayPhrases.safeParse(phrases).success

type BehaviourFieldsProps = {
  draft: BehaviourDraft
  onChange: (patch: Partial<BehaviourDraft>) => void
  disabled: boolean
  /** The unlabelled interval Meta reports for a follow-up it already has, in seconds. */
  unknownIntervalSeconds: number | null
  issue: BehaviourDraftIssue | null
}

/** The editable form of the "Handover and follow-up" dialog. */
export function BehaviourFields({
  draft,
  onChange,
  disabled,
  unknownIntervalSeconds,
  issue,
}: BehaviourFieldsProps) {
  const t = useTranslations()
  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <Label htmlFor="mba-behaviour-release">
              {t("metaBusinessAgent.behaviour.letGo")}
            </Label>
            <p className="text-muted-foreground text-xs">
              {t("metaBusinessAgent.behaviour.letGoHint")}
            </p>
          </div>
          <Switch
            checked={draft.releaseAfterHandoff}
            disabled={disabled}
            id="mba-behaviour-release"
            onCheckedChange={(checked) =>
              onChange({ releaseAfterHandoff: checked })
            }
          />
        </div>
        {draft.releaseAfterHandoff ? null : (
          <p className="text-amber-700 text-xs dark:text-amber-400">
            {t("metaBusinessAgent.behaviour.letGoOffWarning")}
          </p>
        )}
      </section>
      <HandoffMessageField
        disabled={disabled}
        draft={draft}
        issue={issue}
        onChange={onChange}
      />
      <FollowUpField
        disabled={disabled}
        draft={draft}
        issue={issue}
        onChange={onChange}
        unknownIntervalSeconds={unknownIntervalSeconds}
      />
      <PhrasesField
        disabled={disabled}
        onChange={(neverSayPhrases) => onChange({ neverSayPhrases })}
        phrases={draft.neverSayPhrases}
      />
    </div>
  )
}

type FieldProps = Pick<
  BehaviourFieldsProps,
  "draft" | "onChange" | "disabled" | "issue"
>

function HandoffMessageField({ draft, onChange, disabled, issue }: FieldProps) {
  const t = useTranslations()
  // Meta keeps no handoff message while release is off, so there is nothing to choose.
  const isMessageLocked = disabled || !draft.releaseAfterHandoff
  return (
    <section className="space-y-2">
      <div className="space-y-0.5">
        <Label id="mba-behaviour-handoff-label">
          {t("metaBusinessAgent.behaviour.handoffMessage")}
        </Label>
        <p className="text-muted-foreground text-xs">
          {t("metaBusinessAgent.behaviour.handoffMessageHint")}
        </p>
        {draft.releaseAfterHandoff ? null : (
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.behaviour.handoffMessageOffNote")}
          </p>
        )}
      </div>
      <RadioGroup
        aria-labelledby="mba-behaviour-handoff-label"
        disabled={isMessageLocked}
        onValueChange={(value) => {
          if (isHandoffMode(value)) {
            onChange({ handoffMode: value })
          }
        }}
        value={draft.handoffMode}
      >
        {HANDOFF_MODES.map((mode) => (
          <div className="flex items-center gap-2" key={mode}>
            <RadioGroupItem id={`mba-behaviour-mode-${mode}`} value={mode} />
            <Label
              className="font-normal"
              htmlFor={`mba-behaviour-mode-${mode}`}
            >
              {t(HANDOFF_MODE_LABEL_KEYS[mode])}
            </Label>
          </div>
        ))}
      </RadioGroup>
      {draft.handoffMode === "custom" ? (
        <div className="space-y-1">
          <Label htmlFor="mba-behaviour-handoff-text">
            {t("metaBusinessAgent.behaviour.customMessage")}
          </Label>
          <Textarea
            disabled={isMessageLocked}
            id="mba-behaviour-handoff-text"
            maxLength={MAX_INFO_LENGTH}
            onChange={(event) => onChange({ handoffText: event.target.value })}
            rows={3}
            value={draft.handoffText}
          />
          {issue === "customMessageRequired" ? (
            <p className="text-destructive text-xs" role="alert">
              {t(ISSUE_KEYS.customMessageRequired)}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

type FollowUpFieldProps = FieldProps &
  Pick<BehaviourFieldsProps, "unknownIntervalSeconds">

function FollowUpField({
  draft,
  onChange,
  disabled,
  issue,
  unknownIntervalSeconds,
}: FollowUpFieldProps) {
  const t = useTranslations()
  const delayItems = FOLLOW_UP_DELAYS.map((delay) => ({
    value: delay,
    label: t(FOLLOW_UP_DELAY_LABEL_KEYS[delay]),
  }))
  const interval =
    unknownIntervalSeconds === null
      ? null
      : describeInterval(unknownIntervalSeconds)
  return (
    <section className="space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <Label htmlFor="mba-behaviour-follow-up">
            {t("metaBusinessAgent.behaviour.followUp")}
          </Label>
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.behaviour.followUpHint")}
          </p>
        </div>
        <Switch
          checked={draft.followUpOn}
          disabled={disabled}
          id="mba-behaviour-follow-up"
          onCheckedChange={(checked) =>
            onChange({
              followUpOn: checked,
              followUpDelay: checked
                ? (draft.followUpDelay ?? DEFAULT_FOLLOW_UP_DELAY)
                : null,
            })
          }
        />
      </div>
      {draft.followUpOn ? (
        <div className="space-y-3">
          <div className="space-y-1">
            <Label id="mba-behaviour-delay-label">
              {t("metaBusinessAgent.behaviour.followUpDelay")}
            </Label>
            <Select
              disabled={disabled}
              items={delayItems}
              onValueChange={(value) => {
                if (isFollowUpDelay(value)) {
                  onChange({ followUpDelay: value })
                }
              }}
              value={draft.followUpDelay}
            >
              <SelectTrigger
                aria-labelledby="mba-behaviour-delay-label"
                className="w-48"
              >
                <SelectValue
                  placeholder={t("metaBusinessAgent.behaviour.pickDelay")}
                />
              </SelectTrigger>
              <SelectContent>
                {delayItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {draft.followUpDelay === null && interval ? (
              <p className="text-muted-foreground text-xs">
                {t("metaBusinessAgent.behaviour.currentInterval", {
                  interval: t(INTERVAL_LABEL_KEYS[interval.unit], {
                    count: interval.count,
                  }),
                })}
              </p>
            ) : null}
            {issue === "followUpDelayRequired" ? (
              <p className="text-destructive text-xs" role="alert">
                {t(ISSUE_KEYS.followUpDelayRequired)}
              </p>
            ) : null}
          </div>
          <div className="space-y-1">
            <Label htmlFor="mba-behaviour-follow-up-message">
              {t("metaBusinessAgent.behaviour.followUpMessage")}
            </Label>
            <Textarea
              disabled={disabled}
              id="mba-behaviour-follow-up-message"
              maxLength={MAX_INFO_LENGTH}
              onChange={(event) =>
                onChange({ followUpMessage: event.target.value })
              }
              placeholder={t(
                "metaBusinessAgent.behaviour.followUpMessagePlaceholder",
              )}
              rows={2}
              value={draft.followUpMessage}
            />
          </div>
          <p className="text-amber-700 text-xs dark:text-amber-400">
            {t("metaBusinessAgent.behaviour.followUpOffWarning")}
          </p>
        </div>
      ) : null}
    </section>
  )
}

type PhrasesFieldProps = {
  phrases: readonly string[]
  onChange: (phrases: readonly string[]) => void
  disabled: boolean
}

function PhrasesField({ phrases, onChange, disabled }: PhrasesFieldProps) {
  const t = useTranslations()
  const [input, setInput] = useState("")
  const phrase = input.trim()
  const isDuplicate = phrases.includes(phrase)
  const canAdd =
    !disabled &&
    phrase.length > 0 &&
    phraseSchema.safeParse(phrase).success &&
    (isDuplicate || canHoldPhrases([...phrases, phrase]))

  const add = (event: FormEvent) => {
    event.preventDefault()
    if (!canAdd) {
      return
    }
    if (!isDuplicate) {
      onChange([...phrases, phrase])
    }
    setInput("")
  }

  return (
    <section className="space-y-2">
      <div className="space-y-0.5">
        <Label htmlFor="mba-behaviour-phrase">
          {t("metaBusinessAgent.behaviour.phrases")}
        </Label>
        <p className="text-muted-foreground text-xs">
          {t("metaBusinessAgent.behaviour.phrasesHint")}
        </p>
      </div>
      {phrases.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {phrases.map((item) => (
            <li key={item}>
              <Badge className="gap-1 font-normal" variant="secondary">
                <span className="max-w-60 truncate">{item}</span>
                <button
                  aria-label={t("metaBusinessAgent.behaviour.removePhrase", {
                    phrase: item,
                  })}
                  className="disabled:opacity-50"
                  disabled={disabled}
                  onClick={() =>
                    onChange(phrases.filter((current) => current !== item))
                  }
                  type="button"
                >
                  <XIcon className="size-3" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="flex gap-2" onSubmit={add}>
        <Input
          disabled={disabled}
          id="mba-behaviour-phrase"
          maxLength={PHRASE_MAX_LENGTH}
          onChange={(event) => setInput(event.target.value)}
          placeholder={t("metaBusinessAgent.behaviour.addPhrase")}
          value={input}
        />
        <Button disabled={!canAdd} size="sm" type="submit" variant="outline">
          {t("actions.add")}
        </Button>
      </form>
    </section>
  )
}

type BehaviourSummaryProps = {
  draft: BehaviourDraft
  unknownIntervalSeconds: number | null
}

/** The read-only view members get: the same values, no controls. */
export function BehaviourSummary({
  draft,
  unknownIntervalSeconds,
}: BehaviourSummaryProps) {
  const t = useTranslations()
  const interval =
    unknownIntervalSeconds === null
      ? null
      : describeInterval(unknownIntervalSeconds)
  const presetLabel = draft.followUpDelay
    ? t(FOLLOW_UP_DELAY_LABEL_KEYS[draft.followUpDelay])
    : null
  const intervalLabel = interval
    ? t(INTERVAL_LABEL_KEYS[interval.unit], { count: interval.count })
    : null
  const delayText = presetLabel ?? intervalLabel
  return (
    <dl className="space-y-3 text-sm">
      <SummaryRow label={t("metaBusinessAgent.behaviour.letGo")}>
        {draft.releaseAfterHandoff
          ? t("metaBusinessAgent.behaviour.on")
          : t("metaBusinessAgent.behaviour.off")}
      </SummaryRow>
      <SummaryRow label={t("metaBusinessAgent.behaviour.handoffMessage")}>
        {t(HANDOFF_MODE_LABEL_KEYS[draft.handoffMode])}
        {draft.handoffMode === "custom" && draft.handoffText ? (
          <span className="block text-muted-foreground">
            {draft.handoffText}
          </span>
        ) : null}
      </SummaryRow>
      <SummaryRow label={t("metaBusinessAgent.behaviour.followUp")}>
        {draft.followUpOn
          ? (delayText ?? t("metaBusinessAgent.behaviour.on"))
          : t("metaBusinessAgent.behaviour.off")}
        {draft.followUpOn && draft.followUpMessage ? (
          <span className="block text-muted-foreground">
            {draft.followUpMessage}
          </span>
        ) : null}
      </SummaryRow>
      {draft.neverSayPhrases.length > 0 ? (
        <SummaryRow label={t("metaBusinessAgent.behaviour.phrases")}>
          <ul className="flex flex-wrap gap-1.5">
            {draft.neverSayPhrases.map((phrase) => (
              <li key={phrase}>
                <Badge className="font-normal" variant="secondary">
                  {phrase}
                </Badge>
              </li>
            ))}
          </ul>
        </SummaryRow>
      ) : null}
    </dl>
  )
}

type SummaryRowProps = { label: string; children: ReactNode }

function SummaryRow({ label, children }: SummaryRowProps) {
  return (
    <div className="space-y-0.5">
      <dt className="font-medium">{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}
