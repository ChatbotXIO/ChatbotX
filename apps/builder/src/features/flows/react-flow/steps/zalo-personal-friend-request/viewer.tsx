"use client"

import type { ZaloPersonalFriendRequestStepSchema } from "@chatbotx.io/flow-config"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { UserPlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStateViewer } from "../../states/viewer"
import { BaseStepViewer } from "../base/viewer"

export default function ZaloPersonalFriendRequestViewer({
  data,
}: {
  data: ZaloPersonalFriendRequestStepSchema
}) {
  const t = useTranslations()
  return (
    <Card className="overflow-hidden p-0">
      <CardContent className="p-0">
        <div className="px-4 py-2">
          <BaseStepViewer
            icon={UserPlusIcon}
            title={t("flows.actions.zaloPersonalFriendRequest")}
          />
          {data.message && (
            <p className="mt-1 line-clamp-2 text-muted-foreground text-xs">
              {data.message}
            </p>
          )}
        </div>
        <div className="my-2 mr-3 flex flex-col gap-1">
          {data.states.map((state) => (
            <BaseStateViewer data={state} key={state.id} />
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
