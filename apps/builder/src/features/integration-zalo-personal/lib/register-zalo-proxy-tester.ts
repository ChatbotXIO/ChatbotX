import { isSsrfUnsafeUrl } from "@chatbotx.io/business/net/ssrf-guard"
import { testZaloProxy } from "@chatbotx.io/integration-zalo-personal/proxy-check"
import { registerZaloProxyTester } from "./zalo-proxy-tester"

// Imported for its side effect by the Node route handlers (`/rpc`, `/api`).
// Never import this from the Edge-traced router graph.
//
// A proxy address is a user's URL the server connects to: one that resolves
// to a private, loopback or cloud metadata address is refused before any
// socket opens, or the test would let a caller probe the server's network.
registerZaloProxyTester(async (proxyUrl) => {
  let unsafe: boolean
  try {
    unsafe = await isSsrfUnsafeUrl(proxyUrl)
  } catch {
    unsafe = true
  }
  if (unsafe) {
    return { ok: false, reason: "blocked" }
  }
  return await testZaloProxy(proxyUrl)
})
