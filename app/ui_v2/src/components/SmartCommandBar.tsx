import { useEffect, useRef, useState } from "react";
import type { AiCommandUiState } from "../types";
import Button from "./ui/Button";
import { ChevronIcon, SparkIcon, UploadIcon } from "./ui/icons";

const PUBLIC_EDITION = import.meta.env.VITE_EDITION === "public";

type OcrState =
  | { phase: "idle" }
  | { phase: "reading"; fileName: string }
  | { phase: "done"; fileName: string; note?: string }
  | { phase: "error"; fileName: string; message: string };

const EXAMPLES = [
  "层高 0.16，填充 15%，隐藏 Z 缝",
  "曲面有变速纹，增强平滑",
  "H2S，支撑只放打印板，自动摆盘",
  "关闭支撑，保留原朝向，填充 20%",
];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

async function recognizeImage(file: File): Promise<{ text: string; note?: string }> {
  const endpoint = import.meta.env.VITE_OCR_ENDPOINT ?? "http://127.0.0.1:4180/api/ocr";
  const image = await readFileAsDataUrl(file);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) {
    throw new Error(payload.error || payload.note || "OCR 服务暂时不可用");
  }
  return { text: String(payload.text ?? ""), note: payload.note || undefined };
}

function AiCommandPanel({
  state,
  onApply,
  onDismiss,
  onRetry,
}: {
  state: AiCommandUiState;
  onApply: () => void;
  onDismiss: () => void;
  onRetry: () => void;
}) {
  if (state.phase === "idle") return null;
  if (state.phase === "thinking") {
    return (
      <div className="command-ai command-ai--thinking" aria-live="polite">
        <span className="command-ai__spinner" aria-hidden="true" />
        <span>
          <strong>AI 正在理解这句话</strong>
          <span>本地参数已经保留，不需要等待它。</span>
        </span>
      </div>
    );
  }
  if (state.phase === "error") {
    return (
      <div className="command-ai command-ai--error" role="alert">
        <span className="command-ai__eyebrow">AI 助手</span>
        <strong>这次没有拿到可靠建议</strong>
        <p>{state.message}</p>
        <p>本地参数解析仍可继续使用，也可以稍后重试。</p>
        <div className="command-ai__actions">
          <Button variant="secondary" onClick={onRetry}>重试 AI</Button>
          <Button variant="ghost" onClick={onDismiss}>忽略</Button>
        </div>
      </div>
    );
  }

  const { result, applied } = state;
  const isProposal = result.status === "proposal";
  const title = isProposal
    ? "AI 建议"
    : result.status === "clarification"
      ? "AI 需要补充"
      : "AI 分析";
  const detail = result.status === "clarification"
    ? result.clarification || result.reply
    : result.reply;
  return (
    <div
      className={`command-ai${applied ? " command-ai--applied" : ""}`}
      aria-live="polite"
    >
      <div className="command-ai__heading">
        <span className="command-ai__eyebrow">{title}</span>
        <span>{applied ? "已应用" : isProposal ? "应用前请核对" : "仅供参考"}</span>
      </div>
      {detail ? <p className="command-ai__reply">{detail}</p> : null}
      {isProposal && result.changeSummaries.length ? (
        <div className="command-ai__changes">
          {result.changeSummaries.map((summary) => (
            <span key={summary}>{summary}</span>
          ))}
        </div>
      ) : null}
      {isProposal ? (
        <p className="command-ai__safety">
          AI 只提出参数建议，不会启动切片；应用后仍由本机规则校验和执行。
        </p>
      ) : null}
      <div className="command-ai__actions">
        {isProposal && !applied ? (
          <Button variant="primary" onClick={onApply}>应用建议</Button>
        ) : null}
        <Button variant="ghost" onClick={onDismiss}>
          {applied ? "收起" : isProposal ? "忽略" : "知道了"}
        </Button>
      </div>
    </div>
  );
}

export default function SmartCommandBar({
  value,
  summaries,
  aiState,
  onChange,
  onApplyAi,
  onDismissAi,
  onRetryAi,
}: {
  value: string;
  summaries: string[];
  aiState: AiCommandUiState;
  onChange: (value: string) => void;
  onApplyAi: () => void;
  onDismissAi: () => void;
  onRetryAi: () => void;
}) {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const exampleTriggerRef = useRef<HTMLButtonElement>(null);
  const [ocrState, setOcrState] = useState<OcrState>({ phase: "idle" });
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const handleImages = async (files: File[]) => {
    const images = files.filter((file) => file.type.startsWith("image/"));
    if (!images.length) return;
    const file = images[0];
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    const displayName = images.length === 1 ? file.name : `${images.length} 张图片`;
    setOcrState({ phase: "reading", fileName: displayName });
    try {
      const results = [];
      for (const image of images) results.push(await recognizeImage(image));
      const text = results.map((result) => result.text).filter(Boolean).join("\n");
      const note = results.map((result) => result.note).filter(Boolean).join("；");
      onChange(text);
      setOcrState({ phase: "done", fileName: displayName, note });
    } catch (error) {
      setOcrState({
        phase: "error",
        fileName: displayName,
        message: error instanceof Error ? error.message : "图片识别失败",
      });
    }
  };

  return (
    <section
      className={`command-panel${expanded ? " command-panel--open" : ""}`}
      aria-labelledby="command-title"
    >
      <h2 id="command-title" className="visually-hidden">一句话修改参数</h2>
      <button
        className="command-panel__toggle"
        type="button"
        aria-expanded={expanded}
        aria-controls="command-panel-body"
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="command-panel__toggle-icon" aria-hidden="true">
          <SparkIcon />
        </span>
        <span className="command-panel__toggle-copy">
          <strong>一句话调参</strong>
          <span>可选</span>
        </span>
        <ChevronIcon />
      </button>
      {expanded ? (
        <div id="command-panel-body" className="command-panel__body">
          <div className="command-panel__heading">
            <span
              className="command-help"
              onMouseEnter={() => setHelpOpen(true)}
              onMouseLeave={() => setHelpOpen(false)}
              onFocus={() => setHelpOpen(true)}
              onBlur={() => setHelpOpen(false)}
            >
              <button
                type="button"
                className="command-help__trigger"
                aria-label="一句话修改参数说明"
                aria-expanded={helpOpen}
                onClick={() => setHelpOpen((open) => !open)}
              >
                <SparkIcon />
              </button>
              {helpOpen ? (
                <span className="command-help__popover" role="tooltip">
                  说参数，或输入一句话同时修改多个参数；左侧设置会随输入即时变化，也可以贴图识别文字。
                </span>
              ) : null}
            </span>
          </div>

          <div className="command-composer">
            {previewUrl ? (
              <img className="command-preview" src={previewUrl} alt="待识别截图" />
            ) : null}
            <textarea
              value={value}
              rows={2}
              aria-label="一句话参数和图片识别口令"
              placeholder="说参数，或输入一句话修改多个参数"
              onChange={(event) => onChange(event.target.value)}
              onPaste={(event) => {
                const image = Array.from(event.clipboardData.items)
                  .find((item) => item.type.startsWith("image/"))
                  ?.getAsFile();
                if (image) {
                  event.preventDefault();
                  void handleImages([image]);
                }
              }}
            />
            <div className="command-actions">
              <Button
                variant="ghost"
                leadingIcon={<UploadIcon />}
                onClick={() => imageInputRef.current?.click()}
                loading={ocrState.phase === "reading"}
              >
                图片识别文字
              </Button>
              <input
                ref={imageInputRef}
                className="visually-hidden"
                type="file"
                tabIndex={-1}
                aria-hidden="true"
                accept="image/*"
                multiple
                onChange={(event) => {
                  void handleImages(Array.from(event.target.files ?? []));
                  event.currentTarget.value = "";
                }}
              />
              <span className="command-live" aria-live="polite">
                {ocrState.phase === "reading"
                  ? `正在识别 ${ocrState.fileName}…`
                  : ocrState.phase === "done"
                    ? `已识别 ${ocrState.fileName}${ocrState.note ? ` · ${ocrState.note}` : ""}`
                    : ocrState.phase === "error"
                      ? `图片已加入，OCR 未连接：${ocrState.message}`
                      : summaries.length
                        ? `已同步：${summaries.join(" · ")}`
                        : !PUBLIC_EDITION && aiState.phase === "thinking"
                          ? "先执行本地解析，再补充 AI 建议…"
                          : "输入参数后，对应设置会立即更新"}
              </span>
              <div
                className="command-examples-wrap"
                onBlur={(event) => {
                  const next = event.relatedTarget;
                  if (next instanceof Node && event.currentTarget.contains(next)) {
                    return;
                  }
                  setExamplesOpen(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && examplesOpen) {
                    event.preventDefault();
                    setExamplesOpen(false);
                    exampleTriggerRef.current?.focus();
                  }
                }}
              >
                <button
                  ref={exampleTriggerRef}
                  type="button"
                  className="command-example-trigger"
                  aria-expanded={examplesOpen}
                  aria-haspopup="true"
                  aria-controls="command-example-list"
                  onClick={() => setExamplesOpen((open) => !open)}
                >
                  示例
                </button>
                {examplesOpen ? (
                  <div
                    id="command-example-list"
                    className="command-examples"
                    role="group"
                    aria-label="示例口令"
                  >
                    {EXAMPLES.map((example) => (
                      <button
                        type="button"
                        key={example}
                        onClick={() => {
                          onChange(example);
                          setExamplesOpen(false);
                        }}
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
            {!PUBLIC_EDITION ? (
              <AiCommandPanel
                state={aiState}
                onApply={onApplyAi}
                onDismiss={onDismissAi}
                onRetry={onRetryAi}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
