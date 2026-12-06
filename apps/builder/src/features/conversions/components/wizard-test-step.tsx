"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { isMetaSetup } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { metaCapiTestEventCodeSchema } from "@chatbotx.io/utils/meta-capi"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { ContactSearchCombobox } from "@/features/contacts/components/contact-search-combobox"
import { useWorkspaceId } from "@/hooks/routing"
import { sendConversionTestEventAction } from "../actions/event"
import { disabledReasonFor } from "../lib/access"
import {
  CUSTOMER_UNUSABLE_REFUSAL,
  META_REJECTED_TEST,
  refusalMessageKey,
} from "../lib/test-refusal-labels"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { TestCodeField } from "./test-code-field"

type StepProps = {
  destination: ConversionDestinationItem
  onChanged: () => void
  /** Skip moves on without sending. */
  onSkip: () => void
}

/** How the action addresses a contact by its id. */
const CONTACT_ID_REF_PREFIX = "id:"

type PickedContact = { id: string; name: string }

const FAILED_MESSAGE_KEY = "conversions.wizard.test.errors.failed"
type ErrorMessageKey =
  | (typeof refusalMessageKey)[keyof typeof refusalMessageKey]
  | typeof FAILED_MESSAGE_KEY

/**
 * Step 3: one sample event to Meta Test Events with a code used for this send
 * only. The seller always chooses the customer: the picker lists only customers
 * of this destination, and Send stays disabled (with the reason) until a customer
 * and a code are chosen.
 */
export function TestStep({ destination, onChanged, onSkip }: StepProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const disabledReason = disabledReasonFor(access, "write")
  const [code, setCode] = useState("")
  const [contact, setContact] = useState<PickedContact | null>(null)
  // The customer the server refused (no chat Meta can match): Send stays off for
  // them, with the refusal's reason shown, until the seller picks another one.
  const [unusableContactId, setUnusableContactId] = useState<string | null>(
    null,
  )
  const [result, setResult] = useState<"sent" | "failed" | null>(null)
  const [errorKey, setErrorKey] = useState<ErrorMessageKey | null>(null)
  const send = useAction(
    sendConversionTestEventAction.bind(
      null,
      workspaceId,
      destination.integrationId,
    ),
    {
      // The id of the customer that send was for, not whoever is picked by now.
      onSuccess: ({ data, input }) => {
        if (data.success) {
          setResult("sent")
          setErrorKey(null)
          onChanged()
          return
        }
        setResult("failed")
        setErrorKey(refusalMessageKey[data.refusal])
        if (data.refusal === CUSTOMER_UNUSABLE_REFUSAL) {
          setUnusableContactId(
            input.contact.slice(CONTACT_ID_REF_PREFIX.length),
          )
        }
        if (data.refusal === META_REJECTED_TEST) {
          // Meta's rejection is recorded on the destination (`testFailed`), so reload it.
          onChanged()
        }
      },
      onError: () => {
        setResult("failed")
        setErrorKey(FAILED_MESSAGE_KEY)
        // A failed test is recorded on the destination (`testFailed`), so reload it.
        onChanged()
      },
    },
  )
  const parsedCode = metaCapiTestEventCodeSchema.safeParse(code)
  const lastFailed =
    isMetaSetup(destination.setup) &&
    destination.setup.steps.some(
      ({ reasonCode }) => reasonCode === "testFailed",
    )
  // The refusal stays on screen while that customer is picked, even after Change and a re-pick.
  const isUnusableContact = contact !== null && contact.id === unusableContactId
  const canSend =
    destination.channel !== null &&
    parsedCode.success &&
    contact !== null &&
    !isUnusableContact &&
    disabledReason === null

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">{t("conversions.wizard.test.description")}</p>
      {lastFailed ? (
        <p className="text-destructive text-sm" role="alert">
          {t("conversions.reasonHelp.testFailed")}
        </p>
      ) : null}
      <TestCodeField channel="messaging" onChange={setCode} value={code} />
      {access.canSearchContacts ? (
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          <p className="text-sm">
            {t("conversions.wizard.test.errors.sampleCustomerRequired")}
          </p>
          {contact ? (
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="font-medium">{contact.name}</span>
              <Button
                disabled={send.isPending}
                onClick={() => {
                  setContact(null)
                  setResult(null)
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("conversions.wizard.test.changeContact")}
              </Button>
            </div>
          ) : (
            <ContactSearchCombobox
              inboxIds={destination.inboxId ? [destination.inboxId] : undefined}
              onSelect={(picked) =>
                setContact({ id: picked.id, name: picked.name })
              }
              workspaceId={workspaceId}
            />
          )}
        </div>
      ) : (
        <p
          className="rounded-lg border p-3 text-muted-foreground text-sm"
          role="status"
        >
          {t("conversions.wizard.test.noContactAccess")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={!canSend || send.isPending}
          onClick={() => {
            if (destination.channel && contact) {
              setResult(null)
              send.execute({
                channel: destination.channel,
                testEventCode: code.trim(),
                contact: `${CONTACT_ID_REF_PREFIX}${contact.id}`,
              })
            }
          }}
          type="button"
        >
          {send.isPending ? <Loader2Icon className="animate-spin" /> : null}
          {t("conversions.wizard.test.send")}
        </Button>
        <Button onClick={onSkip} type="button" variant="ghost">
          {t("conversions.wizard.test.skip")}
        </Button>
      </div>
      <DisabledReasonHint reason={disabledReason} />
      {/* Why Send is off, in the order the seller fixes it. */}
      {disabledReason === null && !canSend && !isUnusableContact ? (
        <p className="text-muted-foreground text-xs">
          {contact
            ? t("conversions.wizard.test.needCode")
            : t("conversions.wizard.test.needCustomer")}
        </p>
      ) : null}
      {result === "sent" ? (
        <p
          className="text-emerald-700 text-sm dark:text-emerald-400"
          role="status"
        >
          {t("conversions.wizard.test.sent")}
        </p>
      ) : null}
      {(result === "failed" || isUnusableContact) && errorKey ? (
        <p className="text-destructive text-sm" role="alert">
          {t(errorKey)}
        </p>
      ) : null}
    </div>
  )
}
