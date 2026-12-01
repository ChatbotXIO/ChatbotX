# Plan phần 1: admin cấu hình provider, model và giá vốn

Nhánh nền: `feat/platform-ai-providers` (code platform AI chưa có trên `main`). Phần 1 làm trước, [phần 2](./PLAN-ai-billing-part2-usage-metering.md) làm sau; hai phần **release cùng một đợt** và dùng **một migration**.

Bối cảnh và quyết định chung: [ai-billing-final.vi.md](../ai-billing-final.vi.md).

## Mục tiêu

Admin (super admin ở `/admin/ai-providers`, whitelabel admin ở `/manage/ai-providers`) cấu hình được ba thứ cho từng platform credential:

1. Bật/tắt **provider**.
2. Bật/tắt **model**.
3. Nhập **giá vốn** (giá list của provider) cho từng model.

Phần này **chỉ lưu và hiển thị cấu hình**. Không tính markup, không trừ Credit, không đổi hành vi `deductionMessages` hiện có.

## Hiện trạng trên nhánh feat

| Việc | Hiện có | Cần làm |
|---|---|---|
| Bật/tắt provider | Đã có: cột `PlatformAiCredential.enabled`, công tắc trong form (`aiPlatformSettingsFormSchema.enabled`), validate "phải có model chat/router trước khi bật" | **Không cần cột mới.** Chỉ kiểm tra UI và hiển thị trạng thái |
| Bật/tắt model | Gián tiếp: **có dòng** trong `PlatformAiModelPolicy` = bật, **không có dòng** = tắt. Lưu bằng `replaceInTx` (xóa hết rồi chèn lại) | Thêm cột `enabled` để tắt model mà vẫn giữ giá đã nhập |
| Giá vốn | Chưa có. Chỉ có `deductionMessages` (số bot message trừ cố định mỗi call) | Thêm cột giá vốn |

Phạm vi provider có giá vốn: `openai`, `gemini`, `claude`, `deepseek`. `muse` và `typesafe` (router) để trống giá, UI không hiện ô giá cho hai loại này.

## Quyết định cần chốt trước khi code

| # | Quyết định | Đề xuất | Phương án khác |
|---|---|---|---|
| D1 | Giá và `enabled` nằm đâu | **Thêm cột vào `PlatformAiModelPolicy`**: cùng khóa (credential, model, capability), cùng một lần replace, cùng cache tag `platform-ai-policy:{credentialId}` | Bảng riêng `PlatformAiModelPrice`: không đụng gate, nhưng phải replace và invalidate hai nơi |
| D2 | Kiểu lưu giá | Số nguyên **micro-USD** (1 USD = 1.000.000), tránh số thực. UI nhập USD, hiển thị tối đa 6 số lẻ | `numeric(14,6)` trả về string |
| D3 | Model thiếu giá | **Vẫn chạy** trong release này (chỉ quan sát). UI hiện nhãn "Chưa có giá". Phần chặn khi thiếu giá thuộc giai đoạn trừ Credit sau | Chặn ngay |

## Dữ liệu

Cột mới trên `PlatformAiModelPolicy` (tất cả có giá trị mặc định ở DB, nhớ `.default()` của Drizzle không phải default DB):

| Cột | Kiểu | Ý nghĩa |
|---|---|---|
| `enabled` | boolean not null default true | Model đang bật. Dòng cũ mặc định bật |
| `costInputMicroUsd` | bigint nullable | Chat/Embedding/Ảnh: USD trên 1M token input. STT: USD trên phút. TTS: USD trên 1M ký tự |
| `costOutputMicroUsd` | bigint nullable | USD trên 1M token output. Null với STT, TTS, Embedding |
| `costPriceVersion` | integer not null default 0 | Tăng 1 mỗi lần giá của dòng này đổi. Dùng để truy vết trong log |
| `costUpdatedAt` | timestamp nullable | Lần cuối admin sửa giá |

Đơn vị suy ra từ `capability`, không có cột riêng: hàm `costUnitFor(capability)` trả `perMillionTokens` | `perMinute` | `perMillionCharacters`.

Thêm CHECK: giá không âm; `enabled = true` không bắt buộc có giá (D3).

Giữ nguyên `deductionMessages` và CHECK hiện có. Cơ chế phụ phí bot message vẫn chạy như cũ.

## Thay đổi theo file

### Database (`packages/database`)

| File | Việc |
|---|---|
| `src/schema/platform-ai-model-policy.ts` | Thêm 5 cột và CHECK ở trên |
| `src/partials/platform-ai-policy.ts` | Mở rộng `platformAiPolicyRowSchema`: `enabled`, `costInputMicroUsd`, `costOutputMicroUsd` (Zod, int không âm, có trần). Thêm `costUnitFor`. Giữ `superRefine` về `deductionMessages`. Thêm vào `platformAiAvailableModelSchema` **không** đưa giá ra public (giá vốn là cấu hình nội bộ) |
| `src/repositories/platform-ai-model-policy/repository.ts` | `policyColumns` thêm cột mới; `replaceInTx` ghi cột mới và tăng `costPriceVersion` khi giá đổi so với `previous`; `findGateRow` trả thêm `enabled` của model và giá; `countByCredentialIds` chỉ đếm dòng `enabled` |
| `drizzle/<timestamp>_add_platform_ai_model_cost/` | Sinh bằng `make:migration`, **không chạy `db:migrate`**. Dùng chung với migration của phần 2 |

### Business (`packages/business/src/ai-platform-credential`)

| File | Việc |
|---|---|
| `policy.ts` | `PlatformAiGateCacheValue` và `PlatformAiModelGate` thêm `cost: { inputMicroUsd, outputMicroUsd, version } \| null`. `toModelGate`: dòng `enabled = false` trả `modelNotEnabled`. `describePolicyDiff`: ghi cả thay đổi bật/tắt và giá để audit |
| `service.ts` | `readModelGate`, `getPolicy`, `listAvailableModels`, `saveProvider`: lọc theo `enabled`, truyền cột mới. `listAvailableModels` chỉ trả dòng bật. Kiểm tra `hasRequiredPlatformAiCapability` chỉ tính dòng bật |
| `flow-models.ts`, `model-gate-registry.ts`, `stored-model.ts` | Rà các chỗ đọc policy để chắc chắn đều bỏ qua dòng tắt |
| `usage-service.ts` | Không đổi logic trừ. Chỉ `admit` nhận gate mới (có `cost`) để chuyển cho phần 2 |

### Builder (`apps/builder`)

| File | Việc |
|---|---|
| `src/features/ai-providers/schema.ts` | `rows` dùng schema policy mới |
| `src/features/ai-providers/model-policy-editor.tsx` | Mỗi dòng: công tắc bật (đã có), ô **giá vốn input** và **output** (USD), ô `deductionMessages` giữ nguyên. Nhóm theo Chat, Embedding, Ảnh, STT, TTS; đổi nhãn đơn vị theo nhóm. Dòng bật mà thiếu giá hiện nhãn "Chưa có giá". Dòng tắt vẫn giữ giá |
| `src/features/ai-providers/platform-key-settings-card.tsx`, `manage-ai-providers.tsx` | Hiển thị đếm model bật và model chưa có giá |
| `src/features/ai-providers/ai-provider/update-ai-provider-settings.action.ts`, `ai-router/update-ai-router-settings.action.ts` | Không đổi chữ ký; kiểm tra `rows` mới đi qua |
| `messages/en.json` và 16 locale còn lại | Chuỗi mới (nhãn giá vốn, đơn vị, "Chưa có giá", lỗi validate). Kiểm tra `fields.*` trước khi thêm khóa. Phải đủ 17 locale như commit `d5c8d9c3b` |

### Public API, CLI, MCP

Sửa policy là quản trị platform, đã nằm trong danh mục miễn trừ invariant 23 (xem `docs/ai-platform-providers.md`, phần public API). Không thêm procedure. `listAvailableModels` public giữ nguyên và **không lộ giá vốn**.

### Tài liệu

| File | Việc |
|---|---|
| `docs/ai-platform-providers.md` | Thêm mục giá vốn, cột `enabled`, nhãn "Chưa có giá" |
| `docs/ai-billing/ai-billing-final.vi.md` | Cập nhật khi chốt D1 đến D3 |

## Giao diện phần 1 cung cấp cho phần 2

`aiPlatformCredentialService.readModelGate({ credentialId, model, capability })` trả thêm `cost` (hoặc `null` nếu chưa có giá). Phần 2 đọc giá từ chính kết quả gate mà `usage-service.admit` đã lấy, **không gọi thêm** DB hay cache.

## Kiểm thử

| Test | Nội dung |
|---|---|
| `packages/database/__tests__/platform-ai-policy.test.ts` | Zod chấp nhận giá hợp lệ, từ chối số âm, trùng khóa; `costUnitFor` |
| `packages/database/__tests__/integration/platform-ai-credential.test.ts` (opt-in `test:db`) | `replaceInTx` giữ giá của dòng tắt, tăng `costPriceVersion` khi đổi giá, không tăng khi giữ nguyên |
| `packages/business/__tests__/ai-platform-credential-service.test.ts` | Gate trả `modelNotEnabled` cho dòng tắt; `cost` đúng; `listAvailableModels` bỏ dòng tắt; không thể bật provider nếu chỉ còn model bắt buộc đã tắt |
| `apps/builder/__tests__/manage-ai-providers.test.tsx`, `ai-providers-admin-scope.test.ts` | Editor hiện ô giá, nhãn "Chưa có giá"; whitelabel chỉ sửa credential của mình |

Chạy `pnpm lint`, rồi `pnpm --filter <workspace> check-types` **từng workspace một** (database, business, builder).

## Thứ tự làm

1. Chốt D1 đến D3.
2. Schema, partials (Zod), repository, sinh migration (chưa áp dụng).
3. Business: gate, policy, service.
4. Builder: schema, editor, card, i18n.
5. Test, lint, check-types.
6. Cập nhật tài liệu.

## Rủi ro

- Thêm `enabled` chạm nhiều chỗ đọc policy; sót một chỗ thì model tắt vẫn chạy được. Dùng test gate và rà `git grep platformAiModelPolicy` trước khi xong.
- Cache gate tối đa 30 giây (`PLATFORM_AI_GATE_TTL_SECONDS`), nên tắt model có thể trễ tới 30 giây nếu invalidate hụt.
- Admin nhập sai đơn vị (nhập USD/1K thay vì /1M). Hiển thị nhãn đơn vị rõ cạnh ô nhập và giới hạn trần hợp lý.
