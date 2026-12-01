# Cấu hình giá AI bằng USD và quản lý quota bằng Credit

Trạng thái: giải pháp đề xuất, chưa triển khai vào billing hiện tại. Cập nhật lần cuối **04/12/2026**.

> Tài liệu nền kỹ thuật. **Bản chốt là [ai-billing-final.vi.md](./ai-billing-final.vi.md)**; kế hoạch đợt đầu ở [phần 1](./plans/PLAN-ai-billing-part1-admin-config.md) và [phần 2](./plans/PLAN-ai-billing-part2-usage-metering.md). Chỗ nào còn gọi giá admin nhập là "giá bán", đọc là **giá vốn** (markup cộng thêm theo credential). Phần "không dùng ledger" bên dưới là đề xuất chưa có trên nhánh; phần 2 không phụ thuộc nó.

Phạm vi triển khai gồm **Chat, Embedding, Ảnh và Audio**, làm theo pha (mục 8). Bằng chứng so sánh hệ thống ở [báo cáo nghiên cứu](./research/2026-12-04-ai-billing-systems.vi.md).

## Quyết định cập nhật 04/12/2026

Các điểm dưới đây thay thế những phần cũ mâu thuẫn trong bản trước.

1. **Không dùng ledger từng call.** Bỏ ba bảng đề xuất trước đó (`AiUsageAttempt`, `AiModelPriceVersion`, `AiCreditConversionVersion`). Lý do: [plan no-ledger](./plans/PLAN-platform-ai-usage-no-ledger.md) đã bỏ ledger vì ghi DB mỗi call, khóa row quota và dữ liệu tăng không giới hạn. Credit đi theo cùng đường: **reserve trên Redis → true-up bằng một upsert vào `UserQuota`**; breakdown vào `PlatformAiUsageDaily`; bằng chứng từng call là log pino có cấu trúc.
2. **Giá lưu ở `PlatformAiModelPolicy`**, thay cho `deductionMessages` cố định, kèm `priceVersion` tăng mỗi lần admin sửa. Tỷ lệ USD/Credit là hằng số trong code, không có bảng version riêng.
3. **Admin chỉ nhập Input/Output bằng USD**, không có cột Cache (token cache tính theo giá Input). Credit tương đương là cột tự tính, chỉ đọc. Các nhóm model hiển thị trên **một trang**, không chia tab. Chỉ có cách tính theo giá mới: không có công tắc "cố định / call" ở từng model (mục 2).
4. **Thiếu usage, abort hoặc stream đứt:** giữ nguyên số đã reserve, coi như đã trừ, gắn outcome `unknown` trong Daily. Không để trạng thái pending kéo dài trên số dư.
5. **Làm theo pha, bắt đầu bằng chế độ chỉ quan sát** (mục 8). Điểm khó nhất là lấy token usage từ response (mục 6).
6. **Chờ xác nhận:** Audio dùng đơn vị gốc (STT theo phút, TTS theo ký tự) và ô "Image input" tùy chọn (mục 10).

## Quyết định bổ sung: markup và mua trước (chốt theo yêu cầu của sếp)

Phần này **thay thế** mọi chỗ bên dưới nói giá admin nhập là "giá bán" hoặc quota là hạn mức tháng thuần.

1. **Giá admin nhập là giá vốn provider** (USD / 1M token, /phút, /1M ký tự). Giá bán không nhập tay mà tính từ giá vốn và markup.
2. **Markup đặt theo credential** (`markupPercent`, lưu số nguyên basis points, 30% = 3000), áp cho **mọi nhóm**: Chat, Embedding, Ảnh, STT, TTS. Tối thiểu 0%.

   ```text
   Credit trừ = giá vốn USD × (1 + markup) / 0,001
   ```

   Ví dụ: giá vốn OpenAI $100, markup 30% → trừ $130 = 130.000 Credit. Phần chênh $30 là của bên sở hữu key.
3. **Ai đặt markup, ai nhận phần chênh:**

   | Key | Người đặt giá vốn và markup | Người nhận phần chênh | Charge mode |
   | --- | --- | --- | --- |
   | Key ChatbotX | Super admin (mặc định 30%) | ChatbotX | `platform` |
   | Key của whitelabel admin | Whitelabel admin | Whitelabel admin | `subAccountOnly` |
   | Whitelabel admin dùng key của mình | | Không thu | `none` |

4. **ChatbotX không dính tiền của khách con whitelabel.** Khách con dùng key của whitelabel, trả tiền cho whitelabel bằng hệ thống thanh toán của whitelabel; whitelabel admin cấp Credit cho khách con. ChatbotX chỉ trừ **Bot message** như hiện tại.
5. **Mua trước giống Bot message:** top-up Credit mua một lần, **không hết hạn**, cộng vào trần tổng `aiCreditsLimit` (tái sử dụng `TopUpGrant` và `publishEntitlements`, cột hiển thị `aiCreditsTopUpGranted`). Gói có thể kèm hạn mức tháng `monthlyAiCredits*`, reset mỗi chu kỳ, phần dư không cộng dồn. Hết cả hai thì chặn trước khi gọi provider, không cho nợ.
6. **Giá gói top-up cố định, không giảm theo số lượng** (giảm từ khoảng 23% là hết margin 30%). Gói mẫu: $10 = 10.000 Credit, $50 = 50.000, $200 = 200.000. Markup áp lúc trừ, không áp lúc bán gói.
7. **Không cần ledger từng call** (không cần hóa đơn chính xác theo call). Daily lưu thêm `costUsd`, Credit đã thu và `markupPercent` đã áp để báo cáo margin.
8. **Đổi markup chỉ áp cho call sau đó**; mỗi lần đổi tăng `priceVersion`.
10. **Phía khách hiển thị bằng Credit** (chốt), không hiển thị USD. Số dư, hạn mức gói và mức dùng đều là Credit (đã gồm markup, không hiện giá vốn hay phần markup). Gói top-up bán bằng USD nhưng khách nhận Credit theo tỷ lệ 1 Credit = $0,001, ví dụ mua $100 được 100.000 Credit. Gói mẫu theo yêu cầu: $100, $500, $1.000, giá cố định, **không chiết khấu** gói lớn (chốt). Top-up **không hết hạn** (chốt, giống Bot message); chỉ phần Credit kèm gói reset theo chu kỳ. Whitelabel admin tự đặt markup, cho phép 0% (chốt). Cả admin ChatbotX lẫn whitelabel admin đều nhập giá gốc từng model, rồi markup mới được cộng vào.
9. **Bản đầu:** whitelabel admin cấp Credit cho khách con bằng tay (admin UI + public API theo invariant 23). Thanh toán tự động cho khách con là mở rộng sau.

## Phạm vi áp dụng

- Bốn provider: **OpenAI, Gemini, Claude, DeepSeek**.
- Cơ chế giá USD → AI Credit chỉ xét các request dùng **platform-managed key**, được runtime xác định bằng `credentialSource = "platform"`; không lấy cờ do client gửi làm căn cứ thu phí.
- Request dùng key riêng của workspace (`credentialSource = "workspace"`, BYOK) không bị kiểm tra hoặc trừ AI Credit theo cơ chế này. Các gate và phí gửi tin hiện có vẫn áp dụng độc lập.
- Muse, OpenRouter, OpenAI-compatible và AI Router/Decision nằm ngoài phạm vi triển khai này.
- Platform-managed key có thể là key ChatbotX hoặc key owner/reseller. Trước khi trừ Credit vẫn phải dùng grant đã resolve và quy tắc `chargeModeFor`; không coi mọi key được platform quản lý đều có cùng bên chịu phí.

## 1. Phương án sử dụng

**Admin cấu hình đơn giá bằng USD; khách hàng xem quota, mua thêm và sử dụng AI Credit.** Hệ thống tự quy đổi phí của từng request sang Credit để khấu trừ.

- Setting dùng cùng đơn vị bảng giá provider để dễ nhập và đối chiếu.
- Quota dùng một đơn vị AI Credit chung cho các model và tính năng thuộc phạm vi platform key.
- Số Credit tương đương trong setting là thông tin tự tính, không nhập riêng.
- Một Credit không tương đương một số token provider cố định; số token dùng được phụ thuộc model, loại input/output và giá cấu hình.

## 2. Cấu hình giá trên admin

Màn hình sửa key của provider (cùng chỗ nhập API key hiện nay). Mockup tham khảo: bảng giá OpenAI, các nhóm xếp dọc trên một trang.

```text
Provider → Nhóm → Model → Đơn giá USD
```

Mỗi nhóm một bảng riêng. Mỗi dòng gồm: công tắc **Bật**, **Model**, các ô giá USD, cột **Credit tương đương** (tự tính, chỉ đọc). Riêng bảng Chat có thêm cột "Ví dụ 1 call" (1.000 token input + 200 token output) để người duyệt thấy một call tốn bao nhiêu Credit.

| Nhóm | Ô admin nhập | Đơn vị | Ghi chú |
| --- | --- | --- | --- |
| Chat | Input, Output | USD / 1M token | Token cache tính theo giá Input; reasoning nằm trong Output, không cộng lặp |
| Embedding | Input | USD / 1M token | Tính cả lúc nạp knowledge và lúc tìm kiếm |
| Ảnh | Input (text), Image input (tùy chọn), Output (ảnh) | USD / 1M token | Image input chỉ dùng khi sửa ảnh; để trống = tính bằng giá Input |
| Speech-to-Text | Giá / phút | USD / phút audio | Theo thời lượng, làm tròn theo giây; gồm cả phiên âm cuộc gọi |
| Text-to-Speech | Giá / 1M ký tự | USD / 1M ký tự | Theo số ký tự của text gửi đi |

Quy tắc UI:

- Chỉ có **một cách tính** (theo giá USD). Không có công tắc "cố định / call" ở từng model. Model chưa nhập giá hoặc chưa bật thì không được dùng với platform key; không coi thiếu giá là miễn phí.
- Chỉ hiển thị nhóm/model mà project đã tích hợp, không suy rằng cả bốn provider đều có đủ các nhóm.
- Nếu một model STT/TTS về sau tính theo token, dòng đó dùng bộ ô Input/Output như Chat.
- Ví dụ Chat: Input $0,75 và Output $4,50 / 1M token tương đương 0,75 và 4,5 Credit mỗi 1K token. Các giá trong tài liệu này chỉ để minh họa.

Triển khai đầy đủ các nhóm, với điều kiện nghiệm thu metering/định giá/settlement riêng cho từng model/capability. Nhóm được hỗ trợ không có nghĩa mọi model trong nhóm đều đủ dữ liệu; không tự bật thu Credit chỉ vì có tên trong catalog.

## 3. Quy đổi USD sang Credit

```text
1 AI Credit = $0,001 theo bảng giá bán ChatbotX
```

Đây là tỷ lệ định mức nội bộ, cố định trong code lúc ra mắt để user dễ hiểu số dư. Giá bán gói Credit, khuyến mãi và chính sách thương mại cấu hình riêng. Không cho sửa tỷ lệ theo từng model; giá khác nhau giữa các model thể hiện ở bảng giá USD. Nếu sau này đổi tỷ lệ thì cần quyết định riêng về số dư hiện có, không đổi ngầm.

```text
Phí USD = tổng (lượng sử dụng × đơn giá USD theo đơn vị tương ứng)
Credit cần trừ = phí USD / 0,001
```

Ví dụ Chat với 1.000 input token và 200 output token, giá Input $0,75 và Output $4,50 / 1M token:

```text
Phí input  = 1.000 × $0,75 / 1.000.000 = $0,00075
Phí output =   200 × $4,50 / 1.000.000 = $0,0009
Tổng phí   = $0,00165
Credit cần trừ = $0,00165 / $0,001 = 1,65 Credits
```

Credit giữ phần lẻ (lưu thành số nguyên có scale, ví dụ micro-credit), không làm tròn lên 1 cho mỗi call nhỏ. Với ảnh, giữ token gốc và breakdown modality khi response cung cấp, không đổi một ảnh thành token giả. STT/TTS tính từ thời lượng/ký tự đo được, là đơn vị gốc, không phải token provider trả.

## 4. Giá vốn và giá bán

| Loại giá | Mục đích | Quyền thay đổi |
| --- | --- | --- |
| Giá vốn provider (nhập ở admin) | Cơ sở tính phí và đối soát; ghi `costUsd` vào Daily | Người quản lý đúng phạm vi đặt giá |
| Markup theo credential | Cộng thêm vào giá vốn để ra giá bán (xem phần "Quyết định bổ sung") | Chủ credential: super admin hoặc whitelabel admin |
| Giá bán = giá vốn × (1 + markup) | Số Credit trừ của khách | Tự tính, không nhập tay |

Bản đầu cập nhật giá thủ công. Mỗi lần admin sửa giá, `priceVersion` của dòng policy tăng; Daily lưu `priceVersion` đã áp dụng nên số liệu lịch sử không bị tính lại. Đồng bộ giá tự động, markup tự động hoặc bám giá vốn là mở rộng sau, cần chính sách rõ ràng.

## 5. Quota và khấu trừ

### 5.1. Quota theo gói user, giống Bot messages

Basecode hiện lưu quota ở [UserQuota](../../packages/database/src/schema/enterprise/user-quota.ts), theo user/owner và pool tenant. [WorkspaceUsageService](../../packages/business/src/workspace-usage/service.ts) thống kê sử dụng theo workspace, chưa có metric AI Credit. Do đó **cần thêm quota AI Credit, nhưng không tạo ví Credit độc lập cho mỗi workspace**.

**AI Credit là chỉ tiêu trong gói của user, cùng cơ chế quota tổng/tháng như Bot messages hiện tại.** Các workspace của cùng owner dùng chung quota phù hợp scope.

| Cấp | Dữ liệu và hành vi |
| --- | --- |
| Gói user | Khai báo quota AI Credit tổng và quota AI Credit mỗi chu kỳ; bổ sung vào các đường cấp/sync entitlement, trial và top-up tương ứng |
| Owner/pool | Nguồn quota AI Credit chính thức, mở rộng qua UserQuotaService; gồm giới hạn tổng/tháng và lượng đã dùng |
| Workspace | Ghi nhận Credit phát sinh, thống kê theo model/nhóm/tính năng; không có quota riêng |

Các field quota dự kiến, tên cần thống nhất khi triển khai:

```text
aiCreditsLimit / aiCreditsUsed
monthlyAiCreditsLimit / monthlyAiCreditsUsed
monthlyAiCreditsPeriodStart
```

Lưu Credit bằng số nguyên có scale (bigint), không sao chép nguyên kiểu integer đếm message. Hai giới hạn tổng và tháng là hai điều kiện kiểm tra đồng thời, không phải hai ví cộng lại. Giữ cách hiểu quota hữu hạn/unlimited, chu kỳ billing và reset như Bot messages. Top-up tăng quyền sử dụng tổng theo cơ chế entitlement, không tự bỏ qua trần tháng. Khi sync lại gói phải giữ quyền top-up đã cấp và không reset usage ngoài quy tắc chu kỳ.

Ví dụ gói user có 10.000 Credits/tháng và đủ quota tổng. Workspace A dùng 300, B dùng 200 thì user đã dùng 500, còn tối đa 9.500 trong tháng. Sang chu kỳ mới chỉ reset bộ đếm tháng, không reset lượng dùng tổng.

Không cộng lại số dùng workspace vào owner lần thứ hai. WorkspaceUsage phục vụ báo cáo, không cấp số dư riêng. Không tạo bảng số dư cạnh tranh với UserQuota.

Giữ các mode bên chịu phí từ [usage-service.ts](../../packages/business/src/ai-platform-credential/usage-service.ts): key ChatbotX dùng phạm vi platform (pool + row); key reseller cho khách con chỉ thu row khách con, không chạm pool của reseller; owner dùng chính key owner theo mode `none` hiện tại không bị thu phụ phí. Đổi các quy tắc này cần quyết định riêng.

### 5.2. Luồng khấu trừ: reserve rồi true-up, không ledger

```text
Xác định provider và nguồn key từ runtime
  → BYOK hoặc ngoài phạm vi: bỏ qua AI Credit
  → platform-managed key: kiểm tra grant, model đã bật + có giá, charge mode
  → mode none: không thu Credit
  → ước lượng Credit tối đa của call (reserve)
  → admit trên Redis (atomic, từng level pool → row, tổng + tháng) với count = reserve
  → gọi provider
  → nhận usage thực tế → tính Credit thực
  → true-up: delta = thực − reserve, một upsert vào UserQuota (delta âm = hoàn lại)
  → ghi breakdown vào Redis, flush vào Daily mỗi phút
```

- Hạ tầng tái sử dụng: Lua `admitWithinLimit` với `count`/`headroom`, `admitSurcharge`/`releaseSurcharge`, handle trong bộ nhớ có cờ `done` để `settle`/`release` gọi lần hai không có tác dụng, `upsertDailyCounts` và job flush.
- Không khóa row `UserQuota` và không ghi DB riêng cho từng call.
- **Ước lượng reserve (chat):** input ước lượng + giới hạn output của call × giá. Nếu không xác định được giới hạn output thì dùng mức trần theo model; không xác định được mức giữ thì từ chối trước khi gửi. Quy tắc chi tiết chốt ở implementation plan, kèm kiểm thử gần hết quota để tránh từ chối oan.
- **Thực tế vượt reserve:** phần chênh được trừ thêm, cho phép vượt trần trong phạm vi nhỏ; quota đủ cho call tiếp theo sẽ tự chặn.
- **Thiếu usage, abort, stream đứt, process chết:** giữ số đã reserve (đã trừ lúc admit), outcome `unknown` trong Daily. Provider thường vẫn tính tiền các trường hợp này. Recovery không gọi lại AI để tìm usage.
- **Lỗi trước khi request rời process hoặc provider trả ≥ 400:** hoàn toàn bộ reserve, như cơ chế hiện tại.
- Retry thực sự gửi request mới thì có admission riêng. Callback hoặc job giao lại không trừ lần nữa nhờ handle idempotent.
- Chuyển đổi: một request chỉ chịu một cơ chế thu AI. Khi model chuyển sang Credit, phụ phí `deductionMessages` của model đó bị thay thế, không trừ cả hai (mục 8.3). Phí bot message khi gửi tin vẫn độc lập.
- Tool loop, fallback, embedding tìm kiếm, tóm tắt ghi nhận theo từng HTTP call và gắn về tính năng nguồn trong Daily.
- Tính toán dùng số nguyên scale; giữ phần lẻ.

## 6. Thu usage: điểm khó chính

Admission hiện chạy ở lớp fetch bọc SDK ([platform-model.ts](../../packages/ai/src/server/platform-model.ts)): mỗi HTTP request được admit trước khi gửi, và `settle` chạy ngay khi nhận header 2xx. **Body của response không bao giờ được đọc ở lớp này.** Token usage nằm trong body (hoặc sự kiện cuối của stream), nên tính theo token đòi hỏi:

- Lấy usage từ middleware model của AI SDK (generate và sự kiện finish của stream) tại [factory.ts](../../packages/ai/src/server/factory.ts) và [embedding-model.ts](../../packages/ai/src/server/embedding-model.ts), rồi **nối về handle admission đã mở ở lớp fetch**. Hai lớp này hiện tách rời; cần một cơ chế gắn handle theo request (ví dụ context theo call) và chọn đúng một nguồn ghi nhận cho mỗi attempt, không vừa trừ theo từng step vừa trừ theo tổng.
- Không buffer toàn bộ stream, không làm chậm text đến khách.
- Embedding chạy một request cho mỗi chunk: true-up từng request, không làm tròn lên cho từng chunk.

Cấu trúc usage chuẩn hóa của AI SDK: `inputTokens`, `inputTokenDetails.{noCacheTokens, cacheReadTokens, cacheWriteTokens}`, `outputTokens`, `outputTokenDetails.{textTokens, reasoningTokens}`, `totalTokens`, `raw`. Middleware cấp model nhận cấu trúc provider thấp hơn nên cần ánh xạ về một contract billing riêng có Zod validation. Giữ `null` khi không biết, không ép thành 0. Tổng input/output và các thành phần cache/reasoning là các biểu diễn bao hàm nhau; do bỏ cột Cache, tính `inputTokens` theo giá Input và `outputTokens` (đã gồm reasoning) theo giá Output, không cộng các thành phần chi tiết.

Theo nhóm:

| Nhóm | Nguồn lượng dùng | Mức khó |
| --- | --- | --- |
| Chat | Usage trong response/stream, qua middleware | Cao nhất (stream, tool loop, fallback) |
| Embedding | Token input adapter trả về; app hiện bỏ đi, cần giữ lại | Trung bình |
| Ảnh | Token và breakdown modality; SDK có thể chỉ giữ tổng, cần bổ sung adapter nếu thiếu | Trung bình đến cao |
| STT | Thời lượng audio đo từ file trước khi gửi | Thấp |
| TTS | Số ký tự của text gửi đi, biết trước khi gửi | Thấp |

Không suy token tính phí từ độ dài transcript, thời lượng hoặc byte audio khi chạy kiểu token. Với STT/TTS dùng đơn vị gốc, đơn vị là thời lượng/ký tự và được ghi rõ là đơn vị gốc, không gọi là token provider. Không lưu API key, prompt, nội dung chat hoặc transcript vào dữ liệu phí.

## 7. Lưu dữ liệu

Không có bảng ledger từng call. Nơi lưu:

| Nơi lưu | Vai trò | Thay đổi |
| --- | --- | --- |
| `UserQuota` | Nguồn quota chính thức | Thêm cột AI Credit tổng/tháng/periodStart (bigint scale) |
| `PlatformAiModelPolicy` | Giá USD theo model/capability của credential | Thêm cột giá và `priceVersion`; sửa CHECK `deduction >= 1` và schema Zod tương ứng |
| `PlatformAiUsageDaily` | Breakdown theo ngày/credential/model/capability | Thêm cột token (input/output), Credit và `priceVersion`; vẫn cập nhật qua Redis `HINCRBY` + flush mỗi phút |
| `WorkspaceUsage` | Hiển thị sử dụng của workspace | Thêm Credit đã dùng; không cấp quota riêng |
| Log pino có cấu trúc | Bằng chứng từng call | `requestId`, owner, workspace, credential, model, usage, Credit, `priceVersion`, outcome |
| Redis | Admit và bộ đếm nhanh | Live counter quota; không giữ bằng chứng duy nhất |

Đánh đổi: Daily vẫn là best effort (có thể thiếu vài call khi crash trước khi settle, hiếm khi đếm trùng một batch); `UserQuota` mới là số đúng. Cách này đủ cho quota và báo cáo, **chưa đủ nếu sản phẩm cần hóa đơn chính xác từng call cho khách**. Khi đó phải quay lại ledger có retention, partition theo `workspaceId` và thiết kế purge (xem `workspace-purge`); đó là quyết định riêng.

Dữ liệu workspace mới cần audit index/purge/retention. Migration chỉ sinh và kiểm tra SQL, chờ duyệt mới áp dụng.

## 8. Ảnh hưởng và lộ trình

### 8.1. Phần phải thay đổi

| Khu vực | Việc cần làm | Migration |
| --- | --- | --- |
| `UserQuota`, gói, trial, top-up, sync entitlement | Thêm quota AI Credit tổng/tháng (hơn 20 file đang nhắc `monthlyBotMessages`) | Có |
| `PlatformAiModelPolicy` + Zod + CHECK | Thay `deductionMessages` bằng cột giá | Có |
| `PlatformAiUsageDaily` | Thêm cột token/Credit/`priceVersion` | Có |
| `packages/ai` (fetch wrapper + middleware) | Nối usage về handle admission | Không |
| `usage-service.ts`, `quota-enforcement` | Reserve theo ước lượng và true-up thay trừ cố định | Không |
| Admin UI (`features/ai-providers`) | Bảng giá theo nhóm như mục 2 | Không |
| i18n | Chuỗi mới trong khoảng 20 file `messages/*.json` | Không |
| API công khai, CLI, MCP, docs | Đọc/ghi giá, quota Credit và usage (AGENTS.md invariant 23); chạy skill `cli-mcp-docs` | Không |
| UI user | Thanh AI Credits cạnh Bot messages; cột Credit theo workspace | Không |
| Tests | Viết lại test usage-service, quota-enforcement; thêm test Lua, true-up, replay | Không |

### 8.2. Các bước triển khai

1. **Ma trận model/endpoint:** xác minh response token usage, breakdown, bảng giá và khả năng adapter cho Chat/Embedding/Ảnh. Chốt đơn vị cho STT/TTS (mục 10).
2. **Chỉ quan sát:** thêm metering ở `packages/ai`, nối usage về handle, tính Credit dự kiến và ghi vào Daily và log. Chưa reserve/trừ AI Credit; cơ chế phụ phí hiện tại vẫn hoạt động. Bước này giải quyết phần khó nhất (lấy usage) mà sai chỉ làm sai số liệu, chưa làm sai tiền. Đối chiếu với hóa đơn provider và giải thích chênh lệch với giá bán.
3. **Quota và bảng giá:** thêm quota AI Credit vào gói/`UserQuota`, thêm giá vào policy, admin UI, public API. Bật trừ Credit cho **Chat và Embedding** (reserve → true-up).
4. **TTS và STT** theo đơn vị gốc (ký tự, phút), không phụ thuộc usage trong response.
5. **Ảnh** khi adapter đã giữ đủ breakdown token.
6. Đồng bộ giá tự động và giá vốn vẫn là mở rộng độc lập sau.

Mỗi bước độc lập và dừng lại được. Chuyển từng model sang Credit bằng việc nhập giá cho model đó; model chưa chuyển vẫn theo cơ chế cũ cho đến khi được chuyển (xem 8.3).

### 8.3. Tránh thu hai lần khi chuyển đổi

Cần phân biệt chính sách cố định hiện tại và chính sách Credit theo khóa model/capability/credential. Tên field/mode cụ thể chốt khi lập implementation plan.

- Ở bước chỉ quan sát: ghi Credit dự kiến, không trừ quota; phụ phí cố định hiện tại vẫn thu.
- Khi một model chuyển sang Credit: thay phụ phí `deductionMessages` của request đó bằng quyết toán Credit; không trừ cả hai.
- Chế độ thu được xác định cho từng attempt; đổi setting giữa request không làm nó đi qua hai chế độ.
- Request đã chọn chế độ Credit gặp lỗi giá/usage/quota không tự rơi về phụ phí cố định để che lỗi.
- Phí bot message khi gửi tin vẫn độc lập.

### 8.4. Điều kiện trước khi bật khấu trừ Credit

- Model đã bật có giá và đơn vị rõ ràng; model thiếu giá không được xem là free.
- Token phải do response/provider event trả và có bảng giá tương ứng, với các model chạy kiểu token.
- Settlement idempotent: cùng một handle xử lý lại không tăng quota used lần nữa.
- Input/output/cache/reasoning không bị tính lặp.
- Có test request đồng thời gần hết quota: không đủ mức giữ thì chặn trước khi gọi provider.
- Có test timeout, abort, stream đứt, lỗi ghi usage và Redis lỗi (fallback đọc DB không khóa, log cảnh báo); recovery không gọi lại AI.
- Có test giới hạn tổng/tháng, rollover chu kỳ, sync gói/trial/top-up và các charge mode owner/reseller.
- Bảng Daily có thể thiếu hoặc trùng nhẹ nên không dùng làm bằng chứng khấu trừ duy nhất; số đúng ở `UserQuota`.

## 9. Khả thi của việc lấy token từ response

Đối chiếu ngày **04/12/2026**, chưa gọi request trả phí để kiểm chứng từng model:

| Nhóm/model trong project | Bằng chứng hiện có | Kết luận |
| --- | --- | --- |
| Chat bốn provider | Các adapter SDK chuẩn hóa token/cache/reasoning | Khả thi khi response có đủ usage |
| Embedding OpenAI/Gemini | Adapter trả token input; app hiện chỉ dùng vector | Khả thi, cần giữ usage thay vì bỏ đi |
| OpenAI GPT Image | API có input/output và chi tiết text/image; SDK giữ tổng và một phần metadata | Khả thi, cần giữ đủ breakdown khi tính giá |
| Gemini native image | SDK Google ánh xạ token và metadata về image result | Khả thi, cần lấy usageMetadata/modality thay vì chỉ ảnh |
| OpenAI STT | Có variant response token và variant duration; `whisper-1` trả duration usage | Không áp dụng một parser/công thức token cho mọi model; dùng thời lượng (mục 2) |
| OpenAI TTS hiện tại | SDK Speech dùng binary response, chưa có token usage chung | Dùng số ký tự, hoặc cần adapter/endpoint khác nếu muốn token |

Nguồn chính thức: [GPT Image response](https://developers.openai.com/api/reference/typescript/resources/images/methods/generate), [Gemini UsageMetadata](https://ai.google.dev/api/generate-content#UsageMetadata), [Transcription response variants](https://developers.openai.com/api/reference/typescript/resources/audio/subresources/transcriptions/methods/create), [Speech endpoint](https://developers.openai.com/api/reference/typescript/resources/audio/subresources/speech/methods/create).

Riêng `gpt-transcribe`: ví dụ API có response token, nhưng [model card hiện tại](https://developers.openai.com/api/docs/models/gpt-transcribe) niêm yết transcription theo phút. Không suy một bảng giá token chỉ từ việc có trường token; xác minh đúng model/endpoint và đơn vị tính trước khi chuyển sang token.

[Realtime response.done](https://developers.openai.com/api/reference/resources/realtime/server-events) có text/audio token usage cho response sinh audio. Đây là hướng kiểm tra nếu sau này muốn audio token-only; fetch wrapper HTTP hiện tại không bao phủ WebSocket/session nên cần tích hợp riêng với admission và thu usage cuối.

## 10. Điểm chờ xác nhận

0. **Đã chốt (xem "Quyết định bổ sung"):** markup 30% theo credential cho mọi nhóm, top-up không hết hạn, giá gói cố định, whitelabel tự thu tiền khách con, không cần ledger (điểm 3 bên dưới đã có đáp án: chưa cần). Đã xác nhận: whitelabel admin tự cấu hình giá vốn, markup và thu tiền khách con; ChatbotX vẫn đo và chặn Credit của khách con trong hệ thống nhưng không liên quan đến việc thu tiền phần AI quota (chỉ trừ Bot message như cũ).
1. **Audio:** chọn đơn vị gốc (STT theo phút, TTS theo ký tự) như tài liệu này đang ghi, hay giữ token-only (cần đổi model/endpoint, nặng hơn và chưa chắc có giá niêm yết dạng token). Tài liệu hiện theo hướng đơn vị gốc.
2. **Ảnh:** giữ ô "Image input" tùy chọn (chính xác cho lệnh sửa ảnh của GPT Image) hay bỏ (ảnh đầu vào tính theo giá Input, có thể thấp hơn giá vốn).
3. **Có cần hóa đơn chính xác từng call cho khách không.** Nếu có, cần ledger có retention (mục 7); nếu chỉ cần quota và báo cáo thì thiết kế hiện tại đủ.
4. **Quy tắc ước lượng reserve cho Chat** (mục 5.2), chốt ở implementation plan.

## 11. Tài liệu liên quan

- [Khả năng lấy usage và tính chi phí từ response của từng provider](./ai-provider-response-cost.vi.md).
- [Platform AI providers và cơ chế phụ phí hiện tại](./ai-platform-providers.md).
- [Bỏ ledger từng call, dùng Daily breakdown](./plans/PLAN-platform-ai-usage-no-ledger.md).
- [Nghiên cứu các hệ thống tương tự ngày 04/12/2026](./research/2026-12-04-ai-billing-systems.vi.md).
