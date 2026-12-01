# Plan: bỏ ledger `PlatformAiUsage` theo từng call (phương án A)

Nhánh: `feat/platform-ai-providers` (ledger vào nhánh này qua commit `2d1c7febd`, chưa có trên `main`/`develop`).

## Mục tiêu

Một lần gọi AI bằng platform key **không ghi dòng DB riêng** và **không khóa row `UserQuota`**.
Quota được tính giống bot message thường: admit atomic trên Redis, sau đó upsert `+N` vào `UserQuota` bằng một statement duy nhất.
Số liệu breakdown chỉ đi vào `PlatformAiUsageDaily`: cộng dồn trong Redis, flush mỗi phút.

## Hành vi trước / sau

| | Hiện tại (ledger) | Sau (A) |
|---|---|---|
| Ghi DB mỗi call | 1 tx: `FOR UPDATE` ×2 + INSERT ledger + UPDATE quota ×4; settle thêm 1 UPDATE | upsert `+N` ×(2 metric × số level), không transaction, không khóa |
| Gate quota | Đọc row đã khóa trong DB | Lua atomic trên Redis: `used + N + headroom <= limit` (từng level, pool → row) |
| Hoàn quota (≥400) | CAS trên ledger rồi refund trong tx | Handle trong bộ nhớ (cờ `done`): release `botMessages`; release `monthlyBotMessages` bằng UPDATE có điều kiện `periodStart = snapshot` |
| Crash giữa chừng | `reserved` → sweeper đổi thành `unknown` (vẫn trừ) | Đã trừ lúc admit, không làm gì thêm (kết quả giống hệt) |
| Breakdown | Ledger 400 ngày, rollup vào Daily | Redis `HINCRBY` → cron flush mỗi phút vào Daily |
| Bằng chứng từng call | Dòng ledger | Log pino có cấu trúc (`requestId`, owner, workspace, credential, model, outcome) |
| Cronjob | `sweepStalePlatformAiUsage` (5 phút), `rollupPlatformAiUsage` (hằng ngày) | Bỏ cả 2; thêm `flushPlatformAiUsage` (mỗi phút) |

Đánh đổi chấp nhận được:
- Gate trên Redis giống MAC/bot message. Khi Redis lỗi, dùng fallback đọc DB không khóa (chỉ chặn mềm).
- Breakdown trong Daily có thể thiếu vài call (crash trước khi settle) hoặc, hiếm hơn, đếm trùng một batch (crash sau khi commit DB nhưng trước khi `DEL` key Redis). Số quota đúng vẫn nằm ở `UserQuota`. Daily chỉ là dữ liệu tham khảo, chưa có UI.

## Thay đổi theo file

### 1. Redis: admit theo N có headroom
- `packages/redis/src/live-counter-scripts.ts`: mở rộng Lua `admitWithinLimit` thêm `ARGV[3]=count`, `ARGV[4]=headroom` (mặc định 1 và 0, nên caller hiện tại không đổi hành vi). Refuse khi `normalized + count + headroom > limit`, ngược lại `HSET normalized + count`.
- **Tái sử dụng:** script, cold-seed và cách đọc kết quả `missing` đã có sẵn. **Migration:** không.

### 2. Live counter store / user-quota
- `packages/business/src/quota-shared/live-counter-store.ts`: `admit(id, metric, limit, { count, headroom })`, và thêm `releaseMetricIfPeriodBy(id, metric, count, periodColumn, periodStart)`: một UPDATE `… WHERE "userId" = $1 AND "<period>" IS NOT DISTINCT FROM $2 RETURNING`, giảm live counter chỉ khi có row trả về.
- `packages/business/src/user-quota/service.ts`:
  - `commitAdmission` / `revokeAdmission` nhận thêm `count` (mặc định 1).
  - Thêm `releaseMonthlyIfSamePeriod`.
  - **Xóa** `lockRows`, `lockRowsIfPresent`, `ensureRows`, `consumeDurableBy`, `releaseDurableBy`, `prefetchDefaultPlanSnapshot`, `resolveEffectiveQuota` (chỉ surcharge dùng; `overlayDefaultPlan` vẫn nằm trong `getForUser`).
- **Tái sử dụng:** `upsertMetricBy`, `releaseMetricBy`, `getForUser` (cache 60 s) để lấy limit hiệu lực. **Migration:** không.

### 3. Quota enforcement
- `packages/business/src/quota-enforcement/service.ts`: thay `lockSurchargeRows` / `consumeSurchargeLocked` / `releaseSurchargeLocked` bằng:
  - `admitSurcharge({ targets, count, headroom, whenUnlimited })`: với mỗi target (pool → row) và mỗi metric, gọi `getForUser` rồi `limitAndUsed`. Cả 2 metric đều có `limit === null` ở mọi level thì xử lý theo `whenUnlimited` (giữ nguyên rule refuse/skip/consume). Ngược lại admit trên Redis cho từng metric hữu hạn; bị refuse thì revoke những admission đã thành công (theo pattern `admitAtomically` / `revokeAdmissions`). Admit xong thì `commitAdmission(count)`, metric `null` thì upsert thẳng. Trả về `{ ok, level?, periods }`, trong đó `periods` là snapshot `monthlyBotMessagesPeriodStart` từ `getForUser`.
  - `releaseSurcharge({ periods, count })`: `releaseBy(botMessages)` cho mọi level; monthly đi qua `releaseMonthlyIfSamePeriod`.
- Redis lỗi khi admit: fallback `hasCapacity` theo DB, không khóa, log `warn`.
- **Tái sử dụng:** `resolveSurchargeTargets`, `levelsForCtx`, pattern `admitAtomically`. **Migration:** không.

### 4. Usage service (viết lại phần lõi)
- `packages/business/src/ai-platform-credential/usage-service.ts`:
  - `reserve`: bỏ transaction, `ReserveRollback`, nhánh xử lý COMMIT chưa rõ kết quả và `insertReserved`. Gọi `admitSurcharge`, sau đó tăng `workspaceUsageService` (giữ nguyên) và trả về handle.
  - Handle giữ trong bộ nhớ `{ requestId, dims, count, periods, done }`:
    - `settle(outcome)`: nếu `done` thì bỏ qua; ngược lại ghi breakdown (`charged` +1, `deduction` +N, `unknown` +1 khi outcome là unknown) và ghi log.
    - `release()`: nếu `done` thì bỏ qua; ngược lại gọi `releaseSurcharge`, giảm workspace usage, breakdown `released` +1.
    - Cả hai đều không bao giờ throw (giữ nguyên contract của `PlatformAdmission`).
  - Xóa `sweepStaleReserved`, `rollupExpired`, `PLATFORM_AI_STALE_RESERVED_MINUTES`, `PLATFORM_AI_USAGE_RETENTION_DAYS`, `PLATFORM_AI_RESERVE_LOCK_TIMEOUT`, `BATCH_SIZE`, `incrementLive` / `decrementLive`.
  - Đổi type `ChargeMode` sang import từ schema Daily (vẫn giữ `PlatformAiUsageChargeMode`).
- `packages/business/src/ai-platform-credential/admission.ts`: chỉ sửa JSDoc (bỏ "ledger" / "sweeper"). Interface giữ nguyên, nên `packages/ai` và `decisionConnectionService` **không đổi**.
- Mới: `packages/business/src/ai-platform-credential/usage-breakdown.ts`:
  - `record(dims, counters)`: `HINCRBY` vào hash `platform-ai-usage:pending`, field = `JSON.stringify([day, ownerId, credentialId, chargeMode, provider, model, capability, counter])`. Best effort, chỉ log khi lỗi.
  - `flush()`: `RENAME pending → platform-ai-usage:flushing:<uuid>` (key không tồn tại thì bỏ qua). Xử lý cả các key `flushing:*` còn sót lại, rồi `HGETALL` → `upsertDailyCounts` → `DEL`.

### 5. Database
- `packages/database/src/schema/platform-ai-usage.ts`: xóa `platformAiUsageModel`, `PlatformAiUsageOutcome`, `PlatformAiQuotaPeriods`; giữ `platformAiUsageDailyModel` và `PlatformAiUsageChargeMode`.
- `packages/database/src/types.ts`: xóa `PlatformAiUsageModel`.
- `packages/database/src/repositories/platform-ai-usage/repository.ts`: thay toàn bộ bằng `upsertDailyCounts(rows)`, một statement `INSERT … VALUES … ON CONFLICT (pk) DO UPDATE SET x = x + EXCLUDED.x` (lấy lại phần `ins` của `rollupAndPurgeBefore`).
- `packages/database/src/repositories/workspace-purge/tables.ts`: xóa entry `PlatformAiUsage`, giữ `PlatformAiUsageDaily`.
- **Migration:**
  - Nếu `20261201171730_add_platform_ai_usage_ledger` **chưa chạy ở môi trường nào**: xóa folder đó và chạy lại `make:migration add_platform_ai_usage_daily` (chỉ tạo `PlatformAiUsageDaily`).
  - Nếu đã chạy (staging…): giữ nguyên và tạo migration mới `DROP TABLE "PlatformAiUsage"`.
  - Trong cả hai trường hợp: **không tự chạy `db:migrate`**; tạo SQL, review, rồi chờ duyệt.

### 6. Worker / scheduler
- `packages/worker-config/src/queues/schedule/index.ts`: xóa `sweepStalePlatformAiUsage`, `rollupPlatformAiUsage` (key và type); thêm `flushPlatformAiUsage`.
- `apps/worker/src/schedule/handlers/`: xóa `sweep-stale-platform-ai-usage.ts`, `rollup-platform-ai-usage.ts`; thêm `flush-platform-ai-usage.ts` (gọi `platformAiUsageService.flushBreakdown()`).
- `apps/worker/src/schedule/worker.ts`: đổi các case tương ứng.
- `apps/worker/src/schedule/handlers/register-schedules.ts`: đăng ký `flushPlatformAiUsage` bằng `everyMinuteAtOffset` (thêm offset vào `EVERY_MINUTE_SECOND_OFFSETS`); đưa 2 tên cũ vào `RETIRED_SCHEDULERS` để scheduler đã lưu trong Redis không tiếp tục bắn job.
- Job chạy toàn hệ thống, không theo workspace, nên **không** cần `withBlockedOwnerGuard`.

### 7. Test
- Viết lại `packages/business/__tests__/platform-ai-usage-service.test.ts`:
  - admit trừ đúng N ở pool + row;
  - refuse khi thiếu headroom và revoke các level đã admit;
  - quy tắc unlimited refuse/skip/consume;
  - `release` hoàn `botMessages` và chỉ hoàn monthly khi cùng chu kỳ;
  - `settle` / `release` gọi lần 2 không có tác dụng;
  - Redis lỗi thì dùng fallback DB.
- Viết lại `packages/business/__tests__/quota-enforcement-surcharge.test.ts` theo `admitSurcharge` / `releaseSurcharge`.
- Mới: test Lua admit với count + headroom (cạnh test live counter hiện có); test `flush` (rename, upsert cộng dồn, xử lý key sót).

### 8. Docs
- `docs/ai-billing/ai-platform-providers.md`: viết lại phần "AI surcharge" (bảng outcome), "Jobs" và runbook "Read the ledger" thành "Read the daily breakdown + logs".
- `AGENTS.md` dòng Platform AI providers: đổi "reserve/settle ledger" và "`PlatformAiUsage` ledger and rollup" thành mô tả "Redis-admitted surcharge, `PlatformAiUsageDaily` breakdown". Sau đó chạy `pnpm sync:agent-instructions`.
- Cập nhật `docs/ai-billing/plans/PLAN-platform-ai-credential-whitelabel.md` nếu plan đó có nhắc đến ledger.

## Thứ tự thực hiện
1 → 2 → 3 → 4 → 5 (schema + repository; migration chỉ tạo SQL) → 6 → 7 → 8, sau đó chạy `pnpm fix`, `pnpm lint`, `pnpm --filter @chatbotx.io/business check-types`, rồi `pnpm --filter worker check-types` (giới hạn RAM) và test của `business`.

## Câu hỏi mở
- Migration `20261201171730` đã chạy ở staging hoặc môi trường nào chưa? Câu trả lời quyết định sửa thẳng migration hay tạo migration DROP.
