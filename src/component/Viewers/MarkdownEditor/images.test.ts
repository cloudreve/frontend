import { describe, expect, it, vi } from "vitest";
import { brokenMarkdownImage, createImageResolver, isMarkdownImageSource } from "./images.ts";

describe("Markdown image resolution", () => {
  it("deduplicates relative image requests without replacing their source paths", async () => {
    const preview = vi.fn(async () => "https://storage.example/image.png?sign=temporary");
    const reportError = vi.fn();
    const images = createImageResolver(preview, reportError);
    const first = images.resolve("../images/example.png");
    const second = images.resolve("../images/example.png");
    expect(second).toBe(first);
    expect(await first).toBe("https://storage.example/image.png?sign=temporary");
    expect(preview).toHaveBeenCalledExactlyOnceWith("../images/example.png");
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each(["javascript:alert(1)", "java\nscript:alert(1)", "data:text/html,<script></script>", "file:///private"])(
    "rejects active or local protocols: %s",
    async (source) => {
      const preview = vi.fn(async (value: string) => value);
      const reportError = vi.fn();
      expect(isMarkdownImageSource(source)).toBe(false);
      const images = createImageResolver(preview, reportError);
      expect(await images.resolve(source)).toBe(brokenMarkdownImage);
      expect(preview).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledOnce();
    },
  );

  it("does not trust an unsafe resolved URL", async () => {
    const reportError = vi.fn();
    const images = createImageResolver(async () => "javascript:alert(1)", reportError);
    expect(await images.resolve("image.png")).toBe(brokenMarkdownImage);
    expect(reportError).toHaveBeenCalledOnce();
  });

  it("refreshes an expired display URL at most once per image element", async () => {
    const preview = vi
      .fn<(source: string) => Promise<string>>()
      .mockResolvedValueOnce("https://storage.example/expired")
      .mockResolvedValueOnce("https://storage.example/fresh");
    const images = createImageResolver(preview, vi.fn());
    const image = document.createElement("img");
    image.src = await images.resolve("photo.png");
    document.body.append(image);
    const error = new Event("error");
    Object.defineProperty(error, "target", { value: image });
    await images.retry(error);
    expect(image.src).toBe("https://storage.example/fresh");
    await images.retry(error);
    expect(preview).toHaveBeenCalledTimes(2);
    image.remove();
  });
});
