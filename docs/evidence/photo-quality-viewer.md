# Part photo quality and viewer — 2026-11-29

Saved cards now use the display rendition instead of enlarging a 150px list thumbnail. New uploads request a
2560px quality-92 display rendition. Originals remain unchanged; older uploads also open their retained original.
The viewer supports fit, actual size, original download, keyboard close, retry, and a compatible preview for
unsupported originals. Larger display variants apply to new uploads; existing display variants are not regenerated.

Validation:

- `bun run gate:fast`: 23 tasks passed. The initial concurrent run hit existing timing-sensitive tests; the idle
  rerun passed without changing test deadlines.
- `E2E_BASE_URL=https://localhost:62980 bun run --cwd web e2e photo-viewer.spec.ts part-photo-layout.spec.ts`:
  four tests passed at 1440px and 1024px. A 2400×1600 upload retained its exact original bytes; the saved preview
  retained its 2400px width. Fit, actual-size scrolling, download availability, Escape/focus restoration and
  unsupported-format fallback passed.
- `bunx playwright-cli` screenshots inspected at 1440×900 and 1024×768: photo cards, English/French viewer,
  fit and actual size. No overlapping controls or clipped labels; original-size content scrolls inside the viewer.
  Browser closed afterward. Local screenshots: `.playwright-cli/page-2026-11-29T08-40-56-119Z.png`,
  `08-40-57-565Z.png`, `08-41-05-581Z.png`, `08-41-23-729Z.png`, `08-41-37-043Z.png`, `08-41-38-078Z.png`.
- `bun run health`: all 15 resources running and healthy.

Publication: photo fixes apply to the existing photo feature on main, final and workshop branches. The measured
list-read optimization applies only to final-compatible branches; main/labs already use one unit of work and retain
their existing query and workshop feature scope.
