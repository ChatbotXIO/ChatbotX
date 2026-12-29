import Link from "next/link"

/** A plain link back to the standing link's page, where every card starts a fresh attempt. */
export function StartAgainLink({
  href,
  label,
}: {
  href: string
  label: string
}) {
  return (
    <Link
      className="mt-6 inline-flex h-9 items-center justify-center rounded-md bg-primary px-4 font-medium text-primary-foreground text-sm hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
      href={href}
    >
      {label}
    </Link>
  )
}
