import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const socialPostPlanRelations = defineRelationsPart(schema, (r) => ({
  socialPostPlanModel: {
    workspace: r.one.workspaceModel({
      from: r.socialPostPlanModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    creator: r.one.userModel({
      from: r.socialPostPlanModel.createdBy,
      to: r.userModel.id,
    }),
    items: r.many.socialPostPlanItemModel({
      from: r.socialPostPlanModel.id,
      to: r.socialPostPlanItemModel.planId,
    }),
  },
  socialPostPlanItemModel: {
    plan: r.one.socialPostPlanModel({
      from: r.socialPostPlanItemModel.planId,
      to: r.socialPostPlanModel.id,
      optional: false,
    }),
    workspace: r.one.workspaceModel({
      from: r.socialPostPlanItemModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    socialPost: r.one.socialPostModel({
      from: r.socialPostPlanItemModel.socialPostId,
      to: r.socialPostModel.id,
    }),
  },
}))
