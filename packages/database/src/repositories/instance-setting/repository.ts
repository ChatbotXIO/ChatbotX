import { db, eq } from "../../client"
import { instanceSettingModel } from "../../schema"

class InstanceSettingRepository {
  async get(key: string): Promise<string | undefined> {
    const [row] = await db
      .select({ value: instanceSettingModel.value })
      .from(instanceSettingModel)
      .where(eq(instanceSettingModel.key, key))
      .limit(1)
    return row?.value
  }

  /**
   * Insert only if absent; returns the stored value either way (race-safe).
   * The insert returns the new value; only a lost race reads it back.
   */
  async getOrCreate(key: string, value: string): Promise<string> {
    const [inserted] = await db
      .insert(instanceSettingModel)
      .values({ key, value })
      .onConflictDoNothing({ target: instanceSettingModel.key })
      .returning({ value: instanceSettingModel.value })
    if (inserted) {
      return inserted.value
    }
    const stored = await this.get(key)
    if (stored === undefined) {
      throw new Error(`Instance setting ${key} could not be created`)
    }
    return stored
  }

  async set(key: string, value: string): Promise<void> {
    await db
      .insert(instanceSettingModel)
      .values({ key, value })
      .onConflictDoUpdate({
        target: instanceSettingModel.key,
        set: { value, updatedAt: new Date() },
      })
  }
}

export const instanceSettingRepository = new InstanceSettingRepository()
