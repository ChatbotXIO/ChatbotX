"use client"

import type { InstagramLoginType } from "@chatbotx.io/integration-instagram/apis/login-type"
import { useRouter } from "next/navigation"
import { AddInstagramDialog } from "./add-instagram-dialog"

type InstagramLoginSelectProps = {
  workspaceId?: string | null
  loginTypes: readonly InstagramLoginType[]
}

export function InstagramLoginSelect({
  workspaceId,
  loginTypes,
}: InstagramLoginSelectProps) {
  const router = useRouter()

  return (
    <AddInstagramDialog
      loginTypes={loginTypes}
      onOpenChange={(open) => {
        if (!open) {
          router.back()
        }
      }}
      open={true}
      workspaceId={workspaceId}
    />
  )
}
