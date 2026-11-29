using Acme.Identity.Persistence.Auditing;

namespace Acme.Identity.Persistence.Entities;

/// <summary>A dealer group: the tenant. Every other row belongs to exactly one dealer.</summary>
public sealed class Dealer : AuditedEntity
{
    public Guid Id { get; set; }

    public string Name { get; set; } = string.Empty;

    /// <summary>Server-controlled reference; credentials live in the dealership service configuration.</summary>
    public string DatabaseProfile { get; set; } = "unassigned";

    public long PlacementRevision { get; set; } = 1;

    /// <summary>ready, suspended or moving. Non-ready placements refuse business work.</summary>
    public string PlacementState { get; set; } = "moving";

    public ICollection<Location> Locations { get; } = [];
}
