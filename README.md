# Ghi họp gọn

Web app chạy trên điện thoại: ghi âm cuộc họp (hoặc chọn video có sẵn), tự chụp hình khi khung hình thay đổi, bỏ khoảng lặng, chép lời tiếng Việt ngay trên máy bằng PhoWhisper, rồi xuất 1 file PDF (chữ + hình theo giờ) để đưa cho Claude.

## Quyền riêng tư
- Repo này chỉ chứa mã app. Không có bản ghi, hình hay nội dung họp nào ở đây.
- Bản ghi, hình và lời chép chỉ nằm trong bộ nhớ trình duyệt (IndexedDB) trên điện thoại.
- Trang có Content-Security-Policy chỉ cho kết nối tới Hugging Face và jsDelivr để tải mô hình và thư viện; không có máy chủ nào nhận dữ liệu họp.

Phông chữ Be Vietnam Pro (SIL Open Font License 1.1). pdf-lib và fontkit (MIT). Silero VAD v5 (MIT), tệp mô hình lấy từ gói @ricky0123/vad-web.
