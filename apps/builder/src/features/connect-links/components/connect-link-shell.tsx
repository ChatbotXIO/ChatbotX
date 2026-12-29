import { cn } from "@chatbotx.io/ui/lib/utils"
import type { ReactNode } from "react"

type ConnectLinkShellProps = {
  title: string
  description: string
  /** `wide` fits a list of cards; the default frames a single message. */
  width?: "narrow" | "wide"
  children?: ReactNode
}

/** Neutral, login-free frame shared by every hosted connect-link screen. */
export function ConnectLinkShell({
  title,
  description,
  width = "narrow",
  children,
}: ConnectLinkShellProps) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <section
        className={cn(
          "w-full text-center",
          width === "wide" ? "max-w-xl" : "max-w-sm",
        )}
      >
        <h1 className="font-semibold text-xl">{title}</h1>
        <p className="mt-2 text-muted-foreground">{description}</p>
        {children}
      </section>
    </main>
  )
}
