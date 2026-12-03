using CungXem.Auth;
using CungXem.Data;
using CungXem.Hubs;
using CungXem.Services;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);

// ---- Cơ sở dữ liệu (SQLite, file cungxem.db nằm cạnh dự án) ----
builder.Services.AddDbContext<AppDb>(o =>
    o.UseSqlite(builder.Configuration.GetConnectionString("Default") ?? "Data Source=cungxem.db"));

// ---- Chạy sau reverse proxy (Caddy/nginx): tin header X-Forwarded-* để biết request gốc là HTTPS ----
// Cổng của app KHÔNG được mở ra Internet, chỉ proxy trong cùng mạng Docker gọi vào được.
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    o.KnownNetworks.Clear();
    o.KnownProxies.Clear();
});

// ---- Giữ khóa mã hóa cookie qua các lần khởi động lại (nếu không, mọi người bị đăng xuất mỗi lần deploy) ----
var keysPath = builder.Configuration["DataProtection:KeysPath"];
if (!string.IsNullOrWhiteSpace(keysPath))
    builder.Services.AddDataProtection()
        .PersistKeysToFileSystem(new DirectoryInfo(keysPath))
        .SetApplicationName("CungXem");

// ---- Tài khoản: ASP.NET Core Identity + cookie ----
builder.Services.AddAuthentication(IdentityConstants.ApplicationScheme).AddIdentityCookies();
builder.Services.AddIdentityCore<AppUser>(o =>
    {
        o.User.RequireUniqueEmail = true;
        o.Password.RequiredLength = 8;
        o.Password.RequireDigit = false;
        o.Password.RequireLowercase = false;
        o.Password.RequireUppercase = false;
        o.Password.RequireNonAlphanumeric = false;
    })
    .AddEntityFrameworkStores<AppDb>()
    .AddSignInManager();

// API và SignalR cần mã 401/403, không phải chuyển hướng sang trang đăng nhập
builder.Services.ConfigureApplicationCookie(o =>
{
    o.Cookie.HttpOnly = true;
    o.Cookie.SameSite = SameSiteMode.Lax;
    if (!builder.Environment.IsDevelopment()) o.Cookie.SecurePolicy = CookieSecurePolicy.Always;
    o.ExpireTimeSpan = TimeSpan.FromDays(30);
    o.SlidingExpiration = true;
    o.Events.OnRedirectToLogin = c => { c.Response.StatusCode = 401; return Task.CompletedTask; };
    o.Events.OnRedirectToAccessDenied = c => { c.Response.StatusCode = 403; return Task.CompletedTask; };
});
builder.Services.AddAuthorization();

builder.Services.AddSignalR();
builder.Services.AddSingleton<RoomStore>();

var app = builder.Build();

// Tạo database lần đầu chạy
using (var scope = app.Services.CreateScope())
    scope.ServiceProvider.GetRequiredService<AppDb>().Database.EnsureCreated();

app.UseForwardedHeaders();
if (!app.Environment.IsDevelopment()) app.UseHsts(); // việc chuyển http -> https do Caddy lo

app.UseDefaultFiles();
app.UseStaticFiles();
app.UseAuthentication();
app.UseAuthorization();

app.MapAuth();

// /room/abc123 -> trang phòng (JS tự kiểm tra đăng nhập và đọc mã phòng từ URL)
app.MapGet("/room/{id}", () =>
    Results.File(Path.Combine(app.Environment.WebRootPath, "room.html"), "text/html"));

// Danh sách STUN/TURN cho giọng nói. TURN dùng thông tin đăng nhập tạm thời (hết hạn sau 12 giờ),
// tạo bằng HMAC từ khóa bí mật chung với coturn (chế độ use-auth-secret), nên không lộ mật khẩu cố định.
app.MapGet("/api/ice", (HttpContext ctx, IConfiguration cfg) =>
{
    var servers = new List<object> { new { urls = new[] { "stun:stun.l.google.com:19302" } } };

    var urls = cfg.GetSection("Turn:Urls").Get<string[]>() ?? [];
    var secret = cfg["Turn:Secret"];
    if (urls.Length > 0 && !string.IsNullOrEmpty(secret))
    {
        var expiry = DateTimeOffset.UtcNow.AddHours(12).ToUnixTimeSeconds();
        var username = $"{expiry}:cungxem";
        using var hmac = new HMACSHA1(Encoding.UTF8.GetBytes(secret));
        var credential = Convert.ToBase64String(hmac.ComputeHash(Encoding.UTF8.GetBytes(username)));
        servers.Add(new { urls, username, credential });
    }

    ctx.Response.Headers.CacheControl = "no-store";
    return Results.Ok(new { iceServers = servers });
}).RequireAuthorization();

app.MapHub<RoomHub>("/hubs/room");

app.Run();
