import { useEffect, useRef, useState } from "react";
import {
  getAiConfig,
  getLocalLogs,
  getMetadata,
  openLogDirectory,
  saveAiConfig,
  testAiConnection,
  updateRule,
  type BridgeMeta,
} from "../bridge";
import type { AiAssistantConfig } from "../types";
import { CloseIcon } from "./ui/icons";
import Switch from "./ui/Switch";

const PUBLIC_EDITION = import.meta.env.VITE_EDITION === "public";

const PARAMETER_NAMES: Record<string, string> = {
  layer_height: "层高",
  infill: "填充",
  pattern: "填充图案",
  support: "支撑方式",
  clone: "克隆数量",
  tight: "最省空间",
  min_support: "最少支撑",
  orient: "自动定向",
  arrange: "自动排列",
  filament: "耗材",
  _mat_family: "材料类别",
};

function displayValue(value: unknown) {
  if (value === true) return "开启";
  if (value === false) return "关闭";
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export default function SettingsDialog({
  open,
  onClose,
  onOpenGuide,
  onAiConfigChange,
}: {
  open: boolean;
  onClose: () => void;
  onOpenGuide: () => void;
  onAiConfigChange: (config: AiAssistantConfig) => void;
}) {
  const [meta, setMeta] = useState<BridgeMeta | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [error, setError] = useState("");
  const [logText, setLogText] = useState("");
  const [logPath, setLogPath] = useState("");
  const [logLoading, setLogLoading] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiAssistantConfig | null>(null);
  const [aiDraft, setAiDraft] = useState({
    enabled: false,
    baseUrl: "https://api.openai.com/v1",
    model: "",
    timeoutSeconds: 20,
  });
  const [aiKey, setAiKey] = useState("");
  const [aiSaving, setAiSaving] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiNotice, setAiNotice] = useState("");
  const [aiError, setAiError] = useState("");
  const dialogRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const loadMeta = () => {
    setMetaLoading(true);
    setError("");
    void getMetadata()
      .then(setMeta)
      .catch((reason) => setError(
        reason instanceof Error ? reason.message : String(reason),
      ))
      .finally(() => setMetaLoading(false));
  };

  const loadLogs = () => {
    setLogLoading(true);
    setError("");
    void getLocalLogs()
      .then((result) => {
        setLogText(result.text);
        setLogPath(result.path);
      })
      .catch((reason) => setError(
        reason instanceof Error ? reason.message : String(reason),
      ))
      .finally(() => setLogLoading(false));
  };

  const loadAiSettings = () => {
    if (PUBLIC_EDITION) return;
    setAiError("");
    void getAiConfig()
      .then((config) => {
        setAiConfig(config);
        setAiDraft({
          enabled: config.enabled,
          baseUrl: config.baseUrl,
          model: config.model,
          timeoutSeconds: config.timeoutSeconds,
        });
        onAiConfigChange(config);
      })
      .catch((reason) => setAiError(
        reason instanceof Error ? reason.message : String(reason),
      ));
  };

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    setError("");
    setAiNotice("");
    setAiKey("");
    loadMeta();
    loadLogs();
    if (!PUBLIC_EDITION) loadAiSettings();
    window.requestAnimationFrame(() => dialogRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      returnFocusRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  const applyRule = async (
    action: "toggle" | "remove" | "clear" | "remove-default",
    norm = "",
    enabled = true,
  ) => {
    try {
      setMeta(await updateRule(action, norm, enabled));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const persistAiSettings = async (notice: string) => {
    setAiError("");
    setAiNotice("");
    const config = await saveAiConfig({
      ...aiDraft,
      apiKey: aiKey || undefined,
    });
    setAiConfig(config);
    setAiDraft({
      enabled: config.enabled,
      baseUrl: config.baseUrl,
      model: config.model,
      timeoutSeconds: config.timeoutSeconds,
    });
    setAiKey("");
    onAiConfigChange(config);
    setAiNotice(notice);
    return config;
  };

  const saveAi = async () => {
    setAiSaving(true);
    try {
      await persistAiSettings("AI 设置已保存在本机。");
    } catch (reason) {
      setAiError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAiSaving(false);
    }
  };

  const testAi = async () => {
    setAiTesting(true);
    setAiError("");
    setAiNotice("");
    try {
      await persistAiSettings("");
      const result = await testAiConnection();
      setAiNotice(
        `连接成功，用时 ${Math.max(1, Math.round(result.elapsedMs / 1000))} 秒。`,
      );
    } catch (reason) {
      setAiError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAiTesting(false);
    }
  };

  const clearAiKey = async () => {
    setAiSaving(true);
    setAiError("");
    try {
      const config = await saveAiConfig({
        ...aiDraft,
        clearApiKey: true,
      });
      setAiConfig(config);
      setAiKey("");
      onAiConfigChange(config);
      setAiNotice("已移除保存在本机的 API 密钥。");
    } catch (reason) {
      setAiError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAiSaving(false);
    }
  };

  return (
    <div className="settings-layer">
      <div className="settings-scrim" aria-hidden="true" onClick={onClose} />
      <section
        ref={dialogRef}
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        tabIndex={-1}
      >
        <header className="settings-dialog__header">
          <div>
            <h2 id="settings-dialog-title">设置</h2>
            <p>打印习惯、使用统计和运行日志都保存在这台电脑。</p>
          </div>
          <button className="icon-button" type="button" aria-label="关闭设置" onClick={onClose}>
            <CloseIcon />
          </button>
        </header>

        {error ? <p className="settings-dialog__error">{error}</p> : null}
        {metaLoading && !meta ? <p className="settings-dialog__loading">正在读取本地设置…</p> : null}
        <div className="settings-dialog__body">
          <section>
            <h3>使用指引</h3>
            <p>重新查看导入、快速俯视、参数调整和结果生成的四步说明。</p>
            <button
              type="button"
              className="text-button"
              onClick={onOpenGuide}
            >
              打开使用指引
            </button>
          </section>

          {!PUBLIC_EDITION ? (
          <section>
            <h3>AI 助手（可选）</h3>
            <p>
              只在本地规则没有把握时补充建议。AI 不直接生成 G-code，
              不启动切片，也不能执行命令或访问任意文件。
            </p>
            <div className="ai-config">
              <Switch
                checked={aiDraft.enabled}
                onChange={(enabled) => setAiDraft((current) => ({
                  ...current,
                  enabled,
                }))}
                label="启用 AI 助手"
                description="识别不清的自然语言会发送给你配置的大模型服务。"
              />
              <div className="ai-config__grid">
                <label>
                  <span>OpenAI 兼容接口地址</span>
                  <input
                    type="url"
                    value={aiDraft.baseUrl}
                    placeholder="https://api.openai.com/v1"
                    spellCheck={false}
                    onChange={(event) => setAiDraft((current) => ({
                      ...current,
                      baseUrl: event.target.value,
                    }))}
                  />
                </label>
                <label>
                  <span>模型名称</span>
                  <input
                    type="text"
                    value={aiDraft.model}
                    placeholder="填写服务商提供的模型 ID"
                    spellCheck={false}
                    onChange={(event) => setAiDraft((current) => ({
                      ...current,
                      model: event.target.value,
                    }))}
                  />
                </label>
                <label>
                  <span>API 密钥</span>
                  <input
                    type="password"
                    value={aiKey}
                    autoComplete="off"
                    placeholder={aiConfig?.configured
                      ? `已保存 ${aiConfig.apiKeyHint}`
                      : "本机兼容服务可留空"}
                    onChange={(event) => setAiKey(event.target.value)}
                  />
                  <small>
                    {aiConfig?.configured
                      ? "留空会保留现有密钥；密钥不会回传到界面。"
                      : "密钥只交给本机后端，并使用 Windows DPAPI 加密。"}
                  </small>
                </label>
                <label>
                  <span>超时时间（秒）</span>
                  <input
                    type="number"
                    min={3}
                    max={60}
                    step={1}
                    value={aiDraft.timeoutSeconds}
                    onChange={(event) => setAiDraft((current) => ({
                      ...current,
                      timeoutSeconds: Number(event.target.value || 20),
                    }))}
                  />
                </label>
              </div>
              <p className="ai-config__privacy">
                每次请求只发送这段文字、当前参数摘要和模型文件名；
                不发送模型、图片、G-code 或完整文件路径。远程服务必须使用 HTTPS。
              </p>
              <div className="ai-config__actions">
                <button
                  className="text-button"
                  type="button"
                  disabled={aiSaving || aiTesting}
                  onClick={() => void saveAi()}
                >
                  {aiSaving ? "正在保存…" : "保存设置"}
                </button>
                <button
                  className="text-button"
                  type="button"
                  disabled={aiSaving || aiTesting}
                  onClick={() => void testAi()}
                >
                  {aiTesting ? "正在测试连接…" : "保存并测试连接"}
                </button>
                {aiConfig?.configured ? (
                  <button
                    className="text-button text-button--danger"
                    type="button"
                    disabled={aiSaving || aiTesting}
                    onClick={() => void clearAiKey()}
                  >
                    移除密钥
                  </button>
                ) : null}
              </div>
              {aiError ? (
                <p className="ai-config__message ai-config__message--error" role="alert">
                  {aiError}
                </p>
              ) : aiNotice ? (
                <p className="ai-config__message" role="status">{aiNotice}</p>
              ) : null}
            </div>
          </section>
          ) : null}

          {meta ? (
            <section>
              <h3>打印习惯</h3>
              <p>{meta.learning.summary}</p>

              {Object.keys(meta.learning.defaults).length ? (
                <>
                  <h4 className="settings-subheading">习惯默认</h4>
                  <div className="rule-list">
                    {Object.entries(meta.learning.defaults).map(([key, value]) => (
                      <div className="rule-row" key={key}>
                        <span>{PARAMETER_NAMES[key] || key} = {displayValue(value)}</span>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => void applyRule("remove-default", key)}
                        >
                          删除
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}

              {meta.learning.phraseRules.length ? (
                <>
                  <h4 className="settings-subheading">记住的说法</h4>
                  <div className="rule-list">
                    {meta.learning.phraseRules.map((rule) => (
                      <div className="rule-row" key={rule.norm}>
                        <label>
                          <input
                            type="checkbox"
                            checked={rule.enabled !== false}
                            onChange={(event) => {
                              void applyRule("toggle", rule.norm, event.target.checked);
                            }}
                          />
                          <span>{rule.norm}</span>
                        </label>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => void applyRule("remove", rule.norm)}
                        >
                          删除
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p>还没有形成打印习惯。正常切片几次后，助手会自动记住常用说法和参数。</p>
              )}

              {Object.keys(meta.learning.defaults).length || meta.learning.phraseRules.length ? (
                <button
                  className="text-button"
                  type="button"
                  onClick={() => void applyRule("clear")}
                >
                  清除全部打印习惯
                </button>
              ) : null}
            </section>
          ) : null}

          {meta ? (
            <section>
              <h3>使用数据</h3>
              <p>本机共记录 {meta.usage.total} 条使用事件，不会自动上传。</p>
              {meta.usage.events.length ? (
                <div className="usage-counts">
                  {meta.usage.events.map(([name, count]) => (
                    <span key={name}>{name} {count}</span>
                  ))}
                </div>
              ) : <p>还没有使用记录。</p>}
            </section>
          ) : null}

          <section>
            <h3>本地日志</h3>
            <p>操作、OCR、参数、切片输出和错误只写入本机日志文件。</p>
            {logPath ? <p className="settings-log-path">{logPath}</p> : null}
            <div className="log-actions">
              <button
                type="button"
                className="text-button"
                disabled={logLoading}
                onClick={loadLogs}
              >
                {logLoading ? "正在读取…" : "刷新最近日志"}
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  void openLogDirectory().catch((reason) => setError(
                    reason instanceof Error ? reason.message : String(reason),
                  ));
                }}
              >
                打开日志目录
              </button>
            </div>
            {logText ? (
              <pre className="settings-log">{logText}</pre>
            ) : (
              !logLoading && !error ? <p>暂无可显示的日志。</p> : null
            )}
          </section>
        </div>
      </section>
    </div>
  );
}
