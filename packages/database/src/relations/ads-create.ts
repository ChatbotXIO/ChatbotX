import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsCreateRelations = defineRelationsPart(schema, (r) => ({
  adsCreateRequestModel: {
    workspace: r.one.workspaceModel({
      from: r.adsCreateRequestModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    steps: r.many.adsCreateStepModel({
      from: r.adsCreateRequestModel.id,
      to: r.adsCreateStepModel.requestId,
    }),
  },
  adsCreateStepModel: {
    workspace: r.one.workspaceModel({
      from: r.adsCreateStepModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    request: r.one.adsCreateRequestModel({
      from: r.adsCreateStepModel.requestId,
      to: r.adsCreateRequestModel.id,
      optional: false,
    }),
  },
  adsSpendCommitmentModel: {
    workspace: r.one.workspaceModel({
      from: r.adsSpendCommitmentModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
}))
