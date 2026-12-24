import { redirect } from "next/navigation"
import { aiPlatformBasePath } from "@/features/ai-platform/lib/routes"
import { canShowResellerAiSettings } from "@/features/ai-platform/scope"

export default async function AiPlatformIndexPage() {
  const page = (await canShowResellerAiSettings()) ? "providers" : "usage"
  redirect(`${aiPlatformBasePath.reseller}/${page}`)
}
