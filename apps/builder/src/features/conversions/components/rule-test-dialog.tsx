"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { metaCapiTestEventCodeSchema } from "@chatbotx.io/utils/meta-capi"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { ContactSearchCombobox } from "@/features/contacts/components/contact-search-combobox"
import { useWorkspaceId } from "@/hooks/routing"
import { testConversionRuleAction } from "../actions/rule"
import { disabledReasonFor } from "../lib/access"
import type { RuleItem } from "../lib/rule-form"
import { describeRule } from "../lib/rule-sentence"
import { refusalMessageKey } from "../lib/test-refusal-labels"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { TestCodeField } from "./test-code-field"

const FAILED_KEY = "conversions.wizard.test.errors.failed"

type PickedContact = { id: string; name: string }

/**
 * Sends one sample of this rule to Meta Test Events with a code used for this
 * send: nothing is stored in ChatbotX; Meta may use it for ad measurement. The sample is
 * about a customer the member names.
 */
export function RuleTestDialog({
  rule,
  onClose,
}: {
  rule: RuleItem
  onClose: () => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const reason = disabledReasonFor(access, "write")
  const [code, setCode] = useState("")
  const [contact, setContact] = useState<PickedContact | null>(null)
  const [outcome, setOutcome] = useState<
    { kind: "sent" } | { kind: "failed"; messageKey: string } | null
  >(null)
  const send = useAction(testConversionRuleAction.bind(null, workspaceId), {
    onSuccess: ({ data }) =>
      setOutcome(
        data.success
          ? { kind: "sent" }
          : { kind: "failed", messageKey: refusalMessageKey[data.refusal] },
      ),
    onError: () => setOutcome({ kind: "failed", messageKey: FAILED_KEY }),
  })
  const canSend =
    reason === null &&
    contact !== null &&
    metaCapiTestEventCodeSchema.safeParse(code).success

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("conversions.rule.test.title")}</DialogTitle>
          <DialogDescription>{describeRule(t, format, rule)}</DialogDescription>
        </DialogHeader>
        <p className="text-sm">{t("conversions.wizard.test.description")}</p>
        <TestCodeField channel="messaging" onChange={setCode} value={code} />
        {access.canSearchContacts ? (
          <div className="flex flex-col gap-2 rounded-lg border p-3">
            <p className="text-sm">{t("conversions.rule.test.pickContact")}</p>
            {contact ? (
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium">{contact.name}</span>
                <Button
                  onClick={() => setContact(null)}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("conversions.wizard.test.changeContact")}
                </Button>
              </div>
            ) : (
              <ContactSearchCombobox
                onSelect={(picked) =>
                  setContact({ id: picked.id, name: picked.name })
                }
                workspaceId={workspaceId}
              />
            )}
          </div>
        ) : (
          <p className="rounded-lg border p-3 text-muted-foreground text-sm">
            {t("conversions.wizard.test.noContactAccess")}
          </p>
        )}
        {outcome?.kind === "sent" ? (
          <p
            className="text-emerald-700 text-sm dark:text-emerald-400"
            role="status"
          >
            {t("conversions.wizard.test.sent")}
          </p>
        ) : null}
        {outcome?.kind === "failed" ? (
          <p className="text-destructive text-sm" role="alert">
            {t(outcome.messageKey)}
          </p>
        ) : null}
        <DialogFooter className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-end">
          <DisabledReasonHint reason={reason} />
          <Button onClick={onClose} type="button" variant="outline">
            {t("conversions.rule.dialog.done")}
          </Button>
          <Button
            disabled={!canSend || send.isPending}
            onClick={() => {
              if (contact) {
                setOutcome(null)
                send.execute({
                  id: rule.id,
                  testEventCode: code.trim(),
                  contact: `id:${contact.id}`,
                })
              }
            }}
            type="button"
          >
            {send.isPending ? <Loader2Icon className="animate-spin" /> : null}
            {t("conversions.wizard.test.send")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
