/** The workspace's Integrations settings: where the seller connects or fixes an AI. */
export const integrationsPath = (workspaceId: string): string =>
  `/space/${workspaceId}/settings/integrations`

/** Where the seller connects or fixes Seedance, the account AI videos are charged to. */
export const seedanceIntegrationPath = (workspaceId: string): string =>
  `${integrationsPath(workspaceId)}/seedance`

/** Where the seller connects or fixes ElevenLabs, the account voice-overs are charged to. */
export const elevenLabsIntegrationPath = (workspaceId: string): string =>
  `${integrationsPath(workspaceId)}/elevenlabs`
