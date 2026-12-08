import {
  Box,
  Chip,
  FormControl,
  IconButton,
  MenuItem,
  Paper,
  Select,
  SelectChangeEvent,
  Stack,
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import FacebookCircularProgress from "../../Common/CircularProgress.tsx";
import ArrowClockwise from "../../Icons/ArrowClockwise.tsx";
import ArrowSync from "../../Icons/ArrowSync.tsx";
import BorderAll from "../../Icons/BorderAll.tsx";
import Grid from "../../Icons/Grid.tsx";
import Moon from "../../Icons/Moon.tsx";
import Pause from "../../Icons/Pause.tsx";
import Play from "../../Icons/Play.tsx";
import Sunny from "../../Icons/Sunny.tsx";
import Warning from "../../Icons/Warning.tsx";
import { buildResourceURLModifier, ModelPayload } from "./assetResolver.ts";

export interface ModelCanvasProps {
  payload: ModelPayload;
  onError?: (message: string) => void;
}

interface ModelStats {
  meshes: number;
  triangles: number;
}

interface LoadedModelResult {
  object: THREE.Object3D;
  animations: THREE.AnimationClip[];
  cleanupLoaders: () => void;
}

const DARK_BG = 0x1a1d21;
const LIGHT_BG = 0xf4f6f8;

function disposeMaterial(mat: THREE.Material) {
  const anyMat = mat as unknown as Record<string, unknown>;
  for (const key of Object.keys(anyMat)) {
    const val = anyMat[key];
    if (val instanceof THREE.Texture) {
      val.dispose();
    }
  }
  mat.dispose();
}

function disposeObject3D(root: THREE.Object3D) {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points) {
      obj.geometry?.dispose();
      if (Array.isArray(obj.material)) {
        obj.material.forEach(disposeMaterial);
      } else if (obj.material) {
        disposeMaterial(obj.material);
      }
    }
  });
}

function computeModelStats(root: THREE.Object3D): ModelStats {
  let meshes = 0;
  let triangles = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry) {
      meshes++;
      const geom = obj.geometry;
      if (geom.index) {
        triangles += Math.floor(geom.index.count / 3);
      } else if (geom.attributes.position) {
        triangles += Math.floor(geom.attributes.position.count / 3);
      }
    }
  });
  return { meshes, triangles };
}

function applyWireframe(root: THREE.Object3D, enabled: boolean, originalMap: WeakMap<THREE.Material, boolean>) {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.material) return;
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of materials) {
      if ("wireframe" in mat) {
        const wMat = mat as THREE.Material & { wireframe: boolean };
        if (!originalMap.has(mat)) {
          originalMap.set(mat, Boolean(wMat.wireframe));
        }
        wMat.wireframe = enabled ? true : originalMap.get(mat) ?? false;
      }
    }
  });
}

function fitCameraToObject(
  object: THREE.Object3D,
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
): { radius: number; target: THREE.Vector3; position: THREE.Vector3 } {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) {
    const pos = new THREE.Vector3(2, 1.5, 2);
    const target = new THREE.Vector3(0, 0, 0);
    camera.position.copy(pos);
    camera.near = 0.01;
    camera.far = 1000;
    camera.updateProjectionMatrix();
    controls.target.copy(target);
    controls.update();
    return { radius: 1, target, position: pos };
  }

  const center = box.getCenter(new THREE.Vector3());
  // Center horizontally around X/Z origin and rest the model bottom on Y = 0.
  object.position.x -= center.x;
  object.position.z -= center.z;
  object.position.y -= box.min.y;
  object.updateMatrixWorld(true);

  const centeredBox = new THREE.Box3().setFromObject(object);
  const sphere = centeredBox.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 0.001);
  const target = sphere.center.clone();

  const fovRad = THREE.MathUtils.degToRad(camera.fov);
  const dist = (radius / Math.sin(fovRad / 2)) * 1.35;
  const dir = new THREE.Vector3(1, 0.65, 1).normalize();
  const position = target.clone().addScaledVector(dir, dist);

  camera.near = Math.max(radius / 500, 0.001);
  camera.far = Math.max(radius * 200, 1000);
  camera.position.copy(position);
  camera.updateProjectionMatrix();

  controls.target.copy(target);
  controls.minDistance = radius * 0.1;
  controls.maxDistance = radius * 20;
  controls.update();

  return { radius, target, position };
}

function inspectGltfExtensions(
  ext: "glb" | "gltf",
  buffer: ArrayBuffer,
): {
  draco: boolean;
  ktx2: boolean;
  meshopt: boolean;
} {
  let jsonText = "";
  if (ext === "gltf") {
    jsonText = new TextDecoder().decode(buffer);
  } else if (buffer.byteLength >= 20) {
    const view = new DataView(buffer);
    // GLB header: magic "glTF" (0x46546c67), version, length, chunk0Length, chunk0Type (0x4e4f534a = JSON)
    const magic = view.getUint32(0, true);
    const chunk0Length = view.getUint32(12, true);
    const chunk0Type = view.getUint32(16, true);
    if (magic === 0x46546c67 && chunk0Type === 0x4e4f534a && 20 + chunk0Length <= buffer.byteLength) {
      jsonText = new TextDecoder().decode(new Uint8Array(buffer, 20, chunk0Length));
    }
  }
  return {
    draco: jsonText.includes("KHR_draco_mesh_compression"),
    ktx2: jsonText.includes("KHR_texture_basisu"),
    meshopt: jsonText.includes("EXT_meshopt_compression"),
  };
}

/**
 * Dynamically imports only the loader (and optional compression decoders) needed
 * for the current file so Vite splits each loader into its own tiny async chunk.
 */
async function loadModelByFormat(payload: ModelPayload, renderer: THREE.WebGLRenderer): Promise<LoadedModelResult> {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(buildResourceURLModifier(payload.resourceMap));

  const cleanupFns: Array<() => void> = [];
  const cleanupLoaders = () => {
    for (const fn of cleanupFns) {
      fn();
    }
  };

  const hasTgaRef = Object.keys(payload.resourceMap).some((k) => k.toLowerCase().endsWith(".tga"));
  if (hasTgaRef && (payload.ext === "fbx" || payload.ext === "obj")) {
    const { TGALoader } = await import("three/examples/jsm/loaders/TGALoader.js");
    manager.addHandler(/\.tga$/i, new TGALoader(manager));
  }

  switch (payload.ext) {
    case "glb":
    case "gltf": {
      const needed = inspectGltfExtensions(payload.ext, payload.buffer);
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const gltfLoader = new GLTFLoader(manager);
      gltfLoader.setCrossOrigin("anonymous");

      await Promise.all([
        needed.draco
          ? import("three/examples/jsm/loaders/DRACOLoader.js").then(({ DRACOLoader }) => {
              const dracoLoader = new DRACOLoader(manager);
              dracoLoader.setDecoderPath("/assets/draco/");
              gltfLoader.setDRACOLoader(dracoLoader);
              cleanupFns.push(() => dracoLoader.dispose());
            })
          : Promise.resolve(),
        needed.ktx2
          ? import("three/examples/jsm/loaders/KTX2Loader.js").then(({ KTX2Loader }) => {
              const ktx2Loader = new KTX2Loader(manager);
              ktx2Loader.setTranscoderPath("/assets/basis/");
              ktx2Loader.detectSupport(renderer);
              gltfLoader.setKTX2Loader(ktx2Loader);
              cleanupFns.push(() => ktx2Loader.dispose());
            })
          : Promise.resolve(),
        needed.meshopt
          ? import("three/examples/jsm/libs/meshopt_decoder.module.js").then(({ MeshoptDecoder }) => {
              gltfLoader.setMeshoptDecoder(MeshoptDecoder);
            })
          : Promise.resolve(),
      ]);

      const data = payload.ext === "gltf" ? new TextDecoder().decode(payload.buffer) : payload.buffer;
      const gltf = await gltfLoader.parseAsync(data, "");
      return {
        object: gltf.scene || gltf.scenes[0],
        animations: gltf.animations ?? [],
        cleanupLoaders,
      };
    }

    case "fbx": {
      const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
      const loader = new FBXLoader(manager);
      loader.setCrossOrigin("anonymous");
      const group = loader.parse(payload.buffer, "");
      return {
        object: group,
        animations: group.animations ?? [],
        cleanupLoaders,
      };
    }

    case "obj": {
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
      const objLoader = new OBJLoader(manager);
      const objText = new TextDecoder().decode(payload.buffer);

      if (payload.mtlText) {
        const { MTLLoader } = await import("three/examples/jsm/loaders/MTLLoader.js");
        const mtlLoader = new MTLLoader(manager);
        mtlLoader.setCrossOrigin("anonymous");
        const materials = mtlLoader.parse(payload.mtlText, "");
        materials.preload();
        objLoader.setMaterials(materials);
      }

      const group = objLoader.parse(objText);
      if (!payload.mtlText) {
        const fallbackMat = new THREE.MeshStandardMaterial({
          color: 0xcfd8dc,
          roughness: 0.55,
          metalness: 0.1,
          side: THREE.DoubleSide,
        });
        group.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            if (!child.geometry.attributes.normal) {
              child.geometry.computeVertexNormals();
            }
            if (Array.isArray(child.material)) {
              child.material.forEach(disposeMaterial);
            } else if (child.material) {
              disposeMaterial(child.material);
            }
            child.material = fallbackMat.clone();
          }
        });
        fallbackMat.dispose();
      }
      return {
        object: group,
        animations: [],
        cleanupLoaders,
      };
    }

    case "stl": {
      const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
      const loader = new STLLoader(manager);
      const geometry = loader.parse(payload.buffer);
      if (!geometry.attributes.normal) {
        geometry.computeVertexNormals();
      }
      const hasColors = Boolean(geometry.attributes.color);
      const material = new THREE.MeshStandardMaterial({
        color: hasColors ? 0xffffff : 0xb0bec5,
        vertexColors: hasColors,
        roughness: 0.45,
        metalness: 0.15,
      });
      const mesh = new THREE.Mesh(geometry, material);
      return {
        object: mesh,
        animations: [],
        cleanupLoaders,
      };
    }

    case "ply": {
      const { PLYLoader } = await import("three/examples/jsm/loaders/PLYLoader.js");
      const loader = new PLYLoader(manager);
      const geometry = loader.parse(payload.buffer);
      const hasColors = Boolean(geometry.attributes.color);
      const hasFaces = Boolean(geometry.index && geometry.index.count > 0);

      if (hasFaces) {
        if (!geometry.attributes.normal) {
          geometry.computeVertexNormals();
        }
        const material = new THREE.MeshStandardMaterial({
          color: hasColors ? 0xffffff : 0xb0bec5,
          vertexColors: hasColors,
          roughness: 0.5,
          metalness: 0.1,
          side: THREE.DoubleSide,
        });
        return {
          object: new THREE.Mesh(geometry, material),
          animations: [],
          cleanupLoaders,
        };
      }

      // Point-cloud PLY without triangle faces
      const pointMat = new THREE.PointsMaterial({
        size: 0.02,
        vertexColors: hasColors,
        color: hasColors ? 0xffffff : 0x7e57c2,
      });
      return {
        object: new THREE.Points(geometry, pointMat),
        animations: [],
        cleanupLoaders,
      };
    }
  }
}

const ModelCanvas: React.FC<ModelCanvasProps> = ({ payload, onError }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [parsing, setParsing] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [darkCanvas, setDarkCanvas] = useState(theme.palette.mode === "dark");
  const [showGrid, setShowGrid] = useState(true);
  const [wireframe, setWireframe] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [animationNames, setAnimationNames] = useState<string[]>([]);
  const [activeClipIndex, setActiveClipIndex] = useState(0);
  const [playing, setPlaying] = useState(true);

  const sceneRef = useRef<THREE.Scene | null>(null);
  const modelRootRef = useRef<THREE.Object3D | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const defaultCameraRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const originalWireframeRef = useRef<WeakMap<THREE.Material, boolean>>(new WeakMap());
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const clipsRef = useRef<THREE.AnimationClip[]>([]);
  const activeActionRef = useRef<THREE.AnimationAction | null>(null);
  const playingRef = useRef(true);

  useEffect(() => {
    playingRef.current = playing;
    if (activeActionRef.current) {
      activeActionRef.current.paused = !playing;
    }
  }, [playing]);

  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.background = new THREE.Color(darkCanvas ? DARK_BG : LIGHT_BG);
    }
  }, [darkCanvas]);

  useEffect(() => {
    if (gridRef.current) {
      gridRef.current.visible = showGrid;
    }
  }, [showGrid]);

  useEffect(() => {
    if (modelRootRef.current) {
      applyWireframe(modelRootRef.current, wireframe, originalWireframeRef.current);
    }
  }, [wireframe]);

  useEffect(() => {
    if (controlsRef.current) {
      controlsRef.current.autoRotate = autoRotate;
    }
  }, [autoRotate]);

  useEffect(() => {
    const mixer = mixerRef.current;
    const clips = clipsRef.current;
    if (!mixer || clips.length === 0) return;

    const clip = clips[activeClipIndex];
    if (!clip) return;

    activeActionRef.current?.stop();
    const action = mixer.clipAction(clip);
    action.reset();
    action.play();
    action.paused = !playingRef.current;
    activeActionRef.current = action;
  }, [activeClipIndex]);

  const handleResetCamera = useCallback(() => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const defaults = defaultCameraRef.current;
    if (!camera || !controls || !defaults) return;
    camera.position.copy(defaults.position);
    controls.target.copy(defaults.target);
    controls.update();
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let rafId = 0;
    let cleanupLoaders: (() => void) | null = null;
    let renderer: THREE.WebGLRenderer | null = null;
    let pmrem: THREE.PMREMGenerator | null = null;
    let envRT: THREE.WebGLRenderTarget | null = null;
    let controls: OrbitControls | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let loadedRoot: THREE.Object3D | null = null;
    let canvasEl: HTMLCanvasElement | null = null;

    setParsing(true);
    setRenderError(null);
    setStats(null);
    setAnimationNames([]);
    setActiveClipIndex(0);
    setPlaying(true);
    originalWireframeRef.current = new WeakMap();

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setRenderError(t("fileManager.model3dWebGLError"));
    };

    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    } catch (e) {
      const msg = t("fileManager.model3dWebGLError");
      setRenderError(msg);
      setParsing(false);
      onError?.(msg);
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;

    canvasEl = renderer.domElement;
    canvasEl.style.width = "100%";
    canvasEl.style.height = "100%";
    canvasEl.style.display = "block";
    canvasEl.addEventListener("webglcontextlost", handleContextLost);
    container.innerHTML = "";
    container.appendChild(canvasEl);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(darkCanvas ? DARK_BG : LIGHT_BG);
    sceneRef.current = scene;

    pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    envRT = pmrem.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    scene.environment = envRT.texture;

    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 0.8);
    hemiLight.position.set(0, 20, 0);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
    dirLight.position.set(5, 10, 7.5);
    scene.add(dirLight);

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 1000);
    cameraRef.current = camera;
    renderer.setSize(width, height, false);

    controls = new OrbitControls(camera, canvasEl);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.autoRotate = autoRotate;
    controls.autoRotateSpeed = 2.0;
    controlsRef.current = controls;

    resizeObserver = new ResizeObserver((entries) => {
      if (!renderer || !camera) return;
      for (const entry of entries) {
        const w = Math.max(Math.floor(entry.contentRect.width), 1);
        const h = Math.max(Math.floor(entry.contentRect.height), 1);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
      }
    });
    resizeObserver.observe(container);

    const clock = new THREE.Clock();
    const animate = () => {
      if (cancelled) return;
      rafId = requestAnimationFrame(animate);
      const delta = clock.getDelta();
      if (mixerRef.current && playingRef.current) {
        mixerRef.current.update(delta);
      }
      controls?.update();
      renderer?.render(scene, camera);
    };
    animate();

    loadModelByFormat(payload, renderer)
      .then((result) => {
        if (cancelled) {
          disposeObject3D(result.object);
          result.cleanupLoaders();
          return;
        }
        cleanupLoaders = result.cleanupLoaders;
        loadedRoot = result.object;
        modelRootRef.current = loadedRoot;
        scene.add(loadedRoot);

        const fit = fitCameraToObject(loadedRoot, camera, controls!);
        defaultCameraRef.current = {
          position: fit.position.clone(),
          target: fit.target.clone(),
        };

        const gridSize = Math.max(Math.ceil(fit.radius * 4), 2);
        const grid = new THREE.GridHelper(gridSize, 20, 0x607d8b, 0x455a64);
        grid.visible = showGrid;
        scene.add(grid);
        gridRef.current = grid;

        if (wireframe) {
          applyWireframe(loadedRoot, true, originalWireframeRef.current);
        }

        setStats(computeModelStats(loadedRoot));

        if (result.animations.length > 0) {
          const mixer = new THREE.AnimationMixer(loadedRoot);
          mixerRef.current = mixer;
          clipsRef.current = result.animations;
          setAnimationNames(
            result.animations.map((c, idx) => c.name || t("fileManager.model3dAnimationClip", { index: idx + 1 })),
          );
          const firstAction = mixer.clipAction(result.animations[0]);
          firstAction.play();
          firstAction.paused = !playingRef.current;
          activeActionRef.current = firstAction;
        }

        setParsing(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setRenderError(msg);
        setParsing(false);
        onError?.(msg);
      });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      canvasEl?.removeEventListener("webglcontextlost", handleContextLost);
      activeActionRef.current?.stop();
      activeActionRef.current = null;
      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      clipsRef.current = [];
      if (loadedRoot) {
        scene.remove(loadedRoot);
        disposeObject3D(loadedRoot);
      }
      if (gridRef.current) {
        scene.remove(gridRef.current);
        gridRef.current.geometry.dispose();
        if (Array.isArray(gridRef.current.material)) {
          gridRef.current.material.forEach(disposeMaterial);
        } else {
          disposeMaterial(gridRef.current.material);
        }
        gridRef.current = null;
      }
      cleanupLoaders?.();
      controls?.dispose();
      envRT?.dispose();
      pmrem?.dispose();
      renderer?.dispose();
      modelRootRef.current = null;
      sceneRef.current = null;
      controlsRef.current = null;
      cameraRef.current = null;
      if (container) {
        container.innerHTML = "";
      }
    };
  }, [payload]);

  const handleClipChange = (event: SelectChangeEvent<number>) => {
    setActiveClipIndex(Number(event.target.value));
  };

  return (
    <Box
      sx={{
        position: "relative",
        width: "100%",
        height: "100%",
        minHeight: "calc(100vh - 200px)",
        overflow: "hidden",
        bgcolor: darkCanvas ? "#1a1d21" : "#f4f6f8",
      }}
    >
      <Box
        ref={containerRef}
        sx={{
          width: "100%",
          height: "100%",
          minHeight: "calc(100vh - 200px)",
          cursor: "grab",
          "&:active": { cursor: "grabbing" },
        }}
      />

      {parsing && !renderError && (
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            bgcolor: "rgba(0,0,0,0.15)",
            pointerEvents: "none",
          }}
        >
          <FacebookCircularProgress />
        </Box>
      )}

      {renderError && (
        <Box
          sx={{
            position: "absolute",
            inset: 0,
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
            {renderError}
          </Typography>
        </Box>
      )}

      {!renderError && (
        <Paper
          elevation={2}
          sx={{
            position: "absolute",
            top: 12,
            right: 12,
            px: 0.75,
            py: 0.5,
            borderRadius: 2,
            display: "flex",
            alignItems: "center",
            gap: 0.25,
            bgcolor: (th) => (th.palette.mode === "dark" ? "rgba(30,30,30,0.85)" : "rgba(255,255,255,0.88)"),
            backdropFilter: "blur(6px)",
          }}
        >
          <Tooltip title={t("fileManager.model3dResetCamera")}>
            <IconButton size="small" onClick={handleResetCamera}>
              <ArrowClockwise fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("fileManager.model3dToggleGrid")}>
            <IconButton size="small" color={showGrid ? "primary" : "default"} onClick={() => setShowGrid((v) => !v)}>
              <Grid fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("fileManager.model3dToggleWireframe")}>
            <IconButton size="small" color={wireframe ? "primary" : "default"} onClick={() => setWireframe((v) => !v)}>
              <BorderAll fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("fileManager.model3dAutoRotate")}>
            <IconButton
              size="small"
              color={autoRotate ? "primary" : "default"}
              onClick={() => setAutoRotate((v) => !v)}
            >
              <ArrowSync fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("fileManager.model3dToggleBackground")}>
            <IconButton size="small" onClick={() => setDarkCanvas((v) => !v)}>
              {darkCanvas ? <Sunny fontSize="small" /> : <Moon fontSize="small" />}
            </IconButton>
          </Tooltip>
        </Paper>
      )}

      {!renderError && stats && (
        <Chip
          size="small"
          label={t("fileManager.model3dStats", {
            meshes: stats.meshes.toLocaleString(),
            triangles: stats.triangles.toLocaleString(),
          })}
          sx={{
            position: "absolute",
            bottom: 12,
            left: 12,
            bgcolor: (th) => (th.palette.mode === "dark" ? "rgba(30,30,30,0.82)" : "rgba(255,255,255,0.85)"),
            backdropFilter: "blur(6px)",
          }}
        />
      )}

      {!renderError && animationNames.length > 0 && (
        <Paper
          elevation={2}
          sx={{
            position: "absolute",
            bottom: 12,
            right: 12,
            px: 1,
            py: 0.5,
            borderRadius: 2,
            bgcolor: (th) => (th.palette.mode === "dark" ? "rgba(30,30,30,0.88)" : "rgba(255,255,255,0.9)"),
            backdropFilter: "blur(6px)",
          }}
        >
          <Stack direction="row" spacing={1} alignItems="center">
            <Tooltip title={playing ? t("fileManager.model3dPause") : t("fileManager.model3dPlay")}>
              <IconButton size="small" onClick={() => setPlaying((p) => !p)}>
                {playing ? <Pause fontSize="small" /> : <Play fontSize="small" />}
              </IconButton>
            </Tooltip>
            {animationNames.length === 1 ? (
              <Typography variant="caption" sx={{ maxWidth: 160 }} noWrap>
                {animationNames[0]}
              </Typography>
            ) : (
              <FormControl size="small" variant="standard" sx={{ minWidth: 120, maxWidth: 200 }}>
                <Select value={activeClipIndex} onChange={handleClipChange} disableUnderline sx={{ fontSize: 12 }}>
                  {animationNames.map((name, idx) => (
                    <MenuItem key={idx} value={idx} dense>
                      {name}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}
          </Stack>
        </Paper>
      )}
    </Box>
  );
};

export default ModelCanvas;
