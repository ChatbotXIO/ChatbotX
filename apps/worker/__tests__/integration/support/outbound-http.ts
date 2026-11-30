import { HttpResponse, http } from "msw"
import { setupServer } from "msw/node"

/**
 * The ONLY fake of the channel-post end-to-end tests: outbound HTTP. Every
 * request the production code makes is matched here by `METHOD origin+path`
 * (the query string is NOT part of the key; a responder reads it from the
 * request). A request with no responder never reaches the network: it is
 * answered with a 599 and recorded in `unexpected`, and the suite asserts that
 * list is empty.
 */
type Responder = (request: Request) => Response | Promise<Response>

type RecordedCall = { body: string; method: string; url: URL }

const NO_FAKE_STATUS = 599

const responders = new Map<string, Responder>()
/** Fallback responders keyed by `METHOD host-suffix` (the S3 endpoint, whatever bucket style the SDK uses). */
const hostResponders = new Map<string, Responder>()
const calls: RecordedCall[] = []
const unexpected: string[] = []

const keyOf = (method: string, url: URL): string =>
  `${method.toUpperCase()} ${url.origin}${url.pathname}`

const hostOf = (url: URL): string => {
  const suffix = [...hostSuffixes].find((candidate) =>
    url.host.endsWith(candidate),
  )
  return suffix ?? url.host
}
const hostSuffixes = new Set<string>()

const server = setupServer(
  http.all("*", async ({ request }) => {
    const url = new URL(request.url)
    calls.push({
      body: await request.clone().text(),
      method: request.method,
      url,
    })
    const responder =
      responders.get(keyOf(request.method, url)) ??
      [...hostResponders].find(
        ([key]) => key === `${request.method.toUpperCase()} ${hostOf(url)}`,
      )?.[1]
    if (!responder) {
      unexpected.push(keyOf(request.method, url))
      return HttpResponse.json(
        { error: "no fake registered for this request" },
        { status: NO_FAKE_STATUS },
      )
    }
    return await responder(request)
  }),
)

export const outboundHttp = {
  start: (): void => server.listen({ onUnhandledRequest: "error" }),
  stop: (): void => server.close(),
  reset(): void {
    responders.clear()
    hostResponders.clear()
    hostSuffixes.clear()
    calls.length = 0
    unexpected.length = 0
  },
  /** Answers `METHOD url` (query ignored) until `reset()`. */
  on(method: string, url: string, responder: Responder): void {
    responders.set(keyOf(method, new URL(url)), responder)
  },
  /** Answers every `METHOD` request whose host ends with `hostSuffix`, unless an exact responder exists. */
  onHost(method: string, hostSuffix: string, responder: Responder): void {
    hostSuffixes.add(hostSuffix)
    hostResponders.set(`${method.toUpperCase()} ${hostSuffix}`, responder)
  },
  callsTo(method: string, url: string): RecordedCall[] {
    const key = keyOf(method, new URL(url))
    return calls.filter((call) => keyOf(call.method, call.url) === key)
  },
  unexpected: (): string[] => [...unexpected],
}

export const json = (body: unknown, status = 200): Response =>
  HttpResponse.json(body as never, { status })
