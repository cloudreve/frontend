export type SupportedModelExt = "glb" | "gltf" | "fbx" | "obj" | "stl" | "ply";

export interface ModelPayload {
  ext: SupportedModelExt;
  buffer: ArrayBuffer;
  mtlText?: string;
  resourceMap: Record<string, string>;
}

const IMAGE_TEXTURE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "gif", "tga", "ktx2"]);

const MTL_TEXTURE_DIRECTIVES = new Set([
  "map_ka",
  "map_kd",
  "map_ks",
  "map_ns",
  "map_d",
  "map_bump",
  "bump",
  "disp",
  "decal",
  "norm",
  "map_pr",
  "map_pm",
  "map_ps",
  "map_ke",
  "map_ao",
  "refl",
]);

// Number of numeric/keyword arguments consumed by each OBJ/MTL texture option flag.
const MTL_OPTION_ARG_COUNTS: Record<string, number> = {
  "-blendu": 1,
  "-blendv": 1,
  "-boost": 1,
  "-clamp": 1,
  "-imfchan": 1,
  "-texres": 1,
  "-bm": 1,
  "-type": 1,
  "-mm": 2,
  "-o": 3,
  "-s": 3,
  "-t": 3,
};

export function isSupportedModelExt(ext: string): ext is SupportedModelExt {
  return ext === "glb" || ext === "gltf" || ext === "fbx" || ext === "obj" || ext === "stl" || ext === "ply";
}

export function isSupportedTextureFilename(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_TEXTURE_EXTS.has(name.slice(dot + 1).toLowerCase());
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Normalizes a relative asset reference inside a 3D model file (.gltf/.mtl/.fbx).
 * Blocks external HTTP(S), protocol-relative, data/blob URIs, absolute filesystem
 * paths, and parent-directory escapes so only descendants of the model's folder
 * can be requested from Cloudreve.
 */
export function normalizeRelativeAssetPath(rawRef: string): string | null {
  const trimmed = rawRef.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return null;

  // Reject schemes (http:, https:, data:, blob:, file:, etc.) and Windows drive letters (C:\...)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(trimmed)) return null;
  if (trimmed.startsWith("//") || trimmed.startsWith("\\\\")) return null;

  const withoutQuery = trimmed.split(/[?#]/)[0];
  const decoded = safeDecodeURIComponent(withoutQuery).replace(/\\/g, "/");
  if (!decoded || decoded.startsWith("/")) return null;

  const segments: string[] = [];
  for (const part of decoded.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) {
        return null;
      }
      segments.pop();
      continue;
    }
    segments.push(part);
  }

  return segments.length > 0 ? segments.join("/") : null;
}

/**
 * Extracts a safe basename fallback for authoring-tool absolute paths commonly
 * embedded inside FBX/MTL files (e.g. `C:\Users\Artist\Textures\wood.png` -> `wood.png`).
 */
export function extractAssetBasename(rawRef: string): string | null {
  const trimmed = rawRef.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return null;
  if (/^(?:data|blob|https?):/i.test(trimmed)) return null;

  const withoutQuery = trimmed.split(/[?#]/)[0];
  const decoded = safeDecodeURIComponent(withoutQuery).replace(/\\/g, "/");
  const parts = decoded.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  const base = parts[parts.length - 1];
  if (base === "." || base === "..") return null;
  return base;
}

export function extractGltfExternalRefs(gltfJsonText: string): string[] {
  let parsed: {
    buffers?: Array<{ uri?: unknown }>;
    images?: Array<{ uri?: unknown }>;
  };
  try {
    parsed = JSON.parse(gltfJsonText);
  } catch {
    return [];
  }

  const refs = new Set<string>();
  const collect = (entries?: Array<{ uri?: unknown }>) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (typeof entry?.uri !== "string") continue;
      const norm = normalizeRelativeAssetPath(entry.uri);
      if (norm) refs.add(norm);
    }
  };

  collect(parsed.buffers);
  collect(parsed.images);
  return Array.from(refs);
}

export function extractObjMtlRefs(objText: string): string[] {
  const refs = new Set<string>();
  const lines = objText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^mtllib\s+(.+)$/i.exec(line);
    if (!match) continue;
    const rawTarget = match[1].split("#")[0].trim();
    const norm = normalizeRelativeAssetPath(rawTarget) ?? extractAssetBasename(rawTarget);
    if (norm) refs.add(norm);
  }
  return Array.from(refs);
}

export function extractMtlTextureRefs(mtlText: string): string[] {
  const refs = new Set<string>();
  const lines = mtlText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.split("#")[0].trim();
    if (!line) continue;
    const firstSpace = line.search(/\s/);
    if (firstSpace < 0) continue;
    const directive = line.slice(0, firstSpace).toLowerCase();
    if (!MTL_TEXTURE_DIRECTIVES.has(directive)) continue;

    let rest = line.slice(firstSpace).trim();
    // Skip optional MTL texture flags such as `-s 1 1 1`, `-o 0 0 0`, `-bm 1.0`, `-clamp on`
    while (rest.startsWith("-")) {
      const tokens = rest.split(/\s+/);
      const flag = tokens[0].toLowerCase();
      const maxArgs = MTL_OPTION_ARG_COUNTS[flag];
      if (!maxArgs) break;

      let consume = 1;
      for (let i = 1; i <= maxArgs && i < tokens.length; i++) {
        // For multi-number flags (-o, -s, -t, -mm), stop consuming early if the next token is not numeric.
        if (maxArgs > 1 && isNaN(Number(tokens[i]))) {
          break;
        }
        consume++;
      }
      rest = tokens.slice(consume).join(" ").trim();
    }

    if (!rest) continue;
    const norm = normalizeRelativeAssetPath(rest) ?? extractAssetBasename(rest);
    if (norm) refs.add(norm);
  }
  return Array.from(refs);
}

const EMPTY_DATA_URL = "data:application/octet-stream;base64,";

/**
 * Builds a synchronous URL modifier for THREE.LoadingManager that maps relative
 * paths (and basename fallbacks) to pre-signed Cloudreve entity URLs while
 * allowing internal data/blob URLs and blocking unmapped external URLs.
 */
export function buildResourceURLModifier(resourceMap: Record<string, string>): (url: string) => string {
  const byExact = new Map<string, string>();
  const byLower = new Map<string, string>();
  const byBaseLower = new Map<string, string>();

  for (const [key, signedUrl] of Object.entries(resourceMap)) {
    const norm = normalizeRelativeAssetPath(key) ?? key;
    byExact.set(norm, signedUrl);
    byLower.set(norm.toLowerCase(), signedUrl);
    const base = extractAssetBasename(norm);
    if (base && !byBaseLower.has(base.toLowerCase())) {
      byBaseLower.set(base.toLowerCase(), signedUrl);
    }
  }

  const originPrefix = typeof window !== "undefined" && window.location?.origin ? `${window.location.origin}/` : "";

  return (requestedUrl: string): string => {
    if (!requestedUrl) return requestedUrl;
    // Allow already-resolved data/blob URLs and bundled local decoder assets (draco/basis).
    if (
      requestedUrl.startsWith("data:") ||
      requestedUrl.startsWith("blob:") ||
      requestedUrl.startsWith("/assets/draco/") ||
      requestedUrl.startsWith("/assets/basis/")
    ) {
      return requestedUrl;
    }

    // If Three.js prefixed the current origin to a relative URL, strip it for matching.
    let candidate = requestedUrl;
    if (originPrefix && candidate.startsWith(originPrefix)) {
      candidate = candidate.slice(originPrefix.length);
    }

    // Already one of our pre-signed URLs.
    for (const signed of byExact.values()) {
      if (requestedUrl === signed) {
        return requestedUrl;
      }
    }

    const norm = normalizeRelativeAssetPath(candidate);
    if (norm) {
      const exact = byExact.get(norm) ?? byLower.get(norm.toLowerCase());
      if (exact) return exact;
    }

    const base = extractAssetBasename(candidate);
    if (base) {
      const baseMatch = byBaseLower.get(base.toLowerCase());
      if (baseMatch) return baseMatch;
    }

    // Block unmapped external requests so malicious models cannot leak user IP/cookies.
    return EMPTY_DATA_URL;
  };
}
