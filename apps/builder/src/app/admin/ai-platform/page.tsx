import { redirect } from "next/navigation"
import { aiPlatformBasePath } from "@/features/ai-platform/lib/routes"

/** The AI Platform screen opens on its first sub-page; old links keep working. */
export default function AiPlatformIndexPage() {
  redirect(`${aiPlatformBasePath.platform}/providers`)
}
