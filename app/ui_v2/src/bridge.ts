import type {
  AiAssistantConfig,
  AiAssistantResult,
  BatchMergeItem,
  FileParameterSummary,
  LayoutMode,
  SliceSettings,
  WorkspaceMode,
} from "./types";

export interface BridgeConfig {
  machines: string[];
  materials: string[];
  machine: string;
  process: string;
  filament: string;
  bed: string;
  layoutMode?: LayoutMode;
  layoutModes?: Partial<Record<WorkspaceMode, LayoutMode>>;
  layoutModeNeedsMigration?: boolean;
  outputDir: string;
  toolbox?: {
    hideSeam: boolean;
    topIroning: boolean;
    smoothCoefficient?: string;
  };
}

export interface BridgeImportedFile {
  path: string;
  name: string;
  relativePath?: string;
  size: number;
  material?: string;
  color?: string;
  preview?: string;
  fileSettings?: FileParameterSummary;
  mergeParts?: number;
  mergeIssue?: string;
}

export interface BridgeTask {
  id: string;
  status: "running" | "done" | "error" | "cancelled";
  progress: number;
  message: string;
  logs: string[];
  outputDir: string;
  startedAt: number;
  finishedAt: number | null;
  sliceEngine?: "orca" | "bambu" | "";
  artifacts?: Partial<Record<"gcode" | "editable", {
    name: string;
    size: number;
    files?: Array<{ name: string; size: number }>;
  }>>;
  results?: Array<{
    file?: string;
    slice_checked?: boolean;
    support_verified?: boolean;
    total_actual_hours?: number | null;
    total_plates?: number;
    output_files?: string[];
    warnings?: string[];
    needs_attention?: boolean;
    layout_only?: boolean;
    layout_checked?: boolean;
    editable_file?: string;
    print_file?: string;
    plates?: Array<{
      name: string;
      actual_hours?: number | null;
      printTimeS?: number | null;
      outputPlate?: number;
    }>;
  }>;
  nativePlateStats?: Array<{
    plate: number;
    name: string;
    objects: number;
    summary: Record<string, unknown>;
    statsError?: string;
  }>;
}

export function getSliceArtifactUrl(
  taskId: string,
  kind: "gcode" | "editable",
) {
  return `${bridgeBase()}/api/result-file?${new URLSearchParams({
    task: taskId,
    kind,
  }).toString()}`;
}

export function getSliceBundleUrl(
  taskId: string,
  kind: "gcode" | "editable",
) {
  return `${bridgeBase()}/api/result-bundle?${new URLSearchParams({
    task: taskId,
    kind,
  }).toString()}`;
}

export function getSliceGcodeUrl(taskId: string, plate = 1) {
  return `${bridgeBase()}/api/result-gcode?${new URLSearchParams({
    task: taskId,
    plate: String(Math.max(1, plate)),
  }).toString()}`;
}

export function getSliceToolpathUrl(
  taskId: string,
  plate = 1,
  layer = -1,
) {
  return `${bridgeBase()}/api/result-toolpath?${new URLSearchParams({
    task: taskId,
    plate: String(Math.max(1, plate)),
    layer: String(layer),
  }).toString()}`;
}

export function getSliceToolpathBufferUrl(taskId: string, plate = 1) {
  return `${bridgeBase()}/api/result-toolpath-buffer?${new URLSearchParams({
    task: taskId,
    plate: String(Math.max(1, plate)),
  }).toString()}`;
}

export interface LayoutPreviewItem {
  name: string;
  source: string;
  color: string;
  polygon: Array<[number, number]>;
  rotation: number;
  x: number;
  y: number;
  placeholder: boolean;
  mesh_id?: string;
  footprint_kind?: "body" | "support-projection" | "wipe-tower";
}

export interface LayoutPreviewPlate {
  plate: number;
  fill: number;
  items: LayoutPreviewItem[];
}

export interface LayoutPreviewData {
  kind: "fast-top-view";
  approximate: boolean;
  mode: string;
  plate_size: [number, number];
  plates: LayoutPreviewPlate[];
  total_plates: number;
  total_items: number;
  elapsed_ms: number;
  cache_hits: number;
  step_conversion_pending?: boolean;
  warnings: string[];
  fill_capacity: Record<string, number>;
  fill_analysis?: Record<string, {
    capacity: number;
    theoreticalAreaBound: number;
    contourAreaMm2: number;
    contourUtilization: number;
    rotations: number[];
    strategy: string;
  }>;
  source_layout_preserved: boolean;
  note: string;
  footprint_note?: string;
  mesh_assets?: Record<string, {
    vertices: number[];
    indices: number[];
    triangle_count: number;
    source_triangle_count?: number;
    decimated?: boolean;
    bounds: [number, number, number];
    placeholder?: boolean;
    silhouettes?: Record<string, Array<[number, number]>>;
  }>;
  layout_mode?: LayoutMode | "";
  support_projected_area?: number;
  support_area_source?: "mesh" | "not-computed" | "disabled";
}

export interface LayoutCandidate {
  mode: LayoutMode;
  label: string;
  description: string;
  available: boolean;
  unavailableReason?: string;
  metrics: {
    plates: number;
    items: number;
    averageFill: number;
    supportArea: number;
    supportAreaSource: "mesh" | "not-computed" | "disabled";
    outOfBoundsItems: number;
    supportRisk: "low" | "medium" | "high" | "unavailable";
  };
  preview: LayoutPreviewData;
}

export interface LayoutValidation {
  id: string;
  taskId: string;
  artifact: string;
  status: "running" | "done" | "error" | "cancelled";
  progress: number;
  message: string;
  startedAt: number;
  finishedAt: number | null;
  totalPlates: number;
  plates: Array<{
    plate: number;
    name: string;
    objects: number;
    summary: Record<string, unknown>;
    statsError?: string;
  }>;
  error: string;
}

export interface OnboardingState {
  status: "first_install" | "updated" | "none";
  current_version: string;
  last_seen_version: string;
}

export interface BridgeState {
  busy: boolean;
  task: BridgeTask | null;
}

export interface BridgeMeta {
  version: string;
  usage: {
    total: number;
    events: Array<[string, number]>;
    recent: Array<Record<string, unknown>>;
  };
  learning: {
    summary: string;
    phraseRules: Array<{
      norm: string;
      overrides: Record<string, unknown>;
      hits?: number;
      enabled?: boolean;
    }>;
    defaults: Record<string, unknown>;
    samples: number;
  };
}

const DEFAULT_BRIDGE = "http://127.0.0.1:4180";

function bridgeBase() {
  const endpoint = import.meta.env.VITE_OCR_ENDPOINT
    ?? `${DEFAULT_BRIDGE}/api/ocr`;
  try {
    return new URL(endpoint).origin;
  } catch {
    return DEFAULT_BRIDGE;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${bridgeBase()}${path}`, init);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `本机服务返回 ${response.status}`);
  }
  return payload as T;
}

function uploadModelFile(
  sessionId: string,
  file: File,
  onProgress?: (loaded: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const query = new URLSearchParams({
      session: sessionId,
      relativePath: file.webkitRelativePath || file.name,
    });
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${bridgeBase()}/api/import/file?${query.toString()}`);
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => {
      onProgress?.(Math.min(event.loaded, file.size));
    };
    xhr.onload = () => {
      const payload = xhr.response ?? {};
      if (xhr.status >= 200 && xhr.status < 300 && payload.ok !== false) {
        onProgress?.(file.size);
        resolve();
        return;
      }
      reject(new Error(
        payload.error || `导入 ${file.name} 失败，本机服务返回 ${xhr.status}`,
      ));
    };
    xhr.onerror = () => reject(new Error(`导入 ${file.name} 时连接中断`));
    xhr.onabort = () => reject(new Error(`导入 ${file.name} 已取消`));
    onProgress?.(0);
    xhr.send(file);
  });
}

export async function getBridgeConfig() {
  return request<BridgeConfig & { ok: true }>("/api/config");
}

export async function setLayoutModePreference(
  mode: WorkspaceMode,
  layoutMode: LayoutMode,
) {
  return request<{
    ok: true;
    layoutModes: Partial<Record<WorkspaceMode, LayoutMode>>;
  }>("/api/layout-mode", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode, layoutMode }),
  });
}

export async function getAiConfig() {
  return request<AiAssistantConfig & { ok: true }>("/api/ai/config");
}

export async function saveAiConfig(input: {
  enabled: boolean;
  baseUrl: string;
  model: string;
  timeoutSeconds: number;
  apiKey?: string;
  clearApiKey?: boolean;
}) {
  return request<AiAssistantConfig & { ok: true }>("/api/ai/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function testAiConnection() {
  return request<{
    ok: true;
    reply: string;
    elapsedMs: number;
  }>("/api/ai/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export async function askAiAssistant(input: {
  text: string;
  settings: SliceSettings;
  models: string[];
  task: { status: string };
}) {
  return request<AiAssistantResult & { ok: true }>("/api/ai/assistant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function getLayoutPreview(input: {
  mode: WorkspaceMode;
  models: Array<{ path: string; color?: string }>;
  settings: SliceSettings;
  batchItems?: BatchMergeItem[];
  includeMeshes?: boolean;
  fastLayout?: boolean;
}) {
  return request<LayoutPreviewData & { ok: true }>("/api/layout-preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function getLayoutCandidates(input: {
  mode: WorkspaceMode;
  models: Array<{ path: string; color?: string }>;
  settings: SliceSettings;
  batchItems?: BatchMergeItem[];
}) {
  return request<{
    ok: true;
    kind: "layout-candidates";
    mode: WorkspaceMode;
    candidates: LayoutCandidate[];
    note: string;
  }>("/api/layout-candidates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function startLayoutValidation(taskId: string) {
  return request<{
    ok: true;
    validation: LayoutValidation | null;
  }>("/api/layout-validation/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ taskId }),
  });
}

export async function getLayoutValidation() {
  return request<{
    ok: true;
    validation: LayoutValidation | null;
  }>("/api/layout-validation/state");
}

export async function cancelLayoutValidation() {
  return request<{
    ok: true;
    cancelled: boolean;
    validation: LayoutValidation | null;
  }>("/api/layout-validation/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export async function getOnboardingState() {
  return request<OnboardingState & { ok: true }>("/api/onboarding");
}

export async function acknowledgeOnboarding(version: string) {
  return request<OnboardingState & { ok: true }>("/api/onboarding/ack", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version }),
  });
}

export async function uploadModels(
  files: File[],
  onProgress?: (progress: {
    fileName: string;
    fileIndex: number;
    fileCount: number;
    loadedBytes: number;
    totalBytes: number;
  }) => void,
) {
  const started = await request<{ ok: true; sessionId: string }>(
    "/api/import/start",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
  const totalBytes = files.reduce((total, file) => total + file.size, 0);
  let completedBytes = 0;
  for (const [index, file] of files.entries()) {
    await uploadModelFile(started.sessionId, file, (loaded) => {
      onProgress?.({
        fileName: file.name,
        fileIndex: index + 1,
        fileCount: files.length,
        loadedBytes: completedBytes + loaded,
        totalBytes,
      });
    });
    completedBytes += file.size;
  }
  return request<{
    ok: true;
    jobs: BridgeImportedFile[];
    issues?: string[];
  }>(`/api/import/finish?session=${encodeURIComponent(started.sessionId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export async function releaseUploads() {
  return request<{ ok: true; removed: number }>("/api/import/release", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export async function parseOnServer(text: string, models: string[]) {
  return request<{
    ok: true;
    overrides: Record<string, unknown>;
    parts: string[];
  }>("/api/parse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, models }),
  });
}

export async function startSliceJob({
  mode,
  models,
  settings,
  command,
  outputDir,
  batchItems,
}: {
  mode: WorkspaceMode;
  models: string[];
  settings: SliceSettings;
  command: string;
  outputDir: string;
  batchItems?: BatchMergeItem[];
}) {
  return request<{ ok: true; taskId: string } & BridgeState>("/api/slice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode, models, settings, command, outputDir, batchItems,
    }),
  });
}

export async function getTaskState() {
  return request<{ ok: true } & BridgeState>("/api/state");
}

export async function cancelTask() {
  return request<{ ok: boolean } & BridgeState>("/api/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export async function openOutput(path: string) {
  return request<{ ok: true }>("/api/open-output", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
}

export async function chooseOutput() {
  return request<{ ok: true; path: string }>("/api/choose-output", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export async function getMetadata() {
  return request<{ ok: true } & BridgeMeta>("/api/meta");
}

export async function updateRule(
  action: "toggle" | "remove" | "clear" | "remove-default",
  norm = "",
  enabled = true,
) {
  return request<{ ok: true } & BridgeMeta>("/api/rules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, norm, enabled }),
  });
}

export async function getLocalLogs() {
  return request<{ ok: true; path: string; text: string }>("/api/logs");
}

export async function openLogDirectory() {
  return request<{ ok: true; path: string }>("/api/open-logs");
}
