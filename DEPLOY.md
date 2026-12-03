# Đưa Cùng xem lên mạng (HTTPS + TURN)

Cần: một VPS Linux (1 vCPU / 1 GB là đủ cho vài phòng), một tên miền, Docker + Docker Compose.

## 1. DNS
Tạo hai bản ghi A trỏ về IP của VPS:
- `cungxem.example.com`  (web)
- `turn.example.com`     (TURN; nếu dùng Cloudflare thì để chế độ "DNS only", đừng bật proxy cam)

## 2. Mở cổng trên firewall của VPS
| Cổng | Giao thức | Dùng cho |
|---|---|---|
| 80, 443 | TCP | web + xin chứng chỉ HTTPS |
| 443 | UDP | HTTP/3 (không bắt buộc) |
| 3478 | TCP + UDP | TURN |
| 49160-49200 | UDP | TURN relay |

## 3. Chạy
```bash
git clone <repo> && cd CungXem        # hoặc upload thư mục này lên VPS
cp .env.example .env && nano .env     # điền 4 giá trị
docker compose up -d --build
docker compose logs -f caddy          # chờ thấy "certificate obtained"
```
Mở `https://cungxem.example.com`, đăng ký tài khoản là dùng được.

## 4. Kiểm tra TURN
Mở https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/ và nhập:
- URI: `turn:turn.example.com:3478`
- username/credential: lấy từ `https://cungxem.example.com/api/ice` (đăng nhập trước)

Bấm "Gather candidates": phải thấy dòng có `typ relay`. Không thấy thì thường là firewall chưa mở cổng, hoặc `PUBLIC_IP` sai.

## Lưu ý
- Dữ liệu (tài khoản, khóa cookie) nằm trong volume `appdata`. Sao lưu định kỳ: `docker run --rm -v cungxem_appdata:/d -v $PWD:/b alpine tar czf /b/backup.tgz -C /d .`
- Phòng chat lưu trong bộ nhớ, nên chỉ chạy **một** bản app (đừng scale nhiều replica) và khởi động lại sẽ làm mất trạng thái phòng (mọi người tự nối lại).
- Muốn TURN qua cổng 443/TLS cho mạng chặn gắt thì cần thêm chứng chỉ cho coturn; làm sau nếu cần.
