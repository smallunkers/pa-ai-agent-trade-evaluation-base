import type { PriceAction } from "../core/price-action";

const percent = (value: number | null) => (value === null ? "无法计算（零波幅）" : `${(value * 100).toFixed(1)}%`);
const states = { matched: "条件已满足", not_matched: "条件未满足", insufficient: "数据不足" };
export function PriceActionPanel({ value, onSelect }: { value: PriceAction; onSelect: (ref: string) => void }) {
  const latest = value.latest;
  const relation = value.relation;
  const relationships = relation
    ? [
        relation.inside && "内包",
        relation.outside && "外包",
        relation.higherHigh && "更高高点",
        relation.higherLow && "更高低点",
        relation.lowerHigh && "更低高点",
        relation.lowerLow && "更低低点",
      ].filter(Boolean)
    : [];
  return (
    <details className="pa-panel" aria-label="价格行为与 setup 候选">
      <summary>PA 特征与 setup 候选 · {value.setups.filter((s) => s.status === "matched").length} 项条件已满足</summary>
      <div className="pa-content">
        <h4>价格行为 · 确定性计算</h4>
        <p className="pa-intro">
          以下计算绑定本次分析截止，不随回放滑块变化。点击 K 线编号可定位，必要时推进回放；不会修改本次结果。
        </p>
        <div className="pa-facts">
          <span>
            最新 K 线{" "}
            <button className="citation" onClick={() => onSelect(latest.ref)}>
              {latest.ref} ↗
            </button>
          </span>
          <span>
            方向{" "}
            <strong>
              {latest.direction === "bullish" ? "上涨" : latest.direction === "bearish" ? "下跌" : "开收相同"}
            </strong>
          </span>
          <span>
            实体占比 <strong>{percent(latest.bodyRatio)}</strong>
          </span>
          <span>
            收盘位置 <strong>{percent(latest.closePosition)}</strong>
          </span>
          <span>
            上影线占比 <strong>{percent(latest.upperWickRatio)}</strong>
          </span>
          <span>
            下影线占比 <strong>{percent(latest.lowerWickRatio)}</strong>
          </span>
        </div>
        <p>相邻关系：{relation ? relationships.join(" / ") || "高低点相同" : "无法判断（前一根缺失或时间不连续）"}。</p>
        <p className="pa-intro">
          收盘位置以最低价为 0%、最高价为 100%。区间参考此前 {value.lookback} 根，排除确认 K 线。
        </p>
        <h4>Setup 候选</h4>
        {value.setups.map((setup) => (
          <details
            key={`${setup.id}-${setup.direction}`}
            className={`pa-candidate ${setup.status}`}
            open={setup.status === "matched" || undefined}
          >
            <summary>
              <span>
                {setup.name} · {setup.direction === "bullish" ? "偏多" : "偏空"}
              </span>
              <strong>{states[setup.status]}</strong>
            </summary>
            <p>{setup.reason}</p>
            {setup.range && (
              <p>
                参考区间 {setup.range.from}–{setup.range.to}：{setup.range.low} ～ {setup.range.high}。
              </p>
            )}
            <div className="citations" aria-label="计算来源 K 线">
              {setup.evidence.map((ref) => (
                <button key={ref} className="citation" onClick={() => onSelect(ref)}>
                  {ref} ↗
                </button>
              ))}
            </div>
          </details>
        ))}
        <p className="pa-intro">
          向上突破后收回对应偏空候选，向下突破后收回对应偏多候选。未匹配或数据不足均不构成反向证据。
        </p>
        <small>规则版本 {value.version} · 固定窗口为演示参数，未做收益验证。</small>
      </div>
    </details>
  );
}
