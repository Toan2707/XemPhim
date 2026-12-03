using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;

namespace CungXem.Data;

public class AppUser : IdentityUser
{
    /// <summary>Tên hiển thị trong phòng (2 đến 20 ký tự)</summary>
    public string DisplayName { get; set; } = "";

    /// <summary>Avatar đã thu nhỏ, dạng data URL (có thể trống)</summary>
    public string AvatarData { get; set; } = "";
}

public class AppDb(DbContextOptions<AppDb> options) : IdentityDbContext<AppUser>(options);
