import { socialPostPlanStatuses } from "@chatbotx.io/database/partials"
import { socialPostPlanChangedStatuses } from "@chatbotx.io/realtime-protocol"
import { expect, test } from "vitest"

// The realtime package cannot import the database's enum, so it lists the
// statuses itself: this keeps the two from drifting apart.
test("the realtime event takes exactly the statuses a plan can have", () => {
  expect([...socialPostPlanChangedStatuses.options].sort()).toEqual(
    [...socialPostPlanStatuses.options].sort(),
  )
})
