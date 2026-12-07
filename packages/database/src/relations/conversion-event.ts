import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const conversionEventRelations = defineRelationsPart(schema, (r) => ({
  conversionEventModel: {
    workspace: r.one.workspaceModel({
      from: r.conversionEventModel.workspaceId,
      to: r.workspaceModel.id,
    }),
  },
}))

export const conversionDailyStatRelations = defineRelationsPart(
  schema,
  (r) => ({
    conversionDailyStatModel: {
      workspace: r.one.workspaceModel({
        from: r.conversionDailyStatModel.workspaceId,
        to: r.workspaceModel.id,
      }),
    },
  }),
)

export const conversionStatDirtyRelations = defineRelationsPart(
  schema,
  (r) => ({
    conversionStatDirtyModel: {
      workspace: r.one.workspaceModel({
        from: r.conversionStatDirtyModel.workspaceId,
        to: r.workspaceModel.id,
      }),
    },
  }),
)

export const conversionStatClaimRelations = defineRelationsPart(
  schema,
  (r) => ({
    conversionStatClaimModel: {
      workspace: r.one.workspaceModel({
        from: r.conversionStatClaimModel.workspaceId,
        to: r.workspaceModel.id,
      }),
    },
  }),
)

export const contactConversionRelations = defineRelationsPart(schema, (r) => ({
  contactConversionModel: {
    workspace: r.one.workspaceModel({
      from: r.contactConversionModel.workspaceId,
      to: r.workspaceModel.id,
    }),
    contact: r.one.contactModel({
      from: r.contactConversionModel.contactId,
      to: r.contactModel.id,
    }),
  },
}))

export const conversionIdempotencyKeyRelations = defineRelationsPart(
  schema,
  (r) => ({
    conversionIdempotencyKeyModel: {
      workspace: r.one.workspaceModel({
        from: r.conversionIdempotencyKeyModel.workspaceId,
        to: r.workspaceModel.id,
      }),
    },
  }),
)

export const conversionOrderOccurrenceRelations = defineRelationsPart(
  schema,
  (r) => ({
    conversionOrderOccurrenceModel: {
      workspace: r.one.workspaceModel({
        from: r.conversionOrderOccurrenceModel.workspaceId,
        to: r.workspaceModel.id,
      }),
      order: r.one.orderModel({
        from: r.conversionOrderOccurrenceModel.orderId,
        to: r.orderModel.id,
      }),
    },
  }),
)
