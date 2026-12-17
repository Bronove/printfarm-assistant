import { useEffect, useRef, useState } from "react";
import type { BridgeTask } from "../bridge";
import Button from "./ui/Button";
import { ChevronIcon, DownloadIcon, FolderIcon } from "./ui/icons";

type ExportKind = "gcode" | "editable";

export default function WorkspaceActions({
  showingResult,
  busy,
  canGenerate,
  actionLabel,
  task,
  onGenerate,
  onCancel,
  onSliceAgain,
  onExport,
  onExportBundle,
  onOpenOutput,
}: {
  showingResult: boolean;
  busy: boolean;
  canGenerate: boolean;
  actionLabel: string;
  task: BridgeTask | null;
  onGenerate: () => void;
  onCancel: () => void;
  onSliceAgain: () => void;
  onExport: (kind: ExportKind) => void;
  onExportBundle: (kind: ExportKind) => void;
  onOpenOutput: () => void;
}) {
  const gcode = task?.artifacts?.gcode;
  const editable = task?.artifacts?.editable;
  const [requestedKind, setRequestedKind] = useState<ExportKind>("gcode");
  const [menuOpen, setMenuOpen] = useState(false);
  const controlRef = useRef<HTMLDivElement>(null);
  const selectedKind: ExportKind = requestedKind === "gcode"
    ? (gcode ? "gcode" : "editable")
    : (editable ? "editable" : "gcode");

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!controlRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", closeOnOutsidePress);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutsidePress);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  if (!showingResult) {
    return (
      <div className="workspace-context__actions">
        <Button
          className="workspace-primary-action"
          variant={busy ? "secondary" : "primary"}
          disabled={!busy && !canGenerate}
          onClick={busy ? onCancel : onGenerate}
        >
          {actionLabel}
        </Button>
      </div>
    );
  }

  const selectedArtifact = selectedKind === "gcode" ? gcode : editable;
  const selectedLabel = selectedKind === "gcode" ? "打印文件" : "可编辑工程";
  const selectedFiles = selectedArtifact?.files ?? [];
  const selectedFileCount = selectedFiles.length || (selectedArtifact ? 1 : 0);
  const selectedSize = selectedFiles.length
    ? selectedFiles.reduce((total, file) => total + file.size, 0)
    : selectedArtifact?.size ?? 0;
  const exportingBundle = selectedFileCount > 1;
  const selectedExtension = exportingBundle
    ? ".zip"
    : selectedKind === "gcode"
      ? ".gcode.3mf"
      : ".3mf";

  return (
    <div className="workspace-context__actions workspace-result-actions">
      <button
        className="workspace-action-link"
        type="button"
        onClick={onSliceAgain}
      >
        重新切片
      </button>
      <div className="workspace-export-menu" ref={controlRef}>
        <div className="slice-export-split">
          <button
            className="slice-export-split__toggle"
            type="button"
            aria-label="选择导出内容"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={!gcode && !editable}
            onClick={() => setMenuOpen((current) => !current)}
          >
            <ChevronIcon />
          </button>
          <button
            className="slice-export-split__primary"
            type="button"
            disabled={!selectedArtifact}
            onClick={() => {
              setMenuOpen(false);
              if (exportingBundle) {
                onExportBundle(selectedKind);
              } else {
                onExport(selectedKind);
              }
            }}
          >
            <DownloadIcon />
            <span>
              <strong>
                {exportingBundle ? `下载全部${selectedLabel}` : `导出${selectedLabel}`}
              </strong>
              <small>
                {selectedExtension}
                {selectedArtifact
                  ? exportingBundle
                    ? ` · ${selectedFileCount} 个文件 · ${Math.max(1, Math.round(selectedSize / 1024))} KB`
                    : ` · ${Math.max(1, Math.round(selectedArtifact.size / 1024))} KB`
                  : " · 本次未生成"}
              </small>
            </span>
          </button>
        </div>
        {menuOpen ? (
          <div className="slice-export-menu" role="menu" aria-label="导出内容">
            <button
              type="button"
              role="menuitemradio"
              disabled={!gcode}
              aria-checked={selectedKind === "gcode"}
              onClick={() => {
                setRequestedKind("gcode");
                setMenuOpen(false);
              }}
            >
              <span>
                <strong>打印文件</strong>
                <small>.gcode.3mf · 可直接打印</small>
              </span>
              {selectedKind === "gcode" ? <span aria-hidden="true">✓</span> : null}
            </button>
            <button
              type="button"
              role="menuitemradio"
              disabled={!editable}
              aria-checked={selectedKind === "editable"}
              onClick={() => {
                setRequestedKind("editable");
                setMenuOpen(false);
              }}
            >
              <span>
                <strong>可编辑工程</strong>
                <small>.3mf · 可在 Bambu Studio 继续编辑</small>
              </span>
              {selectedKind === "editable" ? <span aria-hidden="true">✓</span> : null}
            </button>
            <span className="workspace-export-menu__separator" role="separator" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onOpenOutput();
              }}
            >
              <span>
                <strong>打开输出文件夹</strong>
                <small>
                  {exportingBundle
                    ? `批量 ZIP 仅含本次 ${selectedFileCount} 个文件，文件夹可能含历史产物`
                    : "查看生成文件，文件夹可能含历史产物"}
                </small>
              </span>
              <FolderIcon />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
