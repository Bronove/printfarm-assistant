import { useEffect, useId, useMemo, useState } from "react";
import type { LayoutPreviewData } from "../bridge";

export default function LayoutPreview({
  preview,
  loading,
  error,
  modeLabel,
}: {
  preview: LayoutPreviewData | null;
  loading: boolean;
  error: string;
  modeLabel: string;
}) {
  const gridId = useId().replace(/:/g, "");
  const [activePlate, setActivePlate] = useState(0);
  const plates = preview?.plates ?? [];
  const safePlate = Math.min(activePlate, Math.max(0, plates.length - 1));
  const plate = plates[safePlate];
  const bed = preview?.plate_size ?? [256, 256];
  const fillPercent = Math.round((plate?.fill ?? 0) * 100);
  const fillAnalysis = preview?.layout_mode === "fill"
    ? Object.values(preview.fill_analysis ?? {})[0]
    : undefined;

  useEffect(() => {
    setActivePlate(0);
  }, [preview]);

  const summary = useMemo(() => {
    if (!preview) return "";
    return `${preview.total_plates} 盘 · ${preview.total_items} 件`;
  }, [preview]);

  return (
    <section className="layout-preview" aria-labelledby="layout-preview-title">
      <header className="layout-preview__heading">
        <div>
          <h2 id="layout-preview-title">快速俯视预览</h2>
          <p>{modeLabel} · 不等切片，先看摆位结果</p>
        </div>
        <span className="layout-preview__badge">
          {loading ? "计算摆位…" : summary || "等待模型"}
        </span>
      </header>

      {error ? (
        <div className="layout-preview__state is-error" role="status">
          <strong>预览暂不可用</strong>
          <span>{error}</span>
        </div>
      ) : !preview ? (
        <div className="layout-preview__empty-workspace">
          <svg
            viewBox={`-12 -12 ${bed[0] + 24} ${bed[1] + 24}`}
            role="img"
            aria-label={`${modeLabel}空板面预览`}
          >
            <defs>
              <pattern
                id={gridId}
                width="10"
                height="10"
                patternUnits="userSpaceOnUse"
              >
                <path d="M 10 0 L 0 0 0 10" className="layout-preview__grid-line" />
              </pattern>
            </defs>
            <rect
              x="0"
              y="0"
              width={bed[0]}
              height={bed[1]}
              rx="5"
              className="layout-preview__bed"
            />
            <rect
              x="0"
              y="0"
              width={bed[0]}
              height={bed[1]}
              rx="5"
              fill={`url(#${gridId})`}
            />
            <path
              d={`M ${bed[0] / 2} 0 V ${bed[1]} M 0 ${bed[1] / 2} H ${bed[0]}`}
              className="layout-preview__center-guide"
            />
            <circle
              cx={bed[0] / 2}
              cy={bed[1] / 2}
              r="4"
              className="layout-preview__center-mark"
            />
          </svg>
          <div className="layout-preview__empty-copy">
            <strong>{loading ? "正在读取模型俯视轮廓" : "板面预览区"}</strong>
            <span>
              {loading
                ? "模型第一次出现时会建立轮廓缓存，后续复制件会更快。"
                : "从左侧导入模型，这里会立即显示盘数、件数、方向和板面占用。"}
            </span>
          </div>
        </div>
      ) : (
        <>
          <div className="layout-preview__toolbar">
            <span>{plate ? `盘 ${plate.plate} / ${preview.total_plates}` : "暂无盘面"}</span>
            <span>
              {preview.layout_mode === "fill" ? "真实轮廓 " : ""}
              {fillPercent}% 占用
            </span>
            <span>{preview.elapsed_ms.toFixed(0)} ms</span>
            {preview.cache_hits ? <span>轮廓缓存命中</span> : null}
          </div>

          {plates.length > 1 ? (
            <div className="layout-preview__plates" aria-label="预览盘面">
              {plates.map((entry, index) => (
                <button
                  key={entry.plate}
                  type="button"
                  className={index === safePlate ? "is-active" : ""}
                  aria-pressed={index === safePlate}
                  onClick={() => setActivePlate(index)}
                >
                  {entry.plate}
                </button>
              ))}
            </div>
          ) : null}

          <div className="layout-preview__canvas">
            <svg
              viewBox={`-12 -12 ${bed[0] + 24} ${bed[1] + 24}`}
              role="img"
              aria-label={`盘 ${plate?.plate ?? 0} 快速俯视预览，${plate?.items.length ?? 0} 件`}
            >
              <defs>
                <pattern
                  id={gridId}
                  width="10"
                  height="10"
                  patternUnits="userSpaceOnUse"
                >
                  <path d="M 10 0 L 0 0 0 10" className="layout-preview__grid-line" />
                </pattern>
              </defs>
              <rect
                x="0"
                y="0"
                width={bed[0]}
                height={bed[1]}
                rx="5"
                className="layout-preview__bed"
              />
              <rect
                x="0"
                y="0"
                width={bed[0]}
                height={bed[1]}
                rx="5"
                fill={`url(#${gridId})`}
              />
              <g transform={`translate(0 ${bed[1]}) scale(1 -1)`}>
                {(plate?.items ?? []).map((item, index) => {
                  const roundedRotation = Math.round(item.rotation);
                  const rotationDegrees = (
                    roundedRotation >= 0 && roundedRotation <= 3
                      ? roundedRotation * 90
                      : roundedRotation
                  );
                  const silhouette = preview.layout_mode === "fill"
                    ? preview.mesh_assets?.[item.mesh_id ?? ""]
                      ?.silhouettes?.[String(rotationDegrees)]
                    : undefined;
                  const points = (silhouette ?? item.polygon)
                    .map(([x, y]) => `${x + item.x},${y + item.y}`)
                    .join(" ");
                  return (
                    <polygon
                      key={`${item.source}-${item.name}-${index}`}
                      points={points}
                      fill={item.color}
                      fillOpacity={item.placeholder ? 0.1 : 0.24}
                      stroke={item.color}
                      strokeWidth="0.9"
                      strokeDasharray={item.placeholder ? "3 2" : undefined}
                      vectorEffect="non-scaling-stroke"
                    >
                      <title>{`${item.name} · ${item.source}`}</title>
                    </polygon>
                  );
                })}
              </g>
            </svg>
            <span className="layout-preview__axis layout-preview__axis--x">
              {bed[0]} mm
            </span>
            <span className="layout-preview__axis layout-preview__axis--y">
              {bed[1]} mm
            </span>
          </div>

          <footer className="layout-preview__footer">
            <span>
              {preview.footprint_note ?? preview.note}
              {fillAnalysis
                ? ` 当前 ${fillAnalysis.capacity} 件；按轮廓面积理论上限 ${fillAnalysis.theoreticalAreaBound} 件。`
                : ""}
            </span>
            {preview.warnings.length ? (
              <span title={preview.warnings.join("；")}>
                {preview.warnings.length} 条预览说明
              </span>
            ) : null}
          </footer>
        </>
      )}
    </section>
  );
}
