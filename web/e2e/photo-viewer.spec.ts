import { expect, test } from "@playwright/test";
import { createPartAsync, signInAsync } from "./support/demo-users";

for (const width of [1440, 1024]) {
  test(`saved photos stay sharp and open their untouched full image at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 768 });
    await signInAsync(page);
    const part = await createPartAsync(request, `E2E-VIEW-${crypto.randomUUID().slice(0, 8).toUpperCase()}`);
    await page.goto(`/parts/${part.id}`);
    console.log("e2e image viewer fixture", part.id);
    const base64 = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 2400;
      canvas.height = 1600;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#112233";
      context.font = "48px sans-serif";
      context.fillText("e2e — full resolution photo with sharp text", 80, 120);
      for (let x = 80; x < 2300; x += 12) {
        context.fillRect(x, 200, 1, 1000);
      }
      return canvas.toDataURL("image/png").split(",")[1]!;
    });
    const png = Buffer.from(base64, "base64");
    await page
      .getByTestId("photo-input")
      .setInputFiles({ name: "e2e-high-resolution.png", mimeType: "image/png", buffer: png });
    const tile = page.getByTestId("photo-tile").last();
    await tile.getByTestId("photo-view").click();
    await expect(page.getByTestId("photo-viewer-image")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("save-part").click();
    await expect(tile).toContainText("Ready", { timeout: 30_000 });
    await expect.poll(() => tile.locator("img").evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(2400);
    await tile.getByTestId("photo-view").click();
    const image = page.getByTestId("photo-viewer-image");
    await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(2400);
    const savedOriginal = await image.evaluate(async (img) => {
      const response = await fetch((img as HTMLImageElement).src);
      return Array.from(new Uint8Array(await response.arrayBuffer()));
    });
    expect(Buffer.from(savedOriginal).equals(png)).toBe(true);
    const canvas = page.getByTestId("photo-viewer-scroll");
    await expect
      .poll(async () => {
        const i = await image.boundingBox();
        const c = await canvas.boundingBox();
        return Boolean(i && c && i.width <= c.width && i.height <= c.height);
      })
      .toBe(true);
    await page.getByRole("button", { name: "Actual size (100%)", exact: true }).click();
    await expect.poll(() => image.evaluate((img) => img.getBoundingClientRect().width)).toBe(2400);
    await expect.poll(() => canvas.evaluate((box) => box.scrollWidth > box.clientWidth)).toBe(true);
    await page.getByRole("button", { name: "Fit to window", exact: true }).click();
    await expect(page.getByRole("link", { name: "Download original" })).toHaveAttribute(
      "download",
      "e2e-high-resolution.png",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("photo-viewer")).toHaveCount(0);
    await expect(tile.getByTestId("photo-view")).toBeFocused();
    if (width === 1440) {
      // Browsers that cannot decode HEIC still get a display preview and the downloadable original.
      await page.route("**/content/original", (route) =>
        route.fulfill({ status: 200, contentType: "image/heic", body: png }),
      );
      await tile.getByTestId("photo-view").click();
      await expect(page.getByRole("alert")).toContainText("Showing a compatible preview");
      await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(2400);
      await expect(page.getByRole("link", { name: "Download original" })).toHaveAttribute("href", /^blob:/);
      await page.keyboard.press("Escape");
    }
  });
}
