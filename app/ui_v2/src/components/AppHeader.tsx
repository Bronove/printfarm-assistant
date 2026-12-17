import { useEffect, useRef, useState } from "react";
import type { ModeDefinition, WorkspaceMode } from "../types";
import { ChevronIcon, UploadIcon } from "./ui/icons";

const APP_VERSION =
  import.meta.env.VITE_APP_VERSION?.trim() || "2.1.0-dev.45";

type WorkspaceView = "prepare" | "preview";
type OpenMenu = "file" | "overflow" | null;
type FileSubmenu = "import" | "export" | null;
type ExportKind = "gcode" | "editable";

export default function AppHeader({
  modes,
  activeMode,
  workspaceView,
  hasModels,
  canPreview,
  onModeChange,
  onWorkspaceViewChange,
  onNewProject,
  onImportFiles,
  onSettingsOpen,
  onOpenGuide,
  canExportGcode,
  canExportEditable,
  onExport,
}: {
  modes: ModeDefinition[];
  activeMode: WorkspaceMode;
  workspaceView: WorkspaceView;
  hasModels: boolean;
  canPreview: boolean;
  onModeChange: (mode: WorkspaceMode) => void;
  onWorkspaceViewChange: (view: WorkspaceView) => void;
  onNewProject: () => void;
  onImportFiles: (files: File[]) => void;
  onSettingsOpen: () => void;
  onOpenGuide: () => void;
  canExportGcode: boolean;
  canExportEditable: boolean;
  onExport: (kind: ExportKind) => void;
}) {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [fileSubmenu, setFileSubmenu] = useState<FileSubmenu>(null);
  const menuAreaRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const chooseFiles = () => {
    setOpenMenu(null);
    setFileSubmenu(null);
    fileInputRef.current?.click();
  };

  const closeMenus = () => {
    setOpenMenu(null);
    setFileSubmenu(null);
  };

  useEffect(() => {
    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target;
      if (
        !menuAreaRef.current?.contains(target as Node)
        && !(target instanceof Element && target.closest(".header-menu-area"))
      ) {
        closeMenus();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenus();
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        closeMenus();
        onNewProject();
      } else if (event.key.toLowerCase() === "o") {
        event.preventDefault();
        chooseFiles();
      } else if (event.key.toLowerCase() === "p") {
        event.preventDefault();
        closeMenus();
        onSettingsOpen();
      }
    };
    window.addEventListener("pointerdown", closeOnOutsidePress);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutsidePress);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onNewProject, onSettingsOpen]);

  const menuAction = (action: () => void) => {
    closeMenus();
    action();
  };

  const toggleMenu = (menu: Exclude<OpenMenu, null>) => {
    setOpenMenu((current) => current === menu ? null : menu);
    setFileSubmenu(null);
  };

  const toggleFileSubmenu = (submenu: Exclude<FileSubmenu, null>) => {
    setFileSubmenu((current) => current === submenu ? null : submenu);
  };

  const exportResult = (kind: ExportKind) => {
    closeMenus();
    onExport(kind);
  };

  return (
    <header className="app-header">
      <div className="app-header__left">
        <div className="header-menu-area" ref={menuAreaRef}>
          <button
            className={`header-file-trigger${openMenu === "file" ? " is-open" : ""}`}
            type="button"
            aria-haspopup="menu"
            aria-expanded={openMenu === "file"}
            onClick={() => toggleMenu("file")}
          >
            <span className="header-menu-glyph" aria-hidden="true">
              <i /><i /><i />
            </span>
            文件
          </button>

          {openMenu === "file" ? (
            <div className="header-menu header-menu--file" role="menu" aria-label="文件">
              <button type="button" role="menuitem" onClick={() => menuAction(onNewProject)}>
                <span>新建项目</span><kbd>Ctrl+N</kbd>
              </button>
              <button type="button" role="menuitem" onClick={chooseFiles}>
                <span>打开模型…</span><kbd>Ctrl+O</kbd>
              </button>
              <button type="button" role="menuitem" disabled>
                <span>最近的项目</span><span className="header-menu__arrow">›</span>
              </button>
              <button type="button" role="menuitem" disabled>
                <span>保存项目</span><kbd>Ctrl+S</kbd>
              </button>
              <button type="button" role="menuitem" disabled>
                <span>项目另存为…</span><kbd>Ctrl+Shift+S</kbd>
              </button>
              <button type="button" role="menuitem" disabled>
                <span>在文件夹中显示项目</span>
              </button>
              <span className="header-menu__separator" role="separator" />
              <div
                className="header-menu__submenu-host"
                onPointerEnter={() => setFileSubmenu("import")}
              >
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={fileSubmenu === "import"}
                  onClick={() => toggleFileSubmenu("import")}
                >
                  <span>导入</span><span className="header-menu__arrow">›</span>
                </button>
                {fileSubmenu === "import" ? (
                  <div className="header-submenu" role="menu" aria-label="导入">
                    <button type="button" role="menuitem" onClick={chooseFiles}>
                      <span>模型文件…</span>
                      <small>STL / 3MF / STEP</small>
                    </button>
                  </div>
                ) : null}
              </div>
              <div
                className="header-menu__submenu-host"
                onPointerEnter={() => {
                  if (canPreview) setFileSubmenu("export");
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canPreview}
                  aria-haspopup="menu"
                  aria-expanded={fileSubmenu === "export"}
                  onClick={() => toggleFileSubmenu("export")}
                >
                  <span>导出</span><span className="header-menu__arrow">›</span>
                </button>
                {fileSubmenu === "export" ? (
                  <div className="header-submenu" role="menu" aria-label="导出">
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!canExportGcode}
                      onClick={() => exportResult("gcode")}
                    >
                      <span>打印文件</span>
                      <small>.gcode.3mf</small>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!canExportEditable}
                      onClick={() => exportResult("editable")}
                    >
                      <span>可编辑工程</span>
                      <small>.3mf</small>
                    </button>
                  </div>
                ) : null}
              </div>
              <button type="button" role="menuitem" disabled>
                <span>发布到 MakerWorld</span>
              </button>
              <button type="button" role="menuitem" disabled>
                <span>批量预设管理</span>
              </button>
              <span className="header-menu__separator" role="separator" />
              <button type="button" role="menuitem" onClick={() => window.close()}>
                <span>退出程序</span>
              </button>
            </div>
          ) : null}
        </div>

        <div className="header-menu-area header-app-menu-area">
          <button
            className={`header-app-menu-trigger${openMenu === "overflow" ? " is-open" : ""}`}
            type="button"
            aria-label="应用菜单"
            aria-haspopup="menu"
            aria-expanded={openMenu === "overflow"}
            onClick={() => toggleMenu("overflow")}
          >
            <ChevronIcon />
          </button>
          {openMenu === "overflow" ? (
            <div className="header-menu header-menu--overflow" role="menu" aria-label="应用菜单">
              <span className="header-menu__label">编辑</span>
              <button type="button" role="menuitem" onClick={chooseFiles}>
                <span>添加模型</span><UploadIcon />
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!hasModels}
                onClick={() => menuAction(onNewProject)}
              >
                <span>清空任务</span>
              </button>
              <span className="header-menu__label">视图</span>
              <button
                type="button"
                role="menuitem"
                onClick={() => menuAction(() => onWorkspaceViewChange("prepare"))}
              >
                <span>准备</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canPreview}
                onClick={() => menuAction(() => onWorkspaceViewChange("preview"))}
              >
                <span>预览</span>
              </button>
              <span className="header-menu__separator" role="separator" />
              <button type="button" role="menuitem" onClick={() => menuAction(onSettingsOpen)}>
                <span>偏好设置</span><kbd>Ctrl+P</kbd>
              </button>
              <button type="button" role="menuitem" onClick={() => menuAction(onOpenGuide)}>
                <span>帮助与使用指引</span>
              </button>
            </div>
          ) : null}
        </div>

        <a className="brand" href="#" aria-label="打印农场助手">
          <img
            className="brand__icon"
            src="./icon.ico"
            alt="打印农场助手图标"
            data-testid="app-brand-icon"
          />
          <span className="brand__copy">
            <strong>打印农场助手</strong>
            <span>PrintFarm Assistant · v{APP_VERSION}</span>
          </span>
        </a>
      </div>

      <nav className="mode-tabs" aria-label="工作模式">
        {modes.map((mode) => (
          <button
            type="button"
            key={mode.id}
            className={`mode-tab${activeMode === mode.id ? " is-active" : ""}`}
            aria-current={activeMode === mode.id ? "page" : undefined}
            onClick={() => onModeChange(mode.id)}
          >
            {mode.label}
          </button>
        ))}
      </nav>

      <input
        ref={fileInputRef}
        className="visually-hidden"
        type="file"
        multiple
        accept=".stl,.3mf,.step,.stp"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.currentTarget.value = "";
          if (files.length) {
            closeMenus();
            onImportFiles(files);
          }
        }}
      />
    </header>
  );
}
