import { useState } from "react";
import type { Bar } from "../core/contracts";
import { chartWindow, chartPriceDomain, planOverlay, referenceRangeWindow } from "./chart-window";
import type { TradePlan } from "../core/workbench";
import type { PriceAction } from "../core/price-action";
import type { ChartViewport } from "./chart-window";
export const barRef = (index: number) => `B${String(index + 1).padStart(3, "0")}`;
export function Chart({
  bars,
  selected,
  onSelect,
  forming,
  plans = [],
  selectedPlan,
  priceAction,
  analysisCutoff,
  replaySelecting = false,
  viewport,
}: {
  bars: Bar[];
  selected: string | null;
  onSelect: (ref: string) => void;
  forming?: Bar | null;
  plans?: TradePlan[];
  selectedPlan?: TradePlan | null;
  priceAction?: PriceAction;
  analysisCutoff?: number;
  replaySelecting?: boolean;
  viewport?: ChartViewport | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const { start, end } = viewport ?? chartWindow(bars.length, selected),
    shown = bars.slice(start, end);
  if (!shown.length) return <div className="chart-empty">正在加载行情…</div>;
  const cutoffAt = bars.at(-1)!.time + 300000;
  const overlay = planOverlay(shown, selectedPlan, cutoffAt);
  const visiblePlans = cutoffAt >= (analysisCutoff ?? Infinity) ? plans : [];
  const range =
    overlay &&
    priceAction?.setups.find(
      (s) =>
        s.id === overlay.plan.setupId && s.direction === (overlay.plan.direction === "long" ? "bullish" : "bearish"),
    )?.range;
  const rangeWindow = range && overlay ? referenceRangeWindow(shown, overlay.plan, range) : null;
  const { top, bottom } = viewport ?? chartPriceDomain(shown, overlay?.plan, forming);
  const y = (price: number) => 24 + ((top - price) / (top - bottom)) * 290;
  const step = 820 / ((viewport ? end - start : shown.length) + (forming ? 1 : 0)),
    x = (i: number) => 24 + (i + 0.5) * step;
  const selectedIndex = bars.findIndex((_b, i) => barRef(i) === selected);
  const active =
    hover !== null && hover >= start && hover < start + shown.length
      ? hover - start
      : selectedIndex >= start && selectedIndex < end
        ? selectedIndex - start
        : shown.length - 1;
  const bar = shown[active];
  const previewIndex = replaySelecting ? (hover ?? selectedIndex) : -1;
  const maskLeft = previewIndex >= start && previewIndex < end ? x(previewIndex - start) + step / 2 : null;
  return (
    <div className="chart-wrap">
      <div className="ohlc">
        {bar && (
          <>
            <strong>{barRef(start + active)}</strong>
            <span>{new Date(bar.time).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
            <span>O {bar.open.toFixed(2)}</span>
            <span>H {bar.high.toFixed(2)}</span>
            <span>L {bar.low.toFixed(2)}</span>
            <span>C {bar.close.toFixed(2)}</span>
          </>
        )}
      </div>
      <svg
        viewBox="0 0 910 355"
        role="img"
        aria-label={replaySelecting ? "历史预览；点击K线选择回放起点" : "已揭示的五分钟K线；点击K线查看编号与价格"}
        onMouseLeave={() => setHover(null)}
      >
        {Array.from({ length: 5 }, (_, i) => {
          const price = bottom + ((top - bottom) * i) / 4;
          return (
            <g key={i}>
              <line x1="20" x2="845" y1={y(price)} y2={y(price)} stroke="#e8ede8" />
              <text x="854" y={y(price) + 4} className="axis">
                {price.toFixed(2)}
              </text>
            </g>
          );
        })}
        {range && rangeWindow && (
          <rect
            x={x(rangeWindow.from) - step / 2}
            y={y(range.high)}
            width={(rangeWindow.to - rangeWindow.from + 1) * step}
            height={Math.max(1, y(range.low) - y(range.high))}
            fill="#d3aa6320"
            stroke="#b8955f"
            strokeDasharray="4 4"
          >
            <title>{`候选参考区间 ${range.from}–${range.to} · ${range.low}–${range.high}`}</title>
          </rect>
        )}
        {shown.map((b, i) => {
          const rising = b.close >= b.open,
            ref = barRef(start + i);
          return (
            <g key={b.time} onMouseEnter={() => setHover(start + i)} onClick={() => onSelect(ref)}>
              <rect x={x(i) - step / 2} y="14" width={step} height="309" fill="transparent" />
              <line
                x1={x(i)}
                x2={x(i)}
                y1={y(b.high)}
                y2={y(b.low)}
                stroke={rising ? "#31816a" : "#c57763"}
                strokeWidth="1.2"
              />
              <rect
                x={x(i) - Math.max(2, step * 0.29)}
                y={Math.min(y(b.open), y(b.close))}
                width={Math.max(4, step * 0.58)}
                height={Math.max(1.3, Math.abs(y(b.open) - y(b.close)))}
                fill={rising ? "#31816a" : "#c57763"}
              />
              <title>
                {`${ref} · ${new Date(b.time).toISOString()} · O ${b.open} H ${b.high} L ${b.low} C ${b.close}`}
              </title>
            </g>
          );
        })}
        {selectedIndex >= start && selectedIndex < end && (
          <line
            aria-label="选中 K 线"
            x1={x(selectedIndex - start)}
            x2={x(selectedIndex - start)}
            y1="14"
            y2="323"
            stroke="#a37b37"
            strokeWidth="1"
            pointerEvents="none"
          />
        )}
        {hover !== null && hover >= start && hover < end && (
          <line
            aria-label="悬停 K 线"
            x1={x(hover - start)}
            x2={x(hover - start)}
            y1="14"
            y2="323"
            stroke="#708078"
            strokeWidth="1"
            strokeDasharray="4 4"
            pointerEvents="none"
          />
        )}
        {visiblePlans.map((plan) => {
          const marker = planOverlay(shown, plan, cutoffAt);
          return (
            marker && (
              <g key={plan.id}>
                <circle cx={x(marker.index)} cy={y(shown[marker.index]!.high) - 8} r="4" fill="#a37b37">
                  <title>{`${plan.name} · ${plan.direction === "long" ? "多头" : "空头"}候选确认`}</title>
                </circle>
              </g>
            )
          );
        })}
        {overlay &&
          (
            [
              ["入场", overlay.plan.entry, "#447f96"],
              ["止损", overlay.plan.stop, "#b76858"],
              ["目标", overlay.plan.target, "#31816a"],
            ] as const
          ).map(([label, price, color]) => (
            <g key={label}>
              <line
                x1={x(overlay.index)}
                x2="845"
                y1={y(price)}
                y2={y(price)}
                stroke={color}
                strokeWidth="1.5"
                strokeDasharray="6 3"
              />
              <text x="838" y={y(price) - 5} textAnchor="end" fill={color} fontSize="11">
                {overlay.plan.direction === "long" ? "多" : "空"} · {label} {price.toFixed(1)}
              </text>
            </g>
          ))}
        {forming && (
          <g aria-label="未收盘 K 线，不提供 B 引用">
            <rect x={x(shown.length) - step / 2} y="14" width={step} height="309" fill="#d8a34a15" />
            <line
              x1={x(shown.length)}
              x2={x(shown.length)}
              y1={y(forming.high)}
              y2={y(forming.low)}
              stroke="#aa813e"
              strokeDasharray="3 2"
            />
            <rect
              x={x(shown.length) - Math.max(2, step * 0.29)}
              y={Math.min(y(forming.open), y(forming.close))}
              width={Math.max(4, step * 0.58)}
              height={Math.max(1.3, Math.abs(y(forming.open) - y(forming.close)))}
              fill="#d8b97c"
              stroke="#aa813e"
              strokeDasharray="2 2"
            />
            <title>{`未收盘 · 不进入分析或 B 引用 · ${new Date(forming.time).toISOString()}`}</title>
          </g>
        )}
        {maskLeft !== null && (
          <g pointerEvents="none" aria-label="右侧行情将隐藏">
            <rect
              className="replay-preview-mask"
              x={maskLeft}
              y="14"
              width={Math.max(0, 844 - maskLeft)}
              height="309"
            />
            <line x1={maskLeft} x2={maskLeft} y1="14" y2="323" stroke="#e5bd75" strokeWidth="2" strokeDasharray="5 4" />
            <rect x="475" y="18" width="365" height="26" rx="5" fill="#302c1f" stroke="#8d794a" />
            <text x="834" y="35" textAnchor="end" className="replay-preview-label">
              从 {barRef(previewIndex)} 收盘回放 · 右侧行情将隐藏
            </text>
          </g>
        )}
        {[0, Math.floor(shown.length / 2), shown.length - 1].map((i) => (
          <text key={i} x={x(i)} y="344" textAnchor="middle" className="axis">
            {new Date(shown[i]!.time).toISOString().slice(11, 16)}
          </text>
        ))}
      </svg>
      <div className="chart-footer">
        <span>
          <i className="dot green" />
          上涨 <i className="dot red" />
          下跌
          {forming && <span className="forming-label"> · 虚线：未收盘（非分析证据）</span>}
        </span>
        <span>
          {barRef(start)}–{barRef(start + shown.length - 1)} · 五分钟 · UTC
        </span>
      </div>
    </div>
  );
}
