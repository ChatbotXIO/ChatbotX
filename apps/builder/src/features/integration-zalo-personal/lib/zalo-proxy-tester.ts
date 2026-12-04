import type { ZaloProxyTestResult } from "@chatbotx.io/integration-zalo-personal/proxy-check"

/** Why a proxy test failed, as the API reports it. */
export type ZaloPersonalProxyTestOutcome =
  | ZaloProxyTestResult
  /** The proxy's address is not on the public internet. */
  | { ok: false; reason: "blocked" }

type ZaloProxyTester = (
  proxyUrl: string,
) => Promise<ZaloPersonalProxyTestOutcome>

let tester: ZaloProxyTester | null = null

/**
 * The proxy test opens raw sockets and resolves DNS (Node-only), so it is
 * registered by the Node route handlers (`register-zalo-proxy-tester.ts`)
 * and never imported from the Edge-traced router graph (AGENTS.md
 * invariant 25), like the media URL importer.
 */
export const registerZaloProxyTester = (next: ZaloProxyTester): void => {
  tester = next
}

export const runZaloProxyTest = (
  proxyUrl: string,
): Promise<ZaloPersonalProxyTestOutcome> => {
  if (!tester) {
    throw new Error("The Zalo proxy tester is not registered")
  }
  return tester(proxyUrl)
}
