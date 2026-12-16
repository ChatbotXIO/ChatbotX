import { z } from "zod"

export const integrationSeedanceResource = z.object({
  connected: z.boolean().describe("A Seedance account is connected."),
})
export type IntegrationSeedanceResource = z.infer<
  typeof integrationSeedanceResource
>
