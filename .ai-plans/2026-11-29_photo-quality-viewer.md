# Photo clarity and full-image viewer

Correct saved photo cards using a 150px thumbnail at larger sizes: show the display rendition instead. New uploads
request a 2560px quality-92 display rendition; keep original bytes and small list thumbnails. Open new/saved images in
an accessible fit/actual-size viewer with original download, loading/retry states and compatible HEIC fallback.
Verify original-byte preservation, saved-image resolution, full-view/zoom/close/focus, EN/FR and desktop/tablet layouts.
Preserve the existing uncommitted performance improvements and workshop branch feature boundaries.

Validation: fast gate passed all 23 tasks; four desktop/tablet photo browser tests passed, including original-byte
preservation and compatible-preview fallback. Manual Chrome checks covered EN/FR, fit and 100% views, card layout,
keyboard close and focus restoration. All 15 running services are healthy. See `docs/evidence/photo-quality-viewer.md`.
