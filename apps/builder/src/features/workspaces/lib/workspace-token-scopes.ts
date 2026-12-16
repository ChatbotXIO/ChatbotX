import type { WorkspaceApiTokenScope } from "@chatbotx.io/database/partials"

/**
 * UI registry for the resource-area scope axis. Being a `Record` keyed by
 * the full `WorkspaceApiTokenScope` union, adding a new scope value fails
 * compile here until it is registered — same invariant as `Record<ChannelType,
 * …>` — so the create-token checkboxes, table badges, and any future option
 * list can never silently drift from the enum.
 */
export const workspaceApiTokenScopeRegistry: Record<
  WorkspaceApiTokenScope,
  { labelKey: string; order: number }
> = {
  contacts: { labelKey: "fields.tokenScopes.contacts", order: 0 },
  inbox: { labelKey: "fields.tokenScopes.inbox", order: 1 },
  automation: { labelKey: "fields.tokenScopes.automation", order: 2 },
  broadcasts: { labelKey: "fields.tokenScopes.broadcasts", order: 3 },
  analytics: { labelKey: "fields.tokenScopes.analytics", order: 4 },
  ecommerce: { labelKey: "fields.tokenScopes.ecommerce", order: 5 },
  channels: { labelKey: "fields.tokenScopes.channels", order: 6 },
  integrations: { labelKey: "fields.tokenScopes.integrations", order: 7 },
  minigames: { labelKey: "fields.tokenScopes.minigames", order: 8 },
  appointments: { labelKey: "fields.tokenScopes.appointments", order: 9 },
  media: { labelKey: "fields.tokenScopes.media", order: 10 },
  ads: { labelKey: "fields.tokenScopes.ads", order: 11 },
  adsAdmin: { labelKey: "fields.tokenScopes.adsAdmin", order: 12 },
  settings: { labelKey: "fields.tokenScopes.settings", order: 13 },
  "mini-apps": { labelKey: "fields.tokenScopes.miniApps", order: 14 },
  leaderboards: { labelKey: "fields.tokenScopes.leaderboards", order: 15 },
  pipelines: { labelKey: "fields.tokenScopes.pipelines", order: 16 },
  places: { labelKey: "fields.tokenScopes.places", order: 17 },
  polls: { labelKey: "fields.tokenScopes.polls", order: 18 },
  templates: { labelKey: "fields.tokenScopes.templates", order: 19 },
  posts: { labelKey: "fields.tokenScopes.posts", order: 20 },
}

export const orderedWorkspaceApiTokenScopes = (
  Object.keys(workspaceApiTokenScopeRegistry) as WorkspaceApiTokenScope[]
).sort(
  (a, b) =>
    workspaceApiTokenScopeRegistry[a].order -
    workspaceApiTokenScopeRegistry[b].order,
)
