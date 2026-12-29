import { describe, expect, test } from "vitest"
import {
  buildAdsSyncChangesJob,
  buildAdsSyncDiscoverJob,
  buildAdsSyncInsightsJob,
  buildAdsSyncInventoryJob,
} from "../src/queues/ads-sync"

describe("ads sync jobs", () => {
  test("an inventory job is keyed by its queued pass, so a scan and a manual request for one pass are one job", () => {
    const data = {
      workspaceId: "w1",
      advertisingAccountId: "42",
      queueToken: "b1c2-d3",
    }
    const scan = buildAdsSyncInventoryJob(data)
    const manual = buildAdsSyncInventoryJob(data)

    expect(scan.opts.jobId).toBe(manual.opts.jobId)
    expect(scan.opts.jobId).toBe("ads-sync-inv-42-b1c2-d3")
    expect(scan.opts.jobId).not.toContain(":")
  })

  test("another pass of the same account is another job, never a window that could drop it", () => {
    const first = buildAdsSyncInventoryJob({
      workspaceId: "w1",
      advertisingAccountId: "42",
      queueToken: "a",
    })
    const next = buildAdsSyncInventoryJob({
      workspaceId: "w1",
      advertisingAccountId: "42",
      queueToken: "b",
    })

    expect(first.opts.jobId).not.toBe(next.opts.jobId)
  })

  test("a discovery job carries the workspace's token in its id and data", () => {
    const job = buildAdsSyncDiscoverJob({ workspaceId: "w1", token: "tok" })

    expect(job.opts.jobId).toBe("ads-sync-discover-w1-tok")
    expect(job.data.data.token).toBe("tok")
  })

  test("the daily and the hourly pass of one account are two jobs, and neither is the inventory pass", () => {
    const data = {
      workspaceId: "w1",
      advertisingAccountId: "42",
      queueToken: "tok",
    }
    const daily = buildAdsSyncInsightsJob({ ...data, kind: "insightsDaily" })
    const hourly = buildAdsSyncInsightsJob({ ...data, kind: "insightsHourly" })

    expect(daily.opts.jobId).not.toBe(hourly.opts.jobId)
    expect(daily.opts.jobId).not.toBe(buildAdsSyncInventoryJob(data).opts.jobId)
    expect(daily.opts.jobId).not.toContain(":")
  })

  test("a change poll job is keyed by its queued poll, apart from the inventory pass of the same account", () => {
    const poll = buildAdsSyncChangesJob({
      workspaceId: "w1",
      advertisingAccountId: "42",
      queueToken: "tok",
    })

    expect(poll.opts.jobId).toBe("ads-sync-chg-42-tok")
    expect(poll.opts.jobId).not.toContain(":")
    expect(poll.opts.jobId).not.toBe(
      buildAdsSyncInventoryJob({
        workspaceId: "w1",
        advertisingAccountId: "42",
        queueToken: "tok",
      }).opts.jobId,
    )
  })
})
