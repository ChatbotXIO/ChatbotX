import type {
  LineAuthValue,
  LineBotInfo,
  LineMessageQuota,
  LineMessageQuotaConsumption,
  LineWebhookEndpoint,
  LineWebhookTestResult,
} from "../schema"
import { lineFetch } from "./client"

export const getBotInfo = (auth: LineAuthValue): Promise<LineBotInfo> =>
  lineFetch<LineBotInfo>(auth, { method: "GET", path: "/v2/bot/info" })

export async function setWebhookEndpoint(
  auth: LineAuthValue,
  url: string,
): Promise<void> {
  await lineFetch<unknown>(auth, {
    method: "PUT",
    path: "/v2/bot/channel/webhook/endpoint",
    body: { endpoint: url },
  })
}

export const getWebhookEndpoint = (
  auth: LineAuthValue,
): Promise<LineWebhookEndpoint> =>
  lineFetch<LineWebhookEndpoint>(auth, {
    method: "GET",
    path: "/v2/bot/channel/webhook/endpoint",
  })

/** The monthly message limit of the channel's plan. */
export const getMessageQuota = (
  auth: LineAuthValue,
): Promise<LineMessageQuota> =>
  lineFetch<LineMessageQuota>(auth, {
    method: "GET",
    path: "/v2/bot/message/quota",
  })

/** Messages sent this month that count against the quota. */
export const getMessageQuotaConsumption = (
  auth: LineAuthValue,
): Promise<LineMessageQuotaConsumption> =>
  lineFetch<LineMessageQuotaConsumption>(auth, {
    method: "GET",
    path: "/v2/bot/message/quota/consumption",
  })

export const testWebhookEndpoint = (
  auth: LineAuthValue,
): Promise<LineWebhookTestResult> =>
  lineFetch<LineWebhookTestResult>(auth, {
    method: "POST",
    path: "/v2/bot/channel/webhook/test",
    body: {},
  })
