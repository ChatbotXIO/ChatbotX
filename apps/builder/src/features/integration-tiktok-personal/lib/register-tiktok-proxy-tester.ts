import { testTiktokProxy } from "@chatbotx.io/integration-tiktok-personal/proxy-check"
import { registerTiktokProxyTester } from "./tiktok-proxy-tester"

// Imported for its side effect by the Node route handlers (`/rpc`, `/api`).
// Never import this from the Edge-traced router graph.
//
// A proxy address is a user's URL the server connects to: `testTiktokProxy`
// refuses one that resolves to a private, loopback or cloud metadata address
// (`blocked`) before any socket opens, and connects to the address it
// checked, never to a second lookup, or the test would let a caller probe
// the server's network.
registerTiktokProxyTester((proxyUrl) => testTiktokProxy(proxyUrl))
