import { describe, expect, test } from "vitest"
import { pathAndMethodToCommandName } from "../src/openapi-loader"

// `pathAndMethodToCommandName` had zero test coverage before this file, even
// though it silently drops one operation's CLI command whenever two distinct
// {path, method} pairs reduce to the same derived name (`toolsToCommands`
// keeps the first, skips the rest with a stderr warning — see the CLI
// README's "Known command-name collisions" section). These tests pin the
// current, documented behavior — including the still-open collisions — so a
// future change to the naming algorithm is a deliberate, reviewed diff
// against a known baseline instead of a silent command-surface change.

describe("pathAndMethodToCommandName — single-segment resource", () => {
  test("GET on a plain collection resource is list", () => {
    expect(pathAndMethodToCommandName("/v1/tags", "GET")).toBe("tags:list")
  })

  test("POST on a plain collection resource is create", () => {
    expect(pathAndMethodToCommandName("/v1/tags", "POST")).toBe("tags:create")
  })
})

describe("pathAndMethodToCommandName — resource/{id}", () => {
  test("GET on resource/{id} is get", () => {
    expect(pathAndMethodToCommandName("/v1/tags/{id}", "GET")).toBe("tags:get")
  })

  test("PATCH on resource/{id} is update", () => {
    expect(pathAndMethodToCommandName("/v1/tags/{id}", "PATCH")).toBe(
      "tags:update",
    )
  })

  test("DELETE on resource/{id} is delete", () => {
    expect(pathAndMethodToCommandName("/v1/tags/{id}", "DELETE")).toBe(
      "tags:delete",
    )
  })
})

describe("pathAndMethodToCommandName — GET distinguishes a sub-resource's own id from its collection", () => {
  test("GET on a nested collection (no trailing param) is a plural list", () => {
    expect(
      pathAndMethodToCommandName(
        "/v1/contacts/{identifier}/custom-fields",
        "GET",
      ),
    ).toBe("contacts:custom-fields:list")
  })

  test("GET on a nested resource's own id (trailing param) is a singular get", () => {
    expect(
      pathAndMethodToCommandName(
        "/v1/contacts/{identifier}/custom-fields/{idOrName}",
        "GET",
      ),
    ).toBe("contacts:custom-field:get")
  })
})

describe("pathAndMethodToCommandName — operations that used to collide get distinct names", () => {
  test("clearing ONE custom field and clearing ALL of them are different commands", () => {
    const clearOne = pathAndMethodToCommandName(
      "/v1/contacts/{identifier}/custom-fields/{idOrName}",
      "DELETE",
    )
    const clearAll = pathAndMethodToCommandName(
      "/v1/contacts/{identifier}/custom-fields",
      "DELETE",
    )

    expect(clearOne).toBe("contacts:custom-field:delete")
    expect(clearAll).toBe("contacts:clear-all-custom-fields")
  })

  test("setting one custom field no longer collides with the batch operations", () => {
    expect(
      pathAndMethodToCommandName(
        "/v1/contacts/{identifier}/custom-fields",
        "PATCH",
      ),
    ).toBe("contacts:custom-fields:update")
    expect(
      pathAndMethodToCommandName(
        "/v1/contacts/{identifier}/custom-fields/{idOrName}",
        "PUT",
      ),
    ).toBe("contacts:set-custom-field")
  })

  test("bot-fields: the batch keeps `update`, one field is `set`, PATCH is `edit`", () => {
    expect(pathAndMethodToCommandName("/v1/bot-fields", "PUT")).toBe(
      "bot-fields:update",
    )
    expect(pathAndMethodToCommandName("/v1/bot-fields/{idOrName}", "PUT")).toBe(
      "bot-fields:set",
    )
    expect(
      pathAndMethodToCommandName("/v1/bot-fields/{idOrName}", "PATCH"),
    ).toBe("bot-fields:edit")
  })

  test("partial settings updates do not collide with the full replace", () => {
    expect(
      pathAndMethodToCommandName(
        "/v1/messenger-channels/{id}/settings",
        "PATCH",
      ),
    ).toBe("messenger-channels:settings:edit")
    expect(
      pathAndMethodToCommandName(
        "/v1/instagram-channels/{id}/settings",
        "PATCH",
      ),
    ).toBe("instagram-channels:settings:edit")
    expect(
      pathAndMethodToCommandName(
        "/v1/inboxes/{inboxId}/ai-handover/settings",
        "PATCH",
      ),
    ).toBe("inboxes:settings:edit")
  })

  test("bulk tag removal has its own command", () => {
    expect(
      pathAndMethodToCommandName("/v1/contacts/bulk/tags/remove", "POST"),
    ).toBe("contacts:bulk-tags-remove")
  })

  test("ads and flow-stats operations each get their own command", () => {
    const names = [
      pathAndMethodToCommandName("/v1/ads/campaigns", "GET"),
      pathAndMethodToCommandName("/v1/ads/campaigns", "POST"),
      pathAndMethodToCommandName("/v1/ads/campaign-tree", "GET"),
      pathAndMethodToCommandName("/v1/ads/campaign-tree/explain", "GET"),
      pathAndMethodToCommandName("/v1/ads/conversion-rules", "GET"),
      pathAndMethodToCommandName("/v1/ads/conversion-rules", "POST"),
      pathAndMethodToCommandName("/v1/ads/conversion-rules/{id}", "GET"),
      pathAndMethodToCommandName("/v1/ads/conversion-rules/{id}", "PATCH"),
      pathAndMethodToCommandName("/v1/ads/conversion-rules/{id}", "DELETE"),
      pathAndMethodToCommandName("/v1/analytics/flows/{flowId}/stats", "GET"),
      pathAndMethodToCommandName(
        "/v1/analytics/flows/{flowId}/stats",
        "DELETE",
      ),
    ]

    expect(new Set(names).size).toBe(names.length)
    expect(names).toContain("ads:create-campaign")
    expect(names).toContain("ads:campaign-tree")
    expect(names).toContain("ads:campaign-tree-explain")
    expect(names).toContain("ads:create-conversion-rule")
    expect(names).toContain("ads:update-conversion-rule")
    expect(names).toContain("ads:delete-conversion-rule")
    expect(names).toContain("analytics:reset-flow-stats")
  })
})

describe("pathAndMethodToCommandName — ads saved views", () => {
  test("listing, saving and deleting a saved view each get their own command", () => {
    expect([
      pathAndMethodToCommandName("/v1/ads/saved-views", "GET"),
      pathAndMethodToCommandName("/v1/ads/saved-views", "POST"),
      pathAndMethodToCommandName("/v1/ads/saved-views/{id}", "DELETE"),
    ]).toEqual([
      "ads:list-saved-views",
      "ads:save-view",
      "ads:delete-saved-view",
    ])
  })
})

describe("pathAndMethodToCommandName — ads changes", () => {
  test("the change history has its own command, apart from the status switch", () => {
    expect([
      pathAndMethodToCommandName("/v1/ads/changes", "GET"),
      pathAndMethodToCommandName("/v1/ads/entities/status", "PATCH"),
    ]).toEqual(["ads:changes", "ads:entities-status"])
  })
})

describe("pathAndMethodToCommandName — ads network changes", () => {
  test("what the network reports has its own command, apart from our own change history", () => {
    expect([
      pathAndMethodToCommandName("/v1/ads/network-changes", "GET"),
      pathAndMethodToCommandName("/v1/ads/changes", "GET"),
    ]).toEqual(["ads:network-changes", "ads:changes"])
  })
})

describe("pathAndMethodToCommandName — ads breakdown", () => {
  test("the audience breakdown has its own command", () => {
    expect(pathAndMethodToCommandName("/v1/ads/breakdown", "GET")).toBe(
      "ads:breakdown",
    )
  })
})

describe("pathAndMethodToCommandName — ads tracking links", () => {
  test("each tracking-link and cost-entry operation gets its own command", () => {
    const names = [
      pathAndMethodToCommandName("/v1/ads/tracking-links", "GET"),
      pathAndMethodToCommandName("/v1/ads/tracking-links", "POST"),
      pathAndMethodToCommandName("/v1/ads/tracking-links/{id}", "PATCH"),
      pathAndMethodToCommandName("/v1/ads/tracking-links/{id}", "DELETE"),
      pathAndMethodToCommandName(
        "/v1/ads/tracking-links/{trackingLinkId}/cost-entries",
        "GET",
      ),
      pathAndMethodToCommandName(
        "/v1/ads/tracking-links/{trackingLinkId}/cost-entries",
        "POST",
      ),
      pathAndMethodToCommandName("/v1/ads/cost-entries/{id}", "DELETE"),
    ]

    expect(names).toEqual([
      "ads:list-tracking-links",
      "ads:create-tracking-link",
      "ads:update-tracking-link",
      "ads:delete-tracking-link",
      "ads:list-cost-entries",
      "ads:create-cost-entry",
      "ads:delete-cost-entry",
    ])
  })
})

describe("pathAndMethodToCommandName — creator partnership ads", () => {
  test("the post list and the ad create get their own ads commands", () => {
    const names = [
      pathAndMethodToCommandName("/v1/ads/partnership-content", "GET"),
      pathAndMethodToCommandName("/v1/ads/partnership-ads", "POST"),
    ]

    expect(names).toEqual(["ads:partnership-content", "ads:partnership-ads"])
  })
})

describe("pathAndMethodToCommandName — Google Ads reads", () => {
  test("stats, events and connection get distinct google-ads commands", () => {
    const names = [
      pathAndMethodToCommandName("/v1/google-ads/stats", "GET"),
      pathAndMethodToCommandName("/v1/google-ads/events", "GET"),
      pathAndMethodToCommandName("/v1/google-ads/connection", "GET"),
    ]

    expect(names).toEqual([
      "google-ads:stats",
      "google-ads:events",
      "google-ads:connection",
    ])
    expect(new Set(names)).toHaveLength(names.length)
  })

  test("do not collide with the Meta ads commands", () => {
    expect(
      pathAndMethodToCommandName("/v1/google-ads/stats", "GET").startsWith(
        "ads:",
      ),
    ).toBe(false)
  })
})

describe("pathAndMethodToCommandName — filter/variant on a collection", () => {
  test("a literal second segment with no trailing param joins as a hyphenated action", () => {
    expect(
      pathAndMethodToCommandName("/v1/integrations/status/token-errors", "GET"),
    ).toBe("integrations:status-token-errors")
  })

  test("a literal second segment ending in a param becomes find-by-<action>", () => {
    expect(pathAndMethodToCommandName("/v1/tags/name/{name}", "GET")).toBe(
      "tags:find-by-name",
    )
  })
})

describe("pathAndMethodToCommandName — coupon import/export operations", () => {
  test("keeps the new coupon commands distinct", () => {
    const commandNames = [
      pathAndMethodToCommandName(
        "/v1/coupon-topics/{topicId}/coupons/bulk",
        "POST",
      ),
      pathAndMethodToCommandName("/v1/coupon-imports/upload-url", "POST"),
      pathAndMethodToCommandName("/v1/coupon-imports", "POST"),
      pathAndMethodToCommandName("/v1/coupon-exports", "POST"),
      pathAndMethodToCommandName("/v1/coupon-exports/{fileId}", "GET"),
    ]

    expect(commandNames).toEqual([
      "coupon-topics:bulk:add",
      "coupon-imports:upload-url",
      "coupon-imports:create",
      "coupon-exports:create",
      "coupon-exports:get",
    ])
    expect(new Set(commandNames)).toHaveLength(commandNames.length)
  })
})

describe("pathAndMethodToCommandName — bot field reset", () => {
  test("POST resource/{id}/reset collapses to group:reset", () => {
    expect(
      pathAndMethodToCommandName("/v1/bot-fields/{idOrName}/reset", "POST"),
    ).toBe("bot-fields:reset")
  })

  test("the bulk route keeps its own name instead of colliding with the single reset", () => {
    expect(
      pathAndMethodToCommandName("/v1/bot-fields/bulk-reset", "POST"),
    ).toBe("bot-fields:bulk-reset")
  })
})

describe("pathAndMethodToCommandName — AI file tools", () => {
  test("search, chunk listing and reindex get distinct, readable commands", () => {
    expect(pathAndMethodToCommandName("/v1/ai-files/search", "POST")).toBe(
      "ai-files:search",
    )
    expect(pathAndMethodToCommandName("/v1/ai-files/{id}/chunks", "GET")).toBe(
      "ai-files:chunks:list",
    )
    expect(
      pathAndMethodToCommandName("/v1/ai-files/{id}/reindex", "POST"),
    ).toBe("ai-files:reindex")
  })

  test("do not collide with the existing ai-files commands", () => {
    const names = [
      ["/v1/ai-files", "GET"],
      ["/v1/ai-files", "POST"],
      ["/v1/ai-files/{id}", "GET"],
      ["/v1/ai-files/{id}", "DELETE"],
      ["/v1/ai-files/search", "POST"],
      ["/v1/ai-files/{id}/chunks", "GET"],
      ["/v1/ai-files/{id}/reindex", "POST"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))

    expect(new Set(names).size).toBe(names.length)
  })
})

describe("pathAndMethodToCommandName — response SLA singleton", () => {
  test("reads, replaces and deletes the one policy without colliding", () => {
    expect(pathAndMethodToCommandName("/v1/response-sla", "get")).toBe(
      "response-sla:get",
    )
    expect(pathAndMethodToCommandName("/v1/response-sla", "put")).toBe(
      "response-sla:update",
    )
    expect(pathAndMethodToCommandName("/v1/response-sla", "delete")).toBe(
      "response-sla:delete",
    )
  })
})

describe("pathAndMethodToCommandName — AI Platform singleton", () => {
  test("reads and updates the one workspace status, not a list", () => {
    expect(pathAndMethodToCommandName("/v1/ai-platform", "get")).toBe(
      "ai-platform:get",
    )
    expect(pathAndMethodToCommandName("/v1/ai-platform", "patch")).toBe(
      "ai-platform:update",
    )
  })
})

describe("pathAndMethodToCommandName — workspace settings singleton", () => {
  test("GET and PATCH on the same path get distinct commands", () => {
    expect(pathAndMethodToCommandName("/v1/workspace/settings", "GET")).toBe(
      "workspace:settings:get",
    )
    expect(pathAndMethodToCommandName("/v1/workspace/settings", "PATCH")).toBe(
      "workspace:settings:update",
    )
  })
})

describe("pathAndMethodToCommandName — messenger templates by id", () => {
  test("GET and DELETE on the same path get distinct commands", () => {
    expect(
      pathAndMethodToCommandName("/v1/messenger/templates/{id}", "GET"),
    ).toBe("messenger:templates:get")
    expect(
      pathAndMethodToCommandName("/v1/messenger/templates/{id}", "DELETE"),
    ).toBe("messenger:templates:delete")
  })

  test("the channel's content sets list derives its own command", () => {
    const name = pathAndMethodToCommandName(
      "/v1/messenger-channels/{id}/content-sets",
      "GET",
    )

    expect(name).toBe("messenger-channels:content-sets:list")
  })

  test("the content sets routes derive distinct commands per verb", () => {
    const path = "/v1/messenger/templates/{id}/content-sets"
    const names = [
      pathAndMethodToCommandName(path, "GET"),
      pathAndMethodToCommandName(path, "PUT"),
      pathAndMethodToCommandName(path, "DELETE"),
    ]
    expect(new Set(names).size).toBe(3)
    expect(names).toEqual([
      "messenger:templates-content-sets:get",
      "messenger:templates-content-sets:update",
      "messenger:templates-content-sets:delete",
    ])
  })
})

describe("pathAndMethodToCommandName — products imports collection", () => {
  test("list (GET) and start (POST) on the same path get distinct commands", () => {
    expect(pathAndMethodToCommandName("/v1/products/imports", "GET")).toBe(
      "products:imports:list",
    )
    expect(pathAndMethodToCommandName("/v1/products/imports", "POST")).toBe(
      "products:imports:create",
    )
  })

  test("one job is still found by id", () => {
    expect(pathAndMethodToCommandName("/v1/products/imports/{id}", "GET")).toBe(
      "products:find-by-imports",
    )
  })
})

describe("pathAndMethodToCommandName — conversions", () => {
  const routes: [string, string, string][] = [
    ["/v1/conversions/overview", "GET", "conversions:overview"],
    ["/v1/conversion-destinations", "GET", "conversion-destinations:list"],
    [
      "/v1/conversion-destinations/{destinationKey}",
      "GET",
      "conversion-destinations:get",
    ],
    ["/v1/conversions/settings", "GET", "conversions:settings:get"],
    ["/v1/conversions/settings", "PATCH", "conversions:settings:update"],
    ["/v1/ads/settings", "GET", "ads:settings:get"],
    ["/v1/ads/settings", "PATCH", "ads:settings:update"],
    ["/v1/ads/reports/time", "GET", "ads:reports-time"],
    ["/v1/ads/reports/attributed-ads", "GET", "ads:reports-attributed-ads"],
    ["/v1/google-ads/order-settings", "GET", "google-ads:order-settings:get"],
    [
      "/v1/google-ads/order-settings",
      "PATCH",
      "google-ads:order-settings:update",
    ],
    [
      "/v1/zalo-channels/{id}/zns-templates",
      "GET",
      "zalo-channels:zns-templates:list",
    ],
    [
      "/v1/zalo-channels/{id}/zns-templates/{templateId}",
      "GET",
      "zalo-channels:zns-template:get",
    ],
    [
      "/v1/ecommerce/order-message-templates",
      "GET",
      "ecommerce:order-message-templates:get",
    ],
    [
      "/v1/ecommerce/order-message-templates",
      "PUT",
      "ecommerce:order-message-templates:update",
    ],
    ["/v1/tiktok-events/connection", "GET", "tiktok-events:connection:get"],
    ["/v1/tiktok-events/connection", "POST", "tiktok-events:connection:create"],
    [
      "/v1/tiktok-events/connection",
      "PATCH",
      "tiktok-events:connection:update",
    ],
    [
      "/v1/tiktok-events/connection",
      "DELETE",
      "tiktok-events:connection:delete",
    ],
    ["/v1/tiktok-events/test-event", "POST", "tiktok-events:test-event"],
    ["/v1/tiktok-events/events", "GET", "tiktok-events:events"],
    ["/v1/conversion-events", "GET", "conversion-events:list"],
    ["/v1/conversion-events", "POST", "conversion-events:create"],
    ["/v1/conversion-events/{id}", "GET", "conversion-events:get"],
    ["/v1/conversion-events/{id}/retry", "POST", "conversion-events:retry"],
    ["/v1/conversion-events/{id}/resend", "POST", "conversion-events:resend"],
    [
      "/v1/conversion-events/import-template",
      "GET",
      "conversion-events:import-template",
    ],
    [
      "/v1/conversion-events/imports/upload-url",
      "POST",
      "conversion-events:imports-upload-url",
    ],
    [
      "/v1/conversion-events/imports/files/{fileId}/headers",
      "GET",
      "conversion-events:imports-files-headers",
    ],
    ["/v1/conversion-events/imports", "GET", "conversion-events:imports:list"],
    [
      "/v1/conversion-events/imports",
      "POST",
      "conversion-events:imports:create",
    ],
    [
      "/v1/conversion-events/imports/{id}",
      "GET",
      "conversion-events:find-by-imports",
    ],
    [
      "/v1/conversion-events/imports/{id}/cancel",
      "POST",
      "conversion-events:imports-cancel",
    ],
    [
      "/v1/conversion-events/imports/test-row",
      "POST",
      "conversion-events:imports-test-row",
    ],
  ]

  test.each(routes)("%s %s is %s", (path, method, name) => {
    expect(pathAndMethodToCommandName(path, method)).toBe(name)
  })

  test("no two conversions operations share a command", () => {
    const names = routes.map(([path, method]) =>
      pathAndMethodToCommandName(path, method),
    )
    expect(new Set(names).size).toBe(names.length)
  })
})

describe("pathAndMethodToCommandName — conversions on existing routes", () => {
  const routes: [string, string, string][] = [
    [
      "/v1/ads/conversion-rules/suggestions",
      "GET",
      "ads:conversion-rules-suggestions",
    ],
    ["/v1/ads/conversion-rules/stats", "GET", "ads:conversion-rules-stats"],
    ["/v1/ads/conversion-rules/batch", "POST", "ads:conversion-rules-batch"],
    ["/v1/ads/conversion-rules/{id}/test", "POST", "ads:conversion-rules-test"],
    ["/v1/ads/conversion-rules/{id}", "PATCH", "ads:update-conversion-rule"],
    [
      "/v1/whatsapp-channels/{id}/capi/custom-connection",
      "PUT",
      "whatsapp-channels:custom-connection:update",
    ],
    [
      "/v1/messenger-channels/{id}/capi/custom-connection",
      "PUT",
      "messenger-channels:custom-connection:update",
    ],
    [
      "/v1/instagram-channels/{id}/capi/custom-connection",
      "PUT",
      "instagram-channels:custom-connection:update",
    ],
    // Extended in place: their commands must not move.
    [
      "/v1/messenger-channels/{id}/capi/test-event",
      "POST",
      "messenger-channels:test-event:add",
    ],
    [
      "/v1/contacts/{identifier}/meta-capi-events",
      "POST",
      "contacts:meta-capi-event:add",
    ],
  ]

  test.each(routes)("%s %s is %s", (path, method, name) => {
    expect(pathAndMethodToCommandName(path, method)).toBe(name)
  })

  test("no two of them share a command", () => {
    const names = routes.map(([path, method]) =>
      pathAndMethodToCommandName(path, method),
    )
    expect(new Set(names).size).toBe(names.length)
  })
})

describe("pathAndMethodToCommandName — AI Router", () => {
  test("each connection and profile operation keeps a distinct CLI command", () => {
    const names = [
      pathAndMethodToCommandName("/v1/decision-connections", "GET"),
      pathAndMethodToCommandName("/v1/decision-connections", "POST"),
      pathAndMethodToCommandName("/v1/decision-connections/{id}", "PUT"),
      pathAndMethodToCommandName(
        "/v1/decision-connections/{id}/status",
        "PATCH",
      ),
      pathAndMethodToCommandName("/v1/decision-connections/{id}/test", "POST"),
      pathAndMethodToCommandName("/v1/decision-profiles", "GET"),
      pathAndMethodToCommandName("/v1/decision-profiles", "POST"),
      pathAndMethodToCommandName("/v1/decision-profiles", "DELETE"),
      pathAndMethodToCommandName("/v1/decision-profiles/{id}", "GET"),
      pathAndMethodToCommandName("/v1/decision-profiles/{id}", "PUT"),
      pathAndMethodToCommandName("/v1/decision-profiles/{id}/status", "PATCH"),
      pathAndMethodToCommandName(
        "/v1/decision-profiles/global-router-destinations",
        "GET",
      ),
    ]

    expect(names).toEqual([
      "decision-connections:list",
      "decision-connections:create",
      "decision-connections:update",
      "decision-connections:status:update",
      "decision-connections:test",
      "decision-profiles:list",
      "decision-profiles:create",
      "decision-profiles:delete",
      "decision-profiles:get",
      "decision-profiles:update",
      "decision-profiles:status:update",
      "decision-profiles:global-router-destinations",
    ])
    expect(new Set(names)).toHaveLength(names.length)
  })
})

describe("pathAndMethodToCommandName — meta catalog singleton", () => {
  test("GET (state) and POST (create) get distinct commands", () => {
    expect(pathAndMethodToCommandName("/v1/products/meta-catalog", "GET")).toBe(
      "products:meta-catalog:get",
    )
    expect(
      pathAndMethodToCommandName("/v1/products/meta-catalog", "POST"),
    ).toBe("products:meta-catalog:create")
  })
})

describe("pathAndMethodToCommandName — repeating broadcasts", () => {
  // A command whose derived name collides is silently dropped by the CLI, so
  // the three new operations are pinned here.
  test("each new broadcast operation gets its own command name", () => {
    const names = [
      pathAndMethodToCommandName("/v1/broadcasts/preview-recurrence", "POST"),
      pathAndMethodToCommandName("/v1/broadcasts/{idOrName}/run-groups", "GET"),
      pathAndMethodToCommandName(
        "/v1/broadcasts/{idOrName}/occurrences",
        "GET",
      ),
    ]
    expect(names).toEqual([
      "broadcasts:preview-recurrence",
      "broadcasts:run-groups:list",
      "broadcasts:occurrences:list",
    ])
    expect(new Set(names).size).toBe(names.length)
  })

  test("they do not collide with the existing broadcast commands", () => {
    const existing = [
      pathAndMethodToCommandName("/v1/broadcasts", "GET"),
      pathAndMethodToCommandName("/v1/broadcasts/{idOrName}", "GET"),
      pathAndMethodToCommandName("/v1/broadcasts/{idOrName}/audience", "GET"),
      pathAndMethodToCommandName("/v1/broadcasts/{id}/contacts", "GET"),
      pathAndMethodToCommandName("/v1/broadcasts/audience/preview", "POST"),
    ]
    expect(existing).not.toContain("broadcasts:preview-recurrence")
    expect(existing).not.toContain("broadcasts:run-groups:list")
    expect(existing).not.toContain("broadcasts:occurrences:list")
  })
})

describe("pathAndMethodToCommandName — contact broadcasts", () => {
  test("the contact's broadcasts get their own command, next to the ad referrals one", () => {
    const names = [
      pathAndMethodToCommandName("/v1/contacts/{identifier}/broadcasts", "GET"),
      pathAndMethodToCommandName(
        "/v1/contacts/{identifier}/ad-referrals",
        "GET",
      ),
      pathAndMethodToCommandName("/v1/contacts/{identifier}/tags", "GET"),
    ]
    expect(names).toEqual([
      "contacts:broadcasts:list",
      "contacts:ad-referrals:list",
      "contacts:tags:list",
    ])
    expect(new Set(names).size).toBe(names.length)
  })
})

describe("pathAndMethodToCommandName — ecommerce", () => {
  // A command whose derived name collides is silently dropped by the CLI, so
  // every ecommerce operation is pinned here.
  test("orders, vendors and store settings each get their own command", () => {
    const names = [
      pathAndMethodToCommandName("/v1/orders", "GET"),
      pathAndMethodToCommandName("/v1/orders/{id}", "GET"),
      pathAndMethodToCommandName("/v1/orders", "POST"),
      pathAndMethodToCommandName("/v1/orders/{id}/accept", "POST"),
      pathAndMethodToCommandName("/v1/orders/{id}/ship", "POST"),
      pathAndMethodToCommandName("/v1/orders/{id}/conclude", "POST"),
      pathAndMethodToCommandName("/v1/orders/{id}/cancel", "POST"),
      pathAndMethodToCommandName("/v1/orders/{id}", "DELETE"),
      pathAndMethodToCommandName("/v1/orders/{id}", "PATCH"),
      pathAndMethodToCommandName("/v1/orders/{id}/mark-paid", "POST"),
      pathAndMethodToCommandName("/v1/orders/quote", "POST"),
      pathAndMethodToCommandName("/v1/open-hours", "GET"),
      pathAndMethodToCommandName("/v1/open-hours", "POST"),
      pathAndMethodToCommandName("/v1/open-hours/{id}", "PATCH"),
      pathAndMethodToCommandName("/v1/open-hours/{id}", "DELETE"),
      pathAndMethodToCommandName(
        "/v1/product-categories/{id}/visible",
        "PATCH",
      ),
      pathAndMethodToCommandName("/v1/product-vendors", "GET"),
      pathAndMethodToCommandName("/v1/product-vendors", "POST"),
      pathAndMethodToCommandName("/v1/product-vendors/{id}", "PATCH"),
      pathAndMethodToCommandName("/v1/product-vendors/{id}", "DELETE"),
      pathAndMethodToCommandName("/v1/ecommerce/settings", "GET"),
      pathAndMethodToCommandName("/v1/ecommerce/settings", "PATCH"),
      pathAndMethodToCommandName("/v1/webshop/link", "GET"),
      pathAndMethodToCommandName("/v1/carts/{identifier}", "GET"),
      pathAndMethodToCommandName("/v1/discount-codes", "GET"),
      pathAndMethodToCommandName("/v1/discount-codes/{id}", "GET"),
      pathAndMethodToCommandName("/v1/discount-codes/generate-code", "GET"),
      pathAndMethodToCommandName("/v1/discount-codes", "POST"),
      pathAndMethodToCommandName("/v1/discount-codes/{id}", "PATCH"),
      pathAndMethodToCommandName("/v1/discount-codes/{id}/active", "PATCH"),
      pathAndMethodToCommandName("/v1/discount-codes/{id}", "DELETE"),
      pathAndMethodToCommandName("/v1/discount-codes/validate", "POST"),
      pathAndMethodToCommandName("/v1/ecommerce/analytics", "GET"),
    ]
    expect(names).toEqual([
      "orders:list",
      "orders:get",
      "orders:create",
      "orders:accept",
      "orders:ship",
      "orders:conclude",
      "orders:cancel",
      "orders:delete",
      "orders:update",
      "orders:mark-paid",
      "orders:quote",
      "open-hours:list",
      "open-hours:create",
      "open-hours:update",
      "open-hours:delete",
      "product-categories:visible:update",
      "product-vendors:list",
      "product-vendors:create",
      "product-vendors:update",
      "product-vendors:delete",
      "ecommerce:settings:get",
      "ecommerce:settings:update",
      "webshop:link",
      "carts:get",
      "discount-codes:list",
      "discount-codes:get",
      "discount-codes:generate-code",
      "discount-codes:create",
      "discount-codes:update",
      "discount-codes:active:update",
      "discount-codes:delete",
      "discount-codes:validate",
      "ecommerce:analytics",
    ])
    expect(new Set(names)).toHaveLength(names.length)
  })
})

describe("pathAndMethodToCommandName — pipeline actions", () => {
  test.each([
    ["POST", "/v1/pipelines/{id}/duplicate", "pipelines:duplicate"],
    ["POST", "/v1/pipelines/{id}/stages/reorder", "pipelines:stages:reorder"],
    ["POST", "/v1/pipelines/{id}/items/{itemId}/move", "pipelines:item:move"],
    [
      "POST",
      "/v1/pipelines/{id}/items/{itemId}/transfer",
      "pipelines:item:transfer",
    ],
    ["GET", "/v1/pipelines/{id}/stats", "pipelines:stats"],
  ])("%s %s is %s", (method, path, expected) => {
    expect(pathAndMethodToCommandName(path, method)).toBe(expected)
  })

  test("creating an item and a stage keep their own commands", () => {
    expect(pathAndMethodToCommandName("/v1/pipelines/{id}/items", "POST")).toBe(
      "pipelines:item:add",
    )
    expect(
      pathAndMethodToCommandName("/v1/pipelines/{id}/stages", "POST"),
    ).toBe("pipelines:stage:add")
  })
})

describe("pathAndMethodToCommandName — every pipelines operation", () => {
  // Mirrors each `.route()` in apps/builder/src/features/pipelines/api/public*.ts.
  // A derived name shared by two operations silently drops one CLI command.
  const pipelineRoutes: [string, string][] = [
    ["GET", "/v1/pipelines"],
    ["GET", "/v1/pipelines/{id}"],
    ["POST", "/v1/pipelines"],
    ["PATCH", "/v1/pipelines/{id}"],
    ["DELETE", "/v1/pipelines/{id}"],
    ["POST", "/v1/pipelines/{id}/duplicate"],
    ["POST", "/v1/pipelines/{id}/stages"],
    ["PATCH", "/v1/pipelines/{id}/stages/{stageId}"],
    ["DELETE", "/v1/pipelines/{id}/stages/{stageId}"],
    ["POST", "/v1/pipelines/{id}/stages/reorder"],
    ["GET", "/v1/pipelines/{id}/fields"],
    ["POST", "/v1/pipelines/{id}/fields"],
    ["PATCH", "/v1/pipelines/{id}/fields/{fieldId}"],
    ["DELETE", "/v1/pipelines/{id}/fields/{fieldId}"],
    ["GET", "/v1/pipelines/{id}/members"],
    ["PUT", "/v1/pipelines/{id}/members/{workspaceMemberId}"],
    ["DELETE", "/v1/pipelines/{id}/members/{workspaceMemberId}"],
    ["GET", "/v1/pipelines/{id}/stats"],
    ["GET", "/v1/contacts/{identifier}/pipeline-items"],
    ["GET", "/v1/pipelines/{id}/items"],
    ["GET", "/v1/pipelines/{id}/items/{itemId}"],
    ["POST", "/v1/pipelines/{id}/items"],
    ["PATCH", "/v1/pipelines/{id}/items/{itemId}"],
    ["POST", "/v1/pipelines/{id}/items/{itemId}/move"],
    ["POST", "/v1/pipelines/{id}/items/{itemId}/transfer"],
    ["DELETE", "/v1/pipelines/{id}/items/{itemId}"],
    ["GET", "/v1/pipelines/{id}/items/{itemId}/comments"],
    ["POST", "/v1/pipelines/{id}/items/{itemId}/comments"],
    ["DELETE", "/v1/pipelines/{id}/items/{itemId}/comments/{commentId}"],
    ["POST", "/v1/pipelines/{id}/items/{itemId}/attachments"],
    [
      "DELETE",
      "/v1/pipelines/{id}/items/{itemId}/attachments/{mediaLibraryFileId}",
    ],
    ["GET", "/v1/pipelines/{id}/items/{itemId}/activity"],
  ]

  test("no two pipelines operations derive the same command name", () => {
    const names = pipelineRoutes.map(([method, path]) =>
      pathAndMethodToCommandName(path, method),
    )

    expect(new Set(names)).toHaveLength(names.length)
    for (const name of names) {
      expect(name).not.toBe("")
    }
  })

  test("pipelines names do not collide with the contacts commands", () => {
    const contactNames = [
      pathAndMethodToCommandName("/v1/contacts", "GET"),
      pathAndMethodToCommandName("/v1/contacts/{identifier}", "GET"),
    ]
    const pipelineNames = pipelineRoutes.map(([method, path]) =>
      pathAndMethodToCommandName(path, method),
    )

    for (const name of contactNames) {
      expect(pipelineNames).not.toContain(name)
    }
  })
})

describe("pathAndMethodToCommandName — AI provider integration", () => {
  test("PATCH (AI Reply switch) does not collide with the GET `find-by-ai` command", () => {
    expect(
      pathAndMethodToCommandName("/v1/integrations/ai/{provider}", "GET"),
    ).toBe("integrations:find-by-ai")
    expect(
      pathAndMethodToCommandName("/v1/integrations/ai/{provider}", "PATCH"),
    ).toBe("integrations:update-ai")
  })
})

describe("pathAndMethodToCommandName — WhatsApp routing roles", () => {
  test("syncing routing roles does not collide with the template sync", () => {
    const names = [
      pathAndMethodToCommandName(
        "/v1/whatsapp-channels/{id}/routing-roles",
        "GET",
      ),
      pathAndMethodToCommandName(
        "/v1/whatsapp-channels/{id}/routing-roles/sync",
        "POST",
      ),
      pathAndMethodToCommandName(
        "/v1/whatsapp-channels/{id}/templates/sync",
        "POST",
      ),
    ]
    expect(names).toEqual([
      "whatsapp-channels:routing-roles:list",
      "whatsapp-channels:routing-roles:sync",
      "whatsapp-channels:sync:add",
    ])
    expect(new Set(names)).toHaveLength(names.length)
  })
})

describe("pathAndMethodToCommandName — Inbox translation", () => {
  test("every translation operation gets a distinct, readable name", () => {
    const names = [
      ["/v1/translation/settings", "GET"],
      ["/v1/translation/settings", "PUT"],
      ["/v1/translation/settings/test", "POST"],
      ["/v1/conversations/{conversationId}/translation", "GET"],
      ["/v1/conversations/{conversationId}/translation", "PUT"],
      ["/v1/conversations/{conversationId}/translation/requests", "POST"],
      ["/v1/conversations/{conversationId}/translation/preview", "POST"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))
    expect(names).toEqual([
      "translation:settings:get",
      "translation:settings:update",
      "translation:settings-test",
      "conversations:translation:list",
      "conversations:translation:update",
      "conversations:translation:request",
      "conversations:translation:preview",
    ])
    expect(new Set(names)).toHaveLength(names.length)
  })
})

describe("pathAndMethodToCommandName — Inbox participants", () => {
  test("listing participants does not collide with the conversation commands", () => {
    const names = [
      ["/v1/conversations", "GET"],
      ["/v1/conversations/{id}", "GET"],
      ["/v1/conversations/{id}/participants", "GET"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))
    expect(names).toEqual([
      "conversations:list",
      "conversations:get",
      "conversations:participants:list",
    ])
    expect(new Set(names)).toHaveLength(names.length)
  })
})

describe("pathAndMethodToCommandName — conversation website sources", () => {
  test("listing website sources does not collide with the conversation commands", () => {
    const names = [
      ["/v1/conversations", "GET"],
      ["/v1/conversations/{id}", "GET"],
      ["/v1/conversations/website-sources", "GET"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))
    expect(names).toEqual([
      "conversations:list",
      "conversations:get",
      "conversations:website-sources",
    ])
    expect(new Set(names)).toHaveLength(names.length)
  })
})

describe("pathAndMethodToCommandName — managed channel posts", () => {
  test("every managed-post operation gets its own command name", () => {
    const names = [
      ["/v1/channel-posts", "GET"],
      ["/v1/channel-posts/options/by-ids", "GET"],
      ["/v1/channel-posts/management", "GET"],
      ["/v1/channel-posts/management/{id}", "GET"],
      ["/v1/channel-posts/management/{id}", "PATCH"],
      ["/v1/channel-posts/management/bulk-update", "POST"],
      ["/v1/channel-posts/management/{id}/refresh", "POST"],
      ["/v1/channel-posts/management/refresh-metrics", "POST"],
      ["/v1/channel-posts/management/authors", "GET"],
      ["/v1/channel-posts/management/connections", "GET"],
      ["/v1/channel-posts/management/{id}/comments", "GET"],
      ["/v1/channel-posts/management/merge-view", "POST"],
      ["/v1/channel-posts/management/{id}/comments/{commentId}/like", "POST"],
      ["/v1/channel-posts/management/{id}/comments/{commentId}", "DELETE"],
      ["/v1/channel-posts/management/export", "POST"],
      ["/v1/channel-posts/management/exports", "POST"],
      ["/v1/channel-posts/management/exports/{fileId}", "GET"],
      ["/v1/channel-posts/sync", "POST"],
      ["/v1/channel-posts/sync/status", "GET"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))

    expect(new Set(names).size).toBe(names.length)
    expect(names).toEqual([
      "channel-posts:list",
      "channel-posts:options-by-ids",
      "channel-posts:list-managed",
      "channel-posts:get-managed",
      "channel-posts:update-managed",
      "channel-posts:bulk-update-managed",
      "channel-posts:refresh-managed",
      "channel-posts:refresh-metrics",
      "channel-posts:list-authors",
      "channel-posts:list-connections",
      "channel-posts:list-comments",
      "channel-posts:merge-comments",
      "channel-posts:like-comment",
      "channel-posts:delete-comment",
      "channel-posts:export-comments",
      "channel-posts:start-comment-export",
      "channel-posts:get-comment-export",
      "channel-posts:sync",
      "channel-posts:sync-status",
    ])
  })

  test("post snippets and target sets use the plain resource names, AI writing a verb", () => {
    expect(pathAndMethodToCommandName("/v1/post-snippets", "GET")).toBe(
      "post-snippets:list",
    )
    expect(pathAndMethodToCommandName("/v1/post-snippets", "POST")).toBe(
      "post-snippets:create",
    )
    expect(pathAndMethodToCommandName("/v1/post-snippets/{id}", "GET")).toBe(
      "post-snippets:get",
    )
    expect(pathAndMethodToCommandName("/v1/post-snippets/{id}", "PATCH")).toBe(
      "post-snippets:update",
    )
    expect(
      pathAndMethodToCommandName("/v1/post-target-sets/{id}", "DELETE"),
    ).toBe("post-target-sets:delete")
    expect(pathAndMethodToCommandName("/v1/post-target-sets", "GET")).toBe(
      "post-target-sets:list",
    )
    expect(pathAndMethodToCommandName("/v1/posts/ai/generate", "POST")).toBe(
      "social-posts:write-with-ai",
    )
    for (const [path, method, name] of [
      ["/v1/posts/ai/ideas", "POST", "social-posts:suggest-ideas"],
      ["/v1/posts/ai/openings", "POST", "social-posts:suggest-openings"],
      ["/v1/posts/ai/research", "POST", "social-posts:research"],
      ["/v1/posts/ai/assistant", "POST", "social-posts:ask-assistant"],
      ["/v1/post-snippets/default", "PUT", "post-snippets:set-default"],
      ["/v1/posts/ai/draft", "POST", "social-posts:draft-from-idea"],
      ["/v1/posts/ai/time-suggestions", "GET", "social-posts:suggest-times"],
      ["/v1/posts/ai/review", "POST", "social-posts:review-draft"],
      ["/v1/posts/ai/auto-draft", "POST", "social-posts:auto-draft"],
      ["/v1/posts/ai/draft-post", "POST", "social-posts:create-draft-post"],
      ["/v1/posts/ai/status", "GET", "social-posts:ai-status"],
      ["/v1/posts/ai/choices", "GET", "social-posts:get-ai-choices"],
      ["/v1/posts/ai/choices", "PUT", "social-posts:update-ai-choices"],
      ["/v1/posts/ai/occasions", "GET", "social-posts:list-occasions"],
      ["/v1/posts/ai/occasions", "POST", "social-posts:save-occasion"],
      ["/v1/posts/ai/occasions/{id}", "DELETE", "social-posts:delete-occasion"],
      ["/v1/posts/ai/plans", "POST", "social-posts:create-plan"],
      ["/v1/posts/ai/plans", "GET", "social-posts:list-plans"],
      ["/v1/posts/ai/plans/{id}", "GET", "social-posts:get-plan"],
      [
        "/v1/posts/ai/plans/{id}/items/{itemId}/skip",
        "POST",
        "social-posts:skip-plan-item",
      ],
      [
        "/v1/posts/ai/plans/{id}/items/{itemId}/restore",
        "POST",
        "social-posts:restore-plan-item",
      ],
      [
        "/v1/posts/ai/plans/{id}/items/{itemId}/replace",
        "POST",
        "social-posts:replace-plan-item",
      ],
      [
        "/v1/posts/ai/plans/{id}/drafts",
        "POST",
        "social-posts:start-plan-drafts",
      ],
      ["/v1/posts/ai/series", "POST", "social-posts:create-ai-series"],
      ["/v1/posts/ai/series", "GET", "social-posts:list-ai-series"],
      ["/v1/posts/ai/series/{id}", "GET", "social-posts:get-ai-series"],
      ["/v1/posts/ai/series/{id}", "PATCH", "social-posts:update-ai-series"],
      ["/v1/posts/ai/series/{id}", "DELETE", "social-posts:end-ai-series"],
      [
        "/v1/posts/ai/series/{id}/pause",
        "POST",
        "social-posts:pause-ai-series",
      ],
      [
        "/v1/posts/ai/series/{id}/resume",
        "POST",
        "social-posts:resume-ai-series",
      ],
      [
        "/v1/posts/ai/series/{id}/runs",
        "GET",
        "social-posts:list-ai-series-runs",
      ],
      ["/v1/posts/ai/waiting", "GET", "social-posts:list-awaiting-approval"],
    ] as const) {
      expect(pathAndMethodToCommandName(path, method)).toBe(name)
    }
    expect(pathAndMethodToCommandName("/v1/posts/ai/media", "POST")).toBe(
      "social-posts:create-media",
    )
    expect(pathAndMethodToCommandName("/v1/posts/ai/media/{id}", "GET")).toBe(
      "social-posts:get-media",
    )
    expect(
      pathAndMethodToCommandName("/v1/posts/ai/media/{id}/cancel", "POST"),
    ).toBe("social-posts:cancel-media")
    expect(pathAndMethodToCommandName("/v1/posts/ai/page-profile", "GET")).toBe(
      "social-posts:get-page-profile",
    )
    expect(
      pathAndMethodToCommandName("/v1/posts/ai/page-profile", "PATCH"),
    ).toBe("social-posts:update-page-profile")
    expect(
      pathAndMethodToCommandName("/v1/posts/ai/page-profile/rebuild", "POST"),
    ).toBe("social-posts:rebuild-page-profile")
    expect(pathAndMethodToCommandName("/v1/posts/counts", "GET")).toBe(
      "social-posts:counts",
    )
  })

  test("post topics use the plain resource names", () => {
    expect(pathAndMethodToCommandName("/v1/post-topics", "GET")).toBe(
      "post-topics:list",
    )
    expect(pathAndMethodToCommandName("/v1/post-topics/{id}", "PATCH")).toBe(
      "post-topics:update",
    )
    expect(pathAndMethodToCommandName("/v1/post-topics/{id}", "DELETE")).toBe(
      "post-topics:delete",
    )
  })
})

describe("post destination command names", () => {
  const operations: readonly (readonly [string, string, string])[] = [
    ["GET", "/v1/posts/destinations", "post-destinations:list"],
    ["GET", "/v1/posts/destinations/{id}", "post-destinations:get"],
    [
      "POST",
      "/v1/posts/destinations/recheck-permissions",
      "post-destinations:recheck-permissions",
    ],
    [
      "GET",
      "/v1/posts/destinations/{id}/posting-schedule",
      "post-destinations:posting-schedule:get",
    ],
    [
      "PUT",
      "/v1/posts/destinations/{id}/posting-schedule",
      "post-destinations:posting-schedule:update",
    ],
    [
      "GET",
      "/v1/posts/destinations/{id}/free-slots",
      "post-destinations:free-slots:list",
    ],
    [
      "GET",
      "/v1/posts/destinations/{id}/publishing-settings",
      "post-destinations:publishing-settings:get",
    ],
    ["GET", "/v1/social-accounts", "social-accounts:list"],
    ["GET", "/v1/social-accounts/{id}", "social-accounts:get"],
    ["DELETE", "/v1/social-accounts/{id}", "social-accounts:disconnect"],
  ]

  test.each(operations)("%s %s is `%s`", (method, path, expected) => {
    expect(pathAndMethodToCommandName(path, method)).toBe(expected)
  })

  test("no two operations share a command name", () => {
    const names = operations.map(([method, path]) =>
      pathAndMethodToCommandName(path, method),
    )

    expect(new Set(names).size).toBe(names.length)
  })
})

describe("pathAndMethodToCommandName — post analytics", () => {
  test("every analytics and per-post metrics operation gets its own command name", () => {
    const names = [
      ["/v1/post-analytics/summary", "GET"],
      ["/v1/post-analytics/timeseries", "GET"],
      ["/v1/post-analytics/top-posts", "GET"],
      ["/v1/post-analytics/best-times", "GET"],
      ["/v1/channel-posts/management/{id}/metrics", "GET"],
      ["/v1/posts/{id}", "GET"],
      ["/v1/posts/{id}/metrics", "GET"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))

    expect(new Set(names).size).toBe(names.length)
    expect(names.slice(0, 5)).toEqual([
      "post-analytics:summary",
      "post-analytics:timeseries",
      "post-analytics:top-posts",
      "post-analytics:best-times",
      "channel-posts:get-metrics",
    ])
    expect(names[6]).toBe("social-posts:get-metrics")
  })
})

describe("pathAndMethodToCommandName — reviews", () => {
  test("list, get and reply are three distinct commands, reply is a verb of one review", () => {
    expect([
      pathAndMethodToCommandName("/v1/reviews", "GET"),
      pathAndMethodToCommandName("/v1/reviews/{id}", "GET"),
      pathAndMethodToCommandName("/v1/reviews/{id}/reply", "POST"),
    ]).toEqual(["reviews:list", "reviews:get", "reviews:reply"])
  })
})

describe("pathAndMethodToCommandName — ads reporting", () => {
  test("the all-accounts read does not collide with the per-channel ad-accounts group", () => {
    const names = [
      ["/v1/ads/ad-accounts", "GET"],
      ["/v1/ads/{channel}/ad-accounts", "GET"],
      ["/v1/ads/reports/ad-performance", "GET"],
      ["/v1/ads/reports/daily-performance", "GET"],
      ["/v1/ads/reports/campaign-performance", "GET"],
      ["/v1/ads/reports/conversations", "GET"],
      ["/v1/ads/connection-statuses", "GET"],
      ["/v1/ads/reporting-connections/workspace", "DELETE"],
      ["/v1/ads/tiktok-connection", "DELETE"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))

    expect(names).toEqual([
      "ads:reporting-ad-accounts",
      "ads:ad-accounts:list",
      "ads:reports-ad-performance",
      "ads:reports-daily-performance",
      "ads:reports-campaign-performance",
      "ads:reports-conversations",
      "ads:connection-statuses",
      "ads:disconnect-reporting-connection",
      "ads:disconnect-tiktok-ads",
    ])
  })
})

describe("pathAndMethodToCommandName — ads sync", () => {
  test("starting, polling and cancelling a sync and reading its health are five commands named as the actions they are, GET and DELETE of one job never collide", () => {
    const names = [
      ["/v1/ads/ad-accounts/sync", "POST"],
      ["/v1/ads/sync-jobs/{jobId}", "GET"],
      ["/v1/ads/sync-jobs/{jobId}", "DELETE"],
      ["/v1/ads/sync-health", "GET"],
      ["/v1/ads/sync-health/accounts", "GET"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))

    expect(names).toEqual([
      "ads:sync-ad-account",
      "ads:get-sync-job",
      "ads:cancel-sync-job",
      "ads:sync-health",
      "ads:sync-health-accounts",
    ])
  })
})

describe("pathAndMethodToCommandName — ads attention", () => {
  test("the attention list and the account check are two commands beside the ad account list", () => {
    const names = [
      ["/v1/ads/attention", "GET"],
      ["/v1/ads/ad-accounts/check", "GET"],
      ["/v1/ads/{channel}/ad-accounts", "GET"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))

    expect(names).toEqual([
      "ads:attention",
      "ads:check-ad-account",
      "ads:ad-accounts:list",
    ])
  })
})

describe("pathAndMethodToCommandName — ecommerce ad signals", () => {
  test("reading and changing the ad signals are two commands", () => {
    expect(pathAndMethodToCommandName("/v1/ecommerce/ad-signals", "GET")).toBe(
      "ecommerce:ad-signals:get",
    )
    expect(
      pathAndMethodToCommandName("/v1/ecommerce/ad-signals", "PATCH"),
    ).toBe("ecommerce:ad-signals:update")
  })
})

describe("pathAndMethodToCommandName — message attachment uploads", () => {
  test("creating an upload has its own command, apart from the conversation messages", () => {
    const upload = pathAndMethodToCommandName(
      "/v1/messages/attachment-uploads",
      "POST",
    )
    const send = pathAndMethodToCommandName(
      "/v1/conversations/{conversationId}/messages",
      "POST",
    )

    expect(upload).toBe("messages:attachment-upload:create")
    expect(send).not.toBe(upload)
  })
})

describe("pathAndMethodToCommandName — webhook deliveries and signing secret", () => {
  test.each([
    ["POST", "/v1/webhooks/{id}/resume", "webhooks:resume"],
    ["GET", "/v1/webhooks/{id}/deliveries", "webhooks:deliveries:list"],
    [
      "GET",
      "/v1/webhooks/{id}/deliveries/{deliveryId}",
      "webhooks:deliveries:get",
    ],
    [
      "POST",
      "/v1/webhooks/{id}/deliveries/{deliveryId}/resend",
      "webhooks:deliveries:resend",
    ],
    ["GET", "/v1/webhooks/{id}/signing-secret", "webhooks:signing-secret:get"],
    [
      "POST",
      "/v1/webhooks/{id}/signing-secret/rotate",
      "webhooks:signing-secret:rotate",
    ],
    [
      "GET",
      "/v1/webhooks/{id}/attention-summaries/{summaryId}/events",
      "webhooks:attention-summary:events",
    ],
  ])("%s %s is %s", (method, path, name) => {
    expect(pathAndMethodToCommandName(path, method)).toBe(name)
  })
})

describe("pathAndMethodToCommandName — inbox channel health", () => {
  test("health reads one snapshot, refresh-info is an action, contact counts read the collection", () => {
    expect(pathAndMethodToCommandName("/v1/inboxes/{id}/health", "GET")).toBe(
      "inboxes:health:get",
    )
    expect(
      pathAndMethodToCommandName("/v1/inboxes/{id}/refresh-info", "POST"),
    ).toBe("inboxes:refresh-info")
    expect(
      pathAndMethodToCommandName("/v1/inboxes/contact-counts", "GET"),
    ).toBe("inboxes:contact-counts")
  })
})

describe("pathAndMethodToCommandName — Messenger System User token", () => {
  test("connect and token update derive distinct commands next to the other messenger-channels ones", () => {
    expect(
      pathAndMethodToCommandName(
        "/v1/messenger-channels/system-user/connect",
        "POST",
      ),
    ).toBe("messenger-channels:system-user-connect")
    expect(
      pathAndMethodToCommandName(
        "/v1/messenger-channels/{id}/system-user-token",
        "PUT",
      ),
    ).toBe("messenger-channels:system-user-token:update")
  })
})

describe("pathAndMethodToCommandName — ads rename, budget and spend cap", () => {
  test("each new operation has its own command next to the status switch", () => {
    expect([
      pathAndMethodToCommandName("/v1/ads/entities", "PATCH"),
      pathAndMethodToCommandName("/v1/ads/entities/preview", "POST"),
      pathAndMethodToCommandName("/v1/ads/entities/status", "PATCH"),
      pathAndMethodToCommandName("/v1/ads/spend-guard-rails", "GET"),
      pathAndMethodToCommandName("/v1/ads/spend-guard-rails", "PUT"),
    ]).toEqual([
      "ads:entities",
      "ads:entities-preview",
      "ads:entities-status",
      "ads:get-spend-guard-rails",
      "ads:set-spend-guard-rails",
    ])
  })
})

describe("pathAndMethodToCommandName — ads bulk change", () => {
  test("the bulk change and its preview have their own commands next to the single ones", () => {
    const names = [
      pathAndMethodToCommandName("/v1/ads/entities", "PATCH"),
      pathAndMethodToCommandName("/v1/ads/entities/preview", "POST"),
      pathAndMethodToCommandName("/v1/ads/entities/bulk", "PATCH"),
      pathAndMethodToCommandName("/v1/ads/entities/bulk-preview", "POST"),
    ]

    expect(names).toEqual([
      "ads:entities",
      "ads:entities-preview",
      "ads:entities-bulk",
      "ads:entities-bulk-preview",
    ])
    expect(new Set(names).size).toBe(names.length)
  })
})

describe("pathAndMethodToCommandName — ads delete, duplicate and hidden advice", () => {
  test("the delete has its own command (it was derived `ads:entities:delete`-like otherwise); the rest derive their own", () => {
    const names = [
      pathAndMethodToCommandName("/v1/ads/entities", "PATCH"),
      pathAndMethodToCommandName("/v1/ads/entities/{id}", "DELETE"),
      pathAndMethodToCommandName("/v1/ads/entities/delete-preview", "GET"),
      pathAndMethodToCommandName("/v1/ads/entities/duplicate", "POST"),
      pathAndMethodToCommandName("/v1/ads/advice/dismiss", "POST"),
      pathAndMethodToCommandName("/v1/ads/advice/restore", "POST"),
      pathAndMethodToCommandName("/v1/ads/advice/dismissed", "GET"),
    ]

    expect(names).toEqual([
      "ads:entities",
      "ads:delete-entity",
      "ads:entities-delete-preview",
      "ads:entities-duplicate",
      "ads:advice-dismiss",
      "ads:advice-restore",
      "ads:advice-dismissed",
    ])
    expect(new Set(names).size).toBe(names.length)
  })
})

describe("pathAndMethodToCommandName — ads staged changes and approval policy", () => {
  test("every verb has its own command (the CLI keeps only the first of two equal names)", () => {
    const names = [
      pathAndMethodToCommandName("/v1/ads/staged-changes", "POST"),
      pathAndMethodToCommandName("/v1/ads/staged-changes", "GET"),
      pathAndMethodToCommandName(
        "/v1/ads/staged-changes/{id}/decision",
        "POST",
      ),
      pathAndMethodToCommandName("/v1/ads/approval-policy", "GET"),
      pathAndMethodToCommandName("/v1/ads/approval-policy", "PUT"),
    ]

    expect(names).toEqual([
      "ads:stage-change",
      "ads:list-staged-changes",
      "ads:staged-changes-decision",
      "ads:get-approval-policy",
      "ads:set-approval-policy",
    ])
    expect(new Set(names).size).toBe(names.length)
  })
})

describe("AI credit report command names", () => {
  test.each([
    "account-ai-credit-usage",
  ])("%s has distinct report commands", (resource) => {
    const paths = [
      "overview",
      "transactions",
      "transactions/{callId}",
      "export",
      "balance",
      "workspaces",
    ]
    const names = paths.map((path) =>
      pathAndMethodToCommandName(`/v1/${resource}/${path}`, "GET"),
    )
    expect(new Set(names).size).toBe(paths.length)
  })
})

test("conversation intelligence history, issues and reports have distinct CLI commands", () => {
  const paths = [
    ["/v1/conversations/{id}/intelligence/history", "GET"],
    ["/v1/conversations/{id}/intelligence/versions", "GET"],
    ["/v1/conversations/{id}/intelligence/analysis", "GET"],
    ["/v1/conversations/{id}/intelligence/issues", "GET"],
    ["/v1/conversations/{id}/intelligence/issues/{issueId}", "GET"],
    ["/v1/conversations/{id}/intelligence/issues/{issueId}/events", "GET"],
    ["/v1/conversations/{id}/intelligence/issues/command", "POST"],
    ["/v1/conversation-intelligence/reports", "GET"],
    ["/v1/conversation-intelligence/reports/findings", "GET"],
    ["/v1/conversation-intelligence/reports/export", "GET"],
    ["/v1/conversation-intelligence/capabilities", "GET"],
  ] as const
  const names = paths.map(([path, method]) =>
    pathAndMethodToCommandName(path, method),
  )
  expect(new Set(names).size).toBe(paths.length)
  expect(names).toMatchInlineSnapshot(`
    [
      "conversations:history:list",
      "conversations:versions:list",
      "conversations:analysis:list",
      "conversations:issues:list",
      "conversations:issue:get",
      "conversations:events:list",
      "conversations:command:add",
      "conversation-intelligence:reports",
      "conversation-intelligence:reports-findings",
      "conversation-intelligence:reports-export",
      "conversation-intelligence:capabilities",
    ]
  `)
})

describe("pathAndMethodToCommandName — lead status signals", () => {
  // GET and PUT of the destinations share one path: without an override the second is dropped.
  const routes: [string, string, string][] = [
    ["/v1/ads/lead-signals", "GET", "ads:list-lead-signals"],
    ["/v1/ads/lead-signals/{signalId}/retry", "POST", "ads:retry-lead-signal"],
    [
      "/v1/ads/lead-signal-destinations",
      "GET",
      "ads:list-lead-signal-destinations",
    ],
    [
      "/v1/ads/lead-signal-destinations",
      "PUT",
      "ads:set-lead-signal-destination",
    ],
    [
      "/v1/ads/lead-signal-destinations/test",
      "POST",
      "ads:test-lead-signal-destination",
    ],
  ]

  test.each(routes)("%s %s is %s", (path, method, expected) => {
    expect(pathAndMethodToCommandName(path, method)).toBe(expected)
  })

  test("the five commands are different", () => {
    expect(new Set(routes.map(([, , name]) => name)).size).toBe(routes.length)
  })
})

describe("pathAndMethodToCommandName — standing connect links", () => {
  test("every operation has its own command", () => {
    const names = [
      ["/v1/connect-link-bundles", "GET"],
      ["/v1/connect-link-bundles", "POST"],
      ["/v1/connect-link-bundles/{id}", "GET"],
      ["/v1/connect-link-bundles/{id}", "PUT"],
      ["/v1/connect-link-bundles/{id}", "DELETE"],
      ["/v1/connect-link-bundles/{id}/accounts", "GET"],
      ["/v1/connect-link-bundles/{id}/rotate", "POST"],
    ].map(([path, method]) => pathAndMethodToCommandName(path, method))
    expect(names).toEqual([
      "connect-link-bundles:list",
      "connect-link-bundles:create",
      "connect-link-bundles:get",
      "connect-link-bundles:update",
      "connect-link-bundles:delete",
      "connect-link-bundles:accounts:list",
      "connect-link-bundles:rotate",
    ])
  })
})
