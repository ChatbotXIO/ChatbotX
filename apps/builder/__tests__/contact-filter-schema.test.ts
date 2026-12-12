// @vitest-environment node

import {
  customFieldTypes,
  formFieldTypes,
  operatorTypes,
} from "@chatbotx.io/database/partials"
import {
  CONTACT_IDENTIFIER_FILTERS,
  contactIdentifierFilterFields,
} from "@chatbotx.io/utils/contact-identifier"
import { describe, expect, test } from "vitest"
import {
  botFieldConditionSchema,
  contactFilterConditionSchemas,
  contactFilterCriteriaSchema,
  couponTopicConditionSchema,
  customFieldConditionSchema,
  flowConditionFilterConditionSchemas,
  leaderboardScoreConditionSchema,
  singleContactFilterConditionSchema,
} from "@/features/contact-filter/schema"
import {
  enabledOperatorsForStaticField,
  staticFieldFilter,
} from "@/features/contact-filter/schema/static-field-filter"
import { listContactsRequest } from "@/features/contacts/schema/query"

describe("staticFieldFilter", () => {
  test("accepts enabled operators for text, dropdown, boolean, and date fields", () => {
    expect(
      staticFieldFilter("fullName").safeParse({
        field: "fullName",
        operator: operatorTypes.enum.startsWith,
        value: "Al",
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("tags").safeParse({
        field: "tags",
        operator: operatorTypes.enum.eq,
        value: ["tag-1"],
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("locale").safeParse({
        field: "locale",
        operator: operatorTypes.enum.eq,
        value: ["vi_VN"],
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("timezone").safeParse({
        field: "timezone",
        operator: operatorTypes.enum.eq,
        value: ["Asia/Ho_Chi_Minh"],
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("blocked").safeParse({
        field: "blocked",
        operator: operatorTypes.enum.eq,
        value: "true",
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("lastSeen").safeParse({
        field: "lastSeen",
        operator: operatorTypes.enum.isBetween,
        value: ["2026-05-01T00:00:00Z", "2026-05-31T23:59:59Z"],
      }).success,
    ).toBe(true)
  })

  test("accepts hasContactInfo presence operators and rejects the rest", () => {
    expect(
      staticFieldFilter("hasContactInfo").safeParse({
        field: "hasContactInfo",
        operator: operatorTypes.enum.in,
        value: ["phone", "email"],
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("hasContactInfo").safeParse({
        field: "hasContactInfo",
        operator: operatorTypes.enum.notIn,
        value: ["email"],
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("hasContactInfo").safeParse({
        field: "hasContactInfo",
        operator: operatorTypes.enum.in,
        value: ["phoneAndEmail"],
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("hasContactInfo").safeParse({
        field: "hasContactInfo",
        operator: operatorTypes.enum.isEmpty,
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("hasContactInfo").safeParse({
        field: "hasContactInfo",
        operator: operatorTypes.enum.eq,
        value: ["phone"],
      }).success,
    ).toBe(false)

    expect(
      staticFieldFilter("hasContactInfo").safeParse({
        field: "hasContactInfo",
        operator: operatorTypes.enum.in,
      }).success,
    ).toBe(false)
  })

  test("votedOnPoll accepts Is / Is not / Has no value with several polls and rejects in/notIn", () => {
    const parse = (operator: string, value?: string[]) =>
      staticFieldFilter("votedOnPoll").safeParse({
        field: "votedOnPoll",
        operator,
        ...(value ? { value } : {}),
      }).success

    expect(parse(operatorTypes.enum.eq, ["1", "2"])).toBe(true)
    expect(parse(operatorTypes.enum.ne, ["1", "2"])).toBe(true)
    expect(parse(operatorTypes.enum.isEmpty)).toBe(true)
    expect(parse(operatorTypes.enum.in, ["1"])).toBe(false)
    expect(parse(operatorTypes.enum.notIn, ["1"])).toBe(false)
    expect(parse(operatorTypes.enum.isNotEmpty)).toBe(false)
  })

  test("votedOnPoll rejects values that are not one to 500 unique bigint poll ids", () => {
    const parse = (value: unknown) =>
      staticFieldFilter("votedOnPoll").safeParse({
        field: "votedOnPoll",
        operator: operatorTypes.enum.eq,
        value,
      }).success

    expect(parse(["best-dish"])).toBe(false)
    expect(parse(["1.5"])).toBe(false)
    expect(parse(["-1"])).toBe(false)
    expect(parse(["99999999999999999999"])).toBe(false)
    expect(parse("1")).toBe(false)
    expect(parse([])).toBe(false)
    expect(parse(["1", "1"])).toBe(false)
    expect(parse(Array.from({ length: 501 }, (_, i) => String(i + 1)))).toBe(
      false,
    )
    expect(parse(Array.from({ length: 500 }, (_, i) => String(i + 1)))).toBe(
      true,
    )
  })

  test("rejects disabled operators and missing interval values", () => {
    expect(
      staticFieldFilter("tags").safeParse({
        field: "tags",
        operator: operatorTypes.enum.contains,
        value: "vip",
      }).success,
    ).toBe(false)

    expect(
      staticFieldFilter("timezone").safeParse({
        field: "timezone",
        operator: operatorTypes.enum.contains,
        value: "Asia",
      }).success,
    ).toBe(false)

    expect(
      staticFieldFilter("lastSeen").safeParse({
        field: "lastSeen",
        operator: operatorTypes.enum.isBetween,
        value: ["2026-05-01T00:00:00Z"],
      }).success,
    ).toBe(false)
  })

  test("accepts valueless operators without value and applies synthetic fallback only at factory level", () => {
    expect(
      staticFieldFilter("fullName").safeParse({
        field: "fullName",
        operator: operatorTypes.enum.isNotEmpty,
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter("syntheticField").safeParse({
        field: "syntheticField",
        operator: operatorTypes.enum.contains,
        value: "vip",
      }).success,
    ).toBe(true)
  })

  test("rejects empty operators for non-nullable boolean fields", () => {
    for (const field of [
      "emailWasVerified",
      "optedInForEmail",
      "optedInForSms",
    ] as const) {
      expect(
        staticFieldFilter(field).safeParse({
          field,
          operator: operatorTypes.enum.isEmpty,
        }).success,
      ).toBe(false)

      expect(
        staticFieldFilter(field).safeParse({
          field,
          operator: operatorTypes.enum.eq,
          value: "true",
        }).success,
      ).toBe(true)
    }

    expect(
      staticFieldFilter("subscribedToBroadcast").safeParse({
        field: "subscribedToBroadcast",
        operator: operatorTypes.enum.isEmpty,
      }).success,
    ).toBe(true)
  })

  test.each([
    "broadcastSent",
    "broadcastDelivered",
    "broadcastSeen",
    "broadcastClicked",
    "broadcastFailed",
    "subscribedToDripCampaign",
    "entryPointsLinks",
    "conversationAssigned",
  ])("accepts relation-set operators for activated field %s", (field) => {
    expect(
      staticFieldFilter(field).safeParse({
        field,
        operator: operatorTypes.enum.in,
        value: ["option-1"],
      }).success,
    ).toBe(true)

    expect(
      staticFieldFilter(field).safeParse({
        field,
        operator: operatorTypes.enum.contains,
        value: "option-1",
      }).success,
    ).toBe(false)
  })

  test("accepts W1-2 activated field operators", () => {
    expect(
      staticFieldFilter("continent").safeParse({
        field: "continent",
        operator: operatorTypes.enum.eq,
        value: ["AS", "unknown"],
      }).success,
    ).toBe(true)

    for (const field of ["existingContact", "unreplied", "unread"] as const) {
      expect(
        staticFieldFilter(field).safeParse({
          field,
          operator: operatorTypes.enum.eq,
          value: "true",
        }).success,
      ).toBe(true)

      expect(
        staticFieldFilter(field).safeParse({
          field,
          operator: operatorTypes.enum.contains,
          value: "true",
        }).success,
      ).toBe(false)
    }
  })

  test("accepts W1-3 activated date and number field operators", () => {
    expect(
      staticFieldFilter("lastSent").safeParse({
        field: "lastSent",
        operator: operatorTypes.enum.isBetween,
        value: ["2026-05-01T00:00:00Z", "2026-05-31T23:59:59Z"],
      }).success,
    ).toBe(true)

    for (const field of [
      "contactCreatedDateMinutesAgo",
      "lastSeenMinutesAgo",
      "lastInteractionMinutesAgo",
      "consecutiveAiFailures",
    ] as const) {
      expect(
        staticFieldFilter(field).safeParse({
          field,
          operator: operatorTypes.enum.gte,
          value: "30",
        }).success,
      ).toBe(true)

      expect(
        staticFieldFilter(field).safeParse({
          field,
          operator: operatorTypes.enum.isBetween,
          value: ["10", "30"],
        }).success,
      ).toBe(true)
    }
  })
})

describe("staticFieldFilter identifier values", () => {
  test("wires the shared id rule: an API id past 255 characters passes, a placeholder only on the flow surface", () => {
    const condition = (value: string) => ({
      field: "apiExternalId",
      operator: "eq",
      value,
    })
    expect(
      staticFieldFilter("apiExternalId").safeParse(condition("x".repeat(257)))
        .success,
    ).toBe(true)
    expect(
      staticFieldFilter("apiExternalId").safeParse(condition("{{id}}")).success,
    ).toBe(false)
    expect(
      staticFieldFilter("apiExternalId", {
        surface: "flowCondition",
      }).safeParse(condition("{{id}}")).success,
    ).toBe(true)
  })
})

describe("couponTopicConditionSchema", () => {
  test("accepts isNotEmpty and used without a value", () => {
    expect(
      couponTopicConditionSchema.safeParse({
        field: "couponTopic",
        topicId: "topic-1",
        operator: operatorTypes.enum.isNotEmpty,
      }).success,
    ).toBe(true)

    expect(
      couponTopicConditionSchema.safeParse({
        field: "couponTopic",
        topicId: "topic-1",
        operator: operatorTypes.enum.used,
      }).success,
    ).toBe(true)
  })

  test("accepts eq with a coupon code value", () => {
    expect(
      couponTopicConditionSchema.safeParse({
        field: "couponTopic",
        topicId: "topic-1",
        operator: operatorTypes.enum.eq,
        value: "SAVE10",
      }).success,
    ).toBe(true)
  })

  test("rejects a missing topicId", () => {
    expect(
      couponTopicConditionSchema.safeParse({
        field: "couponTopic",
        topicId: "",
        operator: operatorTypes.enum.isNotEmpty,
      }).success,
    ).toBe(false)
  })

  test("rejects eq without a value and unsupported operators", () => {
    expect(
      couponTopicConditionSchema.safeParse({
        field: "couponTopic",
        topicId: "topic-1",
        operator: operatorTypes.enum.eq,
      }).success,
    ).toBe(false)

    expect(
      couponTopicConditionSchema.safeParse({
        field: "couponTopic",
        topicId: "topic-1",
        operator: operatorTypes.enum.contains,
        value: "SAVE10",
      }).success,
    ).toBe(false)

    expect(
      couponTopicConditionSchema.safeParse({
        field: "couponTopic",
        topicId: "topic-1",
        operator: operatorTypes.enum.ne,
        value: "topic-1",
      }).success,
    ).toBe(false)
  })
})

describe("customFieldConditionSchema", () => {
  test.each([
    [
      "short text search",
      {
        customFieldType: customFieldTypes.enum.shortText,
        valueType: formFieldTypes.enum.text,
        operator: operatorTypes.enum.contains,
        value: "vip",
      },
      true,
    ],
    [
      "number range",
      {
        customFieldType: customFieldTypes.enum.number,
        valueType: formFieldTypes.enum.number,
        operator: operatorTypes.enum.isBetween,
        value: ["1", "10"],
      },
      true,
    ],
    [
      "datetime range",
      {
        customFieldType: customFieldTypes.enum.datetime,
        valueType: formFieldTypes.enum.datetime,
        operator: operatorTypes.enum.isBetween,
        value: ["2026-05-01T00:00:00Z", "2026-05-31T23:59:59Z"],
      },
      true,
    ],
    [
      "boolean valueless",
      {
        customFieldType: customFieldTypes.enum.boolean,
        valueType: formFieldTypes.enum.boolean,
        operator: operatorTypes.enum.isNotEmpty,
      },
      true,
    ],
    [
      "long text search disabled",
      {
        customFieldType: customFieldTypes.enum.longText,
        valueType: formFieldTypes.enum.text,
        operator: operatorTypes.enum.contains,
        value: "vip",
      },
      false,
    ],
  ])("validates %s", (_name, values, expected) => {
    const result = customFieldConditionSchema.safeParse({
      field: "customField",
      customFieldId: "cf-1",
      ...values,
    })

    expect(result.success).toBe(expected)
  })

  test("requires customFieldId and two values for interval operators", () => {
    expect(
      customFieldConditionSchema.safeParse({
        field: "customField",
        valueType: formFieldTypes.enum.text,
        operator: operatorTypes.enum.eq,
        value: "vip",
      }).success,
    ).toBe(false)

    expect(
      customFieldConditionSchema.safeParse({
        field: "customField",
        customFieldId: "cf-1",
        valueType: formFieldTypes.enum.number,
        operator: operatorTypes.enum.isBetween,
        value: ["1"],
      }).success,
    ).toBe(false)
  })
})

describe("botFieldConditionSchema", () => {
  test.each([
    [
      "short text search",
      {
        botFieldType: customFieldTypes.enum.shortText,
        valueType: formFieldTypes.enum.text,
        operator: operatorTypes.enum.contains,
        value: "vip",
      },
      true,
    ],
    [
      "number range",
      {
        botFieldType: customFieldTypes.enum.number,
        valueType: formFieldTypes.enum.number,
        operator: operatorTypes.enum.isBetween,
        value: ["1", "10"],
      },
      true,
    ],
    [
      "datetime range",
      {
        botFieldType: customFieldTypes.enum.datetime,
        valueType: formFieldTypes.enum.datetime,
        operator: operatorTypes.enum.isBetween,
        value: ["2026-05-01T00:00:00Z", "2026-05-31T23:59:59Z"],
      },
      true,
    ],
    [
      "boolean valueless",
      {
        botFieldType: customFieldTypes.enum.boolean,
        valueType: formFieldTypes.enum.boolean,
        operator: operatorTypes.enum.isNotEmpty,
      },
      true,
    ],
    [
      "long text search disabled",
      {
        botFieldType: customFieldTypes.enum.longText,
        valueType: formFieldTypes.enum.text,
        operator: operatorTypes.enum.contains,
        value: "vip",
      },
      false,
    ],
  ])("validates %s", (_name, values, expected) => {
    const result = botFieldConditionSchema.safeParse({
      field: "botField",
      botFieldId: "bf-1",
      ...values,
    })

    expect(result.success).toBe(expected)
  })

  test("requires botFieldId and two values for interval operators", () => {
    expect(
      botFieldConditionSchema.safeParse({
        field: "botField",
        valueType: formFieldTypes.enum.text,
        operator: operatorTypes.enum.eq,
        value: "vip",
      }).success,
    ).toBe(false)

    expect(
      botFieldConditionSchema.safeParse({
        field: "botField",
        botFieldId: "bf-1",
        valueType: formFieldTypes.enum.number,
        operator: operatorTypes.enum.isBetween,
        value: ["1"],
      }).success,
    ).toBe(false)
  })
})

describe("contact filter union schemas", () => {
  test("accepts static and custom field conditions", () => {
    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "email",
        operator: operatorTypes.enum.eq,
        value: "a@example.com",
      }).success,
    ).toBe(true)

    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "customField",
        customFieldId: "cf-1",
        valueType: formFieldTypes.enum.text,
        operator: operatorTypes.enum.eq,
        value: "vip",
      }).success,
    ).toBe(true)
  })

  test("accepts bot field conditions", () => {
    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "botField",
        botFieldId: "bf-1",
        valueType: formFieldTypes.enum.text,
        operator: operatorTypes.enum.eq,
        value: "vip",
      }).success,
    ).toBe(true)
  })

  test("rejects bogus public field names", () => {
    expect(
      contactFilterCriteriaSchema.safeParse({
        operator: "and",
        conditions: [
          {
            field: "syntheticField",
            operator: operatorTypes.enum.contains,
            value: "vip",
          },
        ],
      }).success,
    ).toBe(false)
  })
})

describe("CTWA fields", () => {
  test("accepts fromCtwaAd boolean conditions", () => {
    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "fromCtwaAd",
        operator: operatorTypes.enum.eq,
        value: "true",
      }).success,
    ).toBe(true)

    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "fromCtwaAd",
        operator: operatorTypes.enum.isEmpty,
      }).success,
    ).toBe(true)

    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "fromCtwaAd",
        operator: operatorTypes.enum.contains,
        value: "true",
      }).success,
    ).toBe(false)
  })

  test("accepts fromGoogleAd boolean conditions only", () => {
    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "fromGoogleAd",
        operator: operatorTypes.enum.eq,
        value: "true",
      }).success,
    ).toBe(true)

    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "fromGoogleAd",
        operator: operatorTypes.enum.isEmpty,
      }).success,
    ).toBe(true)

    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "fromGoogleAd",
        operator: operatorTypes.enum.contains,
        value: "true",
      }).success,
    ).toBe(false)
  })

  test("accepts ctwaConversion in/notIn/isEmpty conditions", () => {
    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "ctwaConversion",
        operator: operatorTypes.enum.in,
        value: ["lead"],
      }).success,
    ).toBe(true)

    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "ctwaConversion",
        operator: operatorTypes.enum.notIn,
        value: ["purchase"],
      }).success,
    ).toBe(true)

    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "ctwaConversion",
        operator: operatorTypes.enum.isEmpty,
      }).success,
    ).toBe(true)
  })

  test("rejects disallowed operators for ctwaConversion", () => {
    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "ctwaConversion",
        operator: operatorTypes.enum.contains,
        value: "lead",
      }).success,
    ).toBe(false)

    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "ctwaConversion",
        operator: operatorTypes.enum.eq,
        value: ["lead"],
      }).success,
    ).toBe(false)
  })
})

describe("listContactsRequest contactFilter preprocess", () => {
  const criteria = {
    operator: "and" as const,
    conditions: [
      {
        field: "inbox",
        operator: operatorTypes.enum.eq,
        value: ["123"],
      },
    ],
  }

  test("parses JSON string contactFilter values", () => {
    const parsed = listContactsRequest.parse({
      workspaceId: "1",
      page: 1,
      perPage: 10,
      contactFilter: JSON.stringify(criteria),
    })

    expect(parsed.contactFilter).toEqual(criteria)
  })

  test("passes through already-object contactFilter values", () => {
    const parsed = listContactsRequest.parse({
      workspaceId: "1",
      page: 1,
      perPage: 10,
      contactFilter: criteria,
    })

    expect(parsed.contactFilter).toEqual(criteria)
  })

  test("drops invalid JSON contactFilter values without breaking pagination parsing", () => {
    const parsed = listContactsRequest.parse({
      workspaceId: "1",
      page: 2,
      perPage: 25,
      keyword: "Acme",
      contactFilter: "{invalid",
    })

    expect(parsed.contactFilter).toBeUndefined()
    expect(parsed.keyword).toBe("Acme")
  })
})

describe("leaderboardScoreConditionSchema", () => {
  test("accepts a numeric comparison and coerces numbers to strings", () => {
    const parsed = leaderboardScoreConditionSchema.safeParse({
      field: "leaderboardScore",
      leaderboardId: "77",
      operator: operatorTypes.enum.gte,
      value: 100,
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.value).toBe("100")
  })

  test("rejects other operators and non-numeric values", () => {
    expect(
      leaderboardScoreConditionSchema.safeParse({
        field: "leaderboardScore",
        leaderboardId: "77",
        operator: operatorTypes.enum.contains,
        value: "1",
      }).success,
    ).toBe(false)
    expect(
      leaderboardScoreConditionSchema.safeParse({
        field: "leaderboardScore",
        leaderboardId: "77",
        operator: operatorTypes.enum.gt,
        value: "abc",
      }).success,
    ).toBe(false)
  })

  test("is part of the single-condition union (flow Condition step)", () => {
    expect(
      singleContactFilterConditionSchema.safeParse({
        field: "leaderboardScore",
        leaderboardId: "77",
        operator: operatorTypes.enum.lt,
        value: "5",
      }).success,
    ).toBe(true)
  })
})

describe("flow-only contact filter fields", () => {
  const workingHoursCriteria = {
    operator: "and",
    conditions: [
      {
        field: "isWithinWorkingHours",
        operator: "in",
        value: ["assignedAgent"],
      },
    ],
  }

  test("are rejected by the list/audience criteria schema", async () => {
    const { contactFilterCriteriaSchema } = await import(
      "@/features/contact-filter/schema"
    )
    expect(
      contactFilterCriteriaSchema.safeParse(workingHoursCriteria).success,
    ).toBe(false)
  })

  test("are accepted by the flow Condition criteria schema", async () => {
    const { flowConditionFilterCriteriaSchema } = await import(
      "@/features/contact-filter/schema"
    )
    expect(
      flowConditionFilterCriteriaSchema.safeParse(workingHoursCriteria).success,
    ).toBe(true)
  })

  test("only allow in / notIn with a value", async () => {
    const { flowConditionFilterCriteriaSchema } = await import(
      "@/features/contact-filter/schema"
    )
    const withCondition = (condition: Record<string, unknown>) =>
      flowConditionFilterCriteriaSchema.safeParse({
        operator: "and",
        conditions: [{ field: "isWithinWorkingHours", ...condition }],
      }).success

    expect(withCondition({ operator: "notIn", value: ["1"] })).toBe(true)
    expect(withCondition({ operator: "eq", value: "1" })).toBe(false)
    expect(withCondition({ operator: "in" })).toBe(false)
  })
})

describe("lastInteraction filter", () => {
  const parse = (operator: string, value?: string) =>
    staticFieldFilter("lastInteraction").safeParse({
      field: "lastInteraction",
      operator,
      value,
    }).success

  test("accepts isEmpty (never messaged) and isNotEmpty (has messaged) without a value", () => {
    expect(parse(operatorTypes.enum.isEmpty)).toBe(true)
    expect(parse(operatorTypes.enum.isNotEmpty)).toBe(true)
  })

  test("still accepts a date comparison", () => {
    expect(parse(operatorTypes.enum.gt, "2026-05-19T10:00:00Z")).toBe(true)
  })
})

describe("contactId and channel identifier conditions", () => {
  const parse = (
    field: string,
    condition: Record<string, unknown>,
    surface?: "contacts" | "flowCondition",
  ) => staticFieldFilter(field, { surface }).safeParse({ field, ...condition })

  const range = (count: number) =>
    Array.from({ length: count }, (_, index) => String(index + 1))

  test.each(
    contactIdentifierFilterFields.options,
  )("%s accepts exact-match operators only", (field) => {
    expect(enabledOperatorsForStaticField(field).toSorted()).toEqual(
      ["eq", "ne", "in", "notIn", "isEmpty", "isNotEmpty"].toSorted(),
    )
    // A phone id takes no letters, so each field is given its own sample id.
    const { example } = CONTACT_IDENTIFIER_FILTERS[field].kind
    expect(parse(field, { operator: "eq", value: example }).success).toBe(true)
    expect(
      parse(field, { operator: "in", value: [example, `${example}2`] }).success,
    ).toBe(true)
    expect(parse(field, { operator: "isEmpty" }).success).toBe(true)
    for (const operator of ["contains", "startsWith", "gt"] as const) {
      expect(parse(field, { operator, value: example }).success).toBe(false)
    }
  })

  test("contactId accepts eq/ne/in/notIn only, with no empty operators", () => {
    expect(enabledOperatorsForStaticField("contactId").toSorted()).toEqual(
      ["eq", "ne", "in", "notIn"].toSorted(),
    )
    expect(parse("contactId", { operator: "isEmpty" }).success).toBe(false)
    expect(
      parse("contactId", { operator: "contains", value: "1" }).success,
    ).toBe(false)
  })

  test("rejects a value whose shape does not fit the operator", () => {
    for (const field of ["contactId", "messengerPsid"]) {
      expect(parse(field, { operator: "in", value: "1" }).success).toBe(false)
      expect(parse(field, { operator: "notIn", value: "1" }).success).toBe(
        false,
      )
      expect(parse(field, { operator: "eq", value: ["1", "2"] }).success).toBe(
        false,
      )
      expect(parse(field, { operator: "ne", value: ["1", "2"] }).success).toBe(
        false,
      )
      expect(parse(field, { operator: "eq" }).success).toBe(false)
    }
  })

  test("accepts up to 500 values and rejects 501", () => {
    for (const field of ["contactId", "whatsappBsuid"]) {
      expect(parse(field, { operator: "in", value: range(500) }).success).toBe(
        true,
      )
      expect(parse(field, { operator: "in", value: range(501) }).success).toBe(
        false,
      )
      expect(parse(field, { operator: "in", value: [] }).success).toBe(false)
    }
  })

  test("counts distinct ids toward the 500 cap, after normalization", () => {
    // 501 entries with one repeat is 500 ids: accepted.
    const withRepeat = [...range(500), "1"]
    expect(withRepeat).toHaveLength(501)
    for (const field of ["contactId", "whatsappBsuid"]) {
      expect(parse(field, { operator: "in", value: withRepeat }).success).toBe(
        true,
      )
    }
    // `+84 912` and `84912` are one WhatsApp ID.
    const phones = Array.from({ length: 500 }, (_, i) => `8490000${1000 + i}`)
    expect(
      parse("whatsappId", {
        operator: "in",
        value: [...phones, `+${phones[0]}`],
      }).success,
    ).toBe(true)
    // The array itself is bounded: 2500 entries pass, 2501 do not, repeats or not.
    const repeated = (count: number) => Array.from({ length: count }, () => "1")
    expect(
      parse("contactId", { operator: "in", value: repeated(2500) }).success,
    ).toBe(true)
    const tooMany = parse("contactId", {
      operator: "in",
      value: repeated(2501),
    })
    expect(tooMany.success).toBe(false)
    expect(JSON.stringify(tooMany.error?.issues)).toContain("2500 entries")
    // 501 distinct ids stay rejected.
    expect(
      parse("contactId", { operator: "in", value: range(501) }).success,
    ).toBe(false)
  })

  test("contactId values must be bigint ids", () => {
    expect(
      parse("contactId", { operator: "eq", value: "123456789" }).success,
    ).toBe(true)
    for (const value of ["abc", "12.5", "-1", "9223372036854775808"]) {
      expect(parse("contactId", { operator: "eq", value }).success).toBe(false)
    }
    expect(
      parse("contactId", { operator: "in", value: ["1", "abc"] }).success,
    ).toBe(false)
  })

  test("a WhatsApp ID with no digits is rejected, a formatted one is accepted", () => {
    expect(parse("whatsappId", { operator: "eq", value: "n/a" }).success).toBe(
      false,
    )
    expect(
      parse("whatsappId", { operator: "eq", value: "+84 912-345-678" }).success,
    ).toBe(true)
    expect(
      parse("whatsappId", { operator: "in", value: ["84912345678", "abc"] })
        .success,
    ).toBe(false)
  })

  test("placeholders are accepted only on the flow Condition surface", () => {
    const withVariable = { operator: "eq", value: "{{whatsapp_id}}" }
    expect(parse("whatsappId", withVariable, "flowCondition").success).toBe(
      true,
    )
    expect(parse("whatsappId", withVariable, "contacts").success).toBe(false)
    expect(parse("whatsappId", withVariable).success).toBe(false)
    expect(
      parse(
        "messengerPsid",
        { operator: "in", value: ["{{psid}}", "123"] },
        "flowCondition",
      ).success,
    ).toBe(true)
  })

  test("contactId never accepts a placeholder", () => {
    for (const surface of ["contacts", "flowCondition"] as const) {
      expect(
        parse("contactId", { operator: "eq", value: "{{user_id}}" }, surface)
          .success,
      ).toBe(false)
    }
  })

  test("the flow Condition surface and contacts surface both list the new fields", () => {
    for (const field of [
      "contactId",
      ...contactIdentifierFilterFields.options,
    ]) {
      for (const schemas of [
        contactFilterConditionSchemas,
        flowConditionFilterConditionSchemas,
      ]) {
        expect(
          schemas.some(
            (schema) =>
              schema.safeParse({ field, operator: "isEmpty" }).success ||
              schema.safeParse({ field, operator: "eq", value: "1" }).success,
          ),
        ).toBe(true)
      }
    }
  })
})

describe("inbox-state fields", () => {
  const parse = (condition: Record<string, unknown>) =>
    staticFieldFilter(String(condition.field)).safeParse(condition).success

  test.each([
    ["orderStatus", ["shipped", "cancelled"]],
    ["reviewRecommendation", ["positive", "unknown"]],
    ["botState", ["handling", "handedOver"]],
  ])("%s takes its fixed values with in / notIn", (field, value) => {
    expect(parse({ field, operator: "in", value })).toBe(true)
    expect(parse({ field, operator: "notIn", value })).toBe(true)
  })

  test.each([
    ["orderStatus", ["refunded"]],
    ["reviewRecommendation", ["neutral"]],
    // `paused` is the existing "transferred to human" field, not a value here.
    ["botState", ["paused"]],
    ["orderStatus", []],
    ["orderStatus", "shipped"],
  ])("%s rejects %j", (field, value) => {
    expect(parse({ field, operator: "in", value })).toBe(false)
  })

  test("isEmpty is offered where a contact can have no row, not for botState", () => {
    expect(parse({ field: "orderStatus", operator: "isEmpty" })).toBe(true)
    expect(parse({ field: "reviewRecommendation", operator: "isEmpty" })).toBe(
      true,
    )
    expect(parse({ field: "botState", operator: "isEmpty" })).toBe(false)
    expect(
      parse({ field: "orderStatus", operator: "eq", value: "shipped" }),
    ).toBe(false)
  })

  test("transferred to human keeps yes / no and takes pause kinds with in / notIn", () => {
    const field = "conversationTransferredToHuman"
    expect(parse({ field, operator: "eq", value: "true" })).toBe(true)
    expect(parse({ field, operator: "isEmpty" })).toBe(true)
    expect(parse({ field, operator: "in", value: ["scheduled"] })).toBe(true)
    expect(
      parse({ field, operator: "notIn", value: ["scheduled", "forever"] }),
    ).toBe(true)
    expect(parse({ field, operator: "in", value: ["paused"] })).toBe(false)
    expect(parse({ field, operator: "in", value: [] })).toBe(false)
    expect(parse({ field, operator: "in", value: "forever" })).toBe(false)
    expect(parse({ field, operator: "ne", value: "true" })).toBe(false)
  })

  test("botResumesAt takes dates and ranges, never ne, notBetween or isEmpty", () => {
    const field = "botResumesAt"
    for (const operator of ["eq", "lt", "lte", "gt", "gte"]) {
      expect(parse({ field, operator, value: "2026-12-20 14:30" })).toBe(true)
    }
    expect(
      parse({
        field,
        operator: "isBetween",
        value: ["2026-12-20", "2026-12-25"],
      }),
    ).toBe(true)
    expect(parse({ field, operator: "isBetween", value: "2026-12-20" })).toBe(
      false,
    )
    for (const operator of ["ne", "notBetween", "isEmpty", "isNotEmpty"]) {
      expect(parse({ field, operator, value: "2026-12-20" })).toBe(false)
    }
  })

  test("orderMarked and commentedDuringLive are yes / no", () => {
    for (const field of ["orderMarked", "commentedDuringLive"]) {
      expect(parse({ field, operator: "eq", value: "true" })).toBe(true)
      expect(parse({ field, operator: "isEmpty" })).toBe(true)
      expect(parse({ field, operator: "contains", value: "x" })).toBe(false)
    }
  })

  test("firstMessageAt takes dates, ranges and has / has no value", () => {
    expect(
      parse({ field: "firstMessageAt", operator: "gte", value: "2026-12-01" }),
    ).toBe(true)
    expect(
      parse({
        field: "firstMessageAt",
        operator: "isBetween",
        value: ["2026-12-01", "2026-12-07"],
      }),
    ).toBe(true)
    expect(parse({ field: "firstMessageAt", operator: "isNotEmpty" })).toBe(
      true,
    )
    expect(
      parse({ field: "firstMessageAt", operator: "contains", value: "1" }),
    ).toBe(false)
  })

  test("every new field is accepted by the contacts list request", () => {
    const criteria = {
      operator: "and" as const,
      conditions: [
        { field: "orderStatus", operator: "in", value: ["pending"] },
        { field: "reviewRecommendation", operator: "isEmpty" },
        { field: "botState", operator: "notIn", value: ["turnedOff"] },
        { field: "orderMarked", operator: "eq", value: "true" },
        { field: "commentedDuringLive", operator: "eq", value: "false" },
        { field: "firstMessageAt", operator: "lt", value: "2026-12-01" },
      ],
    }
    const parsed = listContactsRequest.parse({
      workspaceId: "1",
      page: 1,
      perPage: 10,
      contactFilter: JSON.stringify(criteria),
    })
    expect(parsed.contactFilter).toEqual(criteria)
  })
})
