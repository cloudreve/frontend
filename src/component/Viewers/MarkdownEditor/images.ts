const imageBase = "https://markdown.invalid/";

export const brokenMarkdownImage =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect x="1" y="1" width="78" height="58" fill="none" stroke="gray"/><path d="M20 15L60 45M60 15L20 45" stroke="gray"/></svg>',
  );

export function isMarkdownImageSource(source: string): boolean {
  if (!source.trim()) return false;
  try {
    return ["http:", "https:", "cloudreve:", "blob:"].includes(new URL(source, imageBase).protocol);
  } catch {
    return false;
  }
}

function isResolvedImageSource(source: string): boolean {
  try {
    const protocol = new URL(source, imageBase).protocol;
    return ["http:", "https:", "blob:"].includes(protocol) || /^data:image\//i.test(source);
  } catch {
    return false;
  }
}

export function createImageResolver(preview: (source: string) => Promise<string>, onError: (error: Error) => void) {
  const cache = new Map<string, Promise<string>>();
  const sources = new Map<string, string>();
  const retried = new WeakSet<HTMLImageElement>();

  const resolve = (source: string): Promise<string> => {
    const cached = cache.get(source);
    if (cached) return cached;
    const pending = Promise.resolve()
      .then(async () => {
        if (!isMarkdownImageSource(source)) throw new Error("Unsupported image URL");
        const result = await preview(source);
        if (!isResolvedImageSource(result)) throw new Error("Unsupported resolved image URL");
        sources.set(result, source);
        return result;
      })
      .catch((error: unknown) => {
        onError(error instanceof Error ? error : new Error(String(error)));
        return brokenMarkdownImage;
      });
    cache.set(source, pending);
    return pending;
  };

  const retry = async (event: Event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || retried.has(image)) return;
    const failedURL = image.src;
    const source = sources.get(failedURL);
    if (!source) return;
    retried.add(image);
    cache.delete(source);
    const replacement = await resolve(source);
    if (image.isConnected && image.src === failedURL) image.src = replacement;
  };

  return { resolve, retry };
}
