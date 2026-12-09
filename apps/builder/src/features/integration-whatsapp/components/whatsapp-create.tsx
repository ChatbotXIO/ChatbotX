"use client"

import { Alert, AlertTitle } from "@chatbotx.io/ui/components/ui/alert"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { CONNECT_PICKER_CARD_CLASS } from "@/features/channel-connect/components/connect-picker-card"
import { renderConnectFlowOverlay } from "@/features/channel-connect/components/connect-picker-screen"
import { SESSION_ERROR_MESSAGE_KEYS } from "@/features/channel-connect/lib/row-status"
import { InboxIcon } from "@/features/inboxes/components/inbox-icon"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { CoexistPopup } from "@/features/shared/coexist-popup"
import { useConnectFormVisibility } from "../hooks/use-connect-form-visibility"
import { useWhatsappConnectFanout } from "../hooks/use-whatsapp-connect-fanout"
import type { InitialWhatsappConnectResult } from "../hooks/use-whatsapp-connect-form"
import { useWhatsappConnectForm } from "../hooks/use-whatsapp-connect-form"
import { useWhatsappConnectStages } from "../hooks/use-whatsapp-connect-stages"
import { isCoexistOnboardingIntent } from "../libs/embedded-signup"
import { FORM_FIELDS } from "../libs/form-fields"
import { WhatsappPhoneVerificationQueue } from "../verification/whatsapp-phone-verification-queue"
import {
  ManualConnectSection,
  PhoneNumberSelectionSection,
} from "./whatsapp-connect-sections"
import { WhatsappOnboardingResult } from "./whatsapp-onboarding-result"
import { SdkConnectSection } from "./whatsapp-sdk-connect-section"

type WhatsappCreateProps = {
  workspaceId?: string | null
  initialConnectResult?: InitialWhatsappConnectResult
}

export default function WhatsappCreate({
  workspaceId,
  initialConnectResult,
}: WhatsappCreateProps) {
  const t = useTranslations()
  const router = useRouter()
  const invalidateInboxes = useInvalidateInboxes()

  const stages = useWhatsappConnectStages({
    onRedirect: (redirectUrl) => {
      invalidateInboxes()
      router.push(redirectUrl)
    },
  })

  const {
    form,
    handleSubmitWithAction,
    phoneSelection,
    directCoexist,
    resolveDirectCoexist,
    isConnected,
  } = useWhatsappConnectForm({
    workspaceId,
    stages,
    initialConnectResult,
    onConnected: invalidateInboxes,
  })

  const {
    flow,
    connectOne,
    extraSteps,
    onPickerContinue,
    workspaceId: connectedWorkspaceId,
    resolveCoexistWorkspaceId,
  } = useWhatsappConnectFanout({ form, phoneSelection, stages })

  const { watch, setValue } = form
  const watchConnectExisting = watch(FORM_FIELDS.CONNECT_EXISTING)
  const watchManualConnect = watch(FORM_FIELDS.MANUAL_CONNECT)
  // The same predicate the server keys its coexist eligibility check on, read
  // from the live form values — so the picker offers "sync history" exactly
  // when the signup asked Meta for the coexistence flow, and never for a
  // manual connect.
  const coexistEligibleMode = isCoexistOnboardingIntent({
    connectExisting: watchConnectExisting,
    manualConnect: watchManualConnect,
  })

  const visibility = useConnectFormVisibility({
    connectExisting: watchConnectExisting,
    setValue,
  })

  const renderConnectSection = () => {
    if (phoneSelection) {
      return (
        <>
          {flow.state.kind === "singleSessionError" && (
            <Alert variant="destructive">
              <AlertTitle>
                {t(SESSION_ERROR_MESSAGE_KEYS[flow.state.code])}
              </AlertTitle>
            </Alert>
          )}
          <PhoneNumberSelectionSection
            coexistEligibleMode={coexistEligibleMode}
            isSubmitting={flow.state.kind === "connectingSingle"}
            onSubmit={onPickerContinue}
            phoneNumbers={phoneSelection.phoneNumbers}
          />
        </>
      )
    }

    if (watchManualConnect) {
      return (
        <ManualConnectSection
          watchManualConnect={watchManualConnect}
          workspaceId={workspaceId}
        />
      )
    }

    return (
      <SdkConnectSection
        isConnected={isConnected}
        visibility={visibility}
        watchManualConnect={watchManualConnect}
        workspaceId={workspaceId}
      />
    )
  }

  // Multi-select fan-out (2+ numbers) — the shared overlay owns the status
  // dialog entirely (no Card wrapper); anything else falls through to this
  // component's own render.
  const overlay = renderConnectFlowOverlay({
    channel: "whatsapp",
    connectOne,
    extraSteps,
    flow,
    resolveCoexistWorkspaceId,
    workspaceId: connectedWorkspaceId,
  })
  if (overlay) {
    return overlay
  }

  // Top-level form's own single-shot coexist popup (manual / auto-select) —
  // not part of `flow`, so `renderConnectFlowOverlay` has no visibility
  // into it.
  if (directCoexist) {
    return (
      <CoexistPopup
        channel="whatsapp"
        onDone={resolveDirectCoexist}
        target={{
          integrationId: directCoexist.integrationId,
          name: t("fields.whatsapp.label"),
        }}
        workspaceId={directCoexist.workspaceId}
      />
    )
  }

  const renderCardContent = () => {
    if (
      stages.stage === "verification" &&
      stages.outcome &&
      stages.workspaceId
    ) {
      return (
        <WhatsappPhoneVerificationQueue
          onDone={stages.advance}
          rows={[stages.outcome]}
          workspaceId={stages.workspaceId}
        />
      )
    }

    if (stages.stage === "manualResult" && stages.outcome?.extra?.manual) {
      return (
        <WhatsappOnboardingResult
          onDone={stages.advance}
          results={[stages.outcome.extra.manual]}
        />
      )
    }

    return (
      <Form {...form}>
        <form className="space-y-4" onSubmit={handleSubmitWithAction}>
          {renderConnectSection()}
        </form>
      </Form>
    )
  }

  return (
    <Card className={CONNECT_PICKER_CARD_CLASS}>
      <CardHeader>
        <CardTitle>
          <InboxIcon channel="whatsapp" size="large" />
        </CardTitle>
        <CardDescription />
      </CardHeader>
      <CardContent>{renderCardContent()}</CardContent>
    </Card>
  )
}
