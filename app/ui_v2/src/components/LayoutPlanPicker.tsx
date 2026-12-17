import type { LayoutCandidate } from "../bridge";
import type { LayoutMode } from "../types";

function supportOccupancyLabel(
  risk: LayoutCandidate["metrics"]["supportRisk"],
) {
  if (risk === "low") return "支撑占地少";
  if (risk === "medium") return "支撑占地中";
  if (risk === "high") return "支撑占地多";
  return "支撑占地未知";
}

function CandidateThumbnail({ candidate }: { candidate: LayoutCandidate }) {
  const preview = candidate.preview;
  const plate = preview.plates[0];
  const width = Math.max(1, preview.plate_size[0]);
  const depth = Math.max(1, preview.plate_size[1]);
  return (
    <svg
      viewBox={`-8 -8 ${width + 16} ${depth + 16}`}
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="0"
        y="0"
        width={width}
        height={depth}
        rx="5"
        className="layout-plan-card__bed"
      />
      <g transform={`translate(0 ${depth}) scale(1 -1)`}>
        {(plate?.items ?? []).map((item, index) => (
          <polygon
            key={`${item.source}-${item.name}-${index}`}
            points={(
              (
                preview.layout_mode === "fill"
                  ? preview.mesh_assets?.[item.mesh_id ?? ""]
                    ?.silhouettes?.[String(
                      Math.round(item.rotation) >= 0
                        && Math.round(item.rotation) <= 3
                        ? Math.round(item.rotation) * 90
                        : Math.round(item.rotation),
                    )]
                  : undefined
              ) ?? item.polygon
            )
              .map(([x, y]) => `${x + item.x},${y + item.y}`)
              .join(" ")}
            fill={item.color}
            fillOpacity={item.footprint_kind === "support-projection" ? 0.12 : 0.3}
            stroke={item.color}
            strokeWidth="1.2"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </g>
    </svg>
  );
}

export default function LayoutPlanPicker({
  candidates,
  selected,
  loading,
  onSelect,
}: {
  candidates: LayoutCandidate[];
  selected: LayoutMode;
  loading: boolean;
  onSelect: (mode: LayoutMode) => void;
}) {
  if (!candidates.length) {
    return (
      <section className="layout-plan-picker" aria-label="摆盘方案">
        <div className="layout-plan-picker__heading">
          <h3>摆盘方案</h3>
          <span>{loading ? "正在比较…" : "导入模型后生成候选"}</span>
        </div>
      </section>
    );
  }

  const selectedCandidate = candidates.find(
    (candidate) => candidate.mode === selected && candidate.available,
  );

  return (
    <section className="layout-plan-picker" aria-labelledby="layout-plan-title">
      <div className="layout-plan-picker__heading">
        <h3 id="layout-plan-title">摆盘方案</h3>
        <span>
          {selectedCandidate
            ? `已选：${selectedCandidate.label} · ${selectedCandidate.metrics.plates} 盘 ${selectedCandidate.metrics.items} 件${loading ? " · 更新中" : ""}`
            : loading
              ? "正在更新…"
              : "请选择一套摆盘方案"}
        </span>
      </div>
      <div className="layout-plan-picker__grid">
        {candidates.map((candidate) => {
          const active = candidate.mode === selected;
          const fill = Math.round(candidate.metrics.averageFill * 100);
          return (
            <button
              key={candidate.mode}
              type="button"
              className={`layout-plan-card${active ? " is-active" : ""}`}
              aria-pressed={active}
              disabled={!candidate.available}
              title={candidate.unavailableReason || candidate.description}
              onClick={() => onSelect(candidate.mode)}
            >
              <span className="layout-plan-card__preview">
                <CandidateThumbnail candidate={candidate} />
              </span>
              <span className="layout-plan-card__title">
                <strong>{candidate.label}</strong>
                <span>{candidate.metrics.plates} 盘</span>
              </span>
              <span className="layout-plan-card__metrics">
                <span>{candidate.metrics.items} 件</span>
                <span>{fill}% 占用</span>
                <span
                  className={`is-${candidate.metrics.supportRisk}`}
                  title="支撑占地按悬垂面投影估算，不代表实际支撑耗材量"
                >
                  {supportOccupancyLabel(candidate.metrics.supportRisk)}
                  {candidate.mode === "support" ? " · 稳定优先" : ""}
                </span>
              </span>
              {!candidate.available ? (
                <span className="layout-plan-card__reason">
                  {candidate.unavailableReason}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <p className="layout-plan-picker__note">
        “支撑占地”是悬垂投影占用盘面的多少，不等同于支撑耗材量。
        最少支撑会先保证稳定朝向，最终以 Orca 切片结果为准。
      </p>
    </section>
  );
}
