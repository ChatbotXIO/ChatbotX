# Kế hoạch cải thiện tính phí AI Platform cho 4 provider

**19/12/2026 · Giai đoạn 0 đã hoàn tất trên DB dev và đã kiểm thử trên DB tạm. Đã triển khai A–C và cảnh báo D theo lựa chọn của chủ dự án.**

DB dev `chatbotx` đã khởi tạo AI Platform trống theo lựa chọn của chủ dự án. Drizzle xác nhận không còn migration chờ. Khi thử gọi provider thật, cần cấu hình lại key và model.

Căn cứ vào [báo cáo rà soát 14 model](AI-PLATFORM-BILLING-REVIEW.vi.md). Giá trong ví dụ là dữ liệu kiểm thử tại ngày rà soát. Trước khi phát hành phải đối chiếu lại mã model, đơn vị, thời điểm hiệu lực và usage của SDK đang cài.

## Kết quả triển khai

- **A** — Google SDK 4.0.109 chỉ trả tổng token ảnh và bỏ trống usage embedding ở cả hai đường gọi. Chặn cấu hình token trả phí thiếu số đo. Giá ảnh mỗi lần do admin xác nhận cho quy cách cố định. Chưa xác minh bộ đếm thay thế hoặc đối chiếu hóa đơn thật.
- **B** — Đã chạy parser với bảng Markdown công khai của OpenAI. GPT Transcribe nhận 4.500 micro-USD/phút. GPT-4o Transcribe nhận giá token 6/10. Tại markup 30%, 59,9 giây thu 5,841 credit và Daily ghi 4.493 micro-USD. Đây là cách phân bổ của ứng dụng theo số đo SDK.
- **C** — Ước tính trong log dùng fixture ngày 19/12/2026. Giá lưu quyết định quota và Daily. DeepSeek yêu cầu duyệt, khung cao điểm thiếu lịch nghỉ trả về trạng thái chưa đủ dữ liệu. Gemini 3.5 Flash cần xác minh SKU. Gợi ý mới dùng 3.6 Flash.
- **D** — Chủ dự án chọn giữ UserQuota, Daily và log. Cảnh báo khi số dư âm, UPDATE rỗng, thiếu số đo hoặc lỗi ghi Daily. Mã log phục vụ tra cứu. Một stream chỉ tính một lần khi lặp finish. Replay giữa các tiến trình chưa có khóa chống trùng. Đề xuất lưu PlatformAiCharge bên dưới đã được loại khỏi phạm vi.

## Feature Summary

- **Mục tiêu** — Thu credit theo lượng dùng có thể kiểm chứng, cho phép chọn GPT Transcribe bằng Check all và tránh áp sai đơn vị khi nguồn giá thiếu dữ liệu.
- **Người dùng** — Admin và reseller cấu hình giá. Chủ workspace, agent và người dùng flow xem giá bán, dùng chung quota của chủ workspace.
- **Trong phạm vi** — Năm giai đoạn. Giai đoạn 0 đổi tên Tenant.aiMarkupBps thành Tenant.aiCreditMarkupBps xuyên suốt từ PostgreSQL đến code. Gộp hai migration AI Platform nội bộ thành một migration khởi tạo trước A và B. Đồng bộ riêng DB dev đã chạy các bản cũ. C và D có điều kiện nghiệm thu riêng. A và B có thể phát triển độc lập sau khi thống nhất quy tắc đơn vị.
- **Ngoài phạm vi** — Thay đổi BYOK, gói bán credit, tự điều chỉnh số dư lịch sử, tự động cập nhật giá đã lưu, triển khai lên môi trường thật. Hạn mức cứng cần quyết định riêng về giữ trước và hoàn credit.

| Giai đoạn | Kết quả có thể nghiệm thu | Phụ thuộc |
|---|---|---|
| 0 · Nền tảng | Đổi tên cột và CHECK, đồng bộ Drizzle, repository, service, builder, runtime và test. Mọi tenant giữ đúng mức markup | Một migration AI Platform trong repo, đối soát riêng DB dev và duyệt SQL trước khi áp dụng |
| A · P0 | Chặn giá Gemini Image sai và phát hiện Gemini Embedding thiếu usage | Fixture SDK single, batch, ảnh và thinking |
| B · P1 | GPT Transcribe có USD/phút, Apply, Save, giá bán và trừ credit theo thời lượng | Quy tắc đơn vị chung, mọi bên đọc hiểu perMinute |
| C · P1 | Báo giá đúng model thực chạy, phân biệt điều kiện giá của cả 4 provider | Dữ liệu giá có nguồn và hiệu lực, quyết định chính sách giá bán |
| D · P1 trước mở rộng thu phí | Đối soát từng call, xử lý retry và đo mức vượt quota | Duyệt riêng thiết kế lưu trữ và SQL nếu bổ sung bảng |

## Architecture Decision (builder / worker / packages)

| Layer | Trách nhiệm và điểm vào |
|---|---|
| Builder | Cấu hình, preview, xác thực và trả giá bán. Dùng action mỏng tại `apps/builder/src/features/ai-platform/actions/suggest-prices.action.ts`, `apps/builder/src/features/ai-platform/actions/save-models.action.ts` và oRPC tại `apps/builder/src/features/ai-platform/api/public.ts`. |
| Worker | Dùng factory chung tại `apps/worker/src/heavy/handlers/speech-to-text.ts`, `apps/worker/src/heavy/handlers/generate-image.ts`, `apps/worker/src/heavy/handlers/edit-image.ts`. Xác minh đường chạy thực, tính phí một lần ở middleware. |
| Packages | `packages/ai/src/server/platform/middleware.ts` chuẩn hóa usage. `packages/business/src/ai-platform/pricing.ts` tính tiền thuần. `packages/business/src/ai-platform/credit-service.ts` điều phối thu phí. `packages/database/src/partials/platform-ai.ts` định nghĩa hợp đồng và repository thực hiện SQL. |
| Integrations | Provider AI dùng SDK trong packages/ai. Các kênh giao tiếp tiếp tục gọi flow/agent hiện hữu. |

## Step-by-step implementation plan (exact file paths)

**0 · Chuẩn hóa AI Platform và đổi Tenant.aiMarkupBps → Tenant.aiCreditMarkupBps**

- [x] Xác minh hai phạm vi quản trị. Super admin ChatbotX dùng userId NULL, chủ tenant white-label đang hoạt động dùng Tenant.ownerId. Kiểm tra cùng provider/modelKey có giá và trạng thái riêng, mỗi chủ có tối đa một provider active, không dùng key root thay thế. Kiểm tra usage và markup theo tenantId.
- [x] Chuyển trạng thái và giá sang từng model. Đồng bộ repository, quan hệ, cache, thao tác lưu trước khi có key, đổi key, xóa và khôi phục, runtime, báo cáo và test. Duy trì trường model, providerModel, retiresAt trong DTO của giao diện và flow. Ghi audioDurationMs từ phiên âm khi có thời lượng, ưu tiên usage dạng duration rồi mới dùng durationInSeconds.

- [x] **0.1 · Schema và hằng số.** Trong `packages/database/src/schema/enterprise/tenant.ts`, đổi field Drizzle và tên cột vật lý thành `aiCreditMarkupBps`, đổi CHECK thành `Tenant_aiCreditMarkupBps_check` và cập nhật biểu thức tham chiếu cột mới. Trong `packages/database/src/partials/platform-ai.ts`, đổi `aiMarkupBpsSchema` → `aiCreditMarkupBpsSchema`, `AI_MARKUP_BPS_DEFAULT` → `AI_CREDIT_MARKUP_BPS_DEFAULT`, `AI_MARKUP_BPS_MAX` → `AI_CREDIT_MARKUP_BPS_MAX`. Kiểm tra exports, default 3000 bps = 30%, giới hạn 0–100000 bps và kiểu integer NOT NULL.
- [x] **0.2 · Gộp migration trước khi chia sẻ nhánh.** Dùng thư mục cuối `packages/database/drizzle/20261219051738_ai_platform/` làm đích cho toàn bộ schema AI Platform. Gộp nội dung `packages/database/drizzle/20261217043838_ai_platform/` vào đó theo mục Data Model Changes. Tạo thẳng `Tenant.aiCreditMarkupBps` và CHECK tên mới. Kiểm tra diff, snapshot, DB mới và quy trình chuyển đổi DB dev trước khi loại bản trùng. Cập nhật mục migration của `docs/ai-platform.md`.
- [x] **0.3 · Repository, service và cache.** Trong `packages/database/src/repositories/tenant/repository.ts`, đổi `setTenantAiMarkup` → `setTenantAiCreditMarkup`, cập nhật kiểu input/output, SET và RETURNING. Trong `packages/business/src/enterprise/tenant/service.ts`, đổi `setAiMarkup` → `setAiCreditMarkup` và tham số sang tên mới. Loại bỏ cache Tenant dạng cũ bằng phiên bản key mới cho findById và findByOwner, giữ tag invalidation theo id và owner. Test ghi rồi đọc qua cả hai đường, kể cả khi cache cũ đã có dữ liệu.
- [x] **0.4 · Giá hiển thị và trừ phí.** Đổi đọc/ghi trong `packages/business/src/ai-platform/credential-service.ts`, ánh xạ `tenant.aiCreditMarkupBps` sang `markupBps` trong `packages/business/src/ai-platform/runtime.ts` và truyền cùng giá trị vào displayCreditPrice trong `packages/business/src/ai-platform/workspace-service.ts`. Cập nhật import giới hạn trong `packages/business/src/ai-platform/pricing.ts`. So sánh giá và số milli-credit trước/sau cho cùng usage, gồm tenant đặt 0 bps và reseller được miễn phí.
- [x] **0.5 · Builder.** Cập nhật import và đổi `AI_MARKUP_PERCENT_MAX` → `AI_CREDIT_MARKUP_PERCENT_MAX` trong `apps/builder/src/features/ai-platform/schema/action.ts` và `apps/builder/src/features/ai-platform/components/providers/markup-card.tsx`. Kiểm tra `apps/builder/src/features/ai-platform/actions/save-markup.action.ts` vẫn chuyển 45,25% thành 4525 bps đúng một lần. Giữ hợp đồng DTO chung `markupPercent`, `markupBps` và public creditPrice. Rà các nơi serialize nguyên Tenant, kể cả kiểu suy ra từ Drizzle, để phát hiện client phụ thuộc tên cũ.
- [x] **0.6 · Test và tài liệu.** Đổi raw SQL, mock, fixture và assertion trong `packages/database/__tests__/integration/ai-platform.test.ts`, `packages/database/__tests__/platform-ai-partials.test.ts` và các file `packages/business/__tests__/ai-platform-credential-service.test.ts`, `packages/business/__tests__/ai-platform-embedding-availability.test.ts`, `packages/business/__tests__/ai-platform-runtime.test.ts`, `packages/business/__tests__/ai-platform-workspace-service.test.ts`. Cập nhật `docs/ai-platform.md` và tham chiếu hiện hành trong `AGENTS.md`, đồng bộ mirror theo quy ước repo. Giữ tên cũ trong tài liệu lịch sử khi mô tả trạng thái trước đổi tên.

**A · Khóa các trường hợp sai giá và thiếu số đo**

1. [x] Tạo `packages/business/src/ai-platform/pricing-policy.ts` với quy tắc thuần theo provider, providerModel thực gửi, capability và usage mà adapter hỗ trợ. Dùng chung trong `packages/business/src/ai-platform/price-suggestion-service.ts` và `packages/business/src/ai-platform/credential-service.ts` cho cả models và disabledModels. Kiểm tra lại trong `packages/business/src/ai-platform/runtime.ts` trước dispatch. Phân biệt giá 0 hợp lệ, thiếu giá và thiếu usage. Test payload tự gửi, model đã lưu và model tùy chỉnh. Model lỗi chỉ ảnh hưởng capability liên quan.
2. [x] Trong `packages/business/src/ai-platform/price-suggestion-service.ts`, bỏ giả định output của mọi model type=image là output ảnh. Với Gemini 3.1 Flash Image, khi nguồn chỉ có 0.50/3, trả pricing=null kèm lý do thiếu giá ảnh, loại khỏi Check all. Trong `apps/builder/src/features/ai-platform/components/providers/price-suggestions-dialog.tsx` hiện lý do và nguồn. Kiểm tra cấu hình đã lưu theo từng chủ key, đánh dấu cần duyệt, tránh ghi đè giá thủ công. Giá trị 3 tự nó chưa chứng minh nguồn giá.
3. [ ] Kiểm tra `packages/ai/src/server/platform/image.ts` và metadata do adapter thực trả. Nếu tách được số lượng, tính output ảnh × 60 và text/thinking × 3 theo fixture, kiểm tra tổng và tránh cộng lặp. Nếu chỉ có tổng, tạm chặn tự áp giá hỗn hợp. Cho phép perCall đã xác nhận khi số lượng và kích thước ảnh cố định. Nếu cần sửa đường gọi SDK để lấy chi tiết, kiểm chứng cả generate/edit trước khi bật. Nghiệm thu 747 token ảnh thu 58.266 credit với markup 30%, chưa tính input.
4. [ ] Tại `packages/ai/src/server/platform/embedding.ts` và `packages/ai/src/server/embedding-model.ts`, kiểm tra usage.tokens và metadata gốc single/batch. Nếu thiếu, thử bộ đếm tương thích model với fixture chuẩn, đo latency và chi phí phụ. Chỉ bật đường tính token khi kết quả đáng tin cậy. Nếu chưa có, cảnh báo admin và chặn kích hoạt mới cho lượt trả phí. Với cấu hình cũ, báo rõ đường chưa đo được trước dispatch, tránh tự ngắt toàn bộ provider. Kiểm tra BYOK, chủ key miễn phí, kích thước 1536, 10.000 token × 0.15 cho 1.950 credit ở 30%.
5. [x] Trong `packages/business/src/ai-platform/credit-service.ts` và `packages/business/src/ai-platform/usage-service.ts`, phân biệt thiếu số đo bất ngờ sau call với lượt miễn phí. Ghi sự kiện cần đối soát, cảnh báo theo model và bảo toàn kết quả thành công. Tạm thời dùng log có cấu trúc trước D. Không suy diễn thời lượng, số token hay tự truy thu. Test một chỉ số bị thiếu, giá 0 có chủ ý và lỗi provider.

**B · GPT Transcribe tính theo thời lượng**

6. [x] Mở rộng union Zod tại `packages/database/src/partials/platform-ai.ts` với `{ type: "perMinute", microUsdPerMinute: 4500 }` cho ví dụ 0.0045 USD/phút. Kiểm tra số nguyên không âm và trần rõ ràng. Trong `packages/business/src/ai-platform/credential-service.ts`, kiểm tra đơn vị cả khi lưu và bật lại, đọc được mảng trộn 4 kiểu. Kiểm thử credential cũ trước khi mở ghi kiểu mới.
7. [x] Dùng lại audioDurationMs đã chuẩn hóa trong `packages/ai/src/server/platform/speech.ts` ở giai đoạn 0. Nếu hai nguồn khác nhau, dùng số provider báo và ghi chênh lệch. Kiểm tra số âm, thiếu, NaN, vô hạn, giây lẻ và số 0. Tách nhánh STT khỏi OpenAI TTS đang dùng perCall. Xác minh `packages/ai/src/server/platform/middleware.ts` chuyển số đo tới charge đúng một lần.
8. [x] Mở rộng usage và displayCreditPrice tại `packages/business/src/ai-platform/pricing.ts`. Tách công thức dùng tử/mẫu bigint để tránh mất phần lẻ trước khi cộng markup. Trong `packages/business/src/ai-platform/credit-service.ts`, dùng cùng kết quả cho quota và daily. Giữ kiểm thử hồi quy token, embedding, perCall, lượt miễn phí và markup bằng 0.

   - milliCredit = ceil(audioDurationMs × microUsdPerMinute × (10000 + markupBps) / (60000 × 10000)).
   - costMicroUsd báo cáo = ceil(audioDurationMs × microUsdPerMinute / 60000). Tính độc lập với credit.
   - 1 credit = 0.001 USD. Phân bổ theo thời lượng provider báo, xác minh quy tắc làm tròn thời lượng của provider trước rollout.

9. [x] Mở rộng giá bán public trước UI tại `apps/builder/src/features/ai-platform/schema/public.ts`, `apps/builder/src/features/ai-platform/api/public.ts`, `apps/builder/src/features/ai-platform/lib/workspace-status.ts` và `packages/business/src/ai-platform/workspace-service.ts`. Test GET/PATCH trả credit/phút, kiểm tra OpenAPI và client bằng workflow cli-mcp-docs.
10. [x] Trong `packages/business/src/ai-platform/openai-price-source.ts`, chuyển referenceRate perMinute thành giá áp dụng cho gpt-transcribe đã xác minh. Kiểm tra `packages/business/src/ai-platform/price-suggestion-types.ts`. GPT-4o Transcribe có đủ giá token và usage tương ứng thì ưu tiên audio input + text output. Ước tính theo phút trong cùng dòng chỉ hiển thị tham khảo. Kiểm tra các dòng chỉ có ký tự, thiếu output và sai mã.
11. [x] Trong `apps/builder/src/features/ai-platform/lib/price-preview.ts`, `apps/builder/src/features/ai-platform/components/providers/model-pricing-table.tsx` và `apps/builder/src/features/ai-platform/components/providers/price-suggestions-dialog.tsx`, bổ sung một ô USD/phút và ví dụ 60 giây. Check all chọn dòng đủ điều kiện có thay đổi. Dòng đổi đơn vị phải được chọn rõ ràng. Apply chỉ cập nhật draft, Save mới lưu. Hiện đơn vị từng dòng nếu nhóm có nhiều kiểu. Test Cancel, reload, model tắt, giá cũ, giá trùng và giữ mặc định.
12. [x] Bổ sung credit/phút tại `apps/builder/src/features/ai-platform/components/ai-platform-model-select.tsx` và `apps/builder/src/features/ai-platform/components/ai-platform-integration-card.tsx`. Cập nhật `apps/builder/messages/en.json`, `apps/builder/messages/vi.json` và các locale còn lại. So sánh UI với API và credit thực trừ cho cùng một fixture.

**C · Chuẩn hóa giá theo provider**

13. [x] Tách ánh xạ mã dùng chung từ `packages/ai/src/server/factory.ts` sang module thuần có thể dùng ở cả báo giá và runtime, ví dụ `packages/business/src/ai-platform/provider-model-id.ts` (mới), export qua `packages/business/src/ai-platform/client.ts`. Rà phụ thuộc để tránh vòng import. Trong `packages/business/src/ai-platform/suggested-models.ts`, thay gợi ý deprecated sau khi xác minh đích. Giữ ID flow cũ, yêu cầu duyệt lại giá khi đổi providerModel. Test alias, model tùy chỉnh, tên trùng, override chưa lưu và Edge instrumentation.
14. [x] Mở rộng `packages/business/src/ai-platform/price-suggestion-types.ts` và `packages/business/src/ai-platform/price-suggestion-service.ts` để phân biệt nguồn, fetchedAt, hiệu lực, đơn vị và điều kiện. Dùng ky chung, giới hạn URL, 15 giây và 16 MiB. Kiểm tra cấu trúc bằng Zod. Chỉ cache dữ liệu nguồn công khai nếu cần, ánh xạ theo scope sau cache. Test nguồn thiếu, quá hạn, đổi định dạng và lỗi mạng.
15. [x] Trong `packages/ai/src/server/platform/middleware.ts` và `packages/business/src/ai-platform/pricing.ts`, chuẩn hóa chi tiết usage để ước tính cost có điều kiện theo bảng dưới. Giá khách trả dựa trên chính sách đã lưu. Đề xuất chạy đối chiếu song song trước khi cho admin chọn giá biến thiên. Khi thiếu dữ liệu xác minh, hiện giá tham khảo và lý do. Kiểm thử tổng từng thành phần bằng tổng usage, tránh tính trùng reasoning/cache.

| Provider | Quy tắc và fixture bắt buộc |
|---|---|
| OpenAI | GPT-5.4 kiểm tra hai phía và đúng mốc 272K theo quy tắc chính thức. Mini/Nano kiểm tra giá thường và cache. Sunburst/Flare gộp text + image theo image input, output riêng. Speech token gộp text + audio theo audio input. Ada chỉ input. |
| Gemini | Đối chiếu 3.5 Flash được định tuyến sang 3.6, SKU và thời điểm thay đổi giá. Tách Flash-Lite, Image và Embedding theo A. |
| Claude | Sonnet 4.6 và Haiku 4.5 tách input thường, cache read, cache write 5 phút/1 giờ và output. Khi thiếu TTL, đánh dấu phần chưa xác định. |
| DeepSeek | Flash phân biệt hit/miss và khung giờ theo UTC, ngày thường, cuối tuần, lễ Trung Quốc. Kiểm thử biên 01, 04, 06 và 10 giờ. Nếu thiếu lịch đáng tin cậy, chỉ hiển thị các mức để duyệt. |

**D · Đối soát và chống thu trùng**

16. [x] Trong `packages/database/src/repositories/user-quota/repository.ts` và `packages/business/src/ai-platform/credit-service.ts` xử lý rõ kết quả UPDATE rỗng. Thử tình huống quota biến mất sau bước kiểm tra. Đo số dư âm khi nhiều run đồng thời, thống nhất ngưỡng cảnh báo trước khi thiết kế giữ trước credit.
17. **Đã loại khỏi phạm vi.** Nếu duyệt sổ đối soát, tạo `packages/database/src/schema/platform-ai-charge.ts` và `packages/database/src/repositories/platform-ai-charge/repository.ts`. Ghi mã call trước dispatch, trạng thái, phiên bản giá, usage tối thiểu và kết quả debit. Kết hợp nhận quyền xử lý một call với tăng quota trong một transaction. Đồng bộ Daily theo call đã ghi, có cơ chế replay idempotent. Test hai tiến trình ghi cùng mã, mất kết nối sau commit và lỗi ghi Daily.
18. [x] Trong `packages/business/src/ai-platform/usage-service.ts`, `packages/database/src/repositories/platform-ai-usage/repository.ts` và `docs/ai-platform.md`, phân biệt credit đã thu, cost ước tính và lượt chờ đối soát. Xác minh tổng theo tenant, ngày, workspace và model khớp với các call hợp lệ. Chốt thời hạn giữ, phân quyền và purge trước khi lưu dữ liệu mới.

## Data Flow

- **Trigger** — Admin hoặc reseller mở Provider prices. Builder truyền scope do server xác định và mã draft đã kiểm tra đến service. Service ghép model với giá, trả trạng thái có thể áp dụng và lý do.
- **Builder** — Check all → Apply → Save models → kiểm tra chính sách → lưu trong transaction có khóa theo chủ key → invalidation → đọc lại. API workspace và UI lấy cùng giá bán.
- **Queue/Event** — Job hiện hữu mang workspace và tham chiếu model. Giá, markup và key lấy từ grant phía server. A–C dùng hợp đồng job hiện tại.
- **Worker** — Resolve grant → kiểm tra điều kiện model và số dư → gọi SDK → chuẩn hóa số đo → tính phí theo cấu hình tại đầu run → cộng quota → ghi Daily.
- **Persistence** — Chủ workspace chịu phí, chủ reseller đủ điều kiện miễn credit vẫn ghi cost. UserQuota là nguồn số dư duy nhất. D lưu dấu vết trong log để đối soát.
- **Output và quan sát** — UI hiển thị đơn vị và nguyên nhân khóa. Theo dõi tỷ lệ thiếu usage, giá không khớp đơn vị, sai lệch cost, charge thất bại, duplicate và quota âm theo provider/model.

## Data Model Changes (if any)

**Giai đoạn 0 · Kiểm kê trước khi dọn DB dev ngày 19/12/2026**

| Migration | Kết quả kiểm tra | Quyết định |
|---|---|---|
| `20261214034322_user_quota_ai_credit` | Đã có trong origin/main, commit 2434a4e173, PR #1928. Thêm aiCreditLimit và aiCreditUsed vào UserQuota. | Giữ nguyên SQL và snapshot, coi là tiền đề dùng chung. |
| `20261217043838_ai_platform` | Commit 64e91450ae trên nhánh local. DB dev đã chạy. | Nhập phần khởi tạo vào bản 19/12. Sau kiểm chứng, loại cả SQL và snapshot thư mục 17/12 khỏi thay đổi cuối. |
| `20261219000026_platform_ai_prices_before_key` | Chỉ còn trong sổ migration dev. | Đối soát secret nullable, disabledModels và defaultModels theo trạng thái cuối. |
| `20261219022439_platform_ai_removed_models` | Chỉ còn trong sổ dev. Cột removedModels vẫn tồn tại trên máy. | Không thêm cột cũ vào schema chuẩn. Giữ dữ liệu dev tới khi duyệt xử lý riêng. |
| `20261219051738_platform_ai_models` | Thư mục local chưa được Git theo dõi, đã chạy trên dev. Thêm catalog, điều chỉnh credential. | Đổi thành `20261219051738_ai_platform` và gộp thành migration duy nhất của tính năng. Đưa đủ migration.sql và snapshot.json vào thay đổi cuối khi thực hiện. |

**Cách tạo bản gộp cho repo**

1. Xác minh lại trạng thái chưa phát hành và nhánh đích trước khi sửa. Mốc rà soát là origin/main local `a49a3a0ec`. Nhánh đích đã có hai migration riêng `20261217015937_add_zalo_personal_proxy_retry` và `20261217071426_ai_handover_bot_pause_duration`. Giữ tên 19/12 vì thứ tự sau cả hai. Nếu main có migration mới hơn, kiểm tra lại thứ tự và snapshot trước khi hợp nhất. Nếu phát hiện môi trường dùng chung đã áp dụng, dừng phương án gộp và dùng migration tiến riêng.
2. Trên bản làm việc cách ly đã mang đủ thay đổi schema local, lấy baseline trước hai migration AI Platform, theo nhánh đang làm việc. Khi tích hợp nhánh đích, rà lại các migration độc lập của nhánh đó. Sinh SQL và snapshot từ schema đích bằng Drizzle, dùng tên đích đã chọn. Soát các parent của snapshot theo DAG thực tế. Snapshot 19/12 hiện trỏ vào 17/12, còn 17/12 có hai parent. Không giữ tham chiếu đến node đã loại, không nối JSON hay chỉ thay prevIds. Soát diff chỉ chứa schema AI Platform.
3. Tạo PlatformAiProvider với secret nullable, isActive và defaultModels JSONB. PlatformAiModel chứa modelKey ổn định, providerModelId có thể sửa, retirementDate, suggestedDefaultFor, isEnabled, pricing JSONB, deletedAt và thứ tự. Model bật cần có giá hợp lệ. Hai bảng có FK userId đến User, unique riêng cho root và reseller. PlatformAiUsageDaily dùng modelKey trong khóa ghép và thêm audioDurationMs bigint mặc định 0.
4. Thêm embeddingModelKey vào AIFile và AIConversationSource, aiPlatformEnabled vào Workspace mặc định false và aiCreditMarkupBps vào Tenant mặc định 3000, CHECK 0–100000. Tên cột mới xuất hiện ngay trong ADD COLUMN. Không đưa RENAME, removedModels hoặc thao tác sửa sổ dev vào chuỗi SQL dùng cho cài mới.
5. Kiểm tra `pnpm --filter @chatbotx.io/database db:check` và `pnpm --filter @chatbotx.io/database db:check-drift`. Soát SQL thực, trình duyệt trước khi db:migrate. Nghiệm thu trên DB test trống và DB test từ baseline main. So sánh cột, default, CHECK, FK, index, chạy lại runner phải không còn migration AI Platform chờ. Chỉ gộp lịch sử migration của tính năng, không viết lại commit Git.

**Kiểm chứng giai đoạn 0**

- 406 test đạt ở database, business, AI, builder và worker. Typecheck đạt trên cả 5 workspace. Drizzle check, drift, kiểm tra invariant với Git index tạm và Ultracite trên 42 file liên quan đều đạt.
- Lệnh lint toàn repo dừng ở bước kiểm tra 15 lỗi tên và khai báo skill.

- Khởi tạo từ DB trống trên nhánh hiện tại với 376 migration. Runner nhận đúng một bản `20261219051738_ai_platform` và chạy lại thành công với cùng số bản ghi.
- Mô phỏng cấu trúc cũ với dữ liệu giả của root và hai reseller dùng cùng modelKey. Giá, trạng thái bật/tắt, key, model mặc định, mã provider, ngày nghỉ của model, markup và usage được giữ theo từng chủ sở hữu. Đối chiếu với bản khởi tạo mới cho kết quả khớp 38 cột, 13 index và 42 constraint của ba bảng AI và markup trên PostgreSQL 18.
- Đã chạy 26 test tích hợp về lưu cấu hình và xoay key, cùng 2 test đối chiếu giá trị mặc định trong DB. Cần kiểm tra lại snapshot khi kết hợp các migration độc lập trên nhánh đích.

**Kết quả dọn DB dev `chatbotx` ngày 19/12/2026**

- Đã sao lưu ba bảng AI Platform, Tenant và sổ Drizzle, khôi phục vào DB tạm và chạy thử trước khi áp dụng trên dev.
- Theo lựa chọn đã duyệt, đã xóa một key OpenAI và bảy model cũ. Ba bảng PlatformAiProvider, PlatformAiModel và PlatformAiUsageDaily đều trống. Tenant.aiCreditMarkupBps của root là 3000 (30%). Đã làm mới cache của root.
- Đã gộp bốn bản AI Platform trong sổ Drizzle thành `20261219051738_ai_platform`. Hash khớp SQL trong repo. Đã kiểm tra các dòng lịch sử khác và số dư quota. Service đọc được cả bốn provider, mỗi provider có 0 model và chưa có key.

- **A–B** — Mở rộng schema TypeScript/Zod của PlatformAiModel.pricing khi bổ sung perMinute. Thời lượng nằm riêng ở PlatformAiUsageDaily.audioDurationMs.
- **C** — Dùng metadata báo giá trong preview. Nếu chốt lưu quy tắc biến thiên, thiết kế version trong JSONB và cập nhật các bên đọc trước khi ghi. Giữ giá cũ đến khi chủ key xác nhận.
- **D đã loại trừ sổ riêng** — Đề xuất PlatformAiCharge có unique theo workspaceId + callId, index trạng thái/thời điểm và phạm vi purge. Chỉ lưu định danh, đơn vị, số lượng, cấu hình giá tối thiểu, cost, credit, trạng thái và thời điểm. Đăng ký schema tại `packages/database/src/schema/index.ts`, repository tại `packages/database/src/repositories/index.ts`, chính sách purge tại `packages/database/src/repositories/workspace-purge/tables.ts`. Nếu có quan hệ, thêm `packages/database/src/relations/platform-ai-charge.ts` (mới), import và spread tại `packages/database/src/relations/index.ts`. Kiểm tra type exports và index FK. Sinh `packages/database/drizzle/<timestamp>_platform_ai_charge/migration.sql` cùng snapshot, kiểm SQL và drift, xin phép riêng trước db:migrate. Bắt đầu ghi từ mốc kích hoạt, dữ liệu Daily cũ chỉ đủ cho báo cáo tổng hợp.
- **Redis/Kafka/ClickHouse** — Chưa cần hạ tầng mới. Cache giá công khai là tối ưu tùy tải.

## API Design (if applicable)

- **Public** — GET/PATCH /v1/ai-platform, aiPlatform.get và aiPlatform.update. Dùng `apps/builder/src/orpc.ts`, `apps/builder/src/routers/public.ts`, `apps/builder/src/routers/index.ts` đã đăng ký. PATCH tiếp tục nhận `{ enabled: boolean }`. Response bổ sung nhánh creditPrice `{ type: "perMinute", perMinute: 5.85 }` với fixture markup 30%. Chỉ trả giá bán. Kiểm tra tương thích union ở CLI/MCP/SDK trước mở ghi.
- **Admin** — Action Save nhận unit và giá qua `apps/builder/src/features/ai-platform/schema/action.ts`. Xác thực scope platform/reseller trên server. Từ chối đơn vị sai với lỗi dịch được, transaction giữ nguyên cấu hình cũ. Scope integrations và quyền ghi của token áp dụng cho API workspace.
- **HTTP** — Dùng ky, kiểm tra giới hạn dữ liệu và schema trước khi sử dụng. Từ chối tự áp giá không rõ đơn vị. Nếu D bổ sung thao tác công khai, mở rộng oRPC và tài liệu client trước UI.

## Reliability & Safety

- **Idempotency** — Tách retry ghi phí cùng callId với lần gọi provider mới. Mỗi tool step thành công là một call. Nếu sau này triển khai sổ riêng thì lưu bền callId trước dispatch, khóa theo invocation và thứ tự call, dùng lại khi replay. Khi chưa xác định provider đã xử lý hay chưa, chuyển sang đối soát thay vì gọi lại mù.
- **Retry** — Chỉ retry lỗi tạm thời có thể lặp an toàn, backoff giới hạn và jitter. Khi D có bản ghi bền mới tự động replay debit, dùng unique và chuyển trạng thái có điều kiện. Lỗi nghiệp vụ dừng tại nguồn. Nếu thêm job, khai báo payload trong @chatbotx.io/worker-config, dùng jobId xác định theo callId, guard owner bị khóa và kiểm thử giao lại ít nhất một lần.
- **Failure** — Lỗi provider hoặc stream hủy trước finish giữ chính sách không thu. Tách lỗi quota, lỗi Daily và thiếu usage. Cảnh báo khi thất bại lặp, log bằng pino với err qua normalizeError từ universal-error-normalizer và che dữ liệu nhạy cảm. Ghi workspaceId, conversationId khi có, action, reason, provider, model, callId. Loại bỏ key, prompt và file.
- **Concurrency** — A–C tiếp tục kiểm tra số dư đầu run, cho phép âm theo chính sách hiện hành. D phải kiểm chứng đồng thời và khả năng phục hồi. Giới hạn cứng là thay đổi riêng cần chốt.

## Verification Plan

| Kiểm thử | Kết quả bắt buộc |
|---|---|
| Đổi tên cột Tenant | So sánh cùng id với 0, 3000, 4525, 100000 bps trước/sau. Insert mới mặc định 3000. DB và Zod từ chối -1, 100001 và null. Chỉ còn tên cột và CHECK mới. |
| Đọc và ghi sau đổi tên | Save trên root và reseller, reload, kiểm tra cache, giá bán workspace, runtime worker và credit trừ khớp kết quả trước đổi tên. Tenant khác giữ giá riêng. |
| 0 / 1 / 30 / 59.9 / 60 / 61 / 300 giây | Ở 4500 micro-USD/phút, markup 30%, lần lượt 0 / 0.098 / 2.925 / 5.841 / 5.850 / 5.948 / 29.250 credit. 0 chỉ khi là số đo hợp lệ. |
| Duration thiếu, âm, NaN, hai nguồn khác nhau | Không biến dữ liệu lỗi thành số 0 hợp lệ. Ưu tiên nguồn billing hợp lệ. |
| Gợi ý và lưu | GPT Transcribe chọn được, Apply không bật model, Cancel không ghi, Save và reload đúng unit. PerCall cũ còn nguyên nếu bỏ chọn. |
| Giá hỗn hợp | Tách được ảnh và thinking thì so với tổng từng phần. Thiếu chi tiết thì chặn auto-apply. Test cache, alias, thời điểm và bậc giá theo ma trận C. |
| Phân quyền và quota | Root, reseller, chủ key, BYOK, read_only, thiếu credit, stream lỗi, nhiều workspace cùng owner. Không lộ giá vốn giữa scope. |
| D | Hai call hợp lệ cùng run trừ riêng. Trùng finish cùng stream chỉ trừ một lần. Đối soát lỗi Daily thủ công. |

- [x] Giai đoạn 0 chạy `rg -n 'aiMarkupBps|AiMarkup|AI_MARKUP_' apps packages scripts -g '!**/drizzle/**'` và xử lý mọi tham chiếu cũ trong code chạy, test và script. Chạy test platform-ai-partials, suite DB ai-platform trên DB test đã migrate có phê duyệt, test business/runtime và typecheck database, business, AI, builder, worker. Kiểm tra các tiến trình khác đọc toàn bộ Tenant.
- [ ] Bổ sung fixture ẩn danh trong các suite `packages/business/__tests__/ai-platform-openai-prices.test.ts`, `packages/business/__tests__/ai-platform-price-suggestions.test.ts`, `packages/business/__tests__/ai-platform-pricing.test.ts` và `packages/business/__tests__/ai-platform-credit-usage.test.ts`.
- [ ] Kiểm thử SDK ở `packages/ai/__tests__/platform-image-speech.test.ts`, `packages/ai/__tests__/platform-embedding.test.ts` và `packages/ai/__tests__/platform-middleware.test.ts`. Kiểm tra hợp đồng ở `apps/builder/__tests__/ai-platform-public.test.ts`, dialog ở `apps/builder/__tests__/ai-platform-price-dialog.test.tsx`, Save ở `apps/builder/__tests__/ai-platform-model-table.test.tsx`. D dùng `packages/database/__tests__/integration/ai-platform.test.ts` trên DB test tách biệt.
- [ ] Chạy pnpm lint, pnpm --filter builder lint, pnpm check:invariants, pnpm check-types:cold với filter cho từng workspace chạm tới. Chạy Vitest có VITEST_MAX_WORKERS=1 cho nhóm ai-platform của business và builder, platform- của AI, kiểm tra Edge và worker liên quan, coverage tối thiểu 80%, build builder. Ghi riêng lỗi baseline skill nếu còn.
- [ ] Trước merge rà Zod, ky, kiểu an toàn, tái sử dụng helper, hướng import, contract oRPC, quyền tenant, retry và dedupe. Đối chiếu fixture với dữ liệu usage/hóa đơn được phép sử dụng trước khi xác nhận khớp thực tế. 299 test của đợt review là mốc cũ, chưa xác nhận các thay đổi trong plan này.

## Risks / Edge Cases

- **Chuyển đổi dev** — RENAME khóa bảng. Tạm dừng công việc liên quan, giới hạn thời gian chờ khóa, đổi cả cột và CHECK trong cùng transaction có kiểm tra điều kiện. Cập nhật code đồng bộ, làm mới cache theo id và owner. Kiểm tra đọc/ghi root và reseller trước khi mở lại.
- **Quay lui giai đoạn 0** — Với DB dev, rollback transaction nếu chưa commit. Sau commit, dừng các bên sử dụng, phục hồi từ bản sao đã kiểm chứng, đối soát thay đổi phát sinh sau thời điểm sao lưu, khôi phục phiên bản code tương ứng và làm mới cache. Kiểm tra lại provider, giá model, trạng thái, markup, usage và sổ migration. Nếu thử trên DB mới, chuyển lại DB cũ trước khi phát sinh ghi mới. Bảo toàn thư mục migration local chưa được Git theo dõi trong bản sao trước khi gộp.
- **Tương thích** — Bản cũ parse lỗi một phần tử có thể trả [] cho cả mảng. Phát hành khả năng đọc tới mọi worker/builder/client trước khi mở ghi. Thử mảng hỗn hợp và rollback trên bản sao. Nếu cần quay lui, khóa ghi mới, dùng phiên bản còn đọc được perMinute, phục hồi riêng cấu hình ảnh hưởng từ bản trước đã duyệt rồi mới hạ phiên bản. Kiểm tra cả disabledModels và cache.
- **Giá có điều kiện** — Giữ quy tắc đã chốt cho input chung Image và Speech. Chênh lệch với hóa đơn do chính sách này phải đo riêng. Đơn giá công khai, mã đích hoặc SDK có thể đổi. Khi phát hiện bất thường, tạm dừng gợi ý tương ứng và yêu cầu xác minh.
- **Điểm cần duyệt** — A đề xuất chặn model trả phí khi biết chắc SDK không đo được usage. C đề xuất ghi nhận chênh lệch trước khi thay đổi giá bán. D cần thống nhất thời hạn giữ dữ liệu, xử lý số dư âm và phạm vi đối soát. Mỗi quyết định chỉ chặn phần phụ thuộc.
