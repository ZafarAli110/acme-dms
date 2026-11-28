using System.ComponentModel.DataAnnotations;

namespace Acme.Identity.DTO.Tokens;

/// <summary>Email is the existing wire name for the sign-in identifier. It may contain a non-email login name.</summary>
public sealed record TokenCreateRequestDto(
    [Required, MaxLength(320)] string Email,
    [Required] string Password);
