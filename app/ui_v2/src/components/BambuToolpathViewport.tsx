import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type { FeatureRoleValue } from "@chestnutlabs/toolpath-core";
import type { CameraView } from "@chestnutlabs/gcode-renderer-three";
import type { LayoutPreviewData } from "../bridge";
import {
  FEATURE_PALETTE,
  SEAM_COLOR,
  type PreviewScheme,
} from "../gcodePalette";

type LayerData = {
  count: number;
  segments: Float32Array<ArrayBufferLike>;
  layerOffsets: Uint32Array<ArrayBufferLike>;
};

type ToolpathPayload = {
  layerCount: number;
  count: number;
  segments: Float32Array<ArrayBufferLike>;
  layerOffsets: Uint32Array<ArrayBufferLike>;
  seamOffsets: Uint32Array<ArrayBufferLike>;
  seams: Float32Array<ArrayBufferLike>;
};

const TOOLPATH_CACHE_LIMIT = 4;
const toolpathCache = new Map<string, ToolpathPayload>();

function rememberToolpath(url: string, payload: ToolpathPayload) {
  toolpathCache.delete(url);
  toolpathCache.set(url, payload);
  while (toolpathCache.size > TOOLPATH_CACHE_LIMIT) {
    const oldest = toolpathCache.keys().next().value;
    if (oldest === undefined) break;
    toolpathCache.delete(oldest);
  }
}

function decodeToolpathBuffer(buffer: ArrayBuffer): ToolpathPayload {
  if (buffer.byteLength < 64) {
    throw new Error("刀路缓冲格式无效");
  }
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  if (magic !== "PFTB" || view.getUint16(4, true) !== 1) {
    throw new Error("刀路缓冲版本不兼容");
  }
  const layerCount = view.getUint32(8, true);
  const count = view.getUint32(12, true);
  const seamCount = view.getUint32(16, true);
  const segmentsOffset = view.getUint32(20, true);
  const layerOffsetsOffset = view.getUint32(24, true);
  const seamOffsetsOffset = view.getUint32(28, true);
  const seamsOffset = view.getUint32(32, true);
  const totalBytes = view.getUint32(36, true);
  if (
    totalBytes > buffer.byteLength
    || layerOffsetsOffset + (layerCount + 1) * 4 > buffer.byteLength
    || seamOffsetsOffset + (layerCount + 1) * 4 > buffer.byteLength
    || seamsOffset + seamCount * 16 > buffer.byteLength
    || segmentsOffset + count * 36 > buffer.byteLength
  ) {
    throw new Error("刀路缓冲尺寸不完整");
  }
  return {
    layerCount,
    count,
    segments: new Float32Array(buffer, segmentsOffset, count * 9),
    layerOffsets: new Uint32Array(buffer, layerOffsetsOffset, layerCount + 1),
    seamOffsets: new Uint32Array(buffer, seamOffsetsOffset, layerCount + 1),
    seams: new Float32Array(buffer, seamsOffset, seamCount * 4),
  };
}

function ShellMesh({
  items,
  asset,
  rotation,
  opacity,
  fallbackColor,
}: {
  items: NonNullable<LayoutPreviewData["plates"][number]["items"]>;
  asset: NonNullable<LayoutPreviewData["mesh_assets"]>[string];
  rotation: number;
  opacity: number;
  fallbackColor: string;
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
    result.setIndex(new THREE.BufferAttribute(new Uint32Array(asset.indices), 1));
    result.computeVertexNormals();
    result.computeBoundingBox();
    result.computeBoundingSphere();
    return result;
  }, [asset, rotation]);
  const mesh = useMemo(() => {
    const material = new THREE.MeshStandardMaterial({
      color: "#ffffff",
      roughness: 0.78,
      metalness: 0,
      side: THREE.DoubleSide,
      transparent: opacity < 0.98,
      opacity,
      depthWrite: opacity > 0.7,
    });
    const result = new THREE.InstancedMesh(
      geometry,
      material,
      Math.max(1, items.length),
    );
    const matrix = new THREE.Matrix4();
    const tint = new THREE.Color();
    items.forEach((item, index) => {
      matrix.makeTranslation(item.x, 0, -item.y);
      result.setMatrixAt(index, matrix);
      result.setColorAt(
        index,
        tint.set(item.color || fallbackColor),
      );
    });
    result.instanceMatrix.needsUpdate = true;
    if (result.instanceColor) result.instanceColor.needsUpdate = true;
    result.computeBoundingSphere();
    return result;
  }, [fallbackColor, geometry, items, opacity]);
  useEffect(() => () => {
    geometry.dispose();
    mesh.material.dispose();
    mesh.dispose();
  }, [geometry, mesh]);
  return <primitive object={mesh} visible frustumCulled={false} />;
}

function ExtrusionLayer({
  data,
  indices,
  layerEnds,
  role,
  scheme,
  filamentColor,
  selectedLayer,
}: {
  data: LayerData;
  indices: Uint32Array<ArrayBufferLike>;
  layerEnds: Uint32Array<ArrayBufferLike>;
  role: number;
  scheme: PreviewScheme;
  filamentColor: string;
  selectedLayer: number;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const mesh = useMemo(() => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const palette = FEATURE_PALETTE[role];
    const material = new THREE.MeshStandardMaterial({
      color: scheme === "feature" && palette
        ? new THREE.Color().setRGB(
          palette[0],
          palette[1],
          palette[2],
          THREE.SRGBColorSpace,
        )
        : filamentColor,
      roughness: 0.82,
      metalness: 0,
    });
    const result = new THREE.InstancedMesh(
      geometry,
      material,
      Math.max(1, indices.length),
    );
    const matrix = new THREE.Matrix4();
    const basis = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const axisX = new THREE.Vector3();
    const axisY = new THREE.Vector3();
    const axisZ = new THREE.Vector3();
    for (let output = 0; output < indices.length; output += 1) {
      const index = indices[output];
      const offset = index * 9;
      const p0x = data.segments[offset];
      const p0y = data.segments[offset + 2];
      const p0z = -data.segments[offset + 1];
      const p1x = data.segments[offset + 3];
      const p1y = data.segments[offset + 5];
      const p1z = -data.segments[offset + 4];
      const dx = p1x - p0x;
      const dy = p1y - p0y;
      const dz = p1z - p0z;
      const length = Math.hypot(dx, dy, dz);
      if (length < 0.0001) {
        matrix.makeScale(0.0001, 0.0001, 0.0001);
        result.setMatrixAt(output, matrix);
        continue;
      }
      const dirX = dx / length;
      const dirY = dy / length;
      const dirZ = dz / length;
      let rightX = -dirZ;
      let rightY = 0;
      let rightZ = dirX;
      const rightLength = Math.hypot(rightX, rightZ);
      if (rightLength < 0.000001) {
        rightX = 1;
        rightZ = 0;
      } else {
        rightX /= rightLength;
        rightZ /= rightLength;
      }
      const upX = rightY * dirZ - rightZ * dirY;
      const upY = rightZ * dirX - rightX * dirZ;
      const upZ = rightX * dirY - rightY * dirX;
      const halfWidth = Math.max(
        0.04,
        (data.segments[offset + 6] || 0.42) / 2,
      );
      const layerHeight = Math.max(
        0.01,
        data.segments[offset + 7] || 0.2,
      );
      axisX.set(dirX, dirY, dirZ);
      axisY.set(upX, upY, upZ).normalize();
      axisZ.set(rightX, rightY, rightZ).normalize();
      basis.makeBasis(axisX, axisY, axisZ);
      quaternion.setFromRotationMatrix(basis);
      position.set(
        (p0x + p1x) / 2,
        (p0y + p1y) / 2,
        (p0z + p1z) / 2,
      );
      scale.set(
        length + halfWidth * 0.36,
        layerHeight * 0.84,
        Math.max(0.08, halfWidth * 2),
      );
      matrix.compose(position, quaternion, scale);
      result.setMatrixAt(output, matrix);
    }
    result.instanceMatrix.needsUpdate = true;
    result.count = 0;
    result.frustumCulled = false;
    result.renderOrder = 15;
    result.computeBoundingSphere();
    return result;
  }, [data, filamentColor, indices, role, scheme]);
  useEffect(() => () => {
    mesh.geometry.dispose();
    mesh.material.dispose();
    mesh.dispose();
  }, [mesh]);
  useEffect(() => {
    const layer = Math.min(
      layerEnds.length - 1,
      Math.max(0, selectedLayer + 1),
    );
    mesh.count = Math.min(indices.length, layerEnds[layer] ?? 0);
    invalidate();
  }, [indices.length, invalidate, layerEnds, mesh, selectedLayer]);
  return (
    <primitive object={mesh} visible frustumCulled={false} />
  );
}

function SeamMarkers({
  seams,
  visibleCount,
}: {
  seams: Float32Array<ArrayBufferLike>;
  visibleCount: number;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const mesh = useMemo(() => {
    const geometry = new THREE.CylinderGeometry(0.28, 0.28, 0.08, 8);
    const material = new THREE.MeshBasicMaterial({
      color: SEAM_COLOR,
      depthTest: false,
    });
    const count = seams.length / 4;
    const result = new THREE.InstancedMesh(
      geometry,
      material,
      Math.max(1, count),
    );
    const matrix = new THREE.Matrix4();
    for (let index = 0, output = 0; index < seams.length; index += 4) {
      matrix.makeTranslation(
        seams[index],
        seams[index + 2] + 0.04,
        -seams[index + 1],
      );
      result.setMatrixAt(output, matrix);
      output += 1;
    }
    result.instanceMatrix.needsUpdate = true;
    result.renderOrder = 20;
    result.computeBoundingSphere();
    return result;
  }, [seams]);
  useEffect(() => () => {
    mesh.geometry.dispose();
    mesh.material.dispose();
    mesh.dispose();
  }, [mesh]);
  useEffect(() => {
    mesh.count = Math.max(0, Math.min(mesh.instanceMatrix.count, visibleCount));
    invalidate();
  }, [invalidate, mesh, visibleCount]);
  useEffect(() => {
    invalidate();
  }, [invalidate, mesh]);
  return <primitive object={mesh} visible frustumCulled={false} />;
}

function CameraRig({
  preview,
  plateIndex,
  view,
  fitNonce,
}: {
  preview: LayoutPreviewData;
  plateIndex: number;
  view: CameraView;
  fitNonce: number;
}) {
  const controls = useRef<any>(null);
  const { camera, invalidate } = useThree();
  const framing = useMemo(() => {
    const bed = preview.plate_size;
    const plate = preview.plates[Math.min(plateIndex, preview.plates.length - 1)];
    const assets = preview.mesh_assets ?? {};
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = 0;
    let maxY = 30;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const item of plate?.items ?? []) {
      const asset = item.mesh_id ? assets[item.mesh_id] : undefined;
      if (!asset) continue;
      const width = asset.bounds[0];
      const depth = asset.bounds[1];
      const rounded = Math.round(item.rotation);
      const angle = (rounded >= 0 && rounded <= 3 ? rounded * 90 : rounded)
        * Math.PI / 180;
      const cosine = Math.abs(Math.cos(angle));
      const sine = Math.abs(Math.sin(angle));
      const rotatedWidth = width * cosine + depth * sine;
      const rotatedDepth = width * sine + depth * cosine;
      minX = Math.min(minX, item.x);
      maxX = Math.max(maxX, item.x + rotatedWidth);
      maxY = Math.max(maxY, asset.bounds[2]);
      minZ = Math.min(minZ, -item.y - rotatedDepth);
      maxZ = Math.max(maxZ, -item.y);
    }
    const fallback = {
      center: new THREE.Vector3(bed[0] / 2, 20, -bed[1] / 2),
      radius: Math.max(40, Math.max(bed[0], bed[1]) * 0.42),
    };
    if (!Number.isFinite(minX) || !Number.isFinite(minZ)) return fallback;
    const center = new THREE.Vector3(
      (minX + maxX) / 2,
      (minY + maxY) / 2,
      (minZ + maxZ) / 2,
    );
    const radius = Math.max(
      12,
      Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2,
    );
    return { center, radius: radius * 1.18 };
  }, [plateIndex, preview]);
  const desired = useMemo(() => {
    const { center, radius } = framing;
    const distance = radius * 2.25;
    if (view === "top" || view === "bottom") {
      return {
        position: center.clone().add(
          new THREE.Vector3(0.01, view === "top" ? distance : -distance, 0),
        ),
        target: center,
      };
    }
    if (view === "front") {
      return {
        position: center.clone().add(new THREE.Vector3(0, 0, distance)),
        target: center,
      };
    }
    if (view === "back") {
      return {
        position: center.clone().add(new THREE.Vector3(0, 0, -distance)),
        target: center,
      };
    }
    if (view === "left") {
      return {
        position: center.clone().add(new THREE.Vector3(-distance, 0, 0)),
        target: center,
      };
    }
    if (view === "right") {
      return {
        position: center.clone().add(new THREE.Vector3(distance, 0, 0)),
        target: center,
      };
    }
    return {
      position: center.clone().add(
        new THREE.Vector3(distance * 0.72, distance * 0.68, distance * 0.72),
      ),
      target: center,
    };
  }, [framing, view]);
  useEffect(() => {
    camera.position.copy(desired.position);
    camera.lookAt(desired.target);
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
      target={framing.center}
      enableDamping
      dampingFactor={0.085}
      zoomToCursor
      screenSpacePanning
      mouseButtons={{
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.PAN,
      }}
      minDistance={8}
      maxDistance={800}
    />
  );
}

export default function BambuToolpathViewport({
  toolpathUrl,
  preview,
  plateIndex,
  view,
  fitNonce,
  scheme,
  hiddenRoles,
  selectedLayer,
  layerCount,
  seamsVisible,
  onLayerCount,
  onLayerRendered,
  onProgress,
  onError,
}: {
  toolpathUrl: string;
  preview: LayoutPreviewData;
  plateIndex: number;
  view: CameraView;
  fitNonce: number;
  scheme: PreviewScheme;
  hiddenRoles: FeatureRoleValue[];
  selectedLayer: number;
  layerCount: number;
  seamsVisible: boolean;
  onLayerCount: (count: number) => void;
  onLayerRendered: (layer: number) => void;
  onProgress: (progress: number) => void;
  onError: (message: string) => void;
}) {
  const callbacksRef = useRef({
    onLayerCount,
    onLayerRendered,
    onProgress,
    onError,
  });
  callbacksRef.current = {
    onLayerCount,
    onLayerRendered,
    onProgress,
    onError,
  };
  const [layerData, setLayerData] = useState<LayerData | null>(null);
  const [seams, setSeams] = useState<Float32Array<ArrayBufferLike>>(
    new Float32Array(0),
  );
  const [seamOffsets, setSeamOffsets] = useState<Uint32Array<ArrayBufferLike>>(
    new Uint32Array(1),
  );
  const roleGroups = useMemo(() => {
    if (!layerData) return [];
    const groups = new Map<number, {
      indices: number[];
      layerEnds: Uint32Array;
    }>();
    const layerCount = Math.max(0, layerData.layerOffsets.length - 1);
    for (let layer = 0; layer < layerCount; layer += 1) {
      const start = layerData.layerOffsets[layer];
      const end = layerData.layerOffsets[layer + 1];
      for (let index = start; index < end; index += 1) {
        const role = Math.round(layerData.segments[index * 9 + 8]);
        let group = groups.get(role);
        if (!group) {
          group = {
            indices: [],
            layerEnds: new Uint32Array(layerCount + 1),
          };
          groups.set(role, group);
        }
        group.indices.push(index);
      }
      for (const group of groups.values()) {
        group.layerEnds[layer + 1] = group.indices.length;
      }
    }
    return [...groups.entries()].map(([role, group]) => ({
      role,
      indices: new Uint32Array(group.indices),
      layerEnds: group.layerEnds,
    }));
  }, [layerData]);
  const hiddenRoleSet = useMemo(
    () => new Set<number>(hiddenRoles),
    [hiddenRoles],
  );
  const visibleRoleGroups = useMemo(
    () => roleGroups.filter((group) => !hiddenRoleSet.has(group.role)),
    [hiddenRoleSet, roleGroups],
  );
  const visibleSegmentCount = visibleRoleGroups.reduce((total, group) => (
    total + (
      group.layerEnds[
        Math.min(
          group.layerEnds.length - 1,
          Math.max(0, selectedLayer + 1),
        )
      ] ?? 0
    )
  ), 0);
  const visibleSeamCount = seamOffsets[
    Math.min(
      seamOffsets.length - 1,
      Math.max(0, selectedLayer + 1),
    )
  ] ?? 0;

  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    callbacksRef.current.onProgress(0);
    const applyPayload = (payload: ToolpathPayload) => {
      if (disposed) return;
      setLayerData({
        count: payload.count,
        segments: payload.segments,
        layerOffsets: payload.layerOffsets,
      });
      setSeams(payload.seams);
      setSeamOffsets(payload.seamOffsets);
      callbacksRef.current.onLayerCount(payload.layerCount);
      callbacksRef.current.onProgress(1);
    };
    const cached = toolpathCache.get(toolpathUrl);
    if (cached) {
      applyPayload(cached);
      return () => {
        disposed = true;
        controller.abort();
      };
    }
    void fetch(toolpathUrl, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`读取切片刀路失败：${response.status}`);
        }
        return response.arrayBuffer();
      })
      .then((buffer) => {
        const payload = decodeToolpathBuffer(buffer);
        rememberToolpath(toolpathUrl, payload);
        applyPayload(payload);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          callbacksRef.current.onError(
            error instanceof Error ? error.message : String(error),
          );
        }
      });
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [toolpathUrl]);

  useEffect(() => {
    if (layerData) callbacksRef.current.onLayerRendered(selectedLayer);
  }, [layerData, selectedLayer]);

  const plate = preview.plates[Math.min(plateIndex, preview.plates.length - 1)];
  const assets = preview.mesh_assets ?? {};
  const groups = useMemo(() => {
    const result = new Map<string, {
      asset: NonNullable<LayoutPreviewData["mesh_assets"]>[string];
      rotation: number;
      items: NonNullable<LayoutPreviewData["plates"][number]["items"]>;
    }>();
    for (const item of plate?.items ?? []) {
      const asset = item.mesh_id ? assets[item.mesh_id] : undefined;
      if (!asset || !item.mesh_id) continue;
      const key = `${item.mesh_id}:${item.rotation}`;
      const group = result.get(key) ?? {
        asset,
        rotation: item.rotation,
        items: [],
      };
      group.items.push(item);
      result.set(key, group);
    }
    return [...result.values()];
  }, [assets, plate]);

  if (!preview || plateIndex >= preview.total_plates) return null;
  const itemCount = plate?.items.length ?? 0;
  const shellOpacity = layerData?.count
    ? (itemCount >= 8 ? 0.5 : 0.03)
    : 0.72;
  const filamentColor = plate?.items[0]?.color || "#70c78b";

  return (
    <div
      className="bambu-toolpath-preview"
      data-toolpath-segments={visibleSegmentCount}
      data-toolpath-layer={layerData ? selectedLayer : -1}
      data-toolpath-seams-visible={visibleSeamCount}
    >
      <Canvas
      frameloop="demand"
      dpr={[1, 1.5]}
      camera={{ fov: 34, near: 0.1, far: 5000 }}
      gl={{
        antialias: true,
        powerPreference: "high-performance",
        alpha: false,
      }}
      onCreated={({ gl }) => {
        gl.domElement.dataset.middleMouse = "pan";
      }}
    >
      <color attach="background" args={["#1d2227"]} />
      <ambientLight intensity={0.45} />
      <hemisphereLight args={["#d6e1ea", "#20252a", 0.75]} />
      <directionalLight position={[80, 150, 90]} intensity={1.8} castShadow />
      <gridHelper
        args={[320, 32, "#77818b", "#353c43"]}
        position={[preview.plate_size[0] / 2, -0.8, -preview.plate_size[1] / 2]}
      />
      <mesh position={[
        preview.plate_size[0] / 2,
        -0.58,
        -preview.plate_size[1] / 2,
      ]}>
        <boxGeometry args={[preview.plate_size[0], 0.8, preview.plate_size[1]]} />
        <meshStandardMaterial color="#444b52" roughness={0.84} />
      </mesh>
      {groups.map((group, index) => (
        <ShellMesh
          key={`shell-${index}-${group.items.length}`}
          asset={group.asset}
          rotation={group.rotation}
          items={group.items}
          opacity={shellOpacity}
          fallbackColor={filamentColor}
        />
      ))}
      {layerData ? visibleRoleGroups.map((group) => (
        <ExtrusionLayer
          key={`role-${group.role}`}
          data={layerData}
          indices={group.indices}
          layerEnds={group.layerEnds}
          role={group.role}
          scheme={scheme}
          filamentColor={filamentColor}
          selectedLayer={selectedLayer}
        />
      )) : null}
      {seamsVisible && seams.length ? (
        <SeamMarkers seams={seams} visibleCount={visibleSeamCount} />
      ) : null}
      <CameraRig
        preview={preview}
        plateIndex={plateIndex}
        view={view}
        fitNonce={fitNonce}
      />
      </Canvas>
    </div>
  );
}
