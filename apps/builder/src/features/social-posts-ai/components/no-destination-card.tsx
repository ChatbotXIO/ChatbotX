"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { connectTabPath } from "@/features/social-accounts/lib/connect-route"
import { SetupCard } from "./setup-card"

/** No page the post can go to: the one way forward is connecting one. */
export const NoDestinationCard = ({ workspaceId }: { workspaceId: string }) => {
  const t = useTranslations()
  const connected = t("posts.settings.connected")
  return (
    <SetupCard
      actions={
        <Link
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={connectTabPath(workspaceId)}
        >
          {connected}
        </Link>
      }
      hint={t("composer.noAccountsHint", {
        connected,
        settings: t("posts.settings.label"),
      })}
      title={t("composer.noAccountsTitle")}
    />
  )
}
