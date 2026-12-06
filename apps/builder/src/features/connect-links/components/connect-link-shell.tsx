import type { ReactNode } from "react"

type ConnectLinkShellProps = {
  title: string
  description: string
  children?: ReactNode
}

/** Neutral, login-free frame shared by every hosted connect-link screen. */
export function ConnectLinkShell({
  title,
  description,
  children,
}: ConnectLinkShellProps) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <section className="w-full max-w-sm text-center">
        <h1 className="font-semibold text-xl">{title}</h1>
        <p className="mt-2 text-muted-foreground">{description}</p>
        {children}
      </section>
    </main>
  )
}
