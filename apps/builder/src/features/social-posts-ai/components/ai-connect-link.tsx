"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import Link from "next/link"
import { useAiConnectLink } from "../hooks/use-posts-ai-error-message"

/** The button beside a failed AI call that leads to where its AI is connected or fixed; nothing for other failures. */
export const AiConnectLink = ({
  code,
  workspaceId,
}: {
  /** The failure's error code. */
  code: string
  workspaceId: string
}) => {
  const link = useAiConnectLink(workspaceId)(code)
  return link ? (
    <Link
      className={buttonVariants({
        className: "min-h-8 pointer-coarse:min-h-11",
        size: "sm",
        variant: "outline",
      })}
      href={link.href}
    >
      {link.label}
    </Link>
  ) : null
}
