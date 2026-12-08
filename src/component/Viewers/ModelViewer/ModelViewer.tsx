import { Box, Button, Typography } from "@mui/material";
import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getFileEntityUrl, getFileInfo } from "../../../api/api.ts";
import { FileResponse, FileType } from "../../../api/explorer.ts";
import { closeModelViewer } from "../../../redux/globalStateSlice.ts";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { fileExtension, fileNameNoExt, getFileLinkedUri } from "../../../util";
import CrUri from "../../../util/uri.ts";
import { FileManagerIndex } from "../../FileManager/FileManager.tsx";
import Warning from "../../Icons/Warning.tsx";
import ViewerDialog, { ViewerLoading } from "../ViewerDialog.tsx";
import {
  extractGltfExternalRefs,
  extractMtlTextureRefs,
  extractObjMtlRefs,
  isSupportedModelExt,
  isSupportedTextureFilename,
  ModelPayload,
} from "./assetResolver.ts";

const ModelCanvas = React.lazy(() => import("./ModelCanvas.tsx"));

const MAX_EXTERNAL_RESOURCES = 64;

const ModelViewer = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const viewerState = useAppSelector((state) => state.globalState.modelViewer);
  const siblingFiles = useAppSelector((state) => state.fileManager[FileManagerIndex.main]?.list?.files);

  const [payload, setPayload] = useState<ModelPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const onClose = useCallback(() => {
    dispatch(closeModelViewer());
  }, [dispatch]);

  useEffect(() => {
    if (!viewerState || !viewerState.open || !viewerState.file) {
      setPayload(null);
      setError(null);
      return;
    }

    const file = viewerState.file;
    const ext = (fileExtension(file.name) ?? "").toLowerCase();
    if (!isSupportedModelExt(ext)) {
      setError(t("fileManager.model3dUnsupportedFormat", { ext }));
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const fetchBuffer = async (targetUri: string, entity?: string): Promise<ArrayBuffer> => {
      const res = await dispatch(getFileEntityUrl({ uris: [targetUri], entity }));
      const url = res.urls?.[0]?.url;
      if (!url) {
        throw new Error("Failed to obtain download URL");
      }
      const resp = await fetch(url, { signal: controller.signal });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      return resp.arrayBuffer();
    };

    const resolveSiblingUri = async (
      parentUri: CrUri,
      relPath: string,
      sameFolderMap: Map<string, FileResponse>,
    ): Promise<string | null> => {
      if (!relPath.includes("/")) {
        const cached = sameFolderMap.get(relPath.toLowerCase());
        if (cached) {
          return getFileLinkedUri(cached);
        }
      }
      try {
        const joined = parentUri.join_raw(relPath);
        const info = await dispatch(getFileInfo({ uri: joined.toString() }, true));
        return getFileLinkedUri(info);
      } catch {
        return null;
      }
    };

    const signResourceMap = async (
      parentUri: CrUri,
      relPaths: string[],
      sameFolderMap: Map<string, FileResponse>,
    ): Promise<Record<string, string>> => {
      const uniquePaths = Array.from(new Set(relPaths)).slice(0, MAX_EXTERNAL_RESOURCES);
      if (uniquePaths.length === 0) return {};

      const resolvedEntries = await Promise.all(
        uniquePaths.map(async (relPath) => {
          const uri = await resolveSiblingUri(parentUri, relPath, sameFolderMap);
          return uri ? ([relPath, uri] as const) : null;
        }),
      );
      const valid = resolvedEntries.filter((e): e is readonly [string, string] => e !== null);
      if (valid.length === 0) return {};

      const urlRes = await dispatch(getFileEntityUrl({ uris: valid.map(([, uri]) => uri) }));
      const map: Record<string, string> = {};
      valid.forEach(([relPath], idx) => {
        const signed = urlRes.urls?.[idx]?.url;
        if (signed) {
          map[relPath] = signed;
        }
      });
      return map;
    };

    const load = async () => {
      setPayload(null);
      setError(null);

      const fileUri = getFileLinkedUri(file);
      const parentUri = new CrUri(fileUri).parent();
      const sameFolderMap = new Map<string, FileResponse>();
      if (siblingFiles) {
        for (const sf of siblingFiles) {
          if (sf.type === FileType.file) {
            sameFolderMap.set(sf.name.toLowerCase(), sf);
          }
        }
      }

      const buffer = await fetchBuffer(fileUri, viewerState.version);
      if (cancelled) return;

      let mtlText: string | undefined;
      let resourceMap: Record<string, string> = {};

      if (ext === "gltf" && parentUri) {
        const text = new TextDecoder().decode(buffer);
        const refs = extractGltfExternalRefs(text);
        if (refs.length > 0) {
          resourceMap = await signResourceMap(parentUri, refs, sameFolderMap);
        }
      } else if (ext === "obj" && parentUri) {
        const text = new TextDecoder().decode(buffer);
        const mtlRefs = extractObjMtlRefs(text);
        if (mtlRefs.length === 0) {
          const fallbackMtl = `${fileNameNoExt(file.name)}.mtl`;
          if (sameFolderMap.has(fallbackMtl.toLowerCase())) {
            mtlRefs.push(fallbackMtl);
          }
        }

        for (const mtlRel of mtlRefs) {
          const mtlUri = await resolveSiblingUri(parentUri, mtlRel, sameFolderMap);
          if (!mtlUri) continue;
          try {
            const mtlBuf = await fetchBuffer(mtlUri);
            mtlText = new TextDecoder().decode(mtlBuf);
            const mtlParent = new CrUri(mtlUri).parent() ?? parentUri;
            const texRefs = extractMtlTextureRefs(mtlText);
            if (texRefs.length > 0) {
              resourceMap = await signResourceMap(mtlParent, texRefs, sameFolderMap);
            }
            break;
          } catch {
            // Ignore missing/unreadable optional MTL and render geometry with fallback material.
          }
        }
      } else if (ext === "fbx" && parentUri && sameFolderMap.size > 0) {
        const siblingTextures = Array.from(sameFolderMap.values())
          .filter((sf) => isSupportedTextureFilename(sf.name))
          .slice(0, MAX_EXTERNAL_RESOURCES);
        if (siblingTextures.length > 0) {
          try {
            const urlRes = await dispatch(
              getFileEntityUrl({ uris: siblingTextures.map((sf) => getFileLinkedUri(sf)) }),
            );
            siblingTextures.forEach((sf, idx) => {
              const signed = urlRes.urls?.[idx]?.url;
              if (signed) {
                resourceMap[sf.name] = signed;
              }
            });
          } catch {
            // Optional sibling textures; embedded FBX textures still work.
          }
        }
      }

      if (cancelled) return;
      setPayload({
        ext,
        buffer,
        mtlText,
        resourceMap,
      });
    };

    load().catch((err: unknown) => {
      if (cancelled || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [viewerState, reloadNonce]);

  return (
    <ViewerDialog
      file={viewerState?.file}
      fullScreenToggle
      dialogProps={{
        open: !!(viewerState && viewerState.open),
        onClose,
        fullWidth: true,
        maxWidth: "lg",
      }}
    >
      {error ? (
        <Box
          sx={{
            width: "100%",
            minHeight: "calc(100vh - 200px)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 1.5,
            p: 3,
            textAlign: "center",
          }}
        >
          <Warning color="warning" sx={{ fontSize: 40 }} />
          <Typography variant="subtitle1">{t("fileManager.model3dLoadFailed")}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 480, wordBreak: "break-word" }}>
            {error}
          </Typography>
          <Button variant="outlined" size="small" onClick={() => setReloadNonce((n) => n + 1)}>
            {t("uploader.retry")}
          </Button>
        </Box>
      ) : !payload ? (
        <ViewerLoading />
      ) : (
        <Suspense fallback={<ViewerLoading />}>
          <ModelCanvas payload={payload} />
        </Suspense>
      )}
    </ViewerDialog>
  );
};

export default ModelViewer;
