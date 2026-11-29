# Dedicated dealer databases

Approved: each dealer company gets its own database in the existing PostgreSQL instance. Shared identity, sessions
and documents retain their service ownership. Preserve workshop feature boundaries and all existing data.

1. Provision and migrate dedicated databases before APIs/workers start; new dealers start unavailable until provisioned.
   Verify fresh startup and repeated startup; no ready shared placement or fallback.
2. Fence the existing application, retain a source backup, copy dealer-scoped rows and inbox history, verify exact
   counts/content and database ownership, rebuild indexes and vacuum/analyze, then switch catalog placement with revision checks. Keep source for rollback.
   Verify interrupted-copy recovery, wrong database bindings, foreign dealer rows and precision preservation.
3. Route all APIs, workers, seed/reset/diagnostic tooling to dedicated databases. Verify photos, exports, saves, login,
   two locations and a second dealer; database constraints also reject another dealer's writes.
4. Repeat matched local production-mode benchmarks with unchanged bulk data, fixed workload fixtures and explicitly sized business/control budgets. Dedicated pools use 17 business + 5 control connections
   per API (22 total versus the prior 14); record this cost explicitly.
   Report p95 and failures honestly; fix demonstrated regressions before rollout.
5. Update concise README and architecture/setup guidance, run checks, publish to main/final/labs with architecture
   changes only. Keep existing lab harnesses, query implementations and export exercises.
