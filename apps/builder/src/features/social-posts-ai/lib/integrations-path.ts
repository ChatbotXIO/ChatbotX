/** The Posts section's AI settings: where a seller without an AI goes, to see what each job needs and connect it. */
export const aiSettingsPath = (workspaceId: string): string =>
  `/space/${workspaceId}/posts/ai-in-use`

/** The workspace's Integrations settings: where an AI's key is added or fixed. */
export const integrationsPath = (workspaceId: string): string =>
  `/space/${workspaceId}/settings/integrations`

/** Where the seller connects or fixes Seedance, the account AI videos are charged to. */
export const seedanceIntegrationPath = (workspaceId: string): string =>
  `${integrationsPath(workspaceId)}/seedance`

/** Where the seller connects or fixes ElevenLabs, the account voice-overs are charged to. */
export const elevenLabsIntegrationPath = (workspaceId: string): string =>
  `${integrationsPath(workspaceId)}/elevenlabs`
