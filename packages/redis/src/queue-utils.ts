import { distributedStore } from "."

export const simpleQueue = {
  enqueue: async (queueName: string, value: unknown, ttlSeconds: number) => {
    // Add value to queue
    await distributedStore.rpush(queueName, value)

    // Set TTL to auto-expire
    await distributedStore.expire(queueName, ttlSeconds)
  },

  getAll: async (queueName: string) => {
    // Get all messages (they're stored in reverse order)
    return await distributedStore.lrange(queueName, 0, -1)
  },

  /** Removes exactly these entries (the ones already read), keeping any other. */
  remove: async (queueName: string, values: readonly unknown[]) => {
    await distributedStore.lremEach(queueName, values)
  },
}
