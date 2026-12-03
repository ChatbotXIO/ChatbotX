import { and, type DatabaseClient, db, eq } from "../../client"
import { accountModel } from "../../schema"

type FindByUserAndProviderInput = {
  userId: string
  providerId: string
}

type AuthAccountToken = {
  accessToken: string | null
}

class AuthAccountRepository {
  /**
   * A user's linked OAuth account for one provider. Filtering by `userId` is
   * inherently tenant-safe (a `User` row belongs to exactly one tenant), so no
   * separate `tenantId` filter is needed here — unlike the identity lookup
   * (`providerId` + `accountId`) the auth adapter scopes by tenant to prevent
   * cross-tenant identity collisions.
   */
  async findByUserAndProvider(
    input: FindByUserAndProviderInput,
    tx: DatabaseClient = db,
  ): Promise<AuthAccountToken | null> {
    const [row] = await tx
      .select({ accessToken: accountModel.accessToken })
      .from(accountModel)
      .where(
        and(
          eq(accountModel.userId, input.userId),
          eq(accountModel.providerId, input.providerId),
        ),
      )
      .limit(1)

    return row ?? null
  }

  async clearTokensByUserId(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(accountModel)
      .set({ accessToken: null, idToken: null, refreshToken: null })
      .where(eq(accountModel.userId, userId))
  }

  /**
   * Removes every linked account of a user. Needed before deleting a reseller's
   * `Tenant`: `Account.tenantId` is `restrict`, and the owner's older accounts
   * may still carry the reseller tenant id.
   */
  async deleteByUserId(userId: string, tx: DatabaseClient = db): Promise<void> {
    await tx.delete(accountModel).where(eq(accountModel.userId, userId))
  }
}

export const authAccountRepository = new AuthAccountRepository()
