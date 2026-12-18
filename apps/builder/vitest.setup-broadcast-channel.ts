/**
 * Worker threads of one vitest run share the real `BroadcastChannel` by name, so
 * a message posted in one test file reaches the modules of every other file
 * running at the same time: a sign-out test that "forgets every draft" would end
 * the composer session of an unrelated file mid-test.
 *
 * This replaces it with a stand-in whose channels live in this file's module
 * realm (setup files run once per isolated test file), so it delivers only
 * between instances of the same file, the way the tabs of one browser would, and
 * never back to the sender. A test that needs different semantics (no channel, or
 * its own fake) overrides `globalThis.BroadcastChannel` itself.
 */
type MessageListener = (event: MessageEvent) => void

const channelsByName = new Map<string, Set<InProcessBroadcastChannel>>()

class InProcessBroadcastChannel {
  readonly name: string
  onmessage: MessageListener | null = null
  private readonly listeners = new Set<MessageListener>()

  constructor(name: string) {
    this.name = name
    const peers =
      channelsByName.get(name) ?? new Set<InProcessBroadcastChannel>()
    peers.add(this)
    channelsByName.set(name, peers)
  }

  addEventListener(_type: "message", listener: MessageListener): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: "message", listener: MessageListener): void {
    this.listeners.delete(listener)
  }

  postMessage(data: unknown): void {
    for (const peer of channelsByName.get(this.name) ?? []) {
      if (peer === this) {
        continue
      }
      queueMicrotask(() => peer.deliver({ data } as MessageEvent))
    }
  }

  close(): void {
    channelsByName.get(this.name)?.delete(this)
    this.listeners.clear()
    this.onmessage = null
  }

  private deliver(event: MessageEvent): void {
    this.onmessage?.(event)
    for (const listener of this.listeners) {
      listener(event)
    }
  }
}

Object.defineProperty(globalThis, "BroadcastChannel", {
  configurable: true,
  value: InProcessBroadcastChannel,
  writable: true,
})
