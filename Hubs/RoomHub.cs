using System.Text.RegularExpressions;
using CungXem.Data;
using CungXem.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.SignalR;

namespace CungXem.Hubs;

[Authorize]
public partial class RoomHub(RoomStore store, UserManager<AppUser> users) : Hub
{
    private const string RoomKey = "room";

    [GeneratedRegex("^[A-Za-z0-9_-]{3,32}$")]
    private static partial Regex RoomIdRegex();

    [GeneratedRegex("^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$")]
    private static partial Regex DataUrlRegex();

    private static string Clean(string? s, int max, string fallback)
    {
        s = (s ?? "").Trim();
        if (s.Length == 0) return fallback;
        return s.Length > max ? s[..max] : s;
    }

    private (Room room, string id) Current()
    {
        if (Context.Items[RoomKey] is string id && store.TryGet(id) is { } room)
            return (room, id);
        throw new HubException("Bạn chưa vào phòng.");
    }

    private string MyName(Room room) =>
        room.Users.TryGetValue(Context.ConnectionId, out var n) ? n : "Ẩn danh";

    private Task BroadcastUsers(Room room, string id) =>
        Clients.Group(id).SendAsync("Users",
            room.Users.Select(u => new
            {
                id = u.Key,
                name = u.Value,
                avatar = room.Avatars.TryGetValue(u.Key, out var a) ? a : "",
                x = room.Positions.TryGetValue(u.Key, out var x) ? x : 0.5,
                mic = room.Mics.TryGetValue(u.Key, out var mic) && mic
            }).ToArray());

    // ---------- Vào phòng ----------
    public async Task<RoomSnapshot> Join(string roomId)
    {
        if (!RoomIdRegex().IsMatch(roomId ?? ""))
            throw new HubException("Mã phòng không hợp lệ.");

        // Tên và avatar lấy từ tài khoản đang đăng nhập
        var user = await users.GetUserAsync(Context.User!)
                   ?? throw new HubException("Bạn cần đăng nhập.");

        var room = store.GetOrCreate(roomId!);
        var display = Clean(user.DisplayName, 20, "Ẩn danh");

        // Mỗi tài khoản chỉ có MỘT nhân vật trong phòng: dọn các kết nối cũ của cùng tài khoản
        // (tải lại trang, đổi tab, rớt mạng mà server chưa kịp biết...).
        var userId = user.Id;
        double? keepX = null;
        foreach (var old in room.UserIds.Where(p => p.Value == userId && p.Key != Context.ConnectionId)
                                        .Select(p => p.Key).ToList())
        {
            if (room.Positions.TryGetValue(old, out var ox)) keepX = ox; // đứng lại chỗ cũ
            room.Remove(old);
            await Groups.RemoveFromGroupAsync(old, roomId!);
            await Clients.Client(old).SendAsync("Replaced");
        }

        room.Users[Context.ConnectionId] = display;
        room.UserIds[Context.ConnectionId] = userId;
        if (!string.IsNullOrEmpty(user.AvatarData))
            room.Avatars[Context.ConnectionId] = user.AvatarData;
        room.Positions[Context.ConnectionId] = keepX ?? 0.1 + Random.Shared.NextDouble() * 0.8;
        Context.Items[RoomKey] = roomId;

        await Groups.AddToGroupAsync(Context.ConnectionId, roomId!);
        await BroadcastUsers(room, roomId!);
        await Clients.OthersInGroup(roomId!).SendAsync("System", $"{display} đã vào phòng");

        return room.Snapshot();
    }

    // Client gọi định kỳ để chỉnh lại nếu bị lệch giờ
    public RoomSnapshot GetState() => Current().room.Snapshot();

    // ---------- Video ----------
    public async Task SetVideo(string url)
    {
        var (room, id) = Current();

        url = (url ?? "").Trim();
        if (url.Length > 500 ||
            !Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            throw new HubException("Link không hợp lệ.");

        var snap = room.SetVideo(url);
        await Clients.Group(id).SendAsync("VideoChanged", MyName(room), snap);
    }

    // action: "play" | "pause" | "seek" | "rate"
    public async Task PlayerAction(string action, double time, double rate)
    {
        var (room, id) = Current();
        var snap = room.Apply(action, time, rate);
        if (snap is null) return;

        // Người gửi đã tự áp dụng rồi nên chỉ gửi cho những người còn lại
        await Clients.OthersInGroup(id).SendAsync("StateChanged", MyName(room), action, snap);
    }

    // ---------- Chat ----------
    public async Task Chat(string text)
    {
        var (room, id) = Current();
        text = Clean(text, 300, "");
        if (text.Length == 0) return;

        await Clients.Group(id).SendAsync("Chat", Context.ConnectionId, MyName(room), text);
    }

    // ---------- Nhân vật ----------
    private static readonly string[] AllowedEmotes = ["❤️", "😂", "😭", "😮", "👏", "🤗", "🙈"];

    // Ảnh đã được client thu nhỏ (khoảng 128x128), gửi dạng data URL
    public async Task SetAvatar(string dataUrl)
    {
        var (room, id) = Current();
        dataUrl ??= "";

        if (dataUrl.Length == 0)
        {
            room.Avatars.TryRemove(Context.ConnectionId, out _);
        }
        else
        {
            var ok = dataUrl.Length <= 80_000 && DataUrlRegex().IsMatch(dataUrl);
            if (!ok) throw new HubException("Ảnh avatar không hợp lệ hoặc quá lớn.");
            room.Avatars[Context.ConnectionId] = dataUrl;
        }

        // Lưu vào tài khoản để lần sau không phải chọn lại
        if (await users.GetUserAsync(Context.User!) is { } user)
        {
            user.AvatarData = dataUrl;
            await users.UpdateAsync(user);
        }

        await BroadcastUsers(room, id);
    }

    // x: 0..1 (vị trí ngang trên sàn)
    public async Task MoveTo(double x)
    {
        var (room, id) = Current();
        if (!double.IsFinite(x)) return;
        if (room.IsBusy(Context.ConnectionId, Environment.TickCount64)) return; // đang ôm / đập tay
        x = Math.Clamp(x, 0.04, 0.96);

        room.Positions[Context.ConnectionId] = x;
        await Clients.OthersInGroup(id).SendAsync("Moved", Context.ConnectionId, x);
    }

    // ---------- Ôm / đập tay ----------
    private static readonly string[] InteractKinds = ["hug", "highfive"];
    private const int InteractBusyMs = 5000; // đủ cho đi tới + diễn hoạt ảnh

    // Khoảng cách giữa hai nhân vật khi gặp nhau (tỷ lệ chiều ngang sàn, chỉ để lưu vị trí cho người vào sau;
    // mỗi máy khách tự tính khoảng cách theo pixel cho vừa với màn hình của mình)
    private static double GapFor(string kind) => kind == "hug" ? 0.035 : 0.05;

    /// <summary>Trả về false nếu bị từ chối (sai người, sai loại, hoặc một trong hai đang bận).</summary>
    public async Task<bool> Interact(string targetId, string kind)
    {
        var (room, id) = Current();
        var me = Context.ConnectionId;

        if (!InteractKinds.Contains(kind)) return false;
        if (string.IsNullOrEmpty(targetId) || targetId == me) return false;
        if (!room.Users.TryGetValue(targetId, out var targetName)) return false; // chỉ người cùng phòng

        var now = Environment.TickCount64;
        if (room.IsBusy(me, now) || room.IsBusy(targetId, now)) return false;
        room.BusyUntil[me] = now + InteractBusyMs;
        room.BusyUntil[targetId] = now + InteractBusyMs;

        var xa = room.Positions.TryGetValue(me, out var a) ? a : 0.5;
        var xb = room.Positions.TryGetValue(targetId, out var b) ? b : 0.5;
        var gap = GapFor(kind);
        var mid = Math.Clamp((xa + xb) / 2, 0.04 + gap, 0.96 - gap);

        // Ai đứng bên trái thì sang bên trái điểm gặp
        if (xa <= xb) { room.Positions[me] = mid - gap; room.Positions[targetId] = mid + gap; }
        else          { room.Positions[me] = mid + gap; room.Positions[targetId] = mid - gap; }

        await Clients.Group(id).SendAsync("Interact", me, targetId, kind, mid, MyName(room), targetName);
        return true;
    }

    public async Task Emote(string emoji)
    {
        var (_, id) = Current();
        if (!AllowedEmotes.Contains(emoji)) return;

        await Clients.Group(id).SendAsync("Emote", Context.ConnectionId, emoji);
    }

    // ---------- Giọng nói (WebRTC) ----------
    // Server chỉ chuyển tiếp thông tin kết nối (signaling). Âm thanh đi thẳng giữa các máy.
    private static readonly string[] SignalKinds = ["description", "candidate"];

    public async Task Signal(string targetId, string kind, string payload)
    {
        var (room, _) = Current();
        if (!SignalKinds.Contains(kind) || payload is null || payload.Length > 20_000) return;
        if (!room.Users.ContainsKey(targetId)) return; // chỉ gửi cho người cùng phòng

        await Clients.Client(targetId).SendAsync("Signal", Context.ConnectionId, kind, payload);
    }

    public async Task SetMic(bool on)
    {
        var (room, id) = Current();
        room.Mics[Context.ConnectionId] = on;
        await Clients.Group(id).SendAsync("Mic", Context.ConnectionId, on);
    }

    // ---------- Rời phòng ----------
    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        if (Context.Items[RoomKey] is string id && store.TryGet(id) is { } room)
        {
            // Nếu kết nối này đã bị thay bằng kết nối mới của cùng tài khoản thì Remove trả về null
            // và không báo "đã rời phòng" nữa.
            if (room.Remove(Context.ConnectionId) is { } name)
            {
                await BroadcastUsers(room, id);
                await Clients.Group(id).SendAsync("System", $"{name} đã rời phòng");
            }
            store.RemoveIfEmpty(id);
        }

        await base.OnDisconnectedAsync(exception);
    }
}
