import { z } from "zod"

export const revokeMcpOAuthGrantRequest = z.object({
  clientId: z.string().min(1),
})
export type RevokeMcpOAuthGrantRequest = z.infer<
  typeof revokeMcpOAuthGrantRequest
>

export const setMcpConnectorDeletesRequest = z.object({
  allowed: z.boolean(),
})
export type SetMcpConnectorDeletesRequest = z.infer<
  typeof setMcpConnectorDeletesRequest
>
