import type { QrLoginPage } from "tca-js"

/**
 * Debug facts about a QR login, for the logs when TikTok refuses a login on
 * one server and accepts it on another. Nothing here is secret: no cookie
 * value but TikTok's own region hints, no proxy credentials, no codes.
 */

/** How long the page probe may take before it reports what it has. */
const PROBE_TIMEOUT_MS = 8000
/** How long the WebRTC probe gathers ICE candidates. */
const ICE_GATHER_MS = 3000
const BROWSER_EXIT_URL = "https://ipinfo.io/json"
/** TikTok's cookies that say which data centre / country it put the visitor in. */
const REGION_COOKIES = [
  "tt-target-idc",
  "store-idc",
  "store-country-code",
  "store-country-code-src",
  "tt_csrf_token_region",
]
const MAX_TEXT = 300
/** A URL's query and fragment, which may carry a ticket. */
const QUERY_OR_FRAGMENT = /[?#]/

/**
 * Runs in TikTok's login page. Reports what the page shows a site about the
 * browser (user agent and client hints, platform, language, clock, screen,
 * GPU), where its traffic exits (ipinfo.io, if the page's CSP lets it), the
 * addresses WebRTC gives away, and where TikTok placed the visit.
 */
const PROBE_JS = `(async () => {
  const settle = (promise, ms) => Promise.race([
    promise.catch((e) => ({ error: String(e && e.message || e).slice(0, 200) })),
    new Promise((r) => setTimeout(() => r({ error: "timeout" }), ms)),
  ])
  const nav = navigator
  const hints = nav.userAgentData
    ? await settle(nav.userAgentData.getHighEntropyValues(
        ["platformVersion", "architecture", "model", "fullVersionList"]
      ), 2000)
    : null
  let gpu = null
  try {
    const gl = document.createElement("canvas").getContext("webgl")
    const info = gl && gl.getExtension("WEBGL_debug_renderer_info")
    gpu = info
      ? { vendor: gl.getParameter(info.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(info.UNMASKED_RENDERER_WEBGL) }
      : { vendor: null, renderer: gl ? "no debug info" : "no webgl" }
  } catch (e) { gpu = { error: String(e).slice(0, 200) } }
  const exit = await settle(
    fetch(${JSON.stringify(BROWSER_EXIT_URL)}, { cache: "no-store" }).then((r) => r.json()),
    4000,
  )
  const ice = await settle(new Promise((resolve) => {
    const found = []
    let pc
    try {
      pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] })
    } catch (e) { resolve({ error: String(e).slice(0, 200) }); return }
    pc.createDataChannel("probe")
    pc.onicecandidate = (event) => {
      const c = event.candidate && event.candidate.candidate
      if (!c) return
      const parts = c.split(" ")
      found.push({ protocol: parts[2], address: parts[4], type: parts[7] })
    }
    pc.createOffer().then((offer) => pc.setLocalDescription(offer)).catch(() => undefined)
    setTimeout(() => { try { pc.close() } catch {} resolve(found) }, ${ICE_GATHER_MS})
  }), ${ICE_GATHER_MS + 1000})
  const cookies = Object.fromEntries(document.cookie.split("; ")
    .map((pair) => pair.split("="))
    .filter(([name]) => ${JSON.stringify(REGION_COOKIES)}.includes(name)))
  let appContext = null
  try {
    const data = JSON.parse(document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.textContent || "null")
    const app = data && data.__DEFAULT_SCOPE__ && data.__DEFAULT_SCOPE__["webapp.app-context"]
    if (app) appContext = { region: app.region, language: app.language, appType: app.appType }
  } catch {}
  return {
    url: location.origin + location.pathname,
    userAgent: nav.userAgent,
    brands: nav.userAgentData ? nav.userAgentData.brands : null,
    mobile: nav.userAgentData ? nav.userAgentData.mobile : null,
    clientHints: hints,
    platform: nav.platform,
    languages: nav.languages,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    timezoneOffset: new Date().getTimezoneOffset(),
    webdriver: nav.webdriver,
    cores: nav.hardwareConcurrency,
    memory: nav.deviceMemory,
    plugins: nav.plugins ? nav.plugins.length : null,
    screen: { width: screen.width, height: screen.height, depth: screen.colorDepth, dpr: devicePixelRatio },
    window: { inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight] },
    gpu,
    browserExit: exit && !exit.error
      ? { ip: exit.ip, country: exit.country, city: exit.city, org: exit.org, timezone: exit.timezone }
      : exit,
    webrtc: ice,
    tiktokRegion: { cookies, appContext },
  }
})()`

/**
 * What the login page shows about the browser and where it exits; `null`
 * when the page did not answer. Never throws.
 */
export const probeTiktokQrBrowser = async (
  page: Pick<QrLoginPage, "evaluate">,
): Promise<Record<string, unknown> | null> => {
  try {
    const result = await Promise.race([
      page.evaluate(PROBE_JS),
      new Promise((resolve) => setTimeout(resolve, PROBE_TIMEOUT_MS, null)),
    ])
    return result && typeof result === "object"
      ? (result as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const shortText = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value.slice(0, MAX_TEXT) : undefined

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

/**
 * One `/passport/` answer as it may be logged: the path, TikTok's error code,
 * description and message, and which fields the data held. Never the values
 * (they may hold a masked email, a ticket or a token).
 */
export const summarizeTiktokPassportResponse = (
  url: string,
  body: unknown,
): Record<string, unknown> => {
  let path = url.split(QUERY_OR_FRAGMENT)[0] ?? ""
  try {
    path = new URL(url).pathname
  } catch {
    // Not a URL: the value up to its query, which may carry a ticket.
  }
  const root = asRecord(body)
  if (!root) {
    return { path, body: body === null ? "empty" : typeof body }
  }
  const data = asRecord(root.data)
  return {
    path,
    message: shortText(root.message),
    errorCode: data?.error_code ?? root.error_code,
    description: shortText(data?.description) ?? shortText(root.description),
    dataKeys: data ? Object.keys(data).slice(0, 30) : undefined,
  }
}

/** How much of the page's visible text a snapshot keeps. */
const SNAPSHOT_TEXT = 2000

/**
 * Runs in the login page: what it shows (visible text, dialogs, frames),
 * never the values typed into it.
 */
const SNAPSHOT_JS = `(() => {
  const text = (node) => (node && node.innerText || "").replace(/\\s+/g, " ").trim()
  const visible = (el) => {
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== "hidden"
  }
  const dialogs = [...document.querySelectorAll('[role="dialog"], [class*="modal" i], [id*="idv" i], [id*="captcha" i], [class*="captcha" i]')]
    .filter(visible)
    .slice(0, 8)
    .map((el) => ({ tag: el.tagName.toLowerCase(), id: el.id || undefined, className: String(el.className).slice(0, 160), text: text(el).slice(0, 400) }))
  return {
    url: location.href,
    title: document.title,
    hasIdvRoot: Boolean(document.querySelector("#idv-web-root")),
    idvRootText: text(document.querySelector("#idv-web-root")).slice(0, 400),
    dialogs,
    frames: [...document.querySelectorAll("iframe")].slice(0, 8).map((f) => (f.src || "").split("?")[0].slice(0, 200)),
    text: text(document.body).slice(0, ${SNAPSHOT_TEXT}),
  }
})()`

/**
 * What the login page shows right now, for a login that stopped where the
 * code did not expect it; `null` when the page did not answer. Never throws.
 */
export const snapshotTiktokQrPage = async (
  page: Pick<QrLoginPage, "evaluate">,
): Promise<Record<string, unknown> | null> => {
  try {
    const result = await Promise.race([
      page.evaluate(SNAPSHOT_JS),
      new Promise((resolve) => setTimeout(resolve, PROBE_TIMEOUT_MS, null)),
    ])
    return result && typeof result === "object"
      ? (result as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
