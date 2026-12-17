import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Canvas, useLoader, useThree } from "@react-three/fiber";
import { Billboard, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import {
  STUDIO_CAMERA_FOV,
  type CameraView,
} from "@chestnutlabs/gcode-renderer-three";
import type { FeatureRoleValue } from "@chestnutlabs/toolpath-core";
import {
  getSliceToolpathBufferUrl,
  type BridgeTask,
  type LayoutPreviewData,
  type LayoutPreviewItem,
} from "../bridge";
import type { PreviewScheme } from "../gcodePalette";
import BambuToolpathViewport from "./BambuToolpathViewport";
import { UploadIcon } from "./ui/icons";

type ModelView = CameraView;

function ViewCube({
  view,
  onView,
  onFit,
}: {
  view: ModelView;
  onView: (view: ModelView) => void;
  onFit: () => void;
}) {
  return (
    <div className="studio-nav-widget">
      <div className="studio-view-cube" aria-label="相机视角方块">
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <polygon points="32,3 59,18 32,33 5,18" />
          <polygon points="5,18 32,33 32,61 5,46" />
          <polygon points="59,18 32,33 32,61 59,46" />
        </svg>
        <button
          className="studio-view-cube__face studio-view-cube__face--top"
          type="button"
          aria-label="切换到俯视"
          title="俯视"
          onClick={() => onView("top")}
        >
          顶
        </button>
        <button
          className="studio-view-cube__face studio-view-cube__face--front"
          type="button"
          aria-label="切换到正视"
          title="正视"
          onClick={() => onView("front")}
        >
          前
        </button>
        <button
          className="studio-view-cube__face studio-view-cube__face--right"
          type="button"
          aria-label="切换到右视"
          title="右视"
          onClick={() => onView("right")}
        >
          右
        </button>
        <button
          className="studio-view-cube__center"
          type="button"
          aria-label="切换到等轴测视角"
          title="等轴测视角"
          onClick={() => onView("iso")}
        />
      </div>
      <button
        className="studio-fit-button"
        type="button"
        aria-label="重置为等轴测视角并适配场景"
        title="重置为默认等轴测视角并适配模型大小"
        onClick={onFit}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 3H4a1 1 0 0 0-1 1v4M16 3h4a1 1 0 0 1 1 1v4M8 21H4a1 1 0 0 1-1-1v-4M16 21h4a1 1 0 0 0 1-1v-4" />
          <path d="m12 7 4 2.4v5.2L12 17l-4-2.4V9.4L12 7Zm0 0v10M8 9.4l4 2.3 4-2.3" />
        </svg>
      </button>
      <span className="studio-nav-widget__label">
        {view === "top" ? "顶部" : view === "front" ? "前方" : view === "right" ? "右侧" : "等轴测"}
      </span>
    </div>
  );
}

function InstancedPreviewGroup({
  items,
  asset,
  rotation,
}: {
  items: LayoutPreviewItem[];
  asset: NonNullable<LayoutPreviewData["mesh_assets"]>[string];
  rotation: number;
}) {
  const geometry = useMemo(() => {
    const rounded = Math.round(rotation);
    const angle = (rounded >= 0 && rounded <= 3 ? rounded * 90 : rounded)
      * Math.PI / 180;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    let minimumX = Infinity;
    let minimumY = Infinity;
    for (let index = 0; index < asset.vertices.length; index += 3) {
      const x = asset.vertices[index];
      const y = asset.vertices[index + 1];
      minimumX = Math.min(minimumX, x * cosine - y * sine);
      minimumY = Math.min(minimumY, x * sine + y * cosine);
    }
    const positions: number[] = [];
    for (let index = 0; index < asset.vertices.length; index += 3) {
      const x = asset.vertices[index];
      const y = asset.vertices[index + 1];
      const z = asset.vertices[index + 2];
      positions.push(
        x * cosine - y * sine - minimumX,
        z,
        -(x * sine + y * cosine - minimumY),
      );
    }
    const result = new THREE.BufferGeometry();
    result.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(positions), 3),
    );
    result.setIndex(
      new THREE.BufferAttribute(new Uint32Array(asset.indices), 1),
    );
    result.computeVertexNormals();
    result.computeBoundingSphere();
    result.computeBoundingBox();
    return result;
  }, [asset, rotation]);
  const instancedMesh = useMemo(() => {
    const material = new THREE.MeshStandardMaterial({
      roughness: 0.72,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.InstancedMesh(
      geometry,
      material,
      Math.max(1, items.length),
    );
    const matrix = new THREE.Matrix4();
    const color = new THREE.Color();
    items.forEach((item, index) => {
      matrix.makeTranslation(item.x, 0, -item.y);
      mesh.setMatrixAt(index, matrix);
      mesh.setColorAt(index, color.set(item.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    return mesh;
  }, [geometry, items]);
  useEffect(() => () => {
    geometry.dispose();
    instancedMesh.material.dispose();
    instancedMesh.dispose();
  }, [geometry, instancedMesh]);
  return <primitive object={instancedMesh} />;
}

function CameraRig({
  view,
  bed,
  fitNonce,
}: {
  view: ModelView;
  bed: [number, number];
  fitNonce: number;
}) {
  const controls = useRef<any>(null);
  const { camera, invalidate, size } = useThree();
  const desired = useMemo(() => {
    const [width, depth] = bed;
    const center = new THREE.Vector3(width / 2, 18, -depth / 2);
    if (view === "top") {
      const perspective = camera as THREE.PerspectiveCamera;
      const halfFov = THREE.MathUtils.degToRad((perspective.fov || 42) / 2);
      const aspect = Math.max(0.1, size.width / Math.max(1, size.height));
      const distanceToFit = Math.max(
        depth / (2 * Math.tan(halfFov)),
        width / (2 * Math.tan(halfFov) * aspect),
      );
      return {
        position: new THREE.Vector3(
          width / 2,
          distanceToFit * 1.22 + 12,
          -depth / 2 + 0.01,
        ),
        target: new THREE.Vector3(width / 2, 0, -depth / 2),
      };
    }
    if (view === "front") {
      return {
        position: new THREE.Vector3(width / 2, depth * 0.48, depth * 1.15),
        target: center,
      };
    }
    if (view === "back") {
      return {
        position: new THREE.Vector3(width / 2, depth * 0.48, -depth * 2.15),
        target: center,
      };
    }
    if (view === "left") {
      return {
        position: new THREE.Vector3(-width * 0.65, Math.max(width, depth) * 0.65, -depth / 2),
        target: center,
      };
    }
    if (view === "right") {
      return {
        position: new THREE.Vector3(width * 1.65, Math.max(width, depth) * 0.65, -depth / 2),
        target: center,
      };
    }
    return {
      position: new THREE.Vector3(width * 1.14, Math.max(width, depth) * 0.92, depth * 1.34),
      target: new THREE.Vector3(width / 2, 0, -depth / 2),
    };
  }, [bed, camera, size.height, size.width, view]);
  useEffect(() => {
    camera.position.copy(desired.position);
    if (controls.current) {
      controls.current.target.copy(desired.target);
      controls.current.update();
    }
    invalidate();
  }, [camera, desired, fitNonce, invalidate]);
  return (
    <OrbitControls
      ref={controls}
      makeDefault
      target={[bed[0] / 2, 0, -bed[1] / 2]}
      enableDamping
      dampingFactor={0.085}
      enablePan
      enableZoom
      zoomToCursor
      screenSpacePanning
      minDistance={40}
      maxDistance={Math.max(bed[0], bed[1]) * 4}
      rotateSpeed={0.62}
      panSpeed={0.72}
      zoomSpeed={0.86}
      mouseButtons={{
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.PAN,
      }}
    />
  );
}

function ModelScene({
  preview,
  plateIndex,
  view,
  fitNonce,
}: {
  preview: LayoutPreviewData;
  plateIndex: number;
  view: ModelView;
  fitNonce: number;
}) {
  const bed = preview.plate_size;
  const plate = preview.plates[Math.min(plateIndex, preview.plates.length - 1)];
  const assets = preview.mesh_assets ?? {};
  const instanceGroups = useMemo(() => {
    const groups = new Map<string, {
      asset: NonNullable<LayoutPreviewData["mesh_assets"]>[string];
      rotation: number;
      items: LayoutPreviewItem[];
    }>();
    for (const item of plate?.items ?? []) {
      const asset = item.mesh_id ? assets[item.mesh_id] : undefined;
      if (!asset || !item.mesh_id) continue;
      const key = `${item.mesh_id}:${item.rotation}`;
      const group = groups.get(key) ?? {
        asset,
        rotation: item.rotation,
        items: [],
      };
      group.items.push(item);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [assets, plate]);
  return (
    <>
      <color attach="background" args={["#f7f9f7"]} />
      <ambientLight intensity={1.8} />
      <hemisphereLight args={["#ffffff", "#8fa79b", 1.35]} />
      <directionalLight
        position={[bed[0] * 0.35, Math.max(bed[0], bed[1]) * 0.85, -bed[1] * 0.2]}
        intensity={2.8}
        castShadow
        shadow-mapSize={[2048, 2048]}
      />
      <gridHelper
        args={[Math.max(bed[0], bed[1]) * 1.2, 24, "#9fb5a9", "#dbe5df"]}
        position={[bed[0] / 2, -0.8, -bed[1] / 2]}
      />
      <mesh position={[bed[0] / 2, -0.55, -bed[1] / 2]} receiveShadow>
        <boxGeometry args={[bed[0], 0.8, bed[1]]} />
        <meshStandardMaterial color="#eef3ef" roughness={0.82} />
      </mesh>
      {instanceGroups.map((group, index) => (
        <InstancedPreviewGroup
          key={`${index}-${group.rotation}-${group.items.length}`}
          asset={group.asset}
          rotation={group.rotation}
          items={group.items}
        />
      ))}
      <CameraRig view={view} bed={bed} fitNonce={fitNonce} />
    </>
  );
}

function ThumbnailScene({
  image,
  preview,
  view,
  fitNonce,
}: {
  image: string;
  preview: LayoutPreviewData | null;
  view: ModelView;
  fitNonce: number;
}) {
  const texture = useLoader(THREE.TextureLoader, image);
  texture.colorSpace = THREE.SRGBColorSpace;
  const bed = preview?.plate_size ?? [256, 256];
  return (
    <>
      <color attach="background" args={["#1d2227"]} />
      <ambientLight intensity={1.5} />
      <gridHelper
        args={[Math.max(bed[0], bed[1]) * 1.2, 24, "#77818b", "#353c43"]}
        position={[bed[0] / 2, -0.8, -bed[1] / 2]}
      />
      <mesh position={[bed[0] / 2, -0.58, -bed[1] / 2]}>
        <boxGeometry args={[bed[0], 0.8, bed[1]]} />
        <meshStandardMaterial color="#444b52" roughness={0.84} />
      </mesh>
      <Billboard position={[bed[0] / 2, 38, -bed[1] / 2]}>
        <mesh>
          <planeGeometry args={[92, 92]} />
          <meshBasicMaterial
            map={texture}
            transparent
            opacity={0.9}
            side={THREE.DoubleSide}
            depthTest={false}
          />
        </mesh>
      </Billboard>
      <CameraRig
        view={view}
        bed={bed}
        fitNonce={fitNonce}
      />
    </>
  );
}

export default function StudioViewport({
  preview,
  loading,
  error,
  modeLabel,
  loadingImage,
  task,
  plateIndex,
  onPlateChange,
  scheme,
  hiddenRoles,
  seamsVisible,
  onSchemeChange,
  onRetry,
  onFiles,
  importing = false,
}: {
  preview: LayoutPreviewData | null;
  loading: boolean;
  error: string;
  modeLabel: string;
  loadingImage?: string;
  task: BridgeTask | null;
  plateIndex: number;
  onPlateChange: (index: number) => void;
  scheme: PreviewScheme;
  hiddenRoles: FeatureRoleValue[];
  seamsVisible: boolean;
  onSchemeChange: (scheme: PreviewScheme) => void;
  onRetry: () => void;
  onFiles?: (files: File[]) => void;
  importing?: boolean;
}) {
  const [view, setView] = useState<ModelView>("iso");
  const [gcodeError, setGcodeError] = useState("");
  const [parseProgress, setParseProgress] = useState(0);
  const [layerCount, setLayerCount] = useState(0);
  const [visibleLayer, setVisibleLayer] = useState(0);
  const [renderedLayer, setRenderedLayer] = useState(-1);
  const [fitNonce, setFitNonce] = useState(0);
  const [fileDragActive, setFileDragActive] = useState(false);
  const fileDragDepth = useRef(0);

  const artifactTaskId = task?.artifacts?.gcode ? task.id : "";

  useEffect(() => {
    setLayerCount(0);
    setVisibleLayer(0);
    setRenderedLayer(-1);
    setParseProgress(0);
  }, [artifactTaskId, plateIndex]);

  /*
  useEffect(() => {
    if (!artifactTaskId) {
      setGcodeBytes(null);
      setGcodeError("");
      setLayerCount(0);
      return;
    }
    const controller = new AbortController();
    setGcodeError("");
    void fetch(getSliceArtifactUrl(artifactTaskId, "gcode"), {
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`读取切片结果失败：${response.status}`);
        return response.arrayBuffer();
      })
      .then((buffer) => setGcodeBytes(new Uint8Array(buffer)))
      .catch((reason) => {
        if (controller.signal.aborted) return;
        setGcodeError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => controller.abort();
  }, [artifactTaskId]);
  */

  const activePlate = preview?.plates[plateIndex] ?? preview?.plates[0];
  const totalPlates = preview?.total_plates ?? (task ? 1 : 0);
  const bed = preview?.plate_size ?? [256, 256];
  const renderedMeshItems = (
    activePlate?.items.filter(
      (item) => Boolean(
        item.mesh_id && preview?.mesh_assets?.[item.mesh_id],
      ),
    ).length ?? 0
  );
  const toolpathUrl = artifactTaskId
    ? getSliceToolpathBufferUrl(artifactTaskId, plateIndex + 1)
    : "";
  const showToolpath = Boolean(toolpathUrl && preview?.mesh_assets);
  const changeView = (nextView: ModelView) => {
    setView(nextView);
  };
  const resetCamera = () => {
    setView("iso");
    setFitNonce((value) => value + 1);
  };
  const hasFileDrag = (event: React.DragEvent) => (
    Array.from(event.dataTransfer.types).includes("Files")
  );
  const resetFileDrag = () => {
    fileDragDepth.current = 0;
    setFileDragActive(false);
  };

  return (
    <section className="studio-viewport" aria-label={`${modeLabel}三维工作区`}>
      <h2 className="studio-viewport__title">3D 快速预览</h2>
      <div className="studio-viewport__topbar">
        {totalPlates > 1 ? (
          <select
            className="studio-plate-select"
            value={Math.min(plateIndex, totalPlates - 1)}
            aria-label="选择盘"
            onChange={(event) => onPlateChange(Number(event.target.value))}
          >
            {preview?.plates.map((plate, index) => (
              <option key={plate.plate} value={index}>盘 {plate.plate}</option>
            ))}
          </select>
        ) : null}
        <span className="studio-viewport__mode">
          {preview
            ? `${preview.total_plates} 盘 · ${preview.total_items} 件 · `
            : ""}
          {showToolpath ? "切片预览" : loading ? "计算布局…" : "摆盘预览"}
        </span>
      </div>

      <div
        className={`studio-viewport__canvas${fileDragActive ? " is-file-dragging" : ""}`}
        data-rendered-items={renderedMeshItems}
        onDragEnter={(event) => {
          if (!onFiles || importing || !hasFileDrag(event)) return;
          event.preventDefault();
          fileDragDepth.current += 1;
          setFileDragActive(true);
        }}
        onDragOver={(event) => {
          if (!onFiles || importing || !hasFileDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(event) => {
          if (!fileDragActive) return;
          fileDragDepth.current = Math.max(0, fileDragDepth.current - 1);
          if (fileDragDepth.current === 0) {
            setFileDragActive(false);
          }
        }}
        onDrop={(event) => {
          if (!onFiles || importing || !hasFileDrag(event)) return;
          event.preventDefault();
          resetFileDrag();
          onFiles(Array.from(event.dataTransfer.files));
        }}
      >
        {fileDragActive ? (
          <div className="studio-file-drop" role="status" aria-live="polite">
            <span className="studio-file-drop__icon" aria-hidden="true">
              <UploadIcon />
            </span>
            <strong>松手导入模型</strong>
            <span>支持 STL、3MF、STEP 和 STP</span>
          </div>
        ) : null}
        {error || gcodeError ? (
          <div className="studio-viewport__message is-error">
            <strong>3D 预览暂不可用</strong>
            <span>{error || gcodeError}</span>
            <button
              type="button"
              className="button studio-viewport__retry"
              onClick={() => {
                setGcodeError("");
                onRetry();
              }}
            >
              重新加载预览
            </button>
          </div>
        ) : showToolpath && preview ? (
          <BambuToolpathViewport
            toolpathUrl={toolpathUrl}
            preview={preview}
            plateIndex={Math.min(plateIndex, preview.plates.length - 1)}
            view={view}
            fitNonce={fitNonce}
            scheme={scheme}
            hiddenRoles={hiddenRoles}
            selectedLayer={visibleLayer}
            layerCount={layerCount}
            seamsVisible={seamsVisible}
            onLayerCount={(count) => {
              if (!layerCount) {
                onSchemeChange("feature");
                setVisibleLayer(Math.max(0, count - 1));
              }
              setLayerCount(count);
            }}
            onProgress={setParseProgress}
            onLayerRendered={setRenderedLayer}
            onError={setGcodeError}
          />
        ) : preview && preview.plates.length && preview.mesh_assets ? (
          <Canvas
            frameloop="demand"
            dpr={[1, 1.5]}
            camera={{ fov: STUDIO_CAMERA_FOV, near: 0.1, far: 5000 }}
            gl={{
              antialias: true,
              powerPreference: "high-performance",
              alpha: false,
            }}
            performance={{ min: 0.65 }}
          >
            <ModelScene
              preview={preview}
              plateIndex={Math.min(plateIndex, preview.plates.length - 1)}
              view={view}
              fitNonce={fitNonce}
            />
          </Canvas>
        ) : loading && loadingImage ? (
          <div className="studio-thumbnail-stage">
            <Canvas
              frameloop="demand"
              dpr={[1, 1.5]}
              camera={{ fov: STUDIO_CAMERA_FOV, near: 0.1, far: 5000 }}
              gl={{
                antialias: true,
                powerPreference: "high-performance",
                alpha: false,
              }}
            >
              <ThumbnailScene
                image={loadingImage}
                preview={preview}
                view={view}
                fitNonce={fitNonce}
              />
            </Canvas>
            <span className="studio-thumbnail-stage__status">
              <strong>模型已载入</strong>
              可先旋转缩略图，正在生成可交互网格…
            </span>
          </div>
        ) : (
          <div className="studio-viewport__message">
            <strong>{loading ? "正在生成三维摆盘" : "导入模型后显示三维摆盘"}</strong>
            <span>也可以把 STL、3MF、STEP 直接拖到这里</span>
          </div>
        )}
      </div>

      <ViewCube view={view} onView={changeView} onFit={resetCamera} />

      {showToolpath ? (
        <div className="studio-layer-control">
          <span className="studio-layer-control__label">
            {layerCount
              ? `层 ${Math.min(visibleLayer + 1, layerCount)} / ${layerCount}`
              : "正在解析层…"}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(0, layerCount - 1)}
            value={visibleLayer}
            disabled={!layerCount}
            aria-label="预览层"
            onChange={(event) => setVisibleLayer(Number(event.target.value))}
          />
          {!layerCount && parseProgress > 0 ? (
            <span className="studio-layer-control__progress">
              {Math.round(parseProgress * 100)}%
            </span>
          ) : layerCount && renderedLayer !== visibleLayer ? (
            <span className="studio-layer-control__progress">载入中</span>
          ) : null}
        </div>
      ) : null}

      {showToolpath || preview ? (
        <div className="studio-viewport__hint">
          左键旋转 · 中键/右键平移 · 滚轮缩放
          {activePlate ? ` · ${activePlate.items.length} 件` : ""}
        </div>
      ) : null}

    </section>
  );
}
