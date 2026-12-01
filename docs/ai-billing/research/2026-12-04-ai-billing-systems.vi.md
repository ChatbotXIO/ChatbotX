# Nghiên cứu cách các hệ thống AI quản lý usage, giá và Credit

Ngày đối chiếu: **04/12/2026**.

## 1. Kết quả chính

Phương án ChatbotX đang đề xuất phù hợp với những cách đã có trong các hệ thống được khảo sát: đơn giá theo model và đơn vị sử dụng, Credit để quản lý quyền dùng, và báo cáo theo từng lần gọi/tác vụ.

Các hệ thống không dùng một định nghĩa Credit thống nhất. Cần tách ba lựa chọn:

1. **Credit theo request/model:** dễ dự báo một lượt gọi tốn bao nhiêu, nhưng không biểu diễn trực tiếp chi phí token thực tế.
2. **Credit theo lượng sử dụng:** quy đổi từ input/output, ảnh hoặc thời lượng; phù hợp yêu cầu quản lý giá USD của ChatbotX.
3. **Ngân sách USD:** theo dõi trực tiếp giá vốn hoặc spend; có thể làm nền cho quota Credit của sản phẩm.

Đối tượng khảo sát gồm bốn nền tảng agent/chatbot, LiteLLM cho gateway, Langfuse cho usage/cost tracking và Stripe cho lớp billing. Các kết luận về sản phẩm có nguồn ở từng mục; phần áp dụng cho ChatbotX là đề xuất, chưa phải thay đổi runtime.

## 2. So sánh các hệ thống

| Hệ thống | Cách tiếp cận được công bố | Phần có thể học cho ChatbotX |
| --- | --- | --- |
| Voiceflow | Credit dùng chung trong organization; bảng giá theo model, input/output và đơn vị voice | Quỹ user/owner dùng chung workspace; setting chia nhóm |
| Botpress | AI Spend theo chi phí LLM; tách khỏi quota message/event | Giữ AI Credit và Bot messages thành hai chỉ tiêu |
| Chatbase | Message credits phụ thuộc model và số request AI | Một lượt hội thoại có thể phát sinh nhiều lần tính usage |
| Relevance AI | Actions tách khỏi Vendor Credits; BYOK bỏ qua Vendor Credits | Phí nền tảng và phí model độc lập, rõ nguồn key |
| LiteLLM | Cost map, custom pricing, spend logs, budget reservation | Metering chung, giá là dữ liệu, admission trước request |
| Langfuse | Usage details và cost details theo observation | Giữ usage riêng với giá; cost thiếu không coi là miễn phí |
| Stripe Billing | Meter events, credit grants và ledger giao dịch | Dedupe event, bằng chứng cấp/trừ Credit và projection báo cáo |

Các hàng trên được giải thích và dẫn nguồn dưới đây. Tài liệu SaaS không công bố schema hoặc transaction nội bộ thì không suy đoán cách họ khóa hay lưu database.

## 3. Các nền tảng agent và chatbot

### 3.1. Voiceflow gần nhất với mô hình quota chia sẻ

Voiceflow cấp Credit theo plan và chia sẻ giữa các workspace của organization; có auto top-up. [Billing overview](https://www.voiceflow.com/docs/documentation/account-management/billing).

Bảng giá chia orchestration, LLM, Speech-to-Text và Text-to-Speech. LLM có cột input/output theo 1K token; STT theo phút, TTS theo ký tự. Không ép mọi tác vụ thành token gốc. [Credits pricing table](https://www.voiceflow.com/docs/documentation/account-management/billing/credits-pricing-table).

**Áp dụng đề xuất:** một quỹ AI Credit theo gói user; setting `provider → nhóm → model`. Dùng USD/1M token trong ChatbotX là lựa chọn giao diện của mình, không cần sao chép đơn vị 1K hoặc tỷ lệ Credit của Voiceflow.

### 3.2. Botpress tách chi phí AI khỏi số message

Botpress mô tả AI Spend là ngân sách cho sinh text, truy vấn knowledge và các hành động AI; tính theo cost, có log theo action. Quota Incoming Messages & Events là mục riêng. Scope workspace của Botpress khác quota owner dùng chung của ChatbotX. [Configure your workspace](https://www.botpress.com/docs/studio/get-started/configure-your-workspace/).

**Áp dụng đề xuất:** tiếp tục tách Bot messages và AI Credit. Hai khoản có mục đích khác nhau; AI chạy nền hoặc embedding vẫn có thể phát sinh usage dù không gửi tin.

### 3.3. Chatbase dùng Credit theo model và lượt gọi

Chatbase công bố mỗi request AI tiêu số message credits tùy model. Action có thể khiến một câu trả lời cần nhiều request. Credit gói reset theo tháng lịch; Credit auto-recharge có chính sách giữ lại khác. [Pricing FAQ](https://www.chatbase.co/pricing/).

**Áp dụng đề xuất:** phải ghi đủ tool loop/fallback thay vì chỉ đếm tin trả lời. Cách tính cố định theo model là một mô hình sản phẩm khác, không đáp ứng trực tiếp yêu cầu tính phí theo input/output thực tế. Không sao chép kỳ reset tháng lịch vào ChatbotX khi yêu cầu hiện tại là giống chu kỳ gói user đang có.

### 3.4. Relevance AI tách Actions và Vendor Credits

Relevance AI công bố việc tách phí công việc thành Actions và chi phí model thành Vendor Credits; BYOK có thể bỏ qua Vendor Credits. Đây là thay đổi so với mô hình Credit chung trước đó. [Bài giải thích chính thức](https://relevanceai.com/blog/splitting-the-bill-why-were-breaking-up-our-credit-system).

Terms hiện công bố Vendor Credits được tính at cost, không markup, và mô tả điều kiện duy trì hiệu lực khi subscription còn active. [Terms, phần fees](https://relevanceai.com/terms-and-conditions).

**Áp dụng đề xuất:** nguồn key phải quyết định có thu AI Credit hay không. Tỷ lệ markup là lựa chọn thương mại của ChatbotX; không lấy mức phần trăm trong FAQ cũ làm chính sách hiện hành của hệ thống khác.

## 4. Những cách triển khai kỹ thuật có thể tham khảo

### 4.1. LiteLLM quản lý giá tập trung bằng dữ liệu

LiteLLM dùng cost map theo model, với đơn giá USD cho token, cache, ảnh, giây, query hoặc ký tự. Usage từ response được nhân với rate tương ứng. Proxy lấy map từ GitHub lúc khởi động; có custom pricing để override. [Model Cost Map](https://docs.litellm.ai/docs/proxy/model_cost_map), [Custom pricing](https://docs.litellm.ai/docs/proxy/custom_pricing).

**Áp dụng đề xuất:** adapter theo nhóm API và calculator theo đơn vị có kiểu. Model mới cùng loại chỉ thêm dữ liệu catalog/rate; protocol hoặc loại giá mới vẫn cần code và test.

### 4.2. LiteLLM lưu request cost riêng với bộ đếm tổng

Spend Tracking công bố bảng `LiteLLM_SpendLogs` chứa token, spend USD, model và attribution user/team/key cùng metadata fallback. Đây là bằng chứng công khai về request log, khác một bảng chỉ giữ tổng theo ngày. [Spend Tracking](https://docs.litellm.ai/docs/proxy/cost_tracking).

**Áp dụng đề xuất:** `AiUsageAttempt` tối thiểu lưu lượng dùng, nguồn phát sinh và phép tính; quota chính thức vẫn ở `UserQuota`, Daily là projection. Bắt buộc thiết kế retention/dung lượng vì repo đã từng bỏ ledger lớn.

### 4.3. LiteLLM giữ ngân sách trước rồi thay bằng cost thực tế

Budget reservation ước tính input cộng giới hạn output, giữ ngân sách trước request và quyết toán khi có cost. Mặc định có thể cho chạy khi ngân sách còn lại thấp hơn estimate, nên vẫn có khả năng vượt trần. [Budget reservation](https://docs.litellm.ai/docs/proxy/budget_reservation).

Chế độ fail-closed siết điều kiện reserve và kiểm chứng spend; tài liệu chỉ rõ đánh đổi khả dụng khi Redis/database lỗi. [Fail-closed budgets](https://docs.litellm.ai/docs/proxy/fail_closed_budgets).

**Áp dụng đề xuất:** với AI Credit trả trước, chọn kiểm tra nghiêm ngặt: đủ mức giữ có kiểm soát mới gọi provider. Đây là đề xuất cho ChatbotX, không khẳng định mọi sản phẩm khảo sát đang dùng cùng chế độ. Timeout/abort chưa biết usage cần đối soát; không sao chép quy tắc zero cost cho mọi request lỗi.

### 4.4. Langfuse phân biệt usage, giá và cost lịch sử

Langfuse ghi `usage details` và `cost details` theo generation/embedding; có thể nhận cost trực tiếp hoặc tính từ usage và model definition. Cost được gửi lên được ưu tiên. Giá mới không tự thay cost của observation đã lưu. Model definition có scope và pricing tier. [Token & Cost Tracking](https://langfuse.com/docs/observability/features/token-and-cost-tracking).

Tài liệu cũng mô tả audit giá mặc định hằng ngày, đối chiếu nguồn chính thức rồi mở PR; bản self-host nhận default mới khi upgrade. `start date` trong matching được mô tả là thứ tự chọn definition, không phải đối chiếu trực tiếp với timestamp generation. Nguồn trên.

**Áp dụng đề xuất:** tách usage khỏi cost, lưu phiên bản/snapshot giá theo attempt. Không giả định chỉ thêm trường ngày là đã có engine định giá đúng lịch sử. Langfuse cost tracking không tự thay thế settlement quota của ChatbotX.

### 4.5. Thiếu usage không nên tự ước tính thành tiền đã xác nhận

Langfuse thông báo bỏ automatic tokenization ngày 06/11/2026 vì suy token từ text có thể sai với thinking/cache và che lỗi instrumentation. Vẫn có thể tính cost từ usage đã gửi hoặc nhận cost trực tiếp. [Changelog chính thức](https://langfuse.com/changelog/2026-11-06-retiring-tokenization).

LiteLLM công bố trường hợp thiếu rate có thể ghi `spend = 0` và cung cấp cảnh báo/metric để phát hiện. [Model Cost Map](https://docs.litellm.ai/docs/proxy/model_cost_map), [Spend Tracking](https://docs.litellm.ai/docs/proxy/cost_tracking).

**Áp dụng đề xuất:** dùng `unknownUsage`/`unpriced` rõ ràng thay vì xem missing là free. Số 0 chỉ dùng khi có đủ bằng chứng hoặc cấu hình free rõ ràng.

### 4.6. Stripe cho thấy usage event và Credit ledger là hai việc riêng

Stripe Billing ghi usage qua meter events có customer, value, timestamp; hỗ trợ gửi theo lần hoặc batch, xử lý aggregation bất đồng bộ và có identifier/idempotency key chống báo trùng. [Record usage](https://docs.stripe.com/billing/subscriptions/usage-based/recording-usage-api).

Credit grants là lớp riêng, có hiệu lực/hết hạn và giao dịch ledger append-only. Chúng được áp dụng theo quy trình invoice, không phải một API reserve quota AI thời gian thực của ứng dụng. [Billing credits](https://docs.stripe.com/billing/subscriptions/usage-based/billing-credits).

**Áp dụng đề xuất:** giữ event ID ổn định khi retry ghi nhận; báo cáo có thể cập nhật chậm nhưng admission phải dùng nguồn được thiết kế cho realtime. Không cần tích hợp Stripe Billing để áp dụng các nguyên tắc này, và không thêm bảng số dư cạnh tranh với UserQuota.

## 5. Đề xuất cụ thể cho ChatbotX sau nghiên cứu

Các lựa chọn sau là đề xuất tổng hợp cho basecode, không phải mô tả nội bộ của các nhà cung cấp:

| Yêu cầu đã thống nhất | Thiết kế đề xuất |
| --- | --- |
| OpenAI, Gemini, Claude, DeepSeek | Giới hạn eligibility ở runtime; catalog/gate hiện tại tiếp tục quyết định model được phép |
| Chỉ platform key | Kiểm tra credentialSource và grant/charge mode server-side; BYOK bỏ qua AI Credit |
| Setting dễ so với provider | Giá USD theo model/capability, có trường cache và đơn vị ảnh/audio phù hợp |
| Khách nhìn Credit | Tỷ lệ quy đổi có định nghĩa và phiên bản; không coi 1 Credit là số token cố định |
| Quota giống Bot messages | Mở rộng gói user, entitlement, UserQuota và reset tổng/tháng theo quy tắc hiện có |
| Nhiều workspace | Dùng chung quỹ đúng owner/pool; thống kê theo workspace, không cấp ví riêng |
| Phí theo tính năng | Gắn originFeature/operation vào attempt; cộng các attempt lá, không cộng tổng lần nữa |
| Tính phí đáng tin cậy | Giữ trước, usage thực tế, tính USD, quy đổi Credit, settlement idempotent |
| Giá thay đổi | Price source và giá bán riêng; version/snapshot, không cập nhật ngược phí lịch sử |

```text
Platform key + model được phép + quota đủ
  → reservation
  → gọi provider và thu usage
  → áp bảng giá USD đã xác định
  → quy đổi AI Credit
  → lưu bằng chứng và chốt quota một lần
  → cập nhật báo cáo workspace/ngày
```

### Dữ liệu nên phân biệt

1. **Usage gốc đã chuẩn hóa:** lượng dùng, loại đơn vị, provider/model và ID request khi có.
2. **Phép tính phí:** giá vốn khi xác định được, giá bán USD, phiên bản rule và tỷ lệ Credit.
3. **Trạng thái quyết toán:** reserve, settle/release/unknown, scope và chu kỳ quota.
4. **Projection báo cáo:** tổng theo workspace/model/tính năng/ngày, có thể rebuild từ nguồn bền phù hợp.

> **Cập nhật 04/12/2026:** giải pháp của project đã bỏ `AiUsageAttempt` và các bảng version riêng để giữ quyết định no-ledger; xem [tài liệu USD/Credit](../ai-pricing-usd-credit-quota.vi.md). Đoạn dưới là phân tích tại thời điểm nghiên cứu.

`AiUsageAttempt` là hướng thiết kế bằng chứng tối thiểu, không mặc nhiên là một transaction nặng cho mọi thao tác. Cần benchmark tải, định nghĩa retention và không giữ khóa quota owner khi đang chờ AI. Bảng Daily best effort hiện tại chỉ có số tổng, nên chưa đáp ứng khả năng replay/dedupe quyết toán Credit.

### Những điều không nên sao chép máy móc

- Không quy định 1 Credit bằng cùng số token cho mọi model.
- Không mặc định missing usage hoặc missing rate là miễn phí.
- Không cho token cache/reasoning được tính lặp với tổng đã bao gồm chúng.
- Không đổi giá bán mỗi khi nguồn giá vốn thay đổi nếu chưa định nghĩa cơ chế đó.
- Không sao chép rollover/reset từ hệ thống khác: yêu cầu của ChatbotX là theo Bot messages hiện tại.
- Không dùng dashboard quan sát hoặc invoice aggregator làm gate prepaid realtime.
- Không suy rằng tài liệu pricing công khai chứng minh schema, khóa và độ bền nội bộ của một SaaS.

## 6. Mức độ phù hợp và bước tiếp theo

**Gần yêu cầu sản phẩm nhất:** Voiceflow về Credit chia sẻ và bảng giá theo nhóm/model; Botpress và Relevance AI về tách phí sử dụng model với phí nền tảng.

**Gần yêu cầu kỹ thuật nhất:** LiteLLM về usage/rate/budget, Langfuse về attribution và giá lịch sử, Stripe về idempotent metering và bằng chứng giao dịch.

Không cần đưa cả các sản phẩm này vào dependency graph. Với phạm vi bốn provider và factory chung sẵn có, có thể triển khai native trong `packages/ai`, `packages/business` và `packages/database`, giữ `UserQuota` là nguồn quota chính thức.

Tài liệu giải pháp của project: [USD pricing và Credit quota](../ai-pricing-usd-credit-quota.vi.md). Báo cáo này bổ sung bằng chứng so sánh, không thay đổi phạm vi đã thống nhất và chưa triển khai billing.
