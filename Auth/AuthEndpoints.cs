using CungXem.Data;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Identity;

namespace CungXem.Auth;

public record RegisterDto(string? Email, string? DisplayName, string? Password, string? Avatar);
public record LoginDto(string? Email, string? Password);

public static class AuthEndpoints
{
    private static object Me(AppUser u) => new { email = u.Email, displayName = u.DisplayName, avatar = u.AvatarData };

    private static string Translate(IEnumerable<IdentityError> errors)
    {
        var e = errors.First();
        return e.Code switch
        {
            "DuplicateUserName" or "DuplicateEmail" => "Email này đã được đăng ký.",
            "InvalidEmail" or "InvalidUserName" => "Email không hợp lệ.",
            "PasswordTooShort" => "Mật khẩu cần ít nhất 8 ký tự.",
            _ => e.Description
        };
    }

    public static void MapAuth(this WebApplication app)
    {
        var g = app.MapGroup("/api/auth");

        g.MapPost("/register", async (RegisterDto dto, UserManager<AppUser> users, SignInManager<AppUser> signIn) =>
        {
            var email = (dto.Email ?? "").Trim();
            var name = (dto.DisplayName ?? "").Trim();

            if (email.Length == 0)
                return Results.BadRequest(new { error = "Hãy nhập email." });
            if (name.Length < 2 || name.Length > 20)
                return Results.BadRequest(new { error = "Tên hiển thị cần từ 2 đến 20 ký tự." });

            // Avatar là tùy chọn: ảnh đã thu nhỏ ở trình duyệt, gửi dạng data URL
            var avatar = dto.Avatar ?? "";
            if (avatar.Length > 0 &&
                (avatar.Length > 80_000 ||
                 !Regex.IsMatch(avatar, "^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$")))
                return Results.BadRequest(new { error = "Ảnh avatar không hợp lệ hoặc quá lớn." });

            var user = new AppUser { UserName = email, Email = email, DisplayName = name, AvatarData = avatar };
            var result = await users.CreateAsync(user, dto.Password ?? "");
            if (!result.Succeeded)
                return Results.BadRequest(new { error = Translate(result.Errors) });

            await signIn.SignInAsync(user, isPersistent: true);
            return Results.Ok(Me(user));
        });

        g.MapPost("/login", async (LoginDto dto, UserManager<AppUser> users, SignInManager<AppUser> signIn) =>
        {
            const string wrong = "Email hoặc mật khẩu không đúng.";

            var user = await users.FindByEmailAsync((dto.Email ?? "").Trim());
            if (user is null)
                return Results.Json(new { error = wrong }, statusCode: 401);

            var r = await signIn.PasswordSignInAsync(user, dto.Password ?? "", isPersistent: true, lockoutOnFailure: true);
            if (r.IsLockedOut)
                return Results.Json(new { error = "Bạn nhập sai quá nhiều lần. Hãy thử lại sau vài phút." }, statusCode: 429);
            if (!r.Succeeded)
                return Results.Json(new { error = wrong }, statusCode: 401);

            return Results.Ok(Me(user));
        });

        g.MapPost("/logout", async (SignInManager<AppUser> signIn) =>
        {
            await signIn.SignOutAsync();
            return Results.Ok();
        });

        g.MapGet("/me", async (System.Security.Claims.ClaimsPrincipal p, UserManager<AppUser> users) =>
        {
            var u = await users.GetUserAsync(p);
            return u is null ? Results.Unauthorized() : Results.Ok(Me(u));
        }).RequireAuthorization();
    }
}
