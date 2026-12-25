"use client"

import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import type { ReactNode } from "react"
import { useForm, useWatch } from "react-hook-form"
import type { ManualTokenConnectConfig } from "../../lib/manual-token-connect"
import { ManualTokenConnectForm } from "./manual-token-connect-form"

export const SWITCH_FIELD_CLASS =
  "flex items-center gap-2 flex-row-reverse justify-end"

type ManualTokenConnectSectionProps = {
  config: ManualTokenConnectConfig
  workspaceId: string
  /** The switch's label. */
  label: string
  /**
   * The channel's usual way in (a login link), shown while the switch is off.
   * Without one the pasted token is the only way: no switch, the form only.
   */
  alternative: ReactNode | null
}

/** A WhatsApp-style manual-connect switch: off shows the channel's usual connect, on shows the manual token form. */
export function ManualTokenConnectSection({
  config,
  workspaceId,
  label,
  alternative,
}: ManualTokenConnectSectionProps) {
  const form = useForm<{ manualConnect: boolean }>({
    defaultValues: { manualConnect: false },
  })
  const wantsManual = useWatch({ control: form.control, name: "manualConnect" })

  return (
    <>
      {alternative ? (
        <Form {...form}>
          <SwitchField
            formItemClassName={SWITCH_FIELD_CLASS}
            label={label}
            name="manualConnect"
            required
          />
        </Form>
      ) : null}
      {wantsManual || !alternative ? (
        <ManualTokenConnectForm config={config} workspaceId={workspaceId} />
      ) : (
        alternative
      )}
    </>
  )
}
