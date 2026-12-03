using System.Collections.Concurrent;

namespace CungXem.Services;

/// <summary>Trạng thái phát video tại thời điểm ServerNow (ms, Unix).</summary>
public record RoomSnapshot(
    string VideoUrl,
    bool Playing,
    double Time,
    double Rate,
    long Seq,
    long ServerNow);

public class Room
{
    private readonly object _lock = new();
    private string _videoUrl = "";
    private bool _playing;
    private double _time;      // vị trí video (giây) tại _updatedAt
    private double _rate = 1;
    private long _seq;
    private long _updatedAt = Now();

    /// <summary>connectionId -> tên hiển thị</summary>
    public ConcurrentDictionary<string, string> Users { get; } = new();

    /// <summary>connectionId -> ảnh avatar (data URL đã thu nhỏ, có thể trống)</summary>
    public ConcurrentDictionary<string, string> Avatars { get; } = new();

    /// <summary>connectionId -> vị trí ngang của nhân vật (0..1)</summary>
    public ConcurrentDictionary<string, double> Positions { get; } = new();

    /// <summary>connectionId -> đang bật mic hay không</summary>
    public ConcurrentDictionary<string, bool> Mics { get; } = new();

    /// <summary>connectionId -> id tài khoản (để mỗi tài khoản chỉ có một nhân vật trong phòng)</summary>
    public ConcurrentDictionary<string, string> UserIds { get; } = new();

    /// <summary>Xóa mọi dấu vết của một kết nối khỏi phòng. Trả về tên nếu kết nối đó đang có trong phòng.</summary>
    public string? Remove(string connectionId)
    {
        Avatars.TryRemove(connectionId, out _);
        Positions.TryRemove(connectionId, out _);
        Mics.TryRemove(connectionId, out _);
        BusyUntil.TryRemove(connectionId, out _);
        UserIds.TryRemove(connectionId, out _);
        return Users.TryRemove(connectionId, out var name) ? name : null;
    }

    /// <summary>connectionId -> mốc thời gian (TickCount64, ms) mà nhân vật còn bận ôm / đập tay</summary>
    public ConcurrentDictionary<string, long> BusyUntil { get; } = new();

    public bool IsBusy(string connectionId, long now) =>
        BusyUntil.TryGetValue(connectionId, out var until) && until > now;

    private static long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    // Vị trí hiện tại = vị trí đã lưu + thời gian trôi qua (nếu đang phát)
    private double CurrentTime() =>
        _playing ? _time + (Now() - _updatedAt) / 1000.0 * _rate : _time;

    private RoomSnapshot Build() => new(_videoUrl, _playing, CurrentTime(), _rate, _seq, Now());

    public RoomSnapshot Snapshot()
    {
        lock (_lock) return Build();
    }

    public RoomSnapshot SetVideo(string url)
    {
        lock (_lock)
        {
            _videoUrl = url;
            _playing = false;
            _time = 0;
            _rate = 1;
            _updatedAt = Now();
            _seq++;
            return Build();
        }
    }

    /// <summary>Áp dụng lệnh play/pause/seek/rate. Trả về null nếu lệnh không hợp lệ.</summary>
    public RoomSnapshot? Apply(string action, double time, double rate)
    {
        if (!double.IsFinite(time) || time < 0) return null;

        lock (_lock)
        {
            switch (action)
            {
                case "play":
                    _time = time;
                    _playing = true;
                    break;
                case "pause":
                    _time = time;
                    _playing = false;
                    break;
                case "seek":
                    _time = time;
                    break;
                case "rate":
                    if (!double.IsFinite(rate)) return null;
                    _time = CurrentTime();                 // chốt vị trí theo tốc độ cũ
                    _rate = Math.Clamp(rate, 0.25, 2.0);
                    break;
                default:
                    return null;
            }

            _updatedAt = Now();
            _seq++;
            return Build();
        }
    }
}

public class RoomStore
{
    private readonly ConcurrentDictionary<string, Room> _rooms = new();

    public Room GetOrCreate(string id) => _rooms.GetOrAdd(id, _ => new Room());

    public Room? TryGet(string id) => _rooms.TryGetValue(id, out var r) ? r : null;

    public void RemoveIfEmpty(string id)
    {
        if (_rooms.TryGetValue(id, out var r) && r.Users.IsEmpty)
            _rooms.TryRemove(id, out _);
    }
}
