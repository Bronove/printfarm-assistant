import { useEffect, useMemo, useRef, useState } from "react";
import AppHeader from "./components/AppHeader";
import BatchMergeWorkspace from "./components/BatchMergeWorkspace";
import ImportCard from "./components/ImportCard";
import ImportPolicyDialog from "./components/ImportPolicyDialog";
import OnboardingGuide, { type OnboardingMode } from "./components/OnboardingGuide";
import QueueCard from "./components/QueueCard";
import SettingsPanel from "./components/SettingsPanel";
import SettingsDialog from "./components/SettingsDialog";
import SliceResultPanel from "./components/SliceResultPanel";
import SmartCommandBar from "./components/SmartCommandBar";
import StudioViewport from "./components/StudioViewport";
import StatusBanner from "./components/ui/StatusBanner";
import WorkspaceActions from "./components/WorkspaceActions";
import { DEMO_JOBS, MODES } from "./data";
import { parseParameterCommand } from "./parameters";
import {
  acknowledgeOnboarding,
  askAiAssistant,
  cancelLayoutValidation,
  cancelTask,
  chooseOutput,
  getAiConfig,
  getBridgeConfig,
  getLayoutCandidates,
  getLayoutPreview,
  getLayoutValidation,
  getOnboardingState,
  getSliceArtifactUrl,
  getSliceBundleUrl,
  getTaskState,
  openOutput,
  parseOnServer,
  releaseUploads,
  setLayoutModePreference,
  startLayoutValidation,
  startSliceJob,
  uploadModels,
  type BridgeTask,
  type BridgeImportedFile,
  type LayoutCandidate,
  type LayoutPreviewData,
  type LayoutValidation,
  type OnboardingState,
} from "./bridge";
import type {
  AiAssistantConfig,
  AiCommandUiState,
  FileParameterSummary,
  ImportParameterPolicy,
  LayoutMode,
  ModelJob,
  OverridableParameter,
  SliceSettings,
  WorkspaceMode,
} from "./types";
import { logLocal } from "./client-log";
import type { FeatureRoleValue } from "@chestnutlabs/toolpath-core";
import type { PreviewScheme } from "./gcodePalette";

const PUBLIC_EDITION = import.meta.env.VITE_EDITION === "public";

const INITIAL_SETTINGS: SliceSettings = {
  printer: "Bambu Lab H2S",
  material: "PLA",
  bedType: "Textured PEI Plate",
  layerHeight: "0.16",
  infill: "15",
  pattern: "grid",
  supportMode: "tree_plate",
  autoArrange: false,
  orientation: false,
  tightPacking: false,
  minSupport: false,
  clone: "1",
  outputMode: "3mf",
  maxColors: "4",
  multicolorStrategy: "zero_flush",
  targetHours: "4",
  hideSeam: false,
  topIroning: false,
  smoothCoefficient: "",
  layoutMode: "compact",
  batchOutputMode: "combined",
  supportOverlap: false,
};

const INITIAL_LAYOUT_MODES: Record<WorkspaceMode, LayoutMode> = {
  workbench: "compact",
  batch: "compact",
  multicolor: "compact",
  figurine: "compact",
};

function formatBytes(size: number) {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function jobsFromFiles(files: File[]): ModelJob[] {
  return files
    .filter((file) => /\.(stl|3mf|step|stp)$/i.test(file.name))
    .map((file) => {
      const relativePath = file.webkitRelativePath || file.name;
      return {
        id: `local:${relativePath}-${file.lastModified}-${file.size}`,
        name: relativePath,
        sizeLabel: formatBytes(file.size),
        material: "待识别",
        color: "",
        state: "ready",
        quantity: "1",
        parameterSource: "current",
      };
    });
}

interface PendingImportReview {
  loading: boolean;
  imported: BridgeImportedFile[];
  localNames: string[];
  issues: string[];
  error?: string;
}

const POLICY_FIELDS: Partial<Record<keyof SliceSettings, OverridableParameter>> = {
  layerHeight: "layerHeight",
  infill: "infill",
  pattern: "pattern",
  supportMode: "support",
};

function applyFileValues(
  current: SliceSettings,
  policy: ImportParameterPolicy,
  file: FileParameterSummary,
): SliceSettings {
  const pattern = file.pattern?.toLowerCase();
  const patternValue: SliceSettings["pattern"] = pattern === "line"
    ? "lines"
    : pattern && ["grid", "lines", "gyroid", "honeycomb", "cubic"].includes(pattern)
      ? pattern as SliceSettings["pattern"]
      : current.pattern;
  const supportValue = !file.supportEnabled
    ? "off"
    : file.supportType?.toLowerCase().startsWith("tree")
      ? file.supportPlateOnly ? "tree_plate" : "tree_all"
      : file.supportPlateOnly ? "normal_plate" : "normal_all";
  return {
    ...current,
    layerHeight: !policy.overrides.layerHeight && file.layerHeight
      ? String(file.layerHeight).replace(/mm$/i, "").trim()
      : current.layerHeight,
    infill: !policy.overrides.infill && file.infill
      ? String(file.infill).replace(/%$/, "").trim()
      : current.infill,
    pattern: !policy.overrides.pattern && file.pattern
      ? patternValue
      : current.pattern,
    supportMode: !policy.overrides.support
      && typeof file.supportEnabled === "boolean"
      ? supportValue
      : current.supportMode,
    parameterPolicy: policy,
  };
}

function markExplicitOverride(
  current: SliceSettings,
  key: keyof SliceSettings,
): SliceSettings {
  const overrideKey = POLICY_FIELDS[key];
  const policy = current.parameterPolicy;
  if (!overrideKey || !policy || policy.mode === "habit") return current;
  return {
    ...current,
    parameterPolicy: {
      mode: "custom",
      overrides: {
        ...policy.overrides,
        [overrideKey]: true,
      },
    },
  };
}

function settingsForLayoutMode(
  settings: SliceSettings,
  mode: LayoutMode,
): SliceSettings {
  return {
    ...settings,
    layoutMode: mode,
    autoArrange: mode !== "original",
    tightPacking: mode === "compact" || mode === "support",
    minSupport: mode === "support",
    orientation: mode === "support" ? true : settings.orientation,
  };
}

function candidatePreviewWithSharedMeshes(
  candidate: LayoutPreviewData,
  current: LayoutPreviewData | null,
): LayoutPreviewData | null {
  const candidateAssets = candidate.mesh_assets || {};
  const sharedAssets = Object.keys(candidateAssets).length
    ? candidateAssets
    : current?.mesh_assets || {};
  const requiredIds = candidate.plates
    .flatMap((plate) => plate.items)
    .map((item) => item.mesh_id)
    .filter((meshId): meshId is string => Boolean(meshId));
  if (requiredIds.some((meshId) => !sharedAssets[meshId])) {
    return null;
  }
  return {
    ...candidate,
    fill_capacity: Object.keys(candidate.fill_capacity || {}).length
      ? candidate.fill_capacity
      : current?.fill_capacity || {},
    mesh_assets: sharedAssets,
    step_conversion_pending: (
      candidate.step_conversion_pending
      ?? current?.step_conversion_pending
      ?? false
    ),
  };
}

export default function App() {
  const [activeMode, setActiveMode] = useState<WorkspaceMode>("workbench");
  const activeModeRef = useRef<WorkspaceMode>("workbench");
  const [jobs, setJobs] = useState<ModelJob[]>([]);
  const [settings, setSettings] = useState<SliceSettings>(INITIAL_SETTINGS);
  const [command, setCommand] = useState("");
  const [summaries, setSummaries] = useState<string[]>([]);
  const [aiConfig, setAiConfig] = useState<AiAssistantConfig | null>(null);
  const [aiState, setAiState] = useState<AiCommandUiState>({ phase: "idle" });
  const [recentKeys, setRecentKeys] = useState<Array<keyof SliceSettings>>([]);
  const highlightTimer = useRef<number | null>(null);
  const parseTimer = useRef<number | null>(null);
  const bannerClearTimer = useRef<number | null>(null);
  const parseGeneration = useRef(0);
  const [banner, setBanner] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingImportReview | null>(null);
  const [taskLogs, setTaskLogs] = useState<string[]>([]);
  const [completedOutputDir, setCompletedOutputDir] = useState<string | null>(null);
  const [outputDir, setOutputDir] = useState("C:\\切片文件");
  const [machines, setMachines] = useState(["Bambu Lab H2S"]);
  const [materials, setMaterials] = useState(["PLA", "PETG", "ABS", "TPU"]);
  const [layoutPreview, setLayoutPreview] = useState<LayoutPreviewData | null>(null);
  const [layoutPreviewLoading, setLayoutPreviewLoading] = useState(false);
  const [layoutPreviewError, setLayoutPreviewError] = useState("");
  const [layoutCandidates, setLayoutCandidates] = useState<LayoutCandidate[]>([]);
  const [layoutCandidatesLoading, setLayoutCandidatesLoading] = useState(false);
  const [layoutValidation, setLayoutValidation] = useState<
    LayoutValidation | null
  >(null);
  const [selectedLayoutMode, setSelectedLayoutMode] = useState<LayoutMode>("compact");
  const selectedLayoutModeRef = useRef<LayoutMode>("compact");
  const [layoutModes, setLayoutModes] = useState<
    Record<WorkspaceMode, LayoutMode>
  >(INITIAL_LAYOUT_MODES);
  const [previewRetryNonce, setPreviewRetryNonce] = useState(0);
  const [activePlateIndex, setActivePlateIndex] = useState(0);
  const [sliceTask, setSliceTask] = useState<BridgeTask | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [workspaceView, setWorkspaceView] = useState<"prepare" | "preview">("prepare");
  const [previewScheme, setPreviewScheme] = useState<PreviewScheme>("summary");
  const [hiddenRoles, setHiddenRoles] = useState<FeatureRoleValue[]>([]);
  const [seamsVisible, setSeamsVisible] = useState(true);
  const layoutPreviewTimer = useRef<number | null>(null);
  const layoutPreviewGeneration = useRef(0);
  const layoutPreviewKeyRef = useRef("");
  const fullLayoutPreviewCache = useRef(
    new Map<string, LayoutPreviewData>(),
  );
  const [onboardingState, setOnboardingState] = useState<OnboardingState | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingMode, setOnboardingMode] = useState<OnboardingMode>("manual");

  const activeDefinition = useMemo(
    () => MODES.find((mode) => mode.id === activeMode) ?? MODES[0],
    [activeMode],
  );
  const sliceableJobs = jobs.filter((job) => job.serverPath);
  const canGenerate = sliceableJobs.length > 0;
  const previewKey = sliceableJobs
    .map((job) => `${job.serverPath}|${job.quantity || 1}|${job.color || ""}`)
    .join("\n");
  const layoutCacheBaseKey = [
    previewKey,
    activeMode,
    settings.printer,
    settings.bedType,
    settings.supportMode,
    settings.orientation,
    settings.autoArrange,
    settings.tightPacking,
    settings.minSupport,
    settings.clone,
    settings.maxColors,
    settings.multicolorStrategy,
  ].join("|");
  const mergedBatch = activeMode === "batch"
    && settings.batchOutputMode === "combined";
  const actionHint = sliceableJobs.length
    ? activeMode === "workbench"
      ? settings.outputMode === "3mf"
        ? `将按选定摆盘方案为 ${sliceableJobs.length} 个文件生成可编辑工程。`
        : `将按选定摆盘方案处理 ${sliceableJobs.length} 个简单文件并切片。`
      : activeMode === "multicolor"
        ? `将按多色策略处理 ${sliceableJobs.length} 个 3MF，并执行 Bambu 支撑检修。`
        : activeMode === "batch" && mergedBatch
          ? `将按数量展开 ${sliceableJobs.length} 个文件并切片，完成后从右上角导出。`
          : activeMode === "figurine"
            ? `将保留 ${sliceableJobs.length} 个手办文件的稳定朝向并检查细支撑。`
            : `将按同一套参数连续处理 ${sliceableJobs.length} 个文件。`
    : jobs.length
      ? "当前是演示任务。导入真实模型后才能启动切片。"
    : activeMode === "workbench"
      ? "先导入简单文件，工作台会保留当前朝向直接切片。"
      : "先选择模型文件夹，再按同一套参数连续切片。";
  const hasJobs = jobs.length > 0;
  const showingSliceResult = Boolean(
    sliceTask && workspaceView === "preview",
  );
  const primaryActionLabel = generating
    ? settings.outputMode === "3mf" ? "停止生成" : "停止切片"
    : activeMode === "batch"
      ? "按此方案批量切片"
      : activeMode === "multicolor"
        ? "按此方案多色排盘"
        : activeMode === "figurine"
          ? "按此方案生成手办切片"
          : settings.outputMode === "3mf"
            ? "按此方案生成工程"
            : "按此方案切片";
  const bannerTone = !banner
    ? "info"
    : /失败|无法|未连接|不存在|错误|不支持/.test(banner)
      ? "error"
      : /已取消|注意|未通过|需要处理/.test(banner)
        ? "warning"
        : /完成|已导入|已就绪/.test(banner)
          ? "success"
          : "info";
  const bannerTitle = bannerTone === "error"
    ? "需要处理"
    : bannerTone === "warning"
      ? "请留意"
      : bannerTone === "success"
        ? "界面已就绪"
        : "当前状态";

  useEffect(() => {
    setActivePlateIndex(0);
  }, [previewKey]);

  useEffect(() => {
    layoutPreviewKeyRef.current = "";
    fullLayoutPreviewCache.current.clear();
  }, [layoutCacheBaseKey]);

  useEffect(() => {
    activeModeRef.current = activeMode;
  }, [activeMode]);

  useEffect(() => {
    if (!sliceableJobs.length) {
      setLayoutCandidates([]);
      setLayoutCandidatesLoading(false);
      return;
    }
    let disposed = false;
    setLayoutCandidatesLoading(true);
    const timer = window.setTimeout(() => {
      void getLayoutCandidates({
        mode: activeMode,
        models: sliceableJobs.map((job) => ({
          path: job.serverPath as string,
          color: job.color,
        })),
        settings,
        batchItems: sliceableJobs.map((job) => ({
          path: job.serverPath as string,
          quantity: Math.max(1, Number(job.quantity || 1)),
          parameterSource: job.parameterSource || "file",
        })),
      })
        .then((result) => {
          if (disposed) return;
          setLayoutCandidates(result.candidates);
          const current = result.candidates.find(
            (candidate) => candidate.mode === selectedLayoutModeRef.current
              && candidate.available,
          );
          const fallback = result.candidates.find(
            (candidate) => candidate.mode === "compact" && candidate.available,
          ) ?? result.candidates.find((candidate) => candidate.available);
          const selected = current ?? fallback;
          if (selected) {
            selectedLayoutModeRef.current = selected.mode;
            setSelectedLayoutMode(selected.mode);
            setLayoutModes((current) => (
              current[activeMode] === selected.mode
                ? current
                : { ...current, [activeMode]: selected.mode }
            ));
            const cacheKey = `${layoutCacheBaseKey}|${selected.mode}`;
            setLayoutPreview((currentPreview) => (
              fullLayoutPreviewCache.current.get(cacheKey)
              || candidatePreviewWithSharedMeshes(
                selected.preview,
                currentPreview,
              )
              || currentPreview
            ));
          }
        })
        .catch((reason) => {
          if (disposed) return;
          setLayoutCandidates([]);
          setLayoutPreviewError(
            reason instanceof Error ? reason.message : String(reason),
          );
        })
        .finally(() => {
          if (!disposed) setLayoutCandidatesLoading(false);
        });
    }, 180);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [
    activeMode,
    previewKey,
    settings.autoArrange,
    settings.batchOutputMode,
    settings.bedType,
    settings.clone,
    settings.material,
    settings.maxColors,
    settings.minSupport,
    settings.multicolorStrategy,
    settings.orientation,
    settings.printer,
    settings.supportMode,
    settings.tightPacking,
  ]);

  useEffect(() => {
    if (layoutPreviewTimer.current !== null) {
      window.clearTimeout(layoutPreviewTimer.current);
    }
    if (!sliceableJobs.length) {
      setLayoutPreview(null);
      setLayoutPreviewLoading(false);
      setLayoutPreviewError("");
      return;
    }
    setLayoutPreviewLoading(true);
    setLayoutPreviewError("");
    const generation = ++layoutPreviewGeneration.current;
    layoutPreviewTimer.current = window.setTimeout(() => {
      const previewCacheKey = `${layoutCacheBaseKey}|${selectedLayoutMode}`;
      const cachedPreview = fullLayoutPreviewCache.current.get(
        previewCacheKey,
      );
      if (cachedPreview) {
        layoutPreviewKeyRef.current = previewKey;
        setLayoutPreview(cachedPreview);
        setLayoutPreviewLoading(false);
        setLayoutPreviewError("");
        return;
      }
      const effectiveSettings = settingsForLayoutMode(
        settings,
        selectedLayoutMode,
      );
      const previewInput = {
        mode: activeMode,
        models: sliceableJobs.map((job) => ({
          path: job.serverPath as string,
          color: job.color,
        })),
        settings: { ...effectiveSettings, outputMode: "gcode" as const },
        batchItems: sliceableJobs.map((job) => ({
          path: job.serverPath as string,
          quantity: Math.max(1, Number(job.quantity || 1)),
          parameterSource: job.parameterSource || "file",
        })),
      };
      void (async () => {
        try {
          const fast = await getLayoutPreview({
            ...previewInput,
            includeMeshes: false,
            fastLayout: true,
          });
          if (generation !== layoutPreviewGeneration.current) return;
          setLayoutPreview((currentPreview) => (
            candidatePreviewWithSharedMeshes(fast, currentPreview)
            || currentPreview
          ));
          setLayoutPreviewError("");
          if (
            fast.mesh_assets
            && Object.keys(fast.mesh_assets).length
            && !fast.step_conversion_pending
          ) {
            setLayoutPreviewLoading(false);
            return;
          }
          let complete = await getLayoutPreview({
            ...previewInput,
            includeMeshes: true,
            fastLayout: false,
          });
          if (generation !== layoutPreviewGeneration.current) return;
          layoutPreviewKeyRef.current = previewKey;
          fullLayoutPreviewCache.current.set(
            previewCacheKey,
            complete,
          );
          setLayoutPreview(complete);
          if (complete.step_conversion_pending) {
            setLayoutPreviewLoading(false);
            for (let attempt = 0; attempt < 90; attempt += 1) {
              await new Promise((resolve) => window.setTimeout(resolve, 1000));
              if (generation !== layoutPreviewGeneration.current) return;
              try {
                complete = await getLayoutPreview({
                  ...previewInput,
                  includeMeshes: true,
                  fastLayout: false,
                });
              } catch {
                continue;
              }
              if (generation !== layoutPreviewGeneration.current) return;
              layoutPreviewKeyRef.current = previewKey;
              fullLayoutPreviewCache.current.set(
                previewCacheKey,
                complete,
              );
              setLayoutPreview(complete);
              if (!complete.step_conversion_pending) break;
            }
          }
        } catch (error) {
          if (generation !== layoutPreviewGeneration.current) return;
          if (!layoutPreview) setLayoutPreview(null);
          setLayoutPreviewError(
            error instanceof Error ? error.message : String(error),
          );
        } finally {
          if (generation === layoutPreviewGeneration.current) {
            setLayoutPreviewLoading(false);
          }
        }
      })();
    }, 220);
    return () => {
      if (layoutPreviewTimer.current !== null) {
        window.clearTimeout(layoutPreviewTimer.current);
      }
    };
  }, [
    activeMode,
    previewKey,
    settings.batchOutputMode,
    settings.bedType,
    settings.clone,
    settings.printer,
    settings.supportMode,
    selectedLayoutMode,
    settings.tightPacking,
    previewRetryNonce,
  ]);

  const applyCommand = (value: string) => {
    if (layoutValidation?.status === "running") {
      void cancelLayoutValidation().catch(() => undefined);
    }
    setLayoutValidation(null);
    setSliceTask(null);
    setCompletedOutputDir(null);
    setCommand(value);
    setAiState({ phase: "idle" });
    const parsed = parseParameterCommand(value);
    let parsedLayoutMode: LayoutMode | null = null;
    if (parsed.patch.minSupport === true) {
      parsedLayoutMode = "support";
    } else if (parsed.patch.tightPacking === true) {
      parsedLayoutMode = "compact";
    } else if (parsed.patch.autoArrange === false) {
      parsedLayoutMode = "original";
    } else if (parsed.patch.autoArrange === true) {
      parsedLayoutMode = "fill";
    }
    if (parsedLayoutMode) {
      selectedLayoutModeRef.current = parsedLayoutMode;
      setSelectedLayoutMode(parsedLayoutMode);
    }
    setSettings((current) => {
      let next = { ...current, ...parsed.patch };
      for (const field of parsed.fields) {
        next = markExplicitOverride(next, field);
      }
      return next;
    });
    setSummaries(parsed.summaries);
    setRecentKeys(parsed.fields);
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setRecentKeys([]), 1200);
    if (parseTimer.current !== null) window.clearTimeout(parseTimer.current);
    const generation = ++parseGeneration.current;
    if (!value.trim()) {
      setSummaries([]);
      setRecentKeys([]);
      return;
    }
    const modelPaths = sliceableJobs
      .map((job) => job.serverPath as string);
    const asksQuestion = /建议|怎么|为什么|能不能|是否|更适合|稳妥|优化|有没有|帮我选|怎么办|怎么处理/.test(value);
    const shouldAskAi = !PUBLIC_EDITION && Boolean(
      aiConfig?.enabled
      && (parsed.fields.length === 0 || asksQuestion),
    );
    if (shouldAskAi) setAiState({ phase: "thinking" });
    parseTimer.current = window.setTimeout(() => {
      void parseOnServer(
        value,
        modelPaths,
      )
        .then((result) => {
          if (generation === parseGeneration.current) {
            setSummaries(result.parts.length
              ? result.parts
              : parsed.summaries);
          }
        })
        .catch(() => {
          if (generation === parseGeneration.current) {
            setSummaries(parsed.summaries);
          }
        });
      if (shouldAskAi) {
        void askAiAssistant({
          text: value,
          settings: { ...settings, ...parsed.patch },
          models: modelPaths,
          task: {
            status: generating
              ? "running"
              : sliceTask
                ? sliceTask.status
                : "idle",
          },
        })
          .then((result) => {
            if (generation !== parseGeneration.current) return;
            if (result.status === "disabled") {
              setAiState({ phase: "idle" });
              return;
            }
            setAiState({ phase: "result", result, applied: false });
          })
          .catch((error) => {
            if (generation !== parseGeneration.current) return;
            setAiState({
              phase: "error",
              message: error instanceof Error
                ? error.message
                : "AI 服务暂时不可用",
            });
          });
      }
    }, 140);
  };

  useEffect(() => () => {
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    if (parseTimer.current !== null) window.clearTimeout(parseTimer.current);
    if (bannerClearTimer.current !== null) {
      window.clearTimeout(bannerClearTimer.current);
    }
  }, []);

  useEffect(() => {
    if (PUBLIC_EDITION) return;
    void getAiConfig()
      .then(setAiConfig)
      .catch(() => setAiConfig(null));
  }, []);

  useEffect(() => {
    void getBridgeConfig()
      .then((config) => {
        setOutputDir(config.outputDir || "C:\\切片文件");
        if (config.machines?.length) setMachines(config.machines);
        if (config.materials?.length) setMaterials(config.materials);
        if (config.layoutMode) {
          const savedModes = {
            ...INITIAL_LAYOUT_MODES,
            ...(config.layoutModes || {}),
            workbench: (
              config.layoutModes?.workbench
              || config.layoutMode
              || INITIAL_LAYOUT_MODES.workbench
            ),
          };
          setLayoutModes(savedModes);
          const preferred = savedModes[activeModeRef.current];
          selectedLayoutModeRef.current = preferred;
          setSelectedLayoutMode(preferred);
          if (config.layoutModeNeedsMigration) {
            setBanner(
              `已迁移旧的“${config.layoutMode}”摆盘偏好；以后会按工作模式分别记忆。`,
            );
          }
        }
        setSettings((current) => ({
          ...current,
          printer: config.machine
            ? config.machine.replace(/\s+0\.\d+\s+nozzle$/i, "")
            : current.printer,
          bedType: config.bed || current.bedType,
          hideSeam: Boolean(config.toolbox?.hideSeam),
          topIroning: Boolean(config.toolbox?.topIroning),
          smoothCoefficient: String(config.toolbox?.smoothCoefficient || ""),
        }));
      })
      .catch(() => {
        setBanner("本机切片服务未连接。界面可预览，导入和切片需要先启动 server.py。");
      });
  }, []);

  useEffect(() => {
    let disposed = false;
    void getOnboardingState()
      .then((state) => {
        if (disposed) return;
        setOnboardingState(state);
        if (state.status !== "none") {
          setOnboardingMode(state.status);
          setOnboardingOpen(true);
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (!generating || !activeTaskId) return;
    let disposed = false;
    const timer = window.setInterval(() => {
      void getTaskState()
        .then((state) => {
          if (
            disposed
            || !state.task
            || state.task.id !== activeTaskId
          ) return;
          const task = state.task;
          const result = task.results?.[task.results.length - 1];
          const needsAttention = Boolean(result?.needs_attention);
          setTaskLogs(task.logs);
          setJobs((current) => current.map((job) => {
            if (!job.serverPath) return job;
            if (task.status === "done") {
              return {
                ...job,
                state: needsAttention ? "error" : "done",
                progress: 100,
                error: needsAttention
                  ? result?.warnings?.join("；") || "部分结果需要处理"
                  : undefined,
                outputDir: task.outputDir || outputDir,
              };
            }
            if (task.status === "error") {
              return { ...job, state: "error", error: task.message };
            }
            if (task.status === "cancelled") {
              return {
                ...job,
                state: "ready",
                progress: 0,
                error: undefined,
                outputDir: undefined,
              };
            }
            return {
              ...job,
              state: "printing",
              progress: Math.round(task.progress * 100),
              error: undefined,
            };
          }));
          if (task.status === "running") {
            setBanner(`${Math.round(task.progress * 100)}% · ${task.message}`);
            return;
          }
          setGenerating(false);
          if (task.status === "done") {
            setSliceTask(task);
            setWorkspaceView("preview");
            setPreviewScheme("summary");
            setCompletedOutputDir(task.outputDir || outputDir);
            const layoutOnly = Boolean(
              result?.layout_only
              || (result?.editable_file && !result?.print_file),
            );
            const plateTimes = (result?.plates || [])
              .map((plate, index) => (
                plate.actual_hours != null || plate.printTimeS != null
                  ? `盘${index + 1} ${
                      plate.actual_hours != null
                        ? plate.actual_hours.toFixed(2)
                        : (Number(plate.printTimeS) / 3600).toFixed(2)
                    }h`
                  : ""
              ))
              .filter(Boolean);
            const checkText = result?.needs_attention
              ? "；部分文件未通过，详见问题清单"
              : layoutOnly
                ? `${result?.layout_checked
                  ? "；Bambu 布局预检通过"
                  : "；盘面布局已生成"}${
                  result?.total_plates ? `，共 ${result.total_plates} 盘` : ""
                }`
              : result?.slice_checked
              ? `；Bambu 检修通过${
                  result?.total_plates ? `，共 ${result.total_plates} 盘` : ""
                }${plateTimes.length ? `，${plateTimes.join(" / ")}` : ""}`
              : "";
            setBanner(
              `${layoutOnly
                ? "可编辑 3MF 生成完成"
                : `${activeMode === "multicolor" ? "多色排盘" : "切片"}完成`}${checkText}，输出目录：${task.outputDir || outputDir}`,
            );
            if (layoutOnly) {
              void startLayoutValidation(task.id)
                .then(({ validation }) => setLayoutValidation(validation))
                .catch(() => undefined);
            }
          } else if (task.status === "cancelled") {
            setSliceTask(null);
            setCompletedOutputDir(null);
            setBanner("切片已取消。");
          } else {
            setSliceTask(null);
            setBanner(`切片失败：${task.message}`);
          }
        })
        .catch((error) => {
          if (disposed) return;
          setBanner(
            "暂时无法读取切片状态，正在自动重试；后台任务可能仍在运行。"
            + ` ${error instanceof Error ? error.message : error}`,
          );
        });
    }, 650);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [activeMode, activeTaskId, generating, outputDir]);

  useEffect(() => {
    if (
      layoutValidation?.status !== "running"
      || !layoutValidation.id
    ) return;
    let disposed = false;
    const validationId = layoutValidation.id;
    const timer = window.setInterval(() => {
      void getLayoutValidation()
        .then(({ validation }) => {
          if (
            disposed
            || !validation
            || validation.id !== validationId
          ) return;
          setLayoutValidation(validation);
        })
        .catch(() => undefined);
    }, 800);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [layoutValidation?.id, layoutValidation?.status]);

  const loadDemo = () => {
    setJobs(DEMO_JOBS);
    setBanner("已重新载入演示模型。");
  };

  useEffect(() => {
    window.addEventListener("load-demo-jobs", loadDemo);
    return () => window.removeEventListener("load-demo-jobs", loadDemo);
  }, []);

  const completeImport = (
    importedFiles: BridgeImportedFile[],
    issues: string[] = [],
    policy?: ImportParameterPolicy,
  ) => {
    setWorkspaceView("prepare");
    const uploaded = importedFiles.map((item) => ({
      id: `server:${item.path}`,
      name: item.relativePath || item.name,
      sizeLabel: formatBytes(item.size),
      material: item.material || "待识别",
      color: item.color || "",
      state: "ready" as const,
      serverPath: item.path,
      previewUrl: item.preview,
      quantity: "1",
      parameterSource: (
        item.fileSettings?.hasEmbeddedSettings ? "file" : "current"
      ) as "file" | "current",
      mergeParts: item.mergeParts,
      mergeIssue: item.mergeIssue,
    }));
    if (mergedBatch) resetBatchOutcome();
    setJobs((current) => [...current, ...uploaded]);
    const sourceFile = importedFiles.find(
      (item) => item.fileSettings?.hasEmbeddedSettings,
    )?.fileSettings;
    if (policy && sourceFile && policy.mode !== "habit") {
      setSettings((current) => applyFileValues(current, policy, sourceFile));
    } else {
      setSettings((current) => ({
        ...current,
        parameterPolicy: policy,
      }));
    }
    setBanner(
      `已导入 ${uploaded.length} 个模型，可以开始切片。`
      + (issues.length ? ` 注意：${issues.join("；")}` : ""),
    );
  };

  const addFiles = (files: File[]) => {
    setSliceTask(null);
    setCompletedOutputDir(null);
    logLocal("导入", "用户选择模型", {
      files: files.map((file) => ({ name: file.name, size: file.size })),
    });
    const next = jobsFromFiles(files);
    if (!next.length) {
      setBanner("没有识别到支持的模型文件。请选择 STL、3MF、STEP 或 STP。");
      return;
    }
    const known = new Set(jobs.map((job) => job.id));
    let unique = next.filter((job) => !known.has(job.id));
    let limitNote = "";
    if (mergedBatch) {
      const remaining = Math.max(0, 10 - jobs.length);
      if (unique.length > remaining) {
        limitNote = `；单次最多 10 个不同文件，已忽略 ${unique.length - remaining} 个`;
        unique = unique.slice(0, remaining);
      }
    }
    setBanner(
      unique.length
        ? `正在导入 ${unique.length} 个模型文件…${limitNote}`
        : limitNote || "这些模型已经在任务队列里。",
    );
    if (!unique.length) return;

    const uniqueIds = new Set(unique.map((job) => job.id));
    const filesToUpload = files.filter((file) => {
      const relativePath = file.webkitRelativePath || file.name;
      return uniqueIds.has(
        `local:${relativePath}-${file.lastModified}-${file.size}`,
      );
    });
    const needsParameterChoice = (
      !mergedBatch
      && filesToUpload.some((file) => /\.3mf$/i.test(file.name))
    );
    if (needsParameterChoice) {
      setPendingImport({
        loading: true,
        imported: [],
        localNames: unique.map((job) => job.name),
        issues: [],
      });
    }

    setImporting(true);
    void uploadModels(filesToUpload, (progress) => {
      const percent = Math.round(
        progress.loadedBytes / Math.max(1, progress.totalBytes) * 100,
      );
      setBanner(
        `正在导入 ${progress.fileIndex}/${progress.fileCount}：`
        + `${progress.fileName}（${percent}%）`,
      );
    })
      .then((result) => {
        const hasEmbeddedSettings = result.jobs.some(
          (job) => job.fileSettings?.hasEmbeddedSettings,
        );
        if (needsParameterChoice && result.jobs.length) {
          void getLayoutPreview({
            mode: activeMode,
            models: result.jobs.map((job) => ({
              path: job.path,
              color: job.color,
            })),
            settings: settingsForLayoutMode(settings, selectedLayoutMode),
            batchItems: result.jobs.map((job) => ({
              path: job.path,
              quantity: 1,
              parameterSource: job.fileSettings?.hasEmbeddedSettings
                ? "file"
                : "current",
            })),
          }).catch(() => undefined);
        }
        if (needsParameterChoice && hasEmbeddedSettings) {
          setPendingImport({
            loading: false,
            imported: result.jobs,
            localNames: unique.map((job) => job.name),
            issues: result.issues ?? [],
          });
          return;
        }
        setPendingImport(null);
        completeImport(result.jobs, result.issues);
      })
      .catch((error) => {
        if (needsParameterChoice) {
          setPendingImport((current) => current ? {
            ...current,
            loading: false,
            error: error instanceof Error ? error.message : String(error),
          } : null);
        }
        setBanner(`模型导入失败：${error instanceof Error ? error.message : error}`);
      })
      .finally(() => setImporting(false));
  };

  const generate = async () => {
    logLocal("切片", "用户点击开始切片", {
      mode: activeMode,
      models: sliceableJobs.map((job) => job.serverPath),
    });
    if (!sliceableJobs.length) {
      setBanner("当前只有演示模型。请先导入真实文件，再启动切片。");
      return;
    }
    if (mergedBatch) {
      if (sliceableJobs.length > 10) {
        setBanner("合并排盘单次最多支持 10 个不同文件。");
        return;
      }
      const invalid = sliceableJobs.find((job) => {
        const quantity = Number(job.quantity || 1);
        return !Number.isInteger(quantity) || quantity < 1 || quantity > 999;
      });
      if (invalid) {
        setBanner(`${invalid.name} 的打印数量必须在 1–999 之间。`);
        return;
      }
      const mergeIssue = sliceableJobs.find((job) => job.mergeIssue);
      if (mergeIssue) {
        setBanner(
          `${mergeIssue.name}：${mergeIssue.mergeIssue || "当前文件不符合合并排盘条件"}`,
        );
        return;
      }
    }
    if (layoutValidation?.status === "running") {
      void cancelLayoutValidation().catch(() => undefined);
    }
    setLayoutValidation(null);
    setWorkspaceView("prepare");
    setGenerating(true);
    setActiveTaskId(null);
    setSliceTask(null);
    setPreviewScheme("summary");
    setHiddenRoles([]);
    setSeamsVisible(true);
    setTaskLogs([]);
    setCompletedOutputDir(null);
    setBanner(
      settings.outputMode === "3mf"
        ? "正在按选定方案生成可编辑工程…"
        : "正在准备切片任务…",
    );
    try {
      const started = await startSliceJob({
        mode: activeMode,
        models: sliceableJobs.map((job) => job.serverPath as string),
        settings: settingsForLayoutMode(settings, selectedLayoutMode),
        command,
        outputDir,
        batchItems: mergedBatch
          ? sliceableJobs.map((job) => ({
              path: job.serverPath as string,
              quantity: Math.max(1, Number(job.quantity || 1)),
              parameterSource: job.parameterSource || "file",
            }))
          : undefined,
      });
      if (!started.taskId) {
        throw new Error("切片服务没有返回任务编号");
      }
      setActiveTaskId(started.taskId);
    } catch (error) {
      setActiveTaskId(null);
      setGenerating(false);
      setBanner(`无法启动切片：${error instanceof Error ? error.message : error}`);
    }
  };

  const stop = async () => {
    logLocal("任务", "用户点击停止切片");
    try {
      await cancelTask();
      setBanner("正在停止切片…");
    } catch (error) {
      setBanner(`停止失败：${error instanceof Error ? error.message : error}`);
    }
  };

  const selectLayoutMode = (mode: LayoutMode) => {
    const candidate = layoutCandidates.find((item) => item.mode === mode);
    if (!candidate?.available) return;
    const modeChanged = selectedLayoutModeRef.current !== mode;
    if (layoutValidation?.status === "running") {
      void cancelLayoutValidation().catch(() => undefined);
    }
    setLayoutValidation(null);
    if (mode === "fill" && sliceableJobs.length === 1) {
      const job = sliceableJobs[0];
      const source = job.name.split(/[\\/]/).pop() || job.name;
      const capacity = Number(
        layoutPreview?.fill_capacity?.[source] || 0,
      );
      if (capacity > 1) {
        setJobs((current) => current.map((item) => (
          item.id === job.id
            ? {
                ...item,
                quantity: String(capacity),
                state: "ready",
                progress: 0,
              }
            : item
        )));
        setSettings((current) => ({
          ...current,
          clone: String(capacity),
        }));
        setBanner(`摆满方案将生成 ${capacity} 份，确认后自动排盘。`);
      }
    }
    selectedLayoutModeRef.current = mode;
    setSelectedLayoutMode(mode);
    setLayoutModes((current) => (
      current[activeMode] === mode
        ? current
        : { ...current, [activeMode]: mode }
    ));
    void setLayoutModePreference(activeMode, mode).catch(() => undefined);
    const cacheKey = `${layoutCacheBaseKey}|${mode}`;
    const cachedPreview = fullLayoutPreviewCache.current.get(cacheKey);
    if (cachedPreview) {
      layoutPreviewKeyRef.current = previewKey;
      setLayoutPreview(cachedPreview);
    } else {
      setLayoutPreview((currentPreview) => (
        candidatePreviewWithSharedMeshes(
          candidate.preview,
          currentPreview,
        )
        || currentPreview
      ));
    }
    if (modeChanged) {
      setLayoutPreviewLoading(true);
      setLayoutPreviewError("");
    }
  };

  const updateSetting = <K extends keyof SliceSettings,>(
    key: K,
    value: SliceSettings[K],
  ) => {
    if (layoutValidation?.status === "running") {
      void cancelLayoutValidation().catch(() => undefined);
    }
    setLayoutValidation(null);
    setWorkspaceView("prepare");
    setSliceTask(null);
    setCompletedOutputDir(null);
    setSettings((current) => {
      let next: SliceSettings = { ...current, [key]: value };
      if (key === "outputMode" && value === "3mf") {
        next.tightPacking = false;
        next.minSupport = false;
      }
      next = markExplicitOverride(next, key);
      return next;
    });
    if (key === "clone" && jobs.length === 1 && !mergedBatch) {
      setJobs((current) => current.map((job) => ({
        ...job,
        quantity: String(value || "1"),
        state: "ready",
        progress: 0,
      })));
    }
    setRecentKeys([key]);
  };

  const applyAiSuggestion = () => {
    if (aiState.phase !== "result" || aiState.result.status !== "proposal") return;
    const result = aiState.result;
    const fields = Object.keys(result.changes) as Array<keyof SliceSettings>;
    if (!fields.length) return;
    if (layoutValidation?.status === "running") {
      void cancelLayoutValidation().catch(() => undefined);
    }
    setLayoutValidation(null);
    let appliedLayoutMode: LayoutMode | null = null;
    if (result.changes.minSupport === true) {
      appliedLayoutMode = "support";
    } else if (result.changes.tightPacking === true) {
      appliedLayoutMode = "compact";
    } else if (result.changes.autoArrange === false) {
      appliedLayoutMode = "original";
    } else if (result.changes.autoArrange === true) {
      appliedLayoutMode = "fill";
    }
    if (appliedLayoutMode) {
      selectedLayoutModeRef.current = appliedLayoutMode;
      setSelectedLayoutMode(appliedLayoutMode);
    }
    setWorkspaceView("prepare");
    setSliceTask(null);
    setCompletedOutputDir(null);
    setSettings((current) => {
      let next = { ...current, ...result.changes };
      if (next.outputMode === "3mf") {
        next.tightPacking = false;
        next.minSupport = false;
      }
      for (const field of fields) {
        next = markExplicitOverride(next, field);
      }
      return next;
    });
    if (
      typeof result.changes.clone !== "undefined"
      && jobs.length === 1
      && !mergedBatch
    ) {
      setJobs((current) => current.map((job) => ({
        ...job,
        quantity: String(result.changes.clone || "1"),
        state: "ready",
        progress: 0,
      })));
    }
    setSummaries(result.changeSummaries);
    setRecentKeys(fields);
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setRecentKeys([]), 1200);
    setAiState({ phase: "result", result, applied: true });
  };

  const resetBatchOutcome = () => {
    setSliceTask(null);
    setJobs((current) => current.map((job) => (
      job.state === "done" || job.state === "error"
        ? { ...job, state: "ready", progress: 0, error: undefined }
        : job
    )));
    setCompletedOutputDir(null);
  };

  const updateBatchSetting = <K extends keyof SliceSettings,>(
    key: K,
    value: SliceSettings[K],
  ) => {
    updateSetting(key, value);
    resetBatchOutcome();
  };

  const removeJob = (jobId: string) => {
    setWorkspaceView("prepare");
    setSliceTask(null);
    const removed = jobs.find((job) => job.id === jobId);
    const remaining = jobs.filter((job) => job.id !== jobId);
    setJobs(remaining);
    setCompletedOutputDir(null);
    if (mergedBatch) resetBatchOutcome();
    if (!remaining.length && !generating) {
      void releaseUploads().catch(() => undefined);
    }
    if (removed) {
      setBanner(`已将 ${removed.name} 从任务队列移除，源文件没有删除。`);
    }
  };

  const clearJobs = () => {
    setWorkspaceView("prepare");
    setSliceTask(null);
    setJobs([]);
    setTaskLogs([]);
    setCompletedOutputDir(null);
    setBanner("已清空任务队列，源文件没有删除。");
    if (!generating) void releaseUploads().catch(() => undefined);
  };

  const openFolder = (path: string) => {
    void openOutput(path).catch((error) => {
      setBanner(
        `无法打开输出位置：${error instanceof Error ? error.message : error}`,
      );
    });
  };

  const closeOnboarding = () => {
    setOnboardingOpen(false);
    if (onboardingState?.status && onboardingState.status !== "none") {
      void acknowledgeOnboarding(onboardingState.current_version)
        .then(setOnboardingState)
        .catch(() => undefined);
    }
  };

  const reopenOnboarding = () => {
    setSettingsOpen(false);
    setOnboardingMode("manual");
    setOnboardingOpen(true);
  };

  const fillJobPlate = (jobId: string) => {
    const job = jobs.find((candidate) => candidate.id === jobId);
    if (!job) return;
    const source = job.name.split(/[\\/]/).pop() || job.name;
    const capacity = Number(layoutPreview?.fill_capacity?.[source] || 0);
    if (!capacity) {
      setBanner("当前模型无法完整放进一张打印板，请先调整模型或板面。");
      return;
    }
    setWorkspaceView("prepare");
    setSliceTask(null);
    setCompletedOutputDir(null);
    setJobs((current) => current.map((candidate) => (
      candidate.id === jobId
        ? {
            ...candidate,
            quantity: String(capacity),
            state: "ready",
            progress: 0,
          }
        : candidate
    )));
    if (jobs.length === 1) {
      setSettings((current) => ({
        ...current,
        clone: String(capacity),
      }));
    }
    setBanner(`已按当前打印板铺满：${capacity} 份。`);
  };

  const exportArtifact = (kind: "gcode" | "editable") => {
    const artifact = kind === "gcode"
      ? sliceTask?.artifacts?.gcode
      : sliceTask?.artifacts?.editable;
    if (!sliceTask || !artifact) {
      setBanner(kind === "gcode"
        ? "当前没有可导出的打印文件。请先完成切片。"
        : "当前没有可导出的可编辑 3MF。请先完成切片。");
      return;
    }
    setWorkspaceView("preview");
    const link = document.createElement("a");
    link.href = getSliceArtifactUrl(sliceTask.id, kind);
    link.download = artifact.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    const message = `已开始导出：${artifact.name}`;
    setBanner(message);
    if (bannerClearTimer.current !== null) {
      window.clearTimeout(bannerClearTimer.current);
    }
    bannerClearTimer.current = window.setTimeout(() => {
      setBanner((current) => current === message ? null : current);
    }, 2500);
  };

  const exportArtifactBundle = (kind: "gcode" | "editable") => {
    const artifact = kind === "gcode"
      ? sliceTask?.artifacts?.gcode
      : sliceTask?.artifacts?.editable;
    const files = artifact?.files ?? [];
    if (!sliceTask || files.length < 2) {
      exportArtifact(kind);
      return;
    }
    setWorkspaceView("preview");
    const link = document.createElement("a");
    link.href = getSliceBundleUrl(sliceTask.id, kind);
    link.download = `打印农场_全部${kind === "gcode" ? "打印文件" : "可编辑工程"}.zip`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    const message = `已开始下载全部 ${files.length} 个${kind === "gcode" ? "打印文件" : "可编辑工程"}`;
    setBanner(message);
    if (bannerClearTimer.current !== null) {
      window.clearTimeout(bannerClearTimer.current);
    }
    bannerClearTimer.current = window.setTimeout(() => {
      setBanner((current) => current === message ? null : current);
    }, 2500);
  };

  return (
    <div className="app-shell">
      <AppHeader
        modes={MODES}
        activeMode={activeMode}
        workspaceView={workspaceView}
        hasModels={hasJobs}
        canPreview={Boolean(sliceTask)}
        onModeChange={(mode) => {
          logLocal("界面", "切换工作模式", { mode });
          if (layoutValidation?.status === "running") {
            void cancelLayoutValidation().catch(() => undefined);
          }
          setLayoutValidation(null);
          setSliceTask(null);
          setPreviewScheme("summary");
          setHiddenRoles([]);
          activeModeRef.current = mode;
          setActiveMode(mode);
          const preferred = layoutModes[mode] || INITIAL_LAYOUT_MODES[mode];
          selectedLayoutModeRef.current = preferred;
          setSelectedLayoutMode(preferred);
          if (mode === "figurine") {
            setSettings((current) => ({
              ...current,
              hideSeam: true,
              tightPacking: false,
              minSupport: false,
            }));
          }
        }}
        onWorkspaceViewChange={setWorkspaceView}
        onNewProject={clearJobs}
        onImportFiles={addFiles}
        onSettingsOpen={() => {
          logLocal("设置", "打开软件设置");
          setSettingsOpen(true);
        }}
        onOpenGuide={reopenOnboarding}
        canExportGcode={Boolean(sliceTask?.artifacts?.gcode)}
        canExportEditable={Boolean(sliceTask?.artifacts?.editable)}
        onExport={exportArtifact}
      />

      <main className={`app-main${mergedBatch ? " app-main--batch-merge" : ""}`}>
        {mergedBatch ? (
          <>
          <StudioViewport
            preview={layoutPreview}
            loading={layoutPreviewLoading}
            error={layoutPreviewError}
            modeLabel={activeDefinition.label}
            loadingImage={jobs[0]?.previewUrl}
            task={sliceTask}
            plateIndex={activePlateIndex}
            onPlateChange={setActivePlateIndex}
            scheme={previewScheme}
            hiddenRoles={hiddenRoles}
            seamsVisible={seamsVisible}
            onSchemeChange={setPreviewScheme}
            onRetry={() => setPreviewRetryNonce((value) => value + 1)}
            onFiles={addFiles}
            importing={importing || generating}
          />
          <BatchMergeWorkspace
            jobs={jobs}
            settings={settings}
            machines={machines}
            materials={materials}
            outputDir={outputDir}
            busy={generating}
            importing={importing}
            statusMessage={banner || ""}
            onFiles={addFiles}
            onSettingChange={updateBatchSetting}
            onQuantityChange={(jobId, quantity) => {
              setJobs((current) => current.map((job) => (
                job.id === jobId
                  ? { ...job, quantity, state: "ready", progress: 0 }
                  : job
              )));
              resetBatchOutcome();
            }}
            onReorder={(fromId, toId) => {
              setJobs((current) => {
                const from = current.findIndex((job) => job.id === fromId);
                const to = current.findIndex((job) => job.id === toId);
                if (from < 0 || to < 0 || from === to) return current;
                const next = [...current];
                const [moving] = next.splice(from, 1);
                next.splice(to, 0, moving);
                return next;
              });
              resetBatchOutcome();
            }}
            onRemove={removeJob}
            onClear={clearJobs}
            onGenerate={generate}
            onCancel={stop}
            onOpenOutput={() => openFolder(completedOutputDir || outputDir)}
            onChooseOutput={() => {
              void chooseOutput()
                .then((result) => setOutputDir(result.path))
                .catch((error) => {
                  setBanner(
                    `选择输出目录失败：${error instanceof Error ? error.message : error}`,
                  );
                });
            }}
          />
          </>
        ) : (
          <>
        <h1 className="visually-hidden">{activeDefinition.label}</h1>

        <div className="workspace-context">
          <nav className="workspace-view-tabs" aria-label="工作阶段">
            <button
              type="button"
              className={workspaceView === "prepare" ? "is-active" : ""}
              aria-pressed={workspaceView === "prepare"}
              onClick={() => setWorkspaceView("prepare")}
            >
              准备
            </button>
            <button
              type="button"
              className={workspaceView === "preview" ? "is-active" : ""}
              aria-pressed={workspaceView === "preview"}
              disabled={!sliceTask}
              title={sliceTask ? "查看切片后的实际走线" : "切片完成后可预览"}
              onClick={() => setWorkspaceView("preview")}
            >
              预览
            </button>
          </nav>
          <div
            className={`workspace-inline-status${importing || generating ? " is-busy" : ""}`}
            role="status"
          >
            {banner && (bannerTone === "success" || bannerTone === "info") ? (
              <>
                {importing || generating ? (
                  <span className="status-banner__spinner" aria-hidden="true" />
                ) : null}
                <span>{banner}</span>
                <button
                  className="workspace-inline-status__dismiss"
                  type="button"
                  aria-label="关闭状态提示"
                  onClick={() => setBanner(null)}
                >
                  ×
                </button>
              </>
            ) : (
              <span>{jobs.length ? `${jobs.length} 个文件` : "等待导入"}</span>
            )}
          </div>
          <WorkspaceActions
            showingResult={showingSliceResult}
            busy={generating}
            canGenerate={canGenerate}
            actionLabel={primaryActionLabel}
            task={showingSliceResult ? sliceTask : null}
            onGenerate={generate}
            onCancel={stop}
            onSliceAgain={() => {
              setWorkspaceView("prepare");
              setSliceTask(null);
              void generate();
            }}
            onExport={exportArtifact}
            onExportBundle={exportArtifactBundle}
            onOpenOutput={() => openFolder(completedOutputDir || outputDir)}
          />
        </div>

        {banner && (bannerTone === "warning" || bannerTone === "error") ? (
          <StatusBanner
            tone={bannerTone}
            title={bannerTitle}
            loading={importing}
            action={
              <>
                {banner.startsWith("切片失败")
                  && canGenerate
                  && !generating ? (
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => {
                        setBanner(null);
                        void generate();
                      }}
                    >
                      重试切片
                    </button>
                  ) : null}
                <button className="text-button" type="button" onClick={() => setBanner(null)}>
                  知道了
                </button>
              </>
            }
          >
              {banner}
          </StatusBanner>
        ) : null}

        <div className="workspace-grid">
          <aside className="workspace-rail" aria-label="模型文件与任务">
            <ImportCard
              mode={activeMode}
              compact={hasJobs}
              busy={generating || importing}
              onFiles={addFiles}
              onLoadDemo={loadDemo}
            />
            <SmartCommandBar
              value={command}
              summaries={summaries}
              aiState={aiState}
              onChange={applyCommand}
              onApplyAi={applyAiSuggestion}
              onDismissAi={() => setAiState({ phase: "idle" })}
              onRetryAi={() => applyCommand(command)}
            />
            <div className="settings-stage">
              {showingSliceResult && sliceTask ? (
                <SliceResultPanel
                  previewSource={sliceTask.sliceEngine ?? ""}
                  scheme={previewScheme}
                  hiddenRoles={hiddenRoles}
                  seamsVisible={seamsVisible}
                  layoutValidation={layoutValidation}
                  onSchemeChange={setPreviewScheme}
                  onSeamsVisibleChange={setSeamsVisible}
                  onToggleRole={(role) => {
                    setHiddenRoles((current) => current.includes(role)
                      ? current.filter((value) => value !== role)
                      : [...current, role]);
                  }}
                  onBack={() => {
                    setWorkspaceView("prepare");
                    setPreviewScheme("summary");
                  }}
                  onCancelLayoutValidation={() => {
                    if (layoutValidation?.status === "running") {
                      void cancelLayoutValidation().catch(() => undefined);
                    }
                    setLayoutValidation(null);
                  }}
                  nativePlateStats={sliceTask.nativePlateStats}
                />
              ) : (
                <SettingsPanel
                  key={`settings-${activeMode}-${previewKey}`}
                  mode={activeMode}
                  hasModels={canGenerate}
                  busy={generating}
                  settings={settings}
                  machines={machines}
                  materials={materials}
                  recentKeys={recentKeys}
                  actionHint={actionHint}
                  outputDir={outputDir}
                  onChange={updateSetting}
                  layoutCandidates={layoutCandidates}
                  selectedLayoutMode={selectedLayoutMode}
                  layoutCandidatesLoading={
                    layoutCandidatesLoading
                    && !layoutCandidates.some((candidate) => (
                      candidate.mode === selectedLayoutMode
                      && candidate.available
                    ))
                  }
                  onSelectLayoutMode={selectLayoutMode}
                  onOpenOutput={() => {
                    void openOutput(outputDir).catch((error) => {
                      setBanner(`无法打开输出目录：${error instanceof Error ? error.message : error}`);
                    });
                  }}
                  onChooseOutput={() => {
                    void chooseOutput()
                      .then((result) => setOutputDir(result.path))
                      .catch((error) => {
                        setBanner(`选择输出目录失败：${error instanceof Error ? error.message : error}`);
                      });
                  }}
                />
              )}
            </div>
            {jobs.length ? (
              <QueueCard
                jobs={jobs}
                logs={taskLogs}
                outputDir={completedOutputDir || outputDir}
                onOpenOutput={(path) => {
                  void openOutput(path).catch((error) => {
                    setBanner(
                      `无法打开输出位置：${error instanceof Error ? error.message : error}`,
                    );
                  });
                }}
                onClear={clearJobs}
                onRemove={removeJob}
                combinedMode={mergedBatch}
                showMergeIssues={mergedBatch}
                busy={generating}
                onQuantityChange={(jobId, quantity) => {
                  setWorkspaceView("prepare");
                  setJobs((current) => current.map((job) => (
                    job.id === jobId
                      ? { ...job, quantity, state: "ready", progress: 0 }
                      : job
                  )));
                  if (jobs.length === 1 && !mergedBatch) {
                    setSettings((current) => ({
                      ...current,
                      clone: quantity || "1",
                    }));
                  }
                  setSliceTask(null);
                  setCompletedOutputDir(null);
                }}
                onFillPlate={fillJobPlate}
                plateCapacityBySource={layoutPreview?.fill_capacity}
                onParameterSourceChange={(jobId, source) => {
                  setWorkspaceView("prepare");
                  setJobs((current) => current.map((job) => (
                    job.id === jobId
                      ? {
                          ...job,
                          parameterSource: source,
                          state: "ready",
                          progress: 0,
                        }
                      : job
                  )));
                  setSliceTask(null);
                  setCompletedOutputDir(null);
                }}
                onReorder={(fromId, toId) => {
                  setWorkspaceView("prepare");
                  setJobs((current) => {
                    const from = current.findIndex((job) => job.id === fromId);
                    const to = current.findIndex((job) => job.id === toId);
                    if (from < 0 || to < 0 || from === to) return current;
                    const next = [...current];
                    const [moving] = next.splice(from, 1);
                    next.splice(to, 0, moving);
                    return next;
                  });
                  setSliceTask(null);
                  setCompletedOutputDir(null);
                }}
              />
            ) : null}
          </aside>

          <section className="preview-stage" aria-label="模型俯视工作区">
            <StudioViewport
              preview={layoutPreview}
              loading={layoutPreviewLoading}
              error={layoutPreviewError}
              modeLabel={activeDefinition.label}
              loadingImage={jobs[0]?.previewUrl}
              task={showingSliceResult ? sliceTask : null}
              plateIndex={activePlateIndex}
              onPlateChange={setActivePlateIndex}
              scheme={previewScheme}
              hiddenRoles={hiddenRoles}
              seamsVisible={seamsVisible}
              onSchemeChange={setPreviewScheme}
              onRetry={() => setPreviewRetryNonce((value) => value + 1)}
              onFiles={addFiles}
              importing={importing || generating}
            />
          </section>
        </div>
          </>
        )}
      </main>

      <ImportPolicyDialog
        open={Boolean(pendingImport)}
        loading={Boolean(pendingImport?.loading)}
        imported={pendingImport?.imported ?? []}
        localNames={pendingImport?.localNames ?? []}
        issues={pendingImport?.issues ?? []}
        error={pendingImport?.error}
        settings={settings}
        onCancel={() => {
          if (pendingImport?.loading) return;
          setPendingImport(null);
          setBanner("已取消本次模型导入。");
        }}
        onConfirm={(policy) => {
          if (!pendingImport || pendingImport.loading || pendingImport.error) return;
          completeImport(pendingImport.imported, pendingImport.issues, policy);
          setPendingImport(null);
        }}
      />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onOpenGuide={reopenOnboarding}
        onAiConfigChange={(config) => {
          setAiConfig(config);
          if (!config.enabled) setAiState({ phase: "idle" });
        }}
      />
      <OnboardingGuide
        open={onboardingOpen}
        mode={onboardingMode}
        version={onboardingState?.current_version || "2.1.0-dev.45"}
        onClose={closeOnboarding}
      />
    </div>
  );
}
