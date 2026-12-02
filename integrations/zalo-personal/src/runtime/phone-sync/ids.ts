import type { API } from "zca-js"

/**
 * The phone sync names people by Zalo "global ids", not the uids the rest of
 * the channel uses. Zalo Web turns them into uids with this profile call
 * (`/api/gid/decrypt`), 100 at a time.
 */

const BATCH_SIZE = 100
const API_NAME = "chatbotxGlobalIdsToUids"

type GlobalIdApi = API & {
  [API_NAME]?: (props: { globalIds: string[] }) => Promise<unknown>
}

const register = (api: GlobalIdApi) => {
  if (api[API_NAME]) {
    return
  }
  api.custom<unknown, { globalIds: string[] }>(
    API_NAME,
    async ({ utils, props }) => {
      const serviceUrl = `${api.zpwServiceMap.profile[0]}/api/gid/decrypt`
      const params = utils.encodeAES(
        JSON.stringify({ globalUids: JSON.stringify(props.globalIds) }),
      )
      if (!params) {
        throw new Error("Could not encrypt the Zalo global id lookup")
      }
      const response = await utils.request(
        utils.makeURL(serviceUrl, { params }),
        { method: "GET" },
      )
      return utils.resolve(response)
    },
  )
}

/** Zalo answers `{ data: { <globalId>: "<uid>" } }`. */
const readMapping = (result: unknown): Map<string, string> => {
  const mapping = new Map<string, string>()
  const data =
    result && typeof result === "object" && "data" in result
      ? (result as { data: unknown }).data
      : result
  if (data && typeof data === "object") {
    for (const [globalId, uid] of Object.entries(data)) {
      if ((typeof uid === "string" || typeof uid === "number") && uid !== "") {
        mapping.set(globalId, String(uid))
      }
    }
  }
  return mapping
}

/** Global id → uid for each id Zalo knows; unknown ids are left out. */
export const resolveGlobalIds = async (
  api: API,
  globalIds: string[],
): Promise<Map<string, string>> => {
  const lookup = api as GlobalIdApi
  register(lookup)
  const unique = [...new Set(globalIds.filter(Boolean))]
  const mapping = new Map<string, string>()
  for (let index = 0; index < unique.length; index += BATCH_SIZE) {
    const batch = unique.slice(index, index + BATCH_SIZE)
    const result = await (
      lookup[API_NAME] as NonNullable<GlobalIdApi[typeof API_NAME]>
    )({ globalIds: batch })
    for (const [globalId, uid] of readMapping(result)) {
      mapping.set(globalId, uid)
    }
  }
  return mapping
}
