"use client"

import type { SendTiktokEventSchema } from "@chatbotx.io/flow-config"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { MegaphoneIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStateViewer } from "../../states/viewer"
import { AdEventChannelNotice } from "../ad-event-channel-notice"
import { BaseStepViewer } from "../base/viewer"

/** One line per field that is set: the event, its value and the order id. */
export const tiktokEventSummaryLines = (
  data: Pick<
    SendTiktokEventSchema,
    "eventName" | "value" | "currency" | "orderId"
  >,
): string[] => [
  data.eventName,
  ...(data.value && data.currency ? [`${data.value} ${data.currency}`] : []),
  ...(data.orderId ? [`#${data.orderId}`] : []),
]

export default function SendTiktokEventViewer(props: {
  data: SendTiktokEventSchema
  /** The node's channel. */
  channel?: string
}) {
  const t = useTranslations()
  return (
    <Card className="overflow-hidden p-0">
      <CardContent className="p-0">
        <div className="px-4 py-2">
          <BaseStepViewer
            icon={MegaphoneIcon}
            title={t("flows.actions.sendTiktokEvent")}
          />
          <div className="mt-1 flex flex-col gap-0.5 text-muted-foreground text-xs">
            {tiktokEventSummaryLines(props.data).map((line) => (
              <span className="truncate" key={line}>
                {line}
              </span>
            ))}
          </div>
          <AdEventChannelNotice
            channel={props.channel}
            className="mt-1.5"
            stepType="sendTiktokEvent"
            unsupportedOnly
          />
        </div>
        {/* React Flow keeps each state's connector on physical Position.Right. */}
        <div className="my-2 mr-3 flex flex-col gap-1">
          {props.data.states.map((state) => (
            <BaseStateViewer data={state} key={state.id} />
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
