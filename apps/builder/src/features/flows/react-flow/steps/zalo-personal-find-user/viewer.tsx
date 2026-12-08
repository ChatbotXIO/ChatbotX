"use client"

import type { ZaloPersonalFindUserStepSchema } from "@chatbotx.io/flow-config"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { MessageSquareIcon, SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStateViewer } from "../../states/viewer"
import { BaseStepViewer } from "../base/viewer"

export default function ZaloPersonalFindUserViewer({
  data,
}: {
  data: ZaloPersonalFindUserStepSchema
}) {
  const t = useTranslations()
  return (
    <Card className="overflow-hidden p-0">
      <CardContent className="p-0">
        <div className="px-4 py-2">
          <BaseStepViewer
            icon={SearchIcon}
            title={t("flows.actions.zaloPersonalFindUser")}
          />
          {data.phoneNumber && (
            <p className="mt-1 truncate text-muted-foreground text-xs">
              {data.phoneNumber}
            </p>
          )}
          {data.sendMessage && data.message && (
            <p className="mt-1 flex items-center gap-1 text-muted-foreground text-xs">
              <MessageSquareIcon className="size-3 shrink-0" />
              <span className="truncate">{data.message}</span>
            </p>
          )}
        </div>
        {/* Success = found, error = not found (or the lookup failed). */}
        <div className="my-2 mr-3 flex flex-col gap-1">
          {data.states.map((state) => (
            <BaseStateViewer data={state} key={state.id} />
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
