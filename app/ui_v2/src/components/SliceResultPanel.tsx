import type { FeatureRoleValue } from "@chestnutlabs/toolpath-core";
import {
  FEATURE_LEGEND,
  type PreviewScheme,
} from "../gcodePalette";
import type { LayoutValidation } from "../bridge";
import { CheckIcon } from "./ui/icons";

export default function SliceResultPanel({
  previewSource,
  scheme,
  hiddenRoles,
  seamsVisible,
  onSchemeChange,
  onToggleRole,
  onSeamsVisibleChange,
  onBack,
  layoutValidation,
  onCancelLayoutValidation,
  nativePlateStats,
}: {
  previewSource: "orca" | "bambu" | "";
  scheme: PreviewScheme;
  hiddenRoles: FeatureRoleValue[];
  seamsVisible: boolean;
  onSchemeChange: (scheme: PreviewScheme) => void;
  onToggleRole: (role: FeatureRoleValue) => void;
  onSeamsVisibleChange: (visible: boolean) => void;
  onBack: () => void;
  layoutValidation?: LayoutValidation | null;
  onCancelLayoutValidation: () => void;
  nativePlateStats?: Array<{
    plate: number;
    name: string;
    objects: number;
    summary: Record<string, unknown>;
    statsError?: string;
  }>;
}) {
  return (
    <aside className="settings-panel slice-result-panel" aria-labelledby="slice-result-title">
      <header className="slice-result-panel__header">
        <div>
          <span className="panel-kicker">切片结果</span>
          <h2 id="slice-result-title">切片观察</h2>
        </div>
        <span className="slice-result-panel__ready">
          <CheckIcon /> 已完成
        </span>
      </header>
      <p className="slice-result-panel__engine">
        {previewSource === "orca"
          ? "Orca 原生切片刀路"
          : previewSource === "bambu"
            ? "Bambu 兼容切片刀路"
            : "正在确认刀路来源"}
      </p>

      {layoutValidation ? (
        <section className="slice-result-section">
          <div className="slice-result-section__heading">
            <h3>后台校验</h3>
            <span>
              {layoutValidation.status === "running"
                ? `${Math.round(layoutValidation.progress * 100)}%`
                : layoutValidation.status === "done"
                  ? "通过"
                  : layoutValidation.status === "cancelled"
                    ? "已取消"
                    : "需处理"}
            </span>
          </div>
          <p>{layoutValidation.message}</p>
          {layoutValidation.status === "running" ? (
            <>
              <progress
                className="slice-validation-progress"
                max={100}
                value={Math.round(layoutValidation.progress * 100)}
                aria-label="后台校验进度"
              />
              <button
                type="button"
                className="text-button"
                onClick={onCancelLayoutValidation}
              >
                取消后台校验
              </button>
            </>
          ) : null}
          {layoutValidation.status === "done" ? (
            <p>
              {layoutValidation.totalPlates} 盘已在 Orca 中完成切片校验。
            </p>
          ) : null}
          {layoutValidation.error ? (
            <p className="layout-plan-card__reason">
              {layoutValidation.error}
            </p>
          ) : null}
        </section>
      ) : null}

      {nativePlateStats && nativePlateStats.length > 1 ? (
        <section className="slice-result-section">
          <div className="slice-result-section__heading">
            <h3>全部盘</h3>
            <span>{nativePlateStats.length} 盘</span>
          </div>
          <div className="slice-plate-list">
            {nativePlateStats.map((plate) => {
              const seconds = Number(
                plate.summary.print_time_s
                ?? plate.summary.printTimeS
                ?? 0,
              );
              return (
                <div className="slice-plate-row" key={plate.plate}>
                  <strong>盘 {plate.plate}</strong>
                  <span>{plate.objects} 件</span>
                  <span>
                    {seconds > 0
                      ? `${(seconds / 3600).toFixed(2)} h`
                      : plate.statsError ? "统计失败" : "待统计"}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="slice-result-section">
        <h3>颜色方案</h3>
        <div className="slice-scheme-switch" role="group" aria-label="颜色方案">
          <button
            type="button"
            className={scheme === "summary" ? "is-active" : ""}
            aria-pressed={scheme === "summary"}
            onClick={() => onSchemeChange("summary")}
          >
            概括
          </button>
          <button
            type="button"
            className={scheme === "feature" ? "is-active" : ""}
            aria-pressed={scheme === "feature"}
            onClick={() => onSchemeChange("feature")}
          >
            走线类型
          </button>
        </div>
      </section>

      <section className="slice-result-section">
        <div className="slice-result-section__heading">
          <h3>切片观察</h3>
          <span>显示</span>
        </div>
        <div className="slice-role-list">
          <label>
            <span
              className="slice-role-list__swatch slice-role-list__swatch--seam"
            />
            <span>Z 缝 / 填缝</span>
            <input
              type="checkbox"
              checked={seamsVisible}
              aria-label="显示 Z 缝填缝"
              onChange={(event) => onSeamsVisibleChange(event.target.checked)}
            />
          </label>
        </div>
        <p className="slice-seam-hint">
          白色短标显示截至当前层的接缝填缝点。
        </p>
      </section>

      {scheme === "feature" ? (
        <section className="slice-result-section">
          <div className="slice-result-section__heading">
            <h3>走线类型</h3>
            <span>显示</span>
          </div>
          <div className="slice-role-list">
            {FEATURE_LEGEND.map(([label, role, color]) => {
              const visible = !hiddenRoles.includes(role);
              return (
                <label key={label}>
                  <span className="slice-role-list__swatch" style={{ background: color }} />
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={visible}
                    aria-label={`显示${label}`}
                    onChange={() => onToggleRole(role)}
                  />
                </label>
              );
            })}
          </div>
        </section>
      ) : null}

      <div className="slice-result-actions slice-result-actions--single">
        <button type="button" className="button" onClick={onBack}>
          返回摆盘
        </button>
      </div>
    </aside>
  );
}
