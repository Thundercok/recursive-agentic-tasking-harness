# Night Flow: chạy qua đêm không gọi model

## Mục tiêu

Người dùng chuẩn bị một flow gồm các bước xác định trước, chạy vào ban đêm và xem báo cáo vào sáng hôm sau. Trong lúc chạy, RAT không gọi bất kỳ model nào. Codex, Claude hay model khác có thể giúp soạn flow trước khi chạy; flow cũng có thể được viết hoàn toàn bằng tay.

Không thể chạy suy luận của model mà không dùng token. Model chạy local vẫn xử lý token. Cam kết của Night Flow là **0 lần gọi model trong quá trình chạy**, không phải suy luận miễn phí. Lệnh bên ngoài do người dùng tự thêm có thể có chi phí riêng; chế độ 0 token chỉ nhận các bước đã xác định không gọi model.

## Trải nghiệm

1. Người dùng chọn các dự án và một recipe, xem trước lệnh, thư mục, thời gian bắt đầu và điều kiện dừng.
2. RAT lưu kế hoạch và chờ đến giờ hoặc chạy ngay theo lựa chọn.
3. RAT chạy các bước theo thứ tự và điều kiện đã lưu; ví dụ format, lint, kiểm tra dự án.
4. Một bước lỗi thì lưu log, dừng nhánh đó; các nhánh độc lập có thể tiếp tục. Không tự gọi agent để sửa.
5. Buổi sáng, CLI và Web Desk hiển thị kết quả, thời gian, log và bước cần người dùng xử lý. Người dùng có thể chạy lại bước lỗi hoặc chủ động chuyển cho agent.

## Flow mẫu

| Bước | Điều kiện | Kết quả |
| --- | --- | --- |
| Format | Recipe và thư mục đã chọn | Ghi danh sách file đổi |
| Lint | Format thành công | Lưu mã thoát và log |
| Check | Lint thành công | Lưu kết quả kiểm tra |
| Báo cáo | Luôn chạy | Tổng hợp thành công, lỗi, bỏ qua |

Mặc định chạy trên bản sao của dự án khi recipe sửa file. Giữ bản sao có thay đổi để người dùng xem lại. Flow không tự gộp, đẩy hay gọi model. Recipe chỉ đọc có thể chạy trực tiếp trong thư mục dự án.

## Thiết kế

- **Định nghĩa flow:** lưu JSON có phiên bản, gồm dự án, recipe, bước, phụ thuộc, timeout, số dự án chạy song song và giờ bắt đầu. Recipe ánh xạ sang các thao tác xác định trước; truyền executable và danh sách đối số. Không nhận prompt để tự thực thi.
- **Bộ chạy độc lập:** thêm module `rat/night_flow.py`, không nhập engine hoặc adapter model. Mỗi bước chỉ trả về trạng thái, mã thoát, log và file thay đổi. Không dùng router hoặc vòng `go_on`.
- **Lưu tiến độ:** ghi trạng thái sau từng bước bằng ghi file nguyên tử. Mỗi lần chạy có ID riêng. Sau khi khởi động lại, đánh dấu bước đang dở là gián đoạn; chỉ tự chạy lại nếu recipe cho phép chạy lặp. Giữ kết quả hoàn tất để tránh chạy trùng.
- **Thời gian:** phiên bản đầu hỗ trợ chạy ngay và đặt giờ trên máy local. Bộ lập lịch cần tồn tại hoặc được hệ điều hành gọi khi đến giờ. Nếu máy ngủ, hiển thị rõ chính sách chạy bù hoặc bỏ qua; không giả định máy luôn thức.
- **Giới hạn:** timeout từng bước, giới hạn song song, tổng thời gian và dung lượng log. Hủy dừng tiến trình đang chạy và không khởi động bước mới. Không retry lỗi kiểm tra bằng agent.
- **Tích hợp:** tái sử dụng cách ghi kết quả của `rat/jobs.py` và `rat/verifier.py` khi phù hợp. `rat/across.py` đã có chạy lệnh trên nhiều dự án nhưng hiện có bước commit trên nhánh; Night Flow cần đường chạy riêng không tự commit. Không dùng cơ chế giao kết quả vào chat nếu nó có thể khởi động agent.
- **Giao diện:** thêm lệnh CLI xem trước, chạy, xem trạng thái, hủy và chạy lại; Web Desk đọc cùng dữ liệu. Tên lệnh đề xuất: `rat night preview`, `rat night run`, `rat night status`.

## Model tùy chọn

Codex, Claude và các lane khác chỉ tham gia ở bước soạn recipe hoặc xử lý lỗi khi người dùng chủ động yêu cầu. Đầu vào cho agent là mục tiêu, diff và phần log liên quan; kết quả đề xuất quay về để người dùng chọn. Không tự động chuyển lane, gọi lại, tóm tắt log bằng model hoặc sửa lỗi trong Night Flow.

## Nhánh hỗ trợ bằng model local

Giữ Night Flow ở chế độ không gọi model như trên. Thêm chế độ riêng **Local Assist** cho người dùng muốn RAT hỗ trợ trong đêm mà không dùng quota cloud. Chế độ này có token suy luận trên máy và phải báo số token đó.

- Tận dụng `rat/adapters/ollama.py`, `rat/tool_loop.py` và `RAT_LOCAL_MODEL`. RAT hiện có vòng gọi công cụ Ollama, triage và tóm tắt/handoff; cần đo chất lượng trên tác vụ thật trước khi giao việc dài.
- Đầu tiên giao việc nhỏ: phân loại log lỗi, tóm tắt thay đổi, chọn bước tiếp theo từ danh sách đã định và đề xuất bản sửa nhỏ. Kết quả kiểm tra do RAT chạy quyết định trạng thái; model không tự xác nhận thành công.
- Chạy local lần lượt, giới hạn thời gian, số bước, token và kích thước ngữ cảnh. Hết ngân sách hoặc không đủ bằng chứng thì lưu báo cáo chờ người dùng; không tự chuyển sang cloud.
- Khi cần hỗ trợ Codex/Claude, tạo một gói gồm mục tiêu, diff, log ngắn và kết luận local. Người dùng chọn gửi gói cho lane nào; ghi riêng chi phí local và cloud.
- Với M1 16 GB, bắt đầu so sánh Gemma 4 E4B Heretic và Nemotron 3.5 Bolt E4B Abliterated; thử Gemma 4 12B Heretic nếu cần. Model mặc định hiện tại có thể dùng làm mốc tùy chọn. Xem [nghiên cứu model local](../../local-model-research-2026-12-31.md). Kích thước tải không phải tổng RAM khi chạy; đo với ngữ cảnh và ứng dụng thực tế.

### Triển khai nhánh local

1. Tách chế độ `no-model` và `local-assist` trong định nghĩa flow; mặc định là `no-model`.
2. Nối local assist qua adapter Ollama hiện có; truyền giới hạn và ghi số token, thời gian, trạng thái. Giữ bước xác định trước độc lập với model.
3. Thử trên một bộ log và tác vụ nhỏ cố định: tỷ lệ hoàn thành, kết quả kiểm tra, thời gian, token, số lần cần người dùng. So với chạy chỉ bằng lệnh.
4. Hiển thị gói bàn giao và nút gửi cho agent do người dùng chọn. Không tự gọi cloud khi local thất bại.

## Thứ tự triển khai

1. Định nghĩa flow và recipe, kiểm tra cấu trúc, tạo màn xem trước.
2. Xây runner chạy một dự án, lưu trạng thái và báo cáo; tách hoàn toàn khỏi đường gọi model.
3. Thêm bản sao cho bước sửa file, chạy nhiều dự án có giới hạn, hủy và tiếp tục sau gián đoạn.
4. Thêm lịch chạy local và chính sách khi máy ngủ hoặc khởi động lại.
5. Nối CLI/Web Desk; thêm thao tác chuyển log lỗi sang lane người dùng chọn.

## Tiêu chí nghiệm thu

- Một flow hoàn tất và một flow lỗi đều không gọi adapter hay router model; bộ đếm lời gọi bằng 0.
- Có log, mã thoát và trạng thái cho từng bước; lỗi chặn bước phụ thuộc.
- Hủy hoặc khởi động lại không làm chạy trùng bước đã hoàn tất.
- Recipe sửa file giữ thay đổi để xem lại; không tự commit, merge hoặc push.
- Chỉ khi người dùng yêu cầu xử lý bằng model mới phát sinh lời gọi và ghi nhận token.
