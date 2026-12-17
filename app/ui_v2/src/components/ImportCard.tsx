import { useRef, useState } from "react";
import Button from "./ui/Button";
import { FolderIcon, UploadIcon } from "./ui/icons";
import type { WorkspaceMode } from "../types";

const COPY: Record<WorkspaceMode, {
  title: string;
  description: string;
  strong: string;
  hint: string;
  action: string;
}> = {
  workbench: {
    title: "导入模型",
    description: "STL、3MF、STEP",
    strong: "拖入模型",
    hint: "STL · 3MF · STEP",
    action: "选择文件",
  },
  batch: {
    title: "准备批量文件",
    description: "一次加入多个简单模型，按相同参数连续切片。",
    strong: "把一批模型拖到这里",
    hint: "同目录文件会按相同配方处理，有问题的文件会单独列出。",
    action: "选择文件夹",
  },
  multicolor: {
    title: "准备多色工程",
    description: "选择一个或多个 Bambu 3MF，按颜色分类、满盘或按盘时长重新排布。",
    strong: "把多色 3MF 拖到这里",
    hint: "助手负责参考布局和 Bambu 支撑切片检修，最终仍保留可编辑工程。",
    action: "选择 3MF",
  },
  figurine: {
    title: "准备手办模型",
    description: "先确认模型完整性，再保留稳定朝向并检查细支撑。",
    strong: "拖入手办或摆件文件",
    hint: "复杂手办会保留原姿态，不自动启用最省空间。",
    action: "选择文件",
  },
};

export default function ImportCard({
  mode,
  compact = false,
  busy = false,
  onFiles,
  onLoadDemo,
}: {
  mode: WorkspaceMode;
  compact?: boolean;
  busy?: boolean;
  onFiles: (files: File[]) => void;
  onLoadDemo?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const copy = COPY[mode];

  const acceptFiles = (files: FileList | null) => {
    if (!files?.length) return;
    onFiles(Array.from(files));
  };

  if (compact) {
    return (
      <section
        className={`panel import-panel import-panel--compact${dragging ? " is-dragging" : ""}`}
        aria-label="添加模型"
        aria-busy={busy || undefined}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!busy) setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (!busy) acceptFiles(event.dataTransfer.files);
        }}
      >
        <span className="import-panel--compact__icon" aria-hidden="true">
          <UploadIcon />
        </span>
        <span className="import-panel--compact__copy">
          <strong>添加模型</strong>
          <span>STL · 3MF · STEP</span>
        </span>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          选择文件
        </Button>
        <input
          ref={inputRef}
          className="visually-hidden"
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          disabled={busy}
          multiple
          accept=".stl,.3mf,.step,.stp"
          onChange={(event) => {
            acceptFiles(event.target.files);
            event.currentTarget.value = "";
          }}
        />
      </section>
    );
  }

  return (
    <section
      className={`panel import-panel${compact ? " import-panel--compact" : ""}`}
      aria-labelledby="import-title"
      aria-busy={busy || undefined}
    >
      <div className="panel-heading">
        <div>
          <h2 id="import-title">
            {compact ? "继续添加模型" : copy.title}
          </h2>
          <p>
            {compact
              ? "支持 STL、3MF、STEP；新文件会追加到当前任务。"
              : copy.description}
          </p>
        </div>
        <span className="panel-kicker">{compact ? "已导入" : "第 1 步"}</span>
      </div>

      <div
        className={`drop-well${dragging ? " is-dragging" : ""}${busy ? " is-disabled" : ""}`}
        onDragEnter={(event) => {
          event.preventDefault();
          if (busy) return;
          setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (busy) return;
          acceptFiles(event.dataTransfer.files);
        }}
      >
        <span className="drop-well__icon" aria-hidden="true">
          <UploadIcon />
        </span>
        <div className="drop-well__copy">
          <strong>{compact ? "拖入更多模型" : copy.strong}</strong>
          <span>{compact ? "也可以继续选择文件" : copy.hint}</span>
        </div>
        <div className="drop-well__actions">
          <Button
            variant={compact ? "secondary" : "primary"}
            leadingIcon={<UploadIcon />}
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            {mode === "batch" ? "选择文件" : copy.action}
          </Button>
          {mode === "batch" ? (
            <Button
              leadingIcon={<FolderIcon />}
              disabled={busy}
              onClick={() => folderInputRef.current?.click()}
            >
              选择文件夹
            </Button>
          ) : null}
        </div>
        <input
          ref={inputRef}
          className="visually-hidden"
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          disabled={busy}
          multiple
          accept=".stl,.3mf,.step,.stp"
          onChange={(event) => {
            acceptFiles(event.target.files);
            event.currentTarget.value = "";
          }}
        />
        {mode === "batch" ? (
          <input
            ref={folderInputRef}
            className="visually-hidden"
            type="file"
            tabIndex={-1}
            aria-hidden="true"
            disabled={busy}
            multiple
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            accept=".stl,.3mf,.step,.stp"
            onChange={(event) => {
              acceptFiles(event.target.files);
              event.currentTarget.value = "";
            }}
          />
        ) : null}
      </div>
      {!compact && onLoadDemo ? (
        <button
          className="import-panel__demo text-button"
          type="button"
          onClick={onLoadDemo}
        >
          没有文件？载入演示模型
        </button>
      ) : null}
    </section>
  );
}
