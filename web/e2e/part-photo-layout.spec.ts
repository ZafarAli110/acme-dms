import { expect, test } from "@playwright/test";
import { createPartAsync, signInAsync } from "./support/demo-users";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

for (const width of [1440, 1024]) {
  test(`photo status and actions stay readable inside their cards at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    await signInAsync(page);
    const part = await createPartAsync(request, `E2E-PHOTO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`);
    await page.goto(`/parts/${part.id}`);
    await page.getByTestId("photo-input").setInputFiles([
      { name: "image.png", mimeType: "image/png", buffer: PNG },
      { name: "Screenshot with a very long descriptive filename.png", mimeType: "image/png", buffer: PNG },
    ]);
    const tiles = page.getByTestId("photo-tile");
    await expect(tiles).toHaveCount(2);
    for (const fontSize of ["100%", "200%"]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, fontSize);
      await expect
        .poll(
          async () =>
            tiles.evaluateAll((cards) =>
              cards.map((card) => {
                const bounds = card.getBoundingClientRect();
                const chip = card.querySelector(".MuiChip-root")!;
                const label = chip.querySelector(".MuiChip-label")!;
                const status = chip.getBoundingClientRect();
                const buttons = [...card.querySelectorAll("button")];
                return {
                  clippedLabel:
                    label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1,
                  overflowingControls: buttons.filter((button) => {
                    const box = button.getBoundingClientRect();
                    return box.left < bounds.left || box.right > bounds.right || box.bottom > bounds.bottom;
                  }).length,
                  actionsOverlapStatus: buttons.some((button) => {
                    const box = button.getBoundingClientRect();
                    return (
                      box.left < status.right - 1 &&
                      box.right > status.left + 1 &&
                      box.top < status.bottom - 1 &&
                      box.bottom > status.top + 1
                    );
                  }),
                };
              }),
            ),
          { message: `photo layout at ${width}px and ${fontSize} text` },
        )
        .toEqual([
          { clippedLabel: false, overflowingControls: 0, actionsOverlapStatus: false },
          { clippedLabel: false, overflowingControls: 0, actionsOverlapStatus: false },
        ]);
    }
    await tiles.nth(1).getByTestId("photo-default").click();
    await expect(tiles.nth(1).getByTestId("photo-default")).toBeDisabled();
    await expect(tiles.nth(0).getByTestId("photo-default")).toBeEnabled();
    await tiles.nth(0).getByTestId("photo-remove").click();
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toContainText("Screenshot with a very long descriptive filename.png");
  });
}
