import { describe, expect, it } from "vitest";
import {
  buildResourceURLModifier,
  extractAssetBasename,
  extractGltfExternalRefs,
  extractMtlTextureRefs,
  extractObjMtlRefs,
  normalizeRelativeAssetPath,
} from "./assetResolver";

describe("ModelViewer assetResolver", () => {
  it("normalizes relative paths and blocks external URLs or path traversal", () => {
    expect(normalizeRelativeAssetPath("./textures/albedo.png")).toBe("textures/albedo.png");
    expect(normalizeRelativeAssetPath("textures\\sub\\normal.png")).toBe("textures/sub/normal.png");
    expect(normalizeRelativeAssetPath("textures/a/../albedo%20map.png")).toBe("textures/albedo map.png");
    expect(normalizeRelativeAssetPath("../secret.png")).toBeNull();
    expect(normalizeRelativeAssetPath("https://evil.example/track.png")).toBeNull();
    expect(normalizeRelativeAssetPath("data:image/png;base64,AAA")).toBeNull();
    expect(normalizeRelativeAssetPath("/etc/passwd")).toBeNull();
    expect(normalizeRelativeAssetPath("C:\\Users\\artist\\tex.png")).toBeNull();
  });

  it("extracts safe basenames from Windows/Unix authoring paths", () => {
    expect(extractAssetBasename("C:\\Users\\Artist\\Textures\\wood_diffuse.tga")).toBe("wood_diffuse.tga");
    expect(extractAssetBasename("/home/user/model/diffuse.png")).toBe("diffuse.png");
    expect(extractAssetBasename("https://evil.example/a.png")).toBeNull();
    expect(extractAssetBasename("data:image/png;base64,AAA")).toBeNull();
  });

  it("extracts deduplicated relative buffers and images from glTF JSON", () => {
    const gltf = JSON.stringify({
      buffers: [
        { uri: "scene.bin" },
        { uri: "data:application/octet-stream;base64,AAAA" },
        { uri: "https://external.example/bad.bin" },
      ],
      images: [
        { uri: "./textures/albedo.png" },
        { uri: "textures/albedo.png" },
        { uri: "textures/roughness%20map.png" },
      ],
    });
    expect(extractGltfExternalRefs(gltf)).toEqual(["scene.bin", "textures/albedo.png", "textures/roughness map.png"]);
  });

  it("extracts mtllib and MTL texture paths with option flags stripped", () => {
    const obj = `
      # Blender OBJ
      mtllib my model.mtl
      v 0 0 0
    `;
    expect(extractObjMtlRefs(obj)).toEqual(["my model.mtl"]);

    const mtl = `
      newmtl Mat1
      map_Kd -s 1 1 1 -o 0 0 0 textures/diffuse.png
      bump -bm 0.5 textures/normal.tga
      map_Ks -clamp on C:\\Users\\Artist\\spec.jpg
      map_d https://evil.example/alpha.png
    `;
    expect(extractMtlTextureRefs(mtl)).toEqual(["textures/diffuse.png", "textures/normal.tga", "spec.jpg"]);
  });

  it("maps relative URLs and basename fallbacks while blocking unmapped external URLs", () => {
    const modify = buildResourceURLModifier({
      "textures/albedo.png": "https://storage.local/signed/1",
      "wood.tga": "https://storage.local/signed/2",
    });

    expect(modify("textures/albedo.png")).toBe("https://storage.local/signed/1");
    expect(modify("./textures/albedo.png")).toBe("https://storage.local/signed/1");
    expect(modify("C:\\Users\\Artist\\wood.tga")).toBe("https://storage.local/signed/2");
    expect(modify("data:image/png;base64,AAA")).toBe("data:image/png;base64,AAA");
    expect(modify("/assets/draco/draco_decoder.wasm")).toBe("/assets/draco/draco_decoder.wasm");
    expect(modify("https://evil.example/tracker.png")).toMatch(/^data:/);
  });
});
