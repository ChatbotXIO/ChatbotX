"use client"

import type { SendVideoStepSchema } from "@chatbotx.io/flow-config"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { VideoIcon } from "lucide-react"
import { MediaStepOptionsPreview } from "../button/media-step-options"
import { ButtonGroupViewer } from "../button/viewer"

type SendVideoStepViewerProps = {
  data: SendVideoStepSchema
  /** The node's channel; decides which formatting the caption preview shows. */
  channel?: string
}

const SendVideoStepViewer = (props: SendVideoStepViewerProps) => {
  const { data, channel } = props

  return (
    <Card className="overflow-hidden p-0">
      <CardContent className="p-0">
        {data.url && (
          <div className="flex items-center justify-start gap-2 px-4 py-2">
            <VideoIcon size={24} />
            <span className="flex-1 truncate">{data.url}</span>
          </div>
        )}
        <MediaStepOptionsPreview
          asNote={data.asNote}
          caption={data.caption}
          channel={channel}
          stepType={data.stepType}
        />
        {data.buttons.length > 0 && <ButtonGroupViewer data={data.buttons} />}
      </CardContent>
    </Card>
  )
}

export default SendVideoStepViewer
