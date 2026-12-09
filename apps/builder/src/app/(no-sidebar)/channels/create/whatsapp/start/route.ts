import type { NextRequest } from "next/server"
import { startWhatsappConnect } from "@/features/integration-whatsapp/libs/start-connect"

export async function GET(request: NextRequest) {
  return await startWhatsappConnect(request)
}
