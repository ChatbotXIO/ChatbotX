import { isSsrfUnsafeUrl } from "@chatbotx.io/business/net/ssrf-guard"
import { testTiktokProxy } from "@chatbotx.io/integration-tiktok-personal/proxy-check"
import { registerTiktokProxyTester } from "./tiktok-proxy-tester"

// Imported for its side effect by the Node route handlers (`/rpc`, `/api`).
// Never import this from the Edge-traced router graph.
//
// A proxy address is a user's URL the server connects to: one that resolves
// to a private, loopback or cloud metadata address is refused before any
// socket opens, or the test would let a caller probe the server's network.
registerTiktokProxyTester(async (proxyUrl) => {
  let unsafe: boolean
  try {
    unsafe = await isSsrfUnsafeUrl(proxyUrl)
  } catch {
    unsafe = true
  }
  if (unsafe) {
    return { ok: false, reason: "blocked" }
  }
  return await testTiktokProxy(proxyUrl)
})
