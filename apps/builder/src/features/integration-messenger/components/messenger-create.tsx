"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { useTranslations } from "next-intl"
import { CONNECT_PICKER_CARD_CLASS } from "@/features/channel-connect/components/connect-picker-card"
import { ManualTokenConnectSection } from "@/features/channel-connect/components/manual-token-connect/manual-token-connect-section"
import { CONNECT_CHANNEL_REGISTRY } from "@/features/channel-connect/lib/registry"
import { InboxIcon } from "@/features/inboxes/components/inbox-icon"

type MessengerCreateProps = {
  workspaceId: string
  /** Where "Continue" goes: the Facebook login (OAuth) start route. */
  facebookLoginHref: string
  /** Whether a Messenger OAuth credential exists. Without one only a pasted token connects. */
  canLoginWithFacebook: boolean
}

/**
 * The Messenger connect card of a workspace, laid out like WhatsApp's:
 * Facebook login by default, or a Meta System User access token pasted by
 * hand behind the manual-connect switch.
 */
export function MessengerCreate({
  workspaceId,
  facebookLoginHref,
  canLoginWithFacebook,
}: MessengerCreateProps) {
  const t = useTranslations()
  return (
    <Card className={CONNECT_PICKER_CARD_CLASS}>
      <CardHeader>
        <CardTitle>
          <InboxIcon channel="messenger" size="large" />
        </CardTitle>
        <CardDescription />
      </CardHeader>
      <CardContent className="space-y-4">
        <ManualTokenConnectSection
          alternative={
            canLoginWithFacebook ? (
              <div className="flex items-center justify-end gap-2">
                {/* A plain anchor: the target is a route handler that starts the OAuth flow, which a Link prefetch must not trigger. */}
                <a
                  className={buttonVariants({
                    size: "sm",
                    variant: "secondary",
                  })}
                  href={facebookLoginHref}
                >
                  {t("actions.continue")}
                </a>
              </div>
            ) : null
          }
          config={CONNECT_CHANNEL_REGISTRY.messenger.manualTokenConnect}
          label={t("messenger.systemUser.connect.manualOption")}
          workspaceId={workspaceId}
        />
      </CardContent>
    </Card>
  )
}
