import { redirect } from "next/navigation"

// The Auto send rules moved to Conversions → Sources. Sources has no per-account
// filter, so the old `?account=` (and every other) param is dropped.
export default async function ConversionEventsRedirect(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const { workspaceId } = await props.params
  redirect(`/space/${workspaceId}/conversions/sources`)
}
