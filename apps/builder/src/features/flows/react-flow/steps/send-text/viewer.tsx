"use client"

import type { SendTextStepSchema } from "@chatbotx.io/flow-config"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { useMemo } from "react"
import { ChannelFormattedText } from "@/components/channel-formatted-text"
import { replaceCouponVariableTokensWithLabels } from "@/components/tiptap/extensions/variable-injection/mention"
import { useBotFieldTokenLabels } from "@/components/tiptap/use-bot-field-token-labels"
import { useCouponTopicOptions } from "@/features/coupons/provider/use-coupon-topic-options"
import { ButtonGroupViewer } from "../button/viewer"

type SendTextStepViewerProps = {
  data: SendTextStepSchema
  /** The node's channel; decides which formatting the preview shows. */
  channel?: string
}

const SendTextStepViewer = (props: SendTextStepViewerProps) => {
  const { data, channel } = props
  const { labelById } = useCouponTopicOptions()
  const couponSubstituted = useMemo(
    () => replaceCouponVariableTokensWithLabels(data.text, labelById),
    [data.text, labelById],
  )
  const previewText = useBotFieldTokenLabels(couponSubstituted)

  return (
    <Card className="overflow-hidden p-0">
      <CardContent className="p-0">
        <p className="wrap-anywhere whitespace-pre-line bg-gray-200 px-4 py-2 dark:bg-neutral-600">
          <ChannelFormattedText channel={channel} text={previewText} />
        </p>
        {data.buttons.length > 0 && <ButtonGroupViewer data={data.buttons} />}
      </CardContent>
    </Card>
  )
}

export default SendTextStepViewer
