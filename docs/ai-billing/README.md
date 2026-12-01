# AI billing và quota Credit

Tài liệu về platform key, token usage, cấu hình giá AI và quota Credit của ChatbotX.

## Bắt đầu từ đây

1. [Giải pháp tổng hợp (bản chốt)](./ai-billing-final.vi.md): quyết định, use case, flow. Mục 11 là phân chia công việc đợt đầu.
2. Kế hoạch triển khai đợt đầu, làm tuần tự trên nhánh `feat/platform-ai-providers`, release cùng đợt:
   - [Phần 1: admin bật/tắt provider, model và giá vốn](./plans/PLAN-ai-billing-part1-admin-config.md)
   - [Phần 2: lấy usage từ response provider và lưu để tính sau](./plans/PLAN-ai-billing-part2-usage-metering.md)

Các tài liệu bên dưới là nền kỹ thuật và tham khảo. Khi mâu thuẫn, **bản chốt ở mục 1 thắng**.

## Giải pháp đang đề xuất

- [Giải pháp tổng hợp (bản chốt)](./ai-billing-final.vi.md): markup 30% theo credential, khách mua trước Credit, use case và flow chạy. Đọc file này trước.

- [Cấu hình giá USD và quota Credit](./ai-pricing-usd-credit-quota.vi.md): phương án hiện tại, cập nhật ngày 04/12/2026. Chỉ áp dụng OpenAI, Gemini, Claude và DeepSeek khi dùng platform-managed key; quota theo gói user giống Bot messages. Không dùng ledger từng call: reserve trên Redis rồi true-up vào `UserQuota`, breakdown ở Daily. Admin chỉ nhập giá Input/Output bằng USD (Credit tự tính), các nhóm Chat/Embedding/Ảnh/STT/TTS hiển thị trên một trang. Có mục điểm khó khi lấy token usage, ảnh hưởng/lộ trình theo pha (bắt đầu bằng chế độ chỉ quan sát), tránh thu hai lần và các điểm chờ xác nhận. Chưa triển khai vào billing.
- [Usage và chi phí từ response provider](./ai-provider-response-cost.vi.md): khảo sát phạm vi rộng hơn, các trường usage, khả năng tính phí và giải pháp hỗ trợ nhiều model. Dùng làm tài liệu tham khảo kỹ thuật; phạm vi triển khai ưu tiên theo tài liệu USD/Credit ở trên.

## Cơ chế hiện tại và tài liệu trước đó

- [Platform AI providers](./ai-platform-providers.md): runbook cơ chế đang có, gồm key, allowlist model, phụ phí cố định/request, quota owner/reseller và Daily breakdown.
- [Platform AI message pricing](./ai-platform-message-pricing.md): đề xuất quy đổi sang AI messages trước đó, khác với giải pháp USD/Credit. Giữ để tham khảo lịch sử, không dùng các hệ số hoặc công thức trong tài liệu này làm cấu hình mặc định cho giải pháp mới.

## Các kế hoạch liên quan

- [Bỏ ledger từng call, dùng Daily breakdown](./plans/PLAN-platform-ai-usage-no-ledger.md): lý do thiết kế hiện tại, hiệu năng và đánh đổi độ chính xác số liệu.
- [Platform AI credential cho whitelabel](./plans/PLAN-platform-ai-credential-whitelabel.md): nguồn key owner/reseller và quy tắc bên chịu phí.

## Nghiên cứu hệ thống tương tự

- [Nghiên cứu usage, pricing và Credit ngày 04/12/2026](./research/2026-12-04-ai-billing-systems.vi.md): đối chiếu Voiceflow, Botpress, Chatbase, Relevance AI, LiteLLM, Langfuse và Stripe Billing bằng tài liệu chính thức; đề xuất áp dụng cho ChatbotX.

## Kiểm thử platform AI

Hướng dẫn chạy và báo cáo regression nằm cạnh công cụ tại [scripts/platform-ai](../../scripts/platform-ai/README.md).
