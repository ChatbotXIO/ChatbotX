"use client"

import { ExternalLinkIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { LabeledInput } from "./labeled-input"

/** Events Manager issues one test code per channel; the test event only shows under the channel it was sent with. */
export type TestCodeChannel = "messaging" | "offline" | "either"

/** Which Events Manager channel the code to use belongs to. */
export function TestCodeChannelHint({ channel }: { channel: TestCodeChannel }) {
  const t = useTranslations()
  let hint = t("conversions.wizard.test.channelHint.either")
  if (channel === "messaging") {
    hint = t("conversions.wizard.test.channelHint.messaging")
  } else if (channel === "offline") {
    hint = t("conversions.wizard.test.channelHint.offline")
  }
  return <p className="text-muted-foreground text-xs">{hint}</p>
}

/** Where the member finds the test code of Meta Events Manager's Test events tab. */
const EVENTS_MANAGER_URL = "https://business.facebook.com/events_manager2"

/** The link to where Events Manager shows the Test events code. */
export function GetTestCodeLink() {
  const t = useTranslations()
  return (
    <a
      className="flex w-fit items-center gap-1 text-primary text-sm underline"
      href={EVENTS_MANAGER_URL}
      rel="noreferrer"
      target="_blank"
    >
      {t("conversions.wizard.test.getCode")}
      <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
    </a>
  )
}

/** The Test events code of a test send: a field, which channel's code to use and the link to where Events Manager shows it. */
export function TestCodeField({
  value,
  onChange,
  disabled,
  channel,
}: {
  value: string
  onChange: (code: string) => void
  disabled?: boolean
  channel: TestCodeChannel
}) {
  const t = useTranslations()
  return (
    <div className="flex flex-col gap-2">
      <LabeledInput
        autoComplete="off"
        className="font-mono"
        disabled={disabled}
        label={t("conversions.wizard.test.codeLabel")}
        onChange={(event) => onChange(event.target.value)}
        placeholder="TEST12345"
        value={value}
      />
      <TestCodeChannelHint channel={channel} />
      <GetTestCodeLink />
    </div>
  )
}
