# Plan phần 2: lấy usage từ response provider và lưu để tính sau

Nhánh nền: `feat/platform-ai-providers`. Làm sau [phần 1](./PLAN-ai-billing-part1-admin-config.md); release cùng đợt, dùng chung một migration.

Bối cảnh và quyết định chung: [ai-billing-final.vi.md](../ai-billing-final.vi.md). Chi tiết trường usage từng provider: [ai-provider-response-cost.vi.md](../ai-provider-response-cost.vi.md).

## Mục tiêu

Với mỗi call AI dùng **platform key**, ghi lại số đo thật từ response của provider (token input/output, cache, reasoning, phút audio, số ký tự) cùng giá vốn tại thời điểm call, để về sau tính Credit. Giai đoạn này **chỉ quan sát**:

- Không trừ quota, không chặn call, không đổi cơ chế `deductionMessages`.
- Lỗi khi đo không bao giờ làm hỏng call của khách (bắt hết, chỉ log).

## Hiện trạng và khoảng trống

- `createPlatformAdmissionFetch` ([platform-model.ts](../../../packages/ai/src/server/platform-model.ts) trên nhánh feat) chốt ở **headers**, không đọc body, nên không có token. Giữ nguyên, **không đọc body ở tầng fetch** (sẽ buffer stream).
- Usage nằm trong kết quả của AI SDK. Phải lấy bằng middleware ở mức model, trong `packages/ai/src/server/factory.ts` và `embedding-model.ts`.
- Nhánh feat hiện có ledger từng call `PlatformAiUsage` và `PlatformAiUsageDaily` (rollup sau 400 ngày). [Plan no-ledger](./PLAN-platform-ai-usage-no-ledger.md) đề xuất bỏ ledger nhưng **chưa có trên nhánh**. Ledger chỉ có dòng cho call bị trừ phụ phí (CHECK `deductionMessages >= 1`; chế độ `none` và embedding miễn phí không có dòng). Đo usage cần **mọi** call platform, nên phần 2 dùng **bảng riêng**, không phụ thuộc kết quả cuộc bàn ledger.

## Quyết định cần chốt

| # | Quyết định | Đề xuất |
|---|---|---|
| D4 | Nơi lưu | Bảng mới `PlatformAiMeterDaily`, cộng dồn theo ngày, không có dòng từng call. Bằng chứng từng call là log pino |
| D5 | Cách ghi | Cộng vào Redis hash theo ngày, cron flush mỗi phút vào DB (cùng kiểu live counter của quota). Không upsert DB mỗi call |
| D6 | Giá tại thời điểm call | Tính `costNanoUsd` ngay khi ghi, dùng giá trong gate (`cost` từ phần 1), cộng dồn. Không cần bảng lịch sử giá |
| D7 | Gồm chế độ `none` | Có. Cột `chargeMode` gồm `platform`, `subAccountOnly`, `none` để báo cáo lọc sau |

## Dữ liệu: `PlatformAiMeterDaily`

Khóa chính: `(day, ownerId, credentialId, chargeMode, provider, model, capability)`. Không có FK (giữ số liệu sau khi xóa workspace/credential, giống `PlatformAiUsageDaily`). Index `(ownerId, day)`.

| Cột | Ý nghĩa |
|---|---|
| `requests` | Tổng call đã ghi |
| `usageMissingRequests` | Call không lấy được usage (stream đứt, provider không trả). Không ép về 0 |
| `unpricedRequests` | Call chưa có giá vốn, nên không có chi phí |
| `inputTokens` | Tổng input (đã gồm cache) |
| `cacheReadTokens`, `cacheWriteTokens` | Phần cache trong input |
| `outputTokens` | Tổng output (đã gồm reasoning) |
| `reasoningTokens` | Phần reasoning trong output |
| `audioMillis` | STT: thời lượng audio |
| `characters` | TTS: số ký tự input |
| `costNanoUsd` | Tổng chi phí giá vốn, đơn vị 1e-9 USD, tính theo giá lúc call |
| `createdAt`, `updatedAt` | |

Tất cả số đếm bigint not null default 0 (nhớ default phải có ở DB). Cột tổng quát hơn như ảnh theo modality chưa cần ở giai đoạn này.

## Chuẩn hóa usage

Một kiểu thống nhất, có Zod, giữ `null` khi provider không trả:

```
inputTokens, inputTokenDetails { noCacheTokens, cacheReadTokens, cacheWriteTokens }
outputTokens, outputTokenDetails { textTokens, reasoningTokens }
```

Quy ước đã chốt: cache token tính theo giá **Input**; reasoning nằm **trong** output (không cộng thêm). Hàm thuần `computeCostNanoUsd(usage, cost, capability)` trả `null` khi thiếu số đo hoặc thiếu giá:

- Chat, Embedding, Ảnh: `(input × giá input + output × giá output) ÷ 1.000.000`.
- STT: `phút × giá/phút`. TTS: `ký tự × giá/1M ký tự ÷ 1.000.000`.

## Thay đổi theo file

### `packages/ai`

| File | Việc |
|---|---|
| `src/server/platform-meter.ts` (mới) | Kiểu usage, Zod, `normalizeUsage` cho từng provider, `createPlatformMeter(grant, call, cost)` trả `record(usage, outcome)` |
| `src/server/factory.ts` | Với grant platform, bọc model chat bằng `wrapLanguageModel`: `doGenerate` ghi `usage` của result; `doStream` ghi `usage` ở phần `finish`, **không buffer** chunk. Stream đứt trước `finish` ghi `outcome = unknown` (không có usage) |
| `src/server/embedding-model.ts` | Bọc bằng middleware embedding, ghi `usage.tokens` |
| Đường ảnh, STT, TTS | STT lấy thời lượng từ kết quả (nếu không có thì đo từ file trước khi gửi). TTS đo số ký tự input trước khi gửi. Ảnh lấy `usage` nếu SDK trả |
| `src/server/platform-model.ts` | Chia sẻ một `PlatformCallContext` giữa fetch và middleware: fetch gán `requestId` sau khi admit. `requestId` chỉ là bằng chứng tham chiếu, không là khóa (SDK retry tạo nhiều request) |

### `packages/business/src/ai-platform-credential`

| File | Việc |
|---|---|
| `meter-cost.ts` (mới) | `computeCostNanoUsd`, thuần, có test |
| `meter-service.ts` (mới) | `record(...)`: bọc try/catch, chỉ chạy khi `isPlatformAiProvidersEnabled()`, `HINCRBY` vào Redis, log pino có cấu trúc |
| `usage-service.ts` | Chuyển `cost` từ gate vào handle admission để middleware dùng, không đổi logic trừ |

### `packages/database`

| File | Việc |
|---|---|
| `src/schema/platform-ai-meter.ts` (mới) | Bảng `PlatformAiMeterDaily` |
| `src/repositories/platform-ai-meter/repository.ts` (mới) | Upsert cộng dồn theo khóa, query cho báo cáo sau |
| `src/repositories/workspace-purge/tables.ts` | Khai báo bảng này theo quy tắc retained billing (không FK, không purge theo workspace). Đọc skill `workspace-purge` trước |
| `drizzle/<timestamp>_add_platform_ai_model_cost/` | **Chung migration với phần 1.** Chỉ sinh SQL, không áp dụng |

### `apps/worker`

| File | Việc |
|---|---|
| `src/schedule/handlers/flush-platform-ai-meter.ts` (mới) | Cron mỗi phút: đọc hash Redis, upsert vào bảng, xóa key đã flush. Idempotent theo batch. Đăng ký trong `packages/worker-config/src/queues/schedule` và handler schedule. Đọc skill `worker-development` và `reliability-concurrency` (khóa chống chạy trùng) |

### Log mỗi call (pino, `logger.info`)

`requestId`, `workspaceId`, `ownerId`, `credentialId`, `chargeMode`, `provider`, `model`, `capability`, `outcome` (`ok` | `unknown`), usage chuẩn hóa, `costNanoUsd`, `costPriceVersion`. Không log nội dung prompt hay response.

## Điểm khó cần xử lý

| Tình huống | Xử lý |
|---|---|
| Stream bị ngắt, client abort | Không có `finish`: ghi `outcome = unknown`, tăng `usageMissingRequests`, không ghi token |
| SDK retry | Mỗi lần `doGenerate/doStream` thành công ghi một lần; request lỗi (≥400) không ghi usage |
| Tool loop nhiều bước | Mỗi bước là một lần gọi model, ghi riêng |
| Provider không trả cache/reasoning | Giữ `null`, cộng dồn bỏ qua; chi phí tính từ input/output |
| Fallback model | Ghi theo model thực sự đã gọi |
| Hot path | `record` không `await` DB; Redis lỗi thì log và bỏ qua |

## Kiểm thử

| Test | Nội dung |
|---|---|
| `packages/ai/__tests__` | `normalizeUsage` với fixture thật của OpenAI, Claude, Gemini, DeepSeek; middleware chat (generate và stream, có và không có `finish`) không buffer |
| `packages/business/__tests__` | `computeCostNanoUsd` các nhóm đơn vị; `record` không bao giờ throw; không ghi khi kill-switch tắt |
| `packages/database/__tests__/integration` (opt-in `test:db`) | Upsert cộng dồn đúng, flush lặp lại không trùng |
| `apps/worker/__tests__` | Handler flush: hash rỗng, hash lỗi một khóa |

Đối chiếu ngoài code: sau release, so tổng `costNanoUsd` theo credential với hóa đơn provider trong 1 đến 2 tuần; chênh lệch lớn nghĩa là thiếu usage ở một đường gọi nào đó.

## Thứ tự làm

Các bước 1 đến 4 **độc lập phần 1**; bước 5 cần `cost` từ phần 1.

1. Khảo sát: xác nhận phiên bản AI SDK trả được `usage` cho chat, embedding, ảnh, STT; tên helper Redis live counter hiện có.
2. Kiểu usage, `normalizeUsage`, `computeCostNanoUsd` + test (thuần).
3. Embedding, STT, TTS (dễ).
4. Chat: middleware `generate` rồi `stream`.
5. Nối `cost` từ gate phần 1, ghi `costNanoUsd`.
6. Bảng, repository, `meter-service`, cron flush, đăng ký queue.
7. Test, lint, check-types từng workspace, tài liệu.

## Ngoài phạm vi

Markup, đổi sang Credit, trừ/reserve/true-up trong `UserQuota`, top-up, whitelabel cấp Credit, màn hình người dùng, báo cáo margin. Muse và typesafe router (không có giá vốn trong phần 1).

## Rủi ro

- Một đường gọi AI sót middleware thì usage thiếu mà không có lỗi. Rà tất cả chỗ tạo model với grant platform (`factory.ts`, `embedding-model.ts`, `muse-transcribe.ts`, `sam.ts`, `services/*`) và đếm `usageMissingRequests` để phát hiện.
- Số đo chỉ đúng khi usage thật được trả; chưa kiểm chứng bằng request trả phí trên từng model.
- Flush Redis chạy hai lần có thể đếm trùng một batch; dùng key theo ngày và xóa nguyên tử (rename rồi đọc) để tránh.
