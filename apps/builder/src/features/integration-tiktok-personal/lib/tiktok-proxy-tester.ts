import type { TiktokProxyTestResult } from "@chatbotx.io/integration-tiktok-personal/proxy-check"

/** A proxy test's answer, as the API reports it (`blocked` included). */
export type TiktokPersonalProxyTestOutcome = TiktokProxyTestResult

type TiktokProxyTester = (
  proxyUrl: string,
) => Promise<TiktokPersonalProxyTestOutcome>

let tester: TiktokProxyTester | null = null

/**
 * The proxy test opens raw sockets and resolves DNS (Node-only), so it is
 * registered by the Node route handlers (`register-tiktok-proxy-tester.ts`)
 * and never imported from the Edge-traced router graph (AGENTS.md
 * invariant 25), like the media URL importer.
 */
export const registerTiktokProxyTester = (next: TiktokProxyTester): void => {
  tester = next
}

export const runTiktokProxyTest = (
  proxyUrl: string,
): Promise<TiktokPersonalProxyTestOutcome> => {
  if (!tester) {
    throw new Error("The TikTok proxy tester is not registered")
  }
  return tester(proxyUrl)
}
