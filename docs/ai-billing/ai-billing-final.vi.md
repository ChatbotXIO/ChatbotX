# AI billing: giải pháp tổng hợp (bản chốt)

Trạng thái: **đề xuất đã chốt với sếp, chưa triển khai**. Tổng hợp ngày 04/12/2026.

**Kế hoạch triển khai** chia hai phần, làm tuần tự trên nhánh `feat/platform-ai-providers`, release cùng một đợt (mục 11): [phần 1, cấu hình admin](./plans/PLAN-ai-billing-part1-admin-config.md) và [phần 2, lấy usage từ response](./plans/PLAN-ai-billing-part2-usage-metering.md).

Tài liệu này là bản tổng hợp cuối. Chi tiết kỹ thuật (lấy usage từ response, reserve/true-up, điều kiện bật trừ Credit) nằm ở [ai-pricing-usd-credit-quota.vi.md](./ai-pricing-usd-credit-quota.vi.md). Mockup giao diện: https://claude.ai/artifact/Ri6pBhTUgfuAu176HYcws6

## 1. Mục tiêu

Khi workspace dùng **platform-managed key** (key ChatbotX hoặc key của whitelabel), hệ thống trừ tiền khách theo mức dùng thật **cộng thêm markup** (mặc định 30%). Khách phải **mua trước** AI Credit mới dùng được.

Ví dụ: khách dùng key ChatbotX, giá vốn OpenAI là $100, markup 30% → khách bị trừ $130 = 130.000 Credit.

## 2. Các quyết định đã chốt

| # | Chủ đề | Quyết định |
|---|---|---|
| 1 | Phạm vi | OpenAI, Gemini, Claude, DeepSeek. Chỉ request dùng platform-managed key. Key riêng (BYOK) không bị tính |
| 2 | Nhóm tính phí | Mọi nhóm: Chat, Embedding, Ảnh, STT, TTS |
| 3 | Giá gốc | **Admin ChatbotX và whitelabel admin** đều tự nhập giá gốc (giá vốn) từng model |
| 4 | Markup | Đặt theo credential. Key ChatbotX mặc định 30%. Whitelabel tự đặt, cho phép 0% |
| 5 | Công thức | `Credit trừ = giá vốn USD × (1 + markup) ÷ 0,001` |
| 6 | Đơn vị hiển thị cho khách | **Credit** (1 Credit = $0,001). Khách không thấy giá vốn hay phần markup |
| 7 | Mua trước | Gói top-up **$100, $500, $1.000**, giá cố định, **không chiết khấu** gói lớn |
| 8 | Hết hạn | Top-up **không hết hạn** (giống Bot message). Phần Credit kèm gói reset theo chu kỳ |
| 9 | Hết Credit | Chặn trước khi gọi provider. Không cho nợ |
| 10 | Whitelabel | Tự cấu hình giá, tự thu tiền khách con, cấp Credit cho khách con. **ChatbotX không dính tiền phần AI**; Bot message vẫn trừ như cũ |
| 11 | Chủ key tự dùng | Whitelabel admin dùng key của mình trong workspace của mình: không thu Credit |
| 12 | Ledger từng call | Không cần. Dùng reserve trên Redis, true-up vào `UserQuota`, breakdown ở Daily |
| 13 | Cập nhật giá vốn | Nhập tay. Không provider nào có API giá chính thức (OpenAI, Anthropic xác nhận không có) |

## 3. Ba bên và ai nhận phần chênh

| Key | Người đặt giá gốc và markup | Người thu tiền khách | Phần chênh thuộc về | Charge mode | Trừ vào |
|---|---|---|---|---|---|
| Key ChatbotX | Super admin ChatbotX | ChatbotX | ChatbotX | `platform` | Pool và row của user |
| Key whitelabel, khách con dùng | Whitelabel admin | Whitelabel admin | Whitelabel admin | `subAccountOnly` | Chỉ row của khách con |
| Key whitelabel, whitelabel admin tự dùng | | | | `none` | Không thu |
| Key riêng (BYOK) | | | | Bỏ qua | Không thu |

## 4. Các setting

### 4.1. Admin ChatbotX (và whitelabel admin trên key của mình)

Màn: Cài đặt › AI Providers › credential.

| Setting | Mô tả |
|---|---|
| API key và nguồn | Chủ key, charge mode |
| **Markup %** | Theo credential. Mặc định 30%. Tối thiểu 0% |
| **Giá gốc từng model** | Mỗi model một dòng: bật/tắt, giá vốn Input, Output |
| Giá bán | Tự tính = giá gốc × (1 + markup). Chỉ đọc |
| Credit tương đương | Tự tính. Chỉ đọc |
| Ví dụ 1 call | Hiển thị Credit cho 1.000 token vào + 200 token ra (chỉ Chat) |
| Ngày cập nhật giá | Để biết giá có cũ không |

Đơn vị giá gốc theo nhóm:

| Nhóm | Ô nhập | Đơn vị |
|---|---|---|
| Chat | Input, Output | USD / 1M token (cache tính theo giá Input, reasoning nằm trong Output) |
| Embedding | Input | USD / 1M token |
| Ảnh | Input, Image input (tùy chọn), Output | USD / 1M token |
| Speech-to-Text | Giá / phút | USD / phút audio |
| Text-to-Speech | Giá / 1M ký tự | USD / 1M ký tự |

Quy tắc: model chưa bật hoặc chưa có giá thì **không dùng được** với platform key (không coi là miễn phí). Mỗi lần sửa giá hoặc markup, `priceVersion` tăng; chỉ áp cho call sau đó.

### 4.2. Whitelabel admin (thêm)

| Setting | Mô tả |
|---|---|
| Key AI của whitelabel | Khách con chỉ dùng được key này |
| Markup và giá gốc | Như mục 4.1 |
| Danh sách khách con | Credit còn lại, đã dùng tháng này, giá vốn tương ứng |
| **Cấp Credit** | Cấp tay cho khách con sau khi khách trả tiền cho whitelabel. Có ghi chú (số hóa đơn) |

### 4.3. Người dùng

| Hiển thị | Mô tả |
|---|---|
| Hạn mức gói | "Đã dùng 6.900 / 10.000 Credit", ngày reset |
| Credit top-up | Số Credit mua thêm còn lại |
| Mua Credit | Gói $100 = 100.000, $500 = 500.000, $1.000 = 1.000.000 Credit |
| Mức dùng | Theo model, số call, Credit đã trừ |
| Cảnh báo | Banner khi sắp hết; AI ngừng khi về 0 |

## 5. Use case

| # | Tình huống | Kết quả |
|---|---|---|
| UC1 | Khách ChatbotX mua gói $100 | Nhận 100.000 Credit, không hết hạn. Đủ cho khoảng $76,9 giá vốn provider (markup 30%) |
| UC2 | Khách ChatbotX dùng AI Agent trả lời | Mỗi call trừ `giá vốn × 1,3 ÷ 0,001` Credit |
| UC3 | Khách dùng $100 giá vốn OpenAI | Trừ 130.000 Credit ($130). ChatbotX giữ $30 |
| UC4 | Khách hết Credit | Call tiếp theo bị chặn trước khi gọi provider; AI Agent không trả lời |
| UC5 | Khách con whitelabel dùng AI | Chỉ dùng key của whitelabel. Trừ Credit theo markup của whitelabel. ChatbotX không thu tiền. Bot message vẫn trừ |
| UC6 | Whitelabel cấp Credit cho khách con | Sau khi khách trả tiền cho whitelabel, whitelabel cấp số Credit tương ứng |
| UC7 | Whitelabel tự dùng key của mình | Không thu Credit |
| UC8 | Khách dùng key riêng (BYOK) | Không kiểm tra, không trừ Credit |
| UC9 | Model chưa có giá hoặc chưa bật | Không dùng được với platform key |
| UC10 | Stream đứt, abort, thiếu usage | Giữ nguyên số đã reserve (đã trừ), ghi outcome `unknown` |
| UC11 | Provider trả lỗi ≥ 400 hoặc lỗi trước khi gửi | Hoàn toàn bộ reserve |
| UC12 | Admin đổi markup hoặc giá gốc | Chỉ áp cho call sau đó; `priceVersion` tăng; số liệu cũ không bị tính lại |
| UC13 | Sang chu kỳ mới | Reset phần Credit kèm gói. Top-up giữ nguyên |
| UC14 | Embedding, ảnh, STT, TTS | Tính theo đơn vị riêng (token, phút, ký tự) cùng công thức markup |

## 6. Flow chạy

### 6.1. Một call AI (platform key)

```mermaid
flowchart TD
    A["AI Agent gọi model"] --> B{"Nguồn key?"}
    B -->|"Key riêng BYOK"| Z["Bỏ qua Credit, gọi provider"]
    B -->|"Chủ key tự dùng: none"| Z
    B -->|"Key ChatbotX hoặc key whitelabel"| C{"Model bật và có giá gốc?"}
    C -->|"Không"| X["Chặn: model chưa có giá"]
    C -->|"Có"| D["Lấy markup của credential"]
    D --> E["Reserve: ước lượng Credit tối đa, đã gồm markup"]
    E --> F{"Đủ Credit trên Redis?"}
    F -->|"Không"| Y["Chặn trước khi gọi provider"]
    F -->|"Có"| G["Gọi provider bằng key platform"]
    G --> H{"Kết quả?"}
    H -->|"Lỗi 4xx/5xx hoặc lỗi trước khi gửi"| R["Hoàn toàn bộ reserve"]
    H -->|"Stream đứt hoặc thiếu usage"| U["Giữ reserve, outcome unknown"]
    H -->|"Thành công"| I["Tính Credit thực từ usage"]
    I --> J["True-up: chênh lệch so với reserve, một upsert vào UserQuota"]
    J --> K["Ghi Daily: costUsd, markup, creditCharged, priceVersion"]
```

### 6.2. Cách tính một call (ví dụ minh họa)

Giá gốc giả định: Input $0,75 và Output $4,50 / 1M token. Markup 30%. Call có 1.000 token vào, 200 token ra.

```text
① Giá vốn   = (1.000 × 0,75 + 200 × 4,50) ÷ 1.000.000 = $0,00165
② Giá bán   = ① × 1,3                                  = $0,002145
③ Credit trừ = ② ÷ 0,001                               = 2,145 Credit
Phần chênh   = ② − ①                                   = $0,000495 (thuộc chủ key)
```

### 6.3. Khách ChatbotX mua Credit

```mermaid
sequenceDiagram
    participant U as Khách
    participant B as Billing ChatbotX
    participant Q as UserQuota
    U->>B: Mua gói 100 USD
    B->>B: Thanh toán thành công, tạo TopUpGrant
    B->>Q: publishEntitlements cộng 100.000 vào aiCreditsLimit
    Q-->>U: Số dư Credit tăng, không hết hạn
```

### 6.4. Khách con whitelabel

```mermaid
sequenceDiagram
    participant K as Khách con
    participant W as Whitelabel admin
    participant Q as UserQuota của khách con
    K->>W: Trả tiền (hệ thống thanh toán của whitelabel)
    W->>Q: Cấp Credit cho khách con (admin UI hoặc public API)
    K->>Q: Dùng AI bằng key của whitelabel
    Q-->>K: Trừ Credit theo markup của whitelabel
    Note over W,Q: ChatbotX không thu tiền phần AI. Bot message vẫn trừ như cũ
```

### 6.5. Admin cấu hình

```mermaid
flowchart LR
    A["Chọn credential"] --> B["Nhập giá gốc từng model"]
    B --> C["Đặt markup, tối thiểu 0%"]
    C --> D["Hệ thống tính giá bán và Credit tương đương"]
    D --> E["Bật model"]
    E --> F["priceVersion tăng, áp cho call sau đó"]
```

## 7. Dữ liệu và lưu trữ

| Nơi lưu | Vai trò | Thay đổi |
|---|---|---|
| `UserQuota` | Nguồn Credit chính thức | Thêm cột Credit tổng, tháng, periodStart, top-up đã cấp (số nguyên có scale) |
| `PlatformAiModelPolicy` | Giá gốc từng model | Thêm cột giá và `priceVersion`; thay `deductionMessages` |
| Credential (bảng chứa credential) | Markup | Thêm `markupPercent` (số nguyên, ví dụ basis points) |
| `PlatformAiUsageDaily` | Breakdown theo ngày/credential/model | Thêm `costUsd`, `creditCharged`, `markupPercent`, `priceVersion`, token |
| `WorkspaceUsage` | Hiển thị theo workspace | Thêm Credit đã dùng, không cấp quota riêng |
| Log pino | Bằng chứng từng call | requestId, owner, workspace, credential, model, usage, Credit, outcome |
| Redis | Admit và bộ đếm nhanh | Live counter, không giữ bằng chứng duy nhất |

Margin của chủ key = `creditCharged ÷ 1.000 − costUsd`, lấy từ Daily. Daily là best effort (có thể thiếu hoặc trùng nhẹ); `UserQuota` mới là số đúng. Tên cột trên là dự kiến, chốt khi lập implementation plan.

## 8. Lộ trình theo pha

Mỗi pha độc lập và dừng lại được.

1. **Xác minh model/endpoint:** response có usage không, bảng giá, khả năng adapter cho Chat, Embedding, Ảnh.
2. **Chỉ quan sát:** đo usage ở `packages/ai`, tính Credit dự kiến, ghi vào Daily và log. Chưa trừ. Pha này giải quyết điểm khó nhất (lấy token usage); sai chỉ làm sai số liệu, chưa làm sai tiền. Đối chiếu với hóa đơn provider.
3. **Quota, giá, markup:** thêm quota và markup, admin UI, public API. Bật trừ Credit cho **Chat và Embedding** (reserve → true-up).
4. **Top-up và whitelabel:** gói mua, màn cấp Credit cho khách con.
5. **TTS và STT** theo đơn vị gốc (ký tự, phút).
6. **Ảnh** khi adapter giữ đủ breakdown token.

Cần thêm public API, CLI và MCP cho mọi thao tác (AGENTS.md invariant 23), migration chờ duyệt mới áp dụng, và viết lại các test của usage-service và quota-enforcement.

## 9. Điểm khó và rủi ro

| Điểm | Ghi chú |
|---|---|
| **Lấy token usage** | Lớp fetch hiện tại chỉ thấy header, không đọc body. Phải nối usage từ middleware AI SDK về handle admission. Chat (stream, tool loop, fallback) khó nhất |
| Khách có thể thấy markup | Hiển thị Credit giúp che, nhưng Credit quy đổi cố định $0,001 nên khách vẫn có thể tự tính |
| Giá gốc nhập tay | Provider đổi giá mà không nhập lại thì margin lệch mà không báo. Nên có ngày cập nhật và cảnh báo giá cũ |
| Thu hai lần | Mỗi request chỉ chịu một cơ chế thu AI. Model chuyển sang Credit thì phụ phí `deductionMessages` của model đó bị thay thế |
| Đối chiếu hóa đơn | Daily không đủ cho hóa đơn chính xác từng call. Hiện chưa cần |

## 10. Điểm cần xác nhận trước khi lập implementation plan

1. **Thứ tự dùng Credit gói và top-up.** Mockup giả định dùng Credit kèm gói trước, hết mới trừ top-up. Nhưng cơ chế Bot message hiện tại kiểm tra **đồng thời** trần tổng và trần tháng. Cần xác nhận: khi hết hạn mức tháng của gói, top-up có dùng tiếp được không? (Nếu trần tháng vẫn chặn thì top-up mất tác dụng.)
2. **Gói, top-up và thanh toán nằm ở billing portal riêng (repo private), không có trong repo này.** Repo này chỉ có cột `UserQuota`, hợp đồng queue `publishEntitlements` và các route proxy `/portal/api/checkout`, `/portal/api/top-ups`, `/portal/api/billing/webhook` ([next.config.ts](../../apps/builder/next.config.ts)). Muốn bán AI Credit phải sửa cả portal (sản phẩm top-up, trường quota gói, ánh xạ vào `publishEntitlements`). Chưa xác minh được `TopUpGrant` có cột hết hạn hay không.
3. **Tên model trong repo** (ví dụ "GPT-6.2 Astra") có thể chưa có trong nguồn giá công cộng; admin phải tự nhập giá.
4. **Hết Credit:** có cần cảnh báo sớm (ngưỡng %) hay chỉ banner khi sắp hết.
5. **Cấp Credit cho khách con** bản đầu làm tay. Thanh toán tự động cho khách con để sau.

## 11. Phân chia công việc đợt đầu

Đợt đầu gồm hai phần, làm tuần tự và release cùng nhau. Nền là nhánh `feat/platform-ai-providers`, vì code platform AI (credential, policy, admission, usage) chưa có trên `main`; nhánh này vào `main` ở đợt release. Hai phần dùng chung một migration (chỉ sinh SQL, chờ duyệt mới áp dụng).

| Phần | Nội dung | Plan |
|---|---|---|
| 1 | Admin bật/tắt provider, bật/tắt model, nhập giá vốn từng model | [PLAN-ai-billing-part1-admin-config.md](./plans/PLAN-ai-billing-part1-admin-config.md) |
| 2 | Lấy token input/output và giá trị cần thiết từ response provider, lưu cộng dồn theo ngày kèm giá vốn lúc call, chỉ quan sát | [PLAN-ai-billing-part2-usage-metering.md](./plans/PLAN-ai-billing-part2-usage-metering.md) |

Tương ứng pha 1 và 2 của mục 8. Đợt đầu **không** gồm: markup, quy đổi và trừ Credit, top-up và billing portal, whitelabel cấp Credit, màn hình người dùng.

Hiện trạng code cần biết:

- **Bật/tắt provider đã có** (`PlatformAiCredential.enabled`). **Bật/tắt model hiện là có hay không có dòng** trong `PlatformAiModelPolicy`, nên phần 1 thêm cột `enabled` để tắt model mà vẫn giữ giá.
- Nhánh feat hiện có **ledger từng call** (`PlatformAiUsage`); [plan no-ledger](./plans/PLAN-platform-ai-usage-no-ledger.md) đề xuất bỏ nhưng chưa có trên nhánh. Phần 2 dùng bảng riêng nên không phụ thuộc kết quả đó.
- Cơ chế `deductionMessages` (phụ phí bot message cố định) vẫn chạy nguyên trong đợt này.
- Sửa policy là quản trị platform, thuộc danh mục miễn trừ public API của invariant 23.
