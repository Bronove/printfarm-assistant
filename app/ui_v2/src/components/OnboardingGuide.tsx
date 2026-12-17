import { useEffect, useRef } from "react";
import Button from "./ui/Button";
import {
  CheckIcon,
  CloseIcon,
  FolderIcon,
  LayersIcon,
  SlidersIcon,
  SparkIcon,
  UploadIcon,
} from "./ui/icons";

export type OnboardingMode = "first_install" | "updated" | "manual";

const UPDATE_ITEMS = [
  {
    title: "导入确认不再等参数扫描",
    body: "单色 3MF 直接读取工程配置，参数选择在约 0.02 秒内完成；只对多色面漆做深度检查。",
  },
  {
    title: "3D 预览先显示再细化",
    body: "确认后立即显示工程缩略图，同时后台生成可旋转网格，不再长时间空白等待。",
  },
  {
    title: "Bambu 式菜单与信息去重",
    body: "新增文件与应用菜单；工作台状态、参数来源和导入入口各只保留一处，主操作固定在右下。",
  },
];

const STEPS = [
  {
    icon: UploadIcon,
    title: "导入模型",
    body: "拖入 STL、3MF 或 STEP；多个文件也可以一次加入。",
  },
  {
    icon: LayersIcon,
    title: "先看快速俯视",
    body: "检查盘数、件数、方向和板面占用，不需要等待切片。",
  },
  {
    icon: SlidersIcon,
    title: "只改需要的参数",
    body: "常用项在左侧；隐藏 Z 缝、熨烫和平滑收在妙妙工具箱里。",
  },
  {
    icon: FolderIcon,
    title: "生成并打开结果",
    body: "选择可打印 G-code 3MF 或可继续编辑的通用 3MF，完成后直接打开目录。",
  },
];

export default function OnboardingGuide({
  open,
  mode,
  version,
  onClose,
}: {
  open: boolean;
  mode: OnboardingMode;
  version: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.requestAnimationFrame(() => dialogRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      returnFocusRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  const isFirstInstall = mode === "first_install";
  const isUpdate = mode === "updated";
  const title = isFirstInstall
    ? "把模型变成 Bambu 能用的文件"
    : isUpdate
      ? "这次更新了什么"
      : "使用指引";
  const description = isFirstInstall
    ? "第一次使用只需要记住：导入、看俯视、按需调整、生成结果。"
    : isUpdate
      ? "先看本次变化，再用四步完成一次输出。"
      : "四步完成一次可打印或可继续编辑的 3MF 输出。";

  return (
    <div className="onboarding-layer">
      <div className="onboarding-scrim" aria-hidden="true" onClick={onClose} />
      <section
        ref={dialogRef}
        className="onboarding-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        aria-describedby="onboarding-description"
        tabIndex={-1}
      >
        <header className="onboarding-header">
          <span className="onboarding-header__icon" aria-hidden="true">
            <SparkIcon />
          </span>
          <div>
            <span className="onboarding-eyebrow">
              {isFirstInstall ? "首次使用" : isUpdate ? "版本更新" : "快速上手"}
              {version ? ` · ${version}` : ""}
            </span>
            <h2 id="onboarding-title">{title}</h2>
            <p id="onboarding-description">{description}</p>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label="关闭使用指引"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>

        <div className="onboarding-body">
          {isUpdate ? (
            <section className="onboarding-updates" aria-labelledby="onboarding-updates-title">
              <h3 id="onboarding-updates-title">近期更新</h3>
              <div className="onboarding-update-list">
                {UPDATE_ITEMS.map((item) => (
                  <div className="onboarding-update" key={item.title}>
                    <span aria-hidden="true"><CheckIcon /></span>
                    <div>
                      <strong>{item.title}</strong>
                      <p>{item.body}</p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section className="onboarding-steps" aria-labelledby="onboarding-steps-title">
            <div className="onboarding-section-heading">
              <h3 id="onboarding-steps-title">
                {isUpdate ? "现在这样用" : "四步完成一次输出"}
              </h3>
              <span>不需要先学习全部参数</span>
            </div>
            <ol>
              {STEPS.map((step, index) => {
                const Icon = step.icon;
                return (
                  <li key={step.title}>
                    <span className="onboarding-step__number">{index + 1}</span>
                    <span className="onboarding-step__icon" aria-hidden="true">
                      <Icon />
                    </span>
                    <span className="onboarding-step__copy">
                      <strong>{step.title}</strong>
                      <span>{step.body}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>

        <footer className="onboarding-footer">
          <span>以后可在“设置 → 使用指引”重新查看。</span>
          <Button variant="primary" onClick={onClose}>
            {isUpdate ? "知道啦，开始使用" : "开始使用"}
          </Button>
        </footer>
      </section>
    </div>
  );
}
