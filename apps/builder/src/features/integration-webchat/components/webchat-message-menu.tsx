"use client"

import {
  type WebchatPersistentMenu,
  webchatPersistentMenuType,
} from "@chatbotx.io/database/partials"
import { messageTypes } from "@chatbotx.io/sdk"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { createId } from "@chatbotx.io/utils"
import { MenuIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { Fragment, useEffect, useState } from "react"
import { toast } from "sonner"
import { createWebchatMessageAction } from "@/features/messages/actions/create-webchat-message.action"
import { getWebchatProfileFields } from "../browser-profile-fields"
import { getClientEmbeddingOrigin } from "../lib/authorized-domain"
import { useGuestSessionStore } from "../providers/store/guest-session-provider"

type WebchatMessageMenuProps = {
  workspaceId: string
  webchatId: string
  accessToken?: string | null
}

export default function WebchatMessageMenu({
  workspaceId,
  webchatId,
  accessToken,
}: WebchatMessageMenuProps) {
  const t = useTranslations()
  const { getMenus } = useGuestSessionStore((state) => state)
  const [menus, setMenus] = useState<WebchatPersistentMenu[]>([])

  useEffect(() => {
    setMenus(getMenus())
  }, [getMenus])

  const { appendMessage, guestConversationId } = useGuestSessionStore(
    (state) => state,
  )

  const { execute } = useAction(createWebchatMessageAction, {
    onExecute: ({ input }) => {
      // try to push raw message to store
      if ("text" in input && input.text) {
        appendMessage({
          text: input.text as string,
          id: createId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          workspaceId: "",
          // inboxId: "",
          sourceId: null,
          conversationId: "",
          contentAttributes: null,
          messageType: messageTypes.enum.incoming,
          contentType: "text",
          senderType: "contact",
          senderId: "",
          clientId: input.clientId,
        })
      }
    },
    onError: ({ error }) => {
      toast.error(error.serverError ?? t("messages.unknownError"))
    },
  })

  return menus.length > 0 ? (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button className="size-5" size="icon" variant="ghost">
            <MenuIcon />
          </Button>
        }
      />
      <DropdownMenuContent className="w-56">
        {menus.map((menu, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: wip
          <Fragment key={index}>
            {menu.type === webchatPersistentMenuType.enum.flow && (
              <DropdownMenuItem
                onClick={() =>
                  execute({
                    flowId: menu.flowId,
                    clientId: createId(),
                    workspaceId,
                    webchatId,
                    guestConversationId: guestConversationId ?? "",
                    ...getWebchatProfileFields(),
                    accessToken: accessToken ?? undefined,
                    parentOrigin: getClientEmbeddingOrigin() ?? undefined,
                  })
                }
              >
                {menu.label}
              </DropdownMenuItem>
            )}
            {menu.type === webchatPersistentMenuType.enum.url && (
              <DropdownMenuItem
                render={
                  <Link
                    href={menu.url}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {menu.label}
                  </Link>
                }
              />
            )}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null
}
