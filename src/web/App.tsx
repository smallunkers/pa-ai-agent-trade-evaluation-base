import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { type Bar, type Chunk, type RunRecord, type MarketSource } from "../core/contracts";
import { Chart, barRef } from "./Chart";
import { PriceActionPanel } from "./PriceActionPanel";
import { analysisPolicy } from "../core/analysis-window";
import { citationPosition, replayViewport, type ChartViewport } from "./chart-window";
import { api } from "./api";
import { pollRun } from "./poll";
import { errorText, traceText } from "./messages";
import type { BackgroundInput, LiveState } from "../core/workbench";
import { createWorkspaceScope } from "./workspace-scope";
import { nextReplayFrame } from "./replay";
import { parseHistoryImport } from "./history-import";

type Status = {
  configured: boolean;
  retrieval: string;
  market: { defaultSymbol: string; authMode: "anonymous" | "authenticated" } | null;
};
type MarketData = { bars: Bar[]; source: MarketSource };
const marketError = (e: unknown) => {
  const code = e instanceof Error ? e.message : "";
  if (/TOKEN|AUTH/.test(code)) return "TradingView 凭据无效或已过期，请更新本机配置；未切换为匿名或合成数据。";
  if (/SUBSCRIPTION/.test(code)) return "TradingView 拒绝该品种订阅，请检查完整代码及账号行情权限。";
  return "TradingView 行情加载失败，请检查网络后重试，或导入已有 JSON；未使用合成数据替代。";
};
const freshness = (source: MarketSource) =>
  source.delaySeconds === null
    ? "上游延迟未知"
    : source.delaySeconds === 0
      ? "上游声明实时"
      : `上游延迟 ${source.delaySeconds} 秒`;
const defaultQuestion =
  "结合已计算的 PA 特征与 setup 候选分析当前已揭示的行情，给出方向观察、关键证据、反证和下一步关注。";
const verdicts = { observe: "继续观察", review: "值得人工复核", insufficient: "证据不足" };
const biases = { bullish: "近期偏多", bearish: "近期偏空", balanced: "方向均衡" };
export function App() {
  const [workspaceMode, setWorkspaceMode] = useState<"replay" | "live">("replay");
  const workspaceScope = useRef(createWorkspaceScope("replay"));
  const [live, setLive] = useState<LiveState | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveDisconnected, setLiveDisconnected] = useState(false);
  const [background, setBackground] = useState<BackgroundInput | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [searchHits, setSearchHits] = useState<Chunk[] | null>(null);
  const [searchMode, setSearchMode] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [bars, setBars] = useState<Bar[]>([]),
    [cutoff, setCutoff] = useState(39),
    [dataset, setDataset] = useState("等待 TradingView 行情");
  const [status, setStatus] = useState<Status | null>(null),
    [mode, setMode] = useState<"demo" | "model">("demo");
  const [checkingConfig, setCheckingConfig] = useState(false);
  const checkConfig = async () => {
    setCheckingConfig(true);
    try {
      setStatus(await api<Status>("/api/status"));
    } catch {
      setError("配置状态读取失败，请检查后端是否正在运行。");
    } finally {
      setCheckingConfig(false);
    }
  };
  const [question, setQuestion] = useState(defaultQuestion),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState<string | null>(null),
    [run, setRun] = useState<RunRecord | null>(null);
  const [selected, setSelected] = useState<string | null>(null),
    [tab, setTab] = useState<"analysis" | "trace" | "knowledge">("analysis");
  const [choosingStart, setChoosingStart] = useState(false);
  const [replayView, setReplayView] = useState<ChartViewport | null>(null);
  const pauseReplay = () => {
    setChoosingStart(false);
  };
  const [knowledge, setKnowledge] = useState<Chunk[]>([]),
    [sourceRef, setSourceRef] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [market, setMarket] = useState<MarketSource | null>(null),
    [symbol, setSymbol] = useState("COMEX_MINI:MGC1!"),
    [marketBusy, setMarketBusy] = useState(true);
  const marketRequest = useRef<AbortController | null>(null);
  const applyMarket = (data: MarketData) => {
    setReplayView(null);
    pauseReplay();
    setBackground(null);
    setBars(data.bars);
    setCutoff(data.bars.length - 1);
    setMarket(data.source);
    setDataset(`TradingView · ${data.source.symbol}`);
    setSelected(null);
    setRun(null);
    setRunId(null);
    setTrackingLost(false);
  };
  const refreshMarket = async () => {
    pauseReplay();
    const accepts = workspaceScope.current.capture();
    marketRequest.current?.abort();
    const controller = new AbortController();
    marketRequest.current = controller;
    setMarketBusy(true);
    setError("");
    try {
      const data = await api<MarketData>(
        `/api/market?symbol=${encodeURIComponent(symbol.trim().toUpperCase())}&count=200`,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted && accepts()) applyMarket(data);
    } catch (e) {
      if (!controller.signal.aborted && accepts()) setError(marketError(e));
    } finally {
      if (!controller.signal.aborted) setMarketBusy(false);
    }
  };
  const [initialized, setInitialized] = useState(false),
    [trackingLost, setTrackingLost] = useState(false),
    [trackingRevision, setTrackingRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const accepts = workspaceScope.current.capture();
    marketRequest.current = controller;
    void Promise.all([
      api<Status>("/api/status", { signal: controller.signal }),
      api<Chunk[]>("/api/knowledge", { signal: controller.signal }),
    ])
      .then(async ([info, docs]) => {
        if (controller.signal.aborted) return;
        setStatus(info);
        setKnowledge(docs);
        const initial = info.market?.defaultSymbol ?? "COMEX_MINI:MGC1!";
        setSymbol(initial);
        try {
          const data = await api<MarketData>(`/api/market?symbol=${encodeURIComponent(initial)}&count=200`, {
            signal: controller.signal,
          });
          if (!controller.signal.aborted && accepts()) applyMarket(data);
        } catch (e) {
          if (!controller.signal.aborted && accepts()) setError(marketError(e));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("后端尚未连接，请在项目根目录运行 pnpm dev。");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setInitialized(true);
          setMarketBusy(false);
        }
      });
    return () => {
      controller.abort();
      marketRequest.current?.abort();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let receivedEvent = false;
    void api<LiveState>("/api/live", { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted && !receivedEvent) setLive(value);
      })
      .catch(() => {});
    const events = new EventSource("/api/live/events");
    events.addEventListener("state", (event) => {
      try {
        receivedEvent = true;
        setLive(JSON.parse((event as MessageEvent<string>).data) as LiveState);
        setLiveDisconnected(false);
      } catch {
        setLiveDisconnected(true);
      }
    });
    events.onerror = () => setLiveDisconnected(true);
    return () => {
      controller.abort();
      events.close();
    };
  }, []);
  useEffect(() => {
    if (workspaceMode === "live" && live?.runId) setRunId(live.runId);
  }, [workspaceMode, live?.runId]);
  const liveAction = async (action: "start" | "stop" | "analyze") => {
    const accepts = workspaceScope.current.capture();
    setLiveBusy(true);
    setError("");
    try {
      const value = await api<LiveState>(`/api/live/${action}`, {
        method: "POST",
        body: JSON.stringify(action === "start" ? { mode, question } : {}),
      });
      setLive(value);
      if (accepts() && value.runId) setRunId(value.runId);
    } catch (e) {
      if (accepts()) setError(e instanceof Error ? errorText(e.message) : "实时会话请求失败");
    } finally {
      setLiveBusy(false);
    }
  };
  const searchKnowledge = async () => {
    setSearchBusy(true);
    setError("");
    try {
      const value = await api<Chunk[]>(`/api/knowledge?q=${encodeURIComponent(search.trim())}`);
      setSearchHits(value);
      setSearchMode(status?.retrieval ?? "keyword");
    } catch {
      setError("知识检索失败，请稍后重试。");
    } finally {
      setSearchBusy(false);
    }
  };
  useEffect(() => {
    if (!runId) return;
    const accepts = workspaceScope.current.capture();
    setSelectedPlanId(null);
    const controller = new AbortController();
    void pollRun({
      read: () => api<RunRecord>(`/api/runs/${runId}`, { signal: controller.signal }),
      update: (value) => {
        if (!accepts()) return;
        setRun(value);
        setTrackingLost(false);
      },
      lost: () => {
        if (accepts()) setTrackingLost(true);
      },
      signal: controller.signal,
    });
    return () => controller.abort();
  }, [runId, trackingRevision]);
  const analyze = async () => {
    const accepts = workspaceScope.current.capture();
    setBusy(true);
    setError("");
    setTab("analysis");
    try {
      const result = await api<{ id: string }>("/api/runs", {
        method: "POST",
        body: JSON.stringify({
          bars,
          cutoff,
          mode,
          question,
          ...(market ? { market } : {}),
          ...(background ? { background } : {}),
        }),
      });
      if (!accepts()) return;
      setRun(null);
      setTrackingLost(false);
      setRunId(result.id);
    } catch (e) {
      if (accepts()) setError(e instanceof Error ? errorText(e.message) : "分析失败");
    } finally {
      if (accepts()) setBusy(false);
    }
  };
  const importFile = async (file: File) => {
    pauseReplay();
    const accepts = workspaceScope.current.capture();
    setError("");
    try {
      if (file.size > 1900000) throw new Error("文件过大，最多导入 5,000 根五分钟 K 线。");
      const parsed: unknown = JSON.parse(await file.text());
      if (!accepts()) return;
      const {
        bars: data,
        background: parsedBackground,
        symbol: importedSymbol,
        delaySeconds,
      } = parseHistoryImport(parsed);
      setBars(data);
      setReplayView(null);
      setBackground(parsedBackground);
      setCutoff(Math.min(39, data.length - 1));
      setDataset(file.name);
      setMarket({
        provider: "import",
        symbol: importedSymbol ?? parsedBackground?.symbol ?? file.name.slice(0, 100),
        timeframeMs: 300000,
        delaySeconds,
        fetchedAt: Date.now(),
        closedBarPolicy: "user-confirmed",
      });
      setSelected(null);
      setRun(null);
      setRunId(null);
    } catch (e) {
      if (!accepts()) return;
      setError(
        e instanceof z.ZodError
          ? "JSON 不符合行情格式：支持 pa-history-v1 的 5m 导出或 time / timestamp 数组，最多 5,000 根；请检查时间、OHLC 与文件元数据。"
          : e instanceof Error
            ? e.message
            : "文件导入失败",
      );
    }
  };
  const cite = (ref: string) => {
    setReplayView(null);
    pauseReplay();
    if (ref.startsWith("B")) {
      if (workspaceMode === "live" && stale) {
        setError("该 B 编号属于历史分析快照，实时窗口已变化；请以原分析截止与已保存的 PA 证据为准。");
        return;
      }
      const position = citationPosition(displayBars.length, displayCutoff, ref);
      if (position) {
        setSelected(position.selected);
        if (workspaceMode === "replay") setCutoff(position.cutoff);
      }
    } else if (ref.startsWith("H")) {
      setSourceRef(ref);
      setTab("analysis");
    } else {
      setSourceRef(ref);
      setTab("knowledge");
    }
  };
  const citations = (refs: string[]) =>
    refs.length ? (
      <div className="citations">
        {refs.map((ref) => (
          <button key={ref} className={selected === ref ? "citation selected" : "citation"} onClick={() => cite(ref)}>
            {ref}
            <span>↗</span>
          </button>
        ))}
      </div>
    ) : (
      <p className="muted small">没有额外引用</p>
    );
  const isLive = workspaceMode === "live";
  const displayBars = isLive ? (live?.feed?.bars ?? []) : bars;
  const displayCutoff = isLive ? displayBars.length - 1 : cutoff;
  const displayMarket = isLive ? live?.feed?.source : market;
  const displayedCutoffAt = displayBars[displayCutoff] ? displayBars[displayCutoff]!.time + 300000 : null;
  const stale = !!run && displayedCutoffAt !== run.cutoffAt;
  const plans = run?.plans ?? [];
  const chosenPlan = plans.find((p) => p.id === (selectedPlanId ?? run?.result?.selectedPlanId)) ?? null;
  const liveRunning = !!live && live.status !== "stopped" && live.status !== "error";
  const selectAnalysisMode = async (next: "demo" | "model") => {
    if (next === (isLive && liveRunning ? live.mode : mode)) return;
    const accepts = workspaceScope.current.capture();
    if (isLive && liveRunning) {
      setLiveBusy(true);
      setError("");
      try {
        const stopped = await api<LiveState>("/api/live/stop", { method: "POST" });
        setLive(stopped);
        if (!accepts()) return;
        setRun(null);
        setRunId(null);
        setTrackingLost(false);
        setMode(next);
      } catch {
        if (accepts()) setError("停止实时会话失败，分析方式未切换，请重试。");
      } finally {
        setLiveBusy(false);
      }
    } else setMode(next);
  };
  const displayedMode = isLive && liveRunning ? live.mode : mode;
  const displayedQuestion = isLive && liveRunning ? live.question : question;
  const working = busy || (!isLive && marketBusy) || run?.status === "running";
  // Pan only when playback reaches the edge; keep candle spacing and the saved price scale.
  const replayShift = replayView && !choosingStart ? Math.max(0, cutoff - replayView.end + 1) : 0;
  const displayedReplayView = replayView
    ? { ...replayView, start: replayView.start + replayShift, end: replayView.end + replayShift }
    : null;
  useEffect(() => {
    if (!choosingStart) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") setChoosingStart(false);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [choosingStart]);
  const moveReplay = (index: number) => {
    setSelected(choosingStart ? barRef(index) : null);
    if (choosingStart) setReplayView(replayViewport(bars, barRef(index)));
    else if (replayView && index < replayView.start) setReplayView(replayViewport(bars.slice(0, index + 1), null));
    if (!choosingStart) setCutoff(index);
  };
  const selectCandle = (ref: string) => {
    setSelected(ref);
    if (!isLive && choosingStart && !working) {
      setCutoff(Number(ref.slice(1)) - 1);
      setChoosingStart(false);
      setRun(null);
      setRunId(null);
      setSelectedPlanId(null);
      setTrackingLost(false);
    }
  };
  const completed = run?.trace.filter((e) => e.type === "model.completed") ?? [];
  const usage = completed.reduce(
    (a, e) => {
      const u = e.data.usage as { inputTokens?: number; outputTokens?: number; reasoningTokens?: number };
      return {
        input: a.input + (u.inputTokens ?? 0),
        output: a.output + (u.outputTokens ?? 0),
        reasoning: a.reasoning + (u.reasoningTokens ?? 0),
      };
    },
    { input: 0, output: 0, reasoning: 0 },
  );
  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="/">
          <span className="brand-icon">↗</span>PA AGENT <span className="brand-sub">/ EVALUATION BASE</span>
        </a>
        <span className="local-status">
          <i className={`dot ${status ? "green" : "red"}`} />
          {status ? "本地工作台已连接" : "连接本地工作台"}
        </span>
      </header>
      <main>
        <section className="intro">
          <div>
            <div className="eyebrow">REPLAY · REASON · VERIFY</div>
            <h1>让每一个分析，都有迹可循。</h1>
            <p>手动回放历史，或持续跟随 MGC 收盘，查看有证据与三价的当前计划。</p>
          </div>
          <div className="demo-stamp">
            <span>PUBLIC DEMO</span>
            <strong>证据驱动的分析工作台</strong>
            <small>真实行情 · 不执行交易</small>
          </div>
        </section>
        <aside className="risk-disclaimer" role="note" aria-label="重要免责声明">
          <strong>重要免责声明</strong>
          <span>
            模型输出、PA 分析、setup
            候选及入场／止损／止盈价格仅供研究和软件演示，不构成投资建议、交易建议或收益承诺。请自行核实信息，并自行承担使用后果。
          </span>
        </aside>
        <nav className="workbench-modes" aria-label="工作台模式">
          {(
            [
              ["replay", "历史回放", "手动推进 · 手动分析"],
              ["live", "实时模拟", "MGC · 5m 执行 / 4h 背景"],
            ] as const
          ).map(([value, label, detail]) => (
            <button
              key={value}
              className={workspaceMode === value ? "active" : ""}
              aria-pressed={workspaceMode === value}
              onClick={() => {
                if (workspaceMode === value) return;
                pauseReplay();
                setReplayView(null);
                workspaceScope.current.switchTo(value);
                setWorkspaceMode(value);
                setRun(null);
                setRunId(null);
                setSelected(null);
                setSelectedPlanId(null);
                setTrackingLost(false);
                setBusy(false);
                setError("");
              }}
            >
              <strong>{label}</strong>
              <span>{detail}</span>
            </button>
          ))}
        </nav>
        {error && (
          <div className="alert" role="alert">
            {error}
            <button onClick={() => setError("")} aria-label="关闭错误">
              ×
            </button>
          </div>
        )}
        {trackingLost && (
          <div className="alert" role="alert">
            状态读取失败，后台任务可能仍在运行。
            <button
              onClick={() => {
                setTrackingLost(false);
                setTrackingRevision((n) => n + 1);
              }}
            >
              重新连接分析
            </button>
          </div>
        )}
        <div className="workspace">
          <section className="panel market-panel">
            <div className="panel-head">
              <div>
                <span className="eyebrow">{isLive ? "CURRENT PLAN" : "MARKET REPLAY"}</span>
                <h2>
                  {isLive ? "实时模拟 / 当前计划" : "行情回放"} <span className="tag">5 MIN</span>
                </h2>
              </div>
              <button
                className="secondary"
                hidden={isLive}
                disabled={!!working || !initialized}
                onClick={() => fileInput.current?.click()}
              >
                导入 JSON ↗
              </button>
              <input
                ref={fileInput}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void importFile(f);
                  e.target.value = "";
                }}
              />
            </div>
            {!isLive && (
              <div className="market-loader">
                <label htmlFor="market-symbol">TradingView 品种</label>
                <input
                  id="market-symbol"
                  value={symbol}
                  maxLength={85}
                  disabled={!!working || !initialized}
                  onChange={(e) => setSymbol(e.target.value)}
                  placeholder="COMEX_MINI:MGC1!"
                  list="market-symbols"
                />
                <datalist id="market-symbols">
                  <option value="COMEX_MINI:MGC1!" />
                  <option value="CME_MINI:MES1!" />
                  <option value="BINANCE:ETHUSDT" />
                  <option value="BINANCE:ETHUSDT.P" />
                </datalist>
                <button
                  className="secondary"
                  disabled={!!working || !initialized || !symbol.trim()}
                  onClick={() => {
                    void refreshMarket();
                  }}
                >
                  {marketBusy ? "加载中…" : "加载 / 刷新"}
                </button>
              </div>
            )}
            {isLive && (
              <div className="live-status" role="status">
                <div>
                  <strong>COMEX_MINI:MGC1! · 5m / 4h</strong>
                  <span className={`tag ${live?.status === "ready" ? "live-ready" : ""}`}>
                    {
                      (
                        {
                          stopped: "已停止",
                          connecting: "连接中",
                          ready: "持续订阅",
                          reconnecting: "重连中",
                          error: "连接错误",
                        } as const
                      )[live?.status ?? "stopped"]
                    }
                  </span>
                </div>
                <p>{live?.message ?? "开始后持续接收行情；每个新确认 5m 收盘自动分析。"}</p>
                {liveDisconnected && <p className="status-warning">浏览器状态流已断开，正在重连；当前显示可能滞后。</p>}
                <p className="small muted">
                  4h 仅使用在 5m 截止前已收盘的数据。未收盘 K 线独立显示，不进入分析。
                  {displayedMode === "model" && "真实模型会在每个新确认收盘调用。"}
                </p>
                {!!live?.skippedCloses && (
                  <p className="small">模型忙碌期间已合并 {live.skippedCloses} 个中间收盘，仅保留最新待分析截止。</p>
                )}
              </div>
            )}
            {displayMarket && (
              <div className="market-freshness">
                {displayMarket.provider === "tradingview"
                  ? `${displayMarket.authMode === "authenticated" ? "用户凭据" : "匿名访问"} · ${freshness(displayMarket)} · 数据时间 ${new Date(displayMarket.fetchedAt).toISOString().slice(0, 19).replace("T", " ")} UTC`
                  : "导入文件 · 数据时效与收盘状态由使用者确认"}
                <br />
                {isLive
                  ? "等待新收盘时保持原有数据，不伪造更新。"
                  : "仅加载已确认收盘 K 线；回放推进不会自动调用模型。"}
              </div>
            )}
            <div className="dataset">
              <span>{isLive ? "持续订阅 · MGC" : dataset}</span>
              <span>
                已收盘 <strong>{displayBars.length ? displayCutoff + 1 : 0}</strong> / {displayBars.length} 根
              </span>
            </div>
            {!isLive && (
              <div className="replay-toolbar">
                <button
                  className="secondary"
                  disabled={!!working || !bars.length}
                  aria-pressed={choosingStart}
                  onClick={() => {
                    if (!choosingStart)
                      setReplayView(displayedReplayView ?? replayViewport(bars.slice(0, cutoff + 1), selected));
                    setSelected(null);
                    setChoosingStart((value) => !value);
                  }}
                >
                  {choosingStart ? "取消选择起点" : "选择回放起点"}
                </button>
                <button
                  className="secondary"
                  disabled={!!working || choosingStart || cutoff >= bars.length - 1 || !bars.length}
                  onClick={() => moveReplay(nextReplayFrame(cutoff, bars.length).cutoff)}
                >
                  下一根 →
                </button>
                <span className="small muted">
                  {choosingStart
                    ? "完整历史预览：用下方滑块定位，点击 K 线确认起点；Esc 取消。"
                    : "每点击一次揭示一根 K 线，分析由你手动触发。"}
                </span>
              </div>
            )}
            <Chart
              bars={!isLive && choosingStart ? bars : displayBars.slice(0, displayCutoff + 1)}
              selected={selected}
              onSelect={selectCandle}
              replaySelecting={!isLive && choosingStart}
              viewport={isLive ? null : displayedReplayView}
              forming={isLive ? live?.feed?.forming : null}
              plans={choosingStart && !isLive ? [] : plans}
              selectedPlan={choosingStart && !isLive ? null : chosenPlan}
              priceAction={run?.priceAction}
              analysisCutoff={run?.cutoffAt}
            />
            {!isLive && (
              <div className="replay-controls">
                <button
                  className="square"
                  disabled={cutoff === 0 || !!working || choosingStart || !bars.length}
                  onClick={() => moveReplay(Math.max(0, cutoff - 1))}
                  aria-label="上一根"
                >
                  ←
                </button>
                <input
                  aria-label="回放截止K线"
                  type="range"
                  min="0"
                  max={Math.max(0, bars.length - 1)}
                  value={
                    choosingStart && selected
                      ? Number(selected.slice(1)) - 1
                      : Math.min(cutoff, Math.max(0, bars.length - 1))
                  }
                  disabled={!!working || !bars.length}
                  onChange={(e) => moveReplay(Number(e.target.value))}
                />
                <button
                  className="square"
                  disabled={cutoff >= bars.length - 1 || !!working || !bars.length || choosingStart}
                  onClick={() => moveReplay(nextReplayFrame(cutoff, bars.length).cutoff)}
                  aria-label="下一根"
                >
                  →
                </button>
                <span className="cutoff">
                  {bars[cutoff] ? new Date(bars[cutoff]!.time + 300000).toISOString().slice(11, 16) : "--:--"} UTC 收盘
                </span>
              </div>
            )}
            <div className="analysis-form">
              <div className="form-row">
                <span id="analysis-mode-label">分析方式</span>
                <div className="analysis-mode-switch" role="group" aria-labelledby="analysis-mode-label">
                  <button
                    type="button"
                    aria-pressed={displayedMode === "demo"}
                    disabled={liveBusy || (!!working && !(isLive && liveRunning))}
                    onClick={() => void selectAnalysisMode("demo")}
                  >
                    脚本分析 <span>非 LLM</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={displayedMode === "model"}
                    disabled={!status?.configured || liveBusy || (!!working && !(isLive && liveRunning))}
                    onClick={() => void selectAnalysisMode("model")}
                  >
                    真实模型 <span>{status?.configured ? "已配置" : "未加载配置"}</span>
                  </button>
                </div>
                <span className="mode-note">
                  {isLive && liveRunning
                    ? "切换分析方式会停止当前会话，重新开始后生效。"
                    : displayedMode === "demo"
                      ? "无需密钥，演示真实工具与校验链路"
                      : "通过已配置服务进行模型推理"}
                </span>
              </div>
              {status && !status.configured && (
                <div className="model-config-note" role="status">
                  <span>后端未加载模型配置。修改 .env 后需重启后端，再检查状态。</span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={checkingConfig}
                    onClick={() => void checkConfig()}
                  >
                    {checkingConfig ? "检查中…" : "重新检查配置"}
                  </button>
                </div>
              )}
              <label htmlFor="question">本次关注</label>
              <textarea
                id="question"
                value={displayedQuestion}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={1000}
                disabled={!!working || (isLive && liveRunning)}
              />
              <div className="form-actions">
                <span className="muted small">
                  分析截止前最多 {analysisPolicy.maxBars} 根，重点最近 {analysisPolicy.targetFocusBars} 根
                </span>
                {isLive ? (
                  <div className="live-actions">
                    <button
                      className={liveRunning ? "secondary" : "primary"}
                      disabled={
                        liveBusy || (!liveRunning && (!question.trim() || (mode === "model" && !status?.configured)))
                      }
                      onClick={() => void liveAction(liveRunning ? "stop" : "start")}
                    >
                      {liveBusy ? "处理中…" : liveRunning ? "停止实时会话" : "开始实时模拟 →"}
                    </button>
                    {liveRunning && (
                      <button
                        className="secondary"
                        disabled={liveBusy || !!working || !displayBars.length}
                        onClick={() => void liveAction("analyze")}
                      >
                        重新分析当前收盘
                      </button>
                    )}
                  </div>
                ) : run?.status === "running" ? (
                  <button
                    className="secondary"
                    onClick={() => {
                      void api(`/api/runs/${run.id}/cancel`, { method: "POST" }).catch(() =>
                        setError("取消失败，请检查后端。"),
                      );
                    }}
                  >
                    停止分析
                  </button>
                ) : (
                  <button
                    className="primary"
                    disabled={!bars.length || !!working || choosingStart || !question.trim()}
                    onClick={() => {
                      void analyze();
                    }}
                  >
                    {busy ? "正在建立快照…" : "分析当前收盘 →"}
                  </button>
                )}
              </div>
            </div>
            <div className="boundary-note">
              <span>◈</span>
              <p>
                公开版使用 TradingView 行情、通用 PA 特征、两类 setup
                候选与原创演示知识。候选用于观察和人工复核，不包含完整交易策略，也不会创建订单。任何输出均不构成投资建议。
              </p>
            </div>
          </section>
          <aside className="panel result-panel">
            <div className="tabs" role="tablist" aria-label="分析详情">
              {[
                ["analysis", "分析结论"],
                ["trace", "运行轨迹"],
                ["knowledge", "知识来源"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={tab === id}
                  className={tab === id ? "active" : ""}
                  onClick={() => setTab(id as typeof tab)}
                >
                  {label}
                  {id === "trace" && run ? <span>{run.trace.length}</span> : null}
                </button>
              ))}
            </div>
            <div className="result-content">
              {tab === "analysis" && (
                <>
                  {!run && (
                    <div className="empty">
                      <div className="empty-icon">⌁</div>
                      <h3>从一个收盘开始</h3>
                      <p>选择回放位置，点击分析。这里将展示结论、引用证据与下一步观察。</p>
                      <div className="empty-steps">
                        <span>01 固定行情</span>
                        <span>02 读取证据</span>
                        <span>03 验证输出</span>
                      </div>
                    </div>
                  )}
                  {run && (
                    <>
                      <div className="run-meta">
                        <span className="tag">{run.mode === "demo" ? "脚本演示 / 非 LLM" : "真实模型"}</span>
                        <span>{run.status === "running" ? "分析中…" : `${(run.durationMs / 1000).toFixed(2)} s`}</span>
                      </div>
                      <div className="snapshot-label">
                        {run.market ? `${run.market.symbol} · ` : ""}分析截止{" "}
                        {new Date(run.cutoffAt).toISOString().slice(0, 16).replace("T", " ")} UTC
                      </div>
                      {stale && (
                        <div className="result-stale" role="status">
                          历史结果 ·{" "}
                          {isLive
                            ? "等待当前收盘分析更新。"
                            : displayedCutoffAt !== null && displayedCutoffAt < run.cutoffAt
                              ? "回放早于分析截止，已隐藏未来候选与三价。"
                              : "回放已移动，此结果仍绑定原分析截止。"}
                          {!isLive && (
                            <button
                              className="citation"
                              onClick={() => {
                                const index = bars.findIndex((b) => b.time + 300000 === run.cutoffAt);
                                if (index >= 0) setCutoff(index);
                              }}
                            >
                              定位结果截止 ↗
                            </button>
                          )}
                        </div>
                      )}
                      {(run.indicators || run.background) && (
                        <div className="indicator-panel">
                          <h4>指标与 4h 背景</h4>
                          {run.indicators && (
                            <p>
                              5m EMA20 <strong>{run.indicators.ema20?.toFixed(2) ?? "暖机不足"}</strong> · ATR14{" "}
                              <strong>{run.indicators.atr14?.toFixed(2) ?? "暖机不足"}</strong>
                              <br />
                              结构：
                              {
                                ({ rising: "上升", falling: "下降", mixed: "混合", insufficient: "数据不足" } as const)[
                                  run.indicators.structure
                                ]
                              }
                            </p>
                          )}
                          {run.background ? (
                            <>
                              <p>
                                4h：
                                {
                                  ({ ready: "就绪", insufficient: "数据不足", missing: "缺失" } as const)[
                                    run.background.status
                                  ]
                                }{" "}
                                · {run.background.bars.length} 根<br />
                                {run.background.note}
                              </p>
                              {run.background.cutoffAt && (
                                <p className="small muted">
                                  背景截止{" "}
                                  {new Date(run.background.cutoffAt).toISOString().slice(0, 16).replace("T", " ")} UTC
                                </p>
                              )}
                              {run.background.status === "ready" && (
                                <p className="small">
                                  EMA20 {run.background.indicators.ema20?.toFixed(2) ?? "暖机不足"} · 结构{" "}
                                  {run.background.indicators.structure} · 区间{" "}
                                  {Math.min(...run.background.bars.map((b) => b.low)).toFixed(1)}–
                                  {Math.max(...run.background.bars.map((b) => b.high)).toFixed(1)}
                                </p>
                              )}
                              {run.background.bars
                                .filter((b) => b.ref === sourceRef)
                                .map((b) => (
                                  <p key={b.ref} className="background-citation">
                                    <strong>{b.ref} · 已保存 4h 证据</strong>
                                    <br />
                                    {new Date(b.time).toISOString().slice(0, 16).replace("T", " ")} UTC
                                    <br />O {b.open} · H {b.high} · L {b.low} · C {b.close}
                                  </p>
                                ))}
                            </>
                          ) : (
                            <p>4h 背景缺失，当前仅研究 5m。</p>
                          )}
                          <small className="muted">指标基于最多 50 根窗口；截断影响暖机。拐点仅使用已确认结构。</small>
                        </div>
                      )}
                      <div className="plan-panel">
                        <h4>
                          当前条件计划 <small>· MGC 三价模板</small>
                        </h4>
                        {plans.length ? (
                          <>
                            <p className="small muted">
                              {run.result?.selectedSetupId
                                ? "选中 setup 后由后端计算三价；模型未评估最终价格。"
                                : "已保存的历史计划，仅供条件观察。"}
                            </p>
                            <div className="plan-options">
                              {plans.map((plan) => (
                                <button
                                  key={plan.id}
                                  className={chosenPlan?.id === plan.id ? "active" : ""}
                                  onClick={() => setSelectedPlanId(plan.id)}
                                >
                                  {plan.name} · {plan.direction === "long" ? "多" : "空"}
                                  {run.result?.selectedPlanId === plan.id ? " · 已采用" : " · 候选"}
                                </button>
                              ))}
                            </div>
                            {chosenPlan && (
                              <div className="plan-detail">
                                <div className="plan-prices">
                                  <span>
                                    入场<strong>{chosenPlan.entry.toFixed(1)}</strong>
                                  </span>
                                  <span>
                                    止损<strong>{chosenPlan.stop.toFixed(1)}</strong>
                                  </span>
                                  <span>
                                    目标<strong>{chosenPlan.target.toFixed(1)}</strong>
                                  </span>
                                </div>
                                <p>
                                  初始风险 {chosenPlan.risk.toFixed(1)} · {chosenPlan.rewardRisk}R
                                </p>
                                <p>触发：{chosenPlan.trigger}</p>
                                <p>失效：{chosenPlan.invalidation}</p>
                                {citations(chosenPlan.evidence)}
                              </div>
                            )}
                          </>
                        ) : (
                          <p className="small muted">
                            {run.plans
                              ? run.result?.selectedSetupId ? "已选择 setup，但品种配置或价格校验未通过，未生成三价计划。" : "本次未选择 setup，不生成三价计划。"
                              : "旧记录未保存价格计划，不追算历史三价。"}
                          </p>
                        )}
                      </div>
                      {run.analysisWindow && (
                        <p className="market-freshness">
                          分析范围 {run.analysisWindow.range.first}–{run.analysisWindow.range.last}（
                          {run.analysisWindow.range.count} 根）
                          <br />
                          重点区间 {run.analysisWindow.focus.first}–{run.analysisWindow.focus.last}（
                          {run.analysisWindow.focus.count} 根）
                        </p>
                      )}
                      {run.priceAction && <PriceActionPanel value={run.priceAction} onSelect={cite} />}
                      {run.status === "running" && (
                        <div className="loading">
                          <i />
                          正在读取证据与形成结论<span>已记录 {run.trace.length} 个步骤，可切换运行轨迹查看。</span>
                        </div>
                      )}
                      {(run.status === "failed" || run.status === "cancelled") && (
                        <div className="failure">
                          <h3>{run.status === "cancelled" ? "分析已停止" : "本次分析未完成"}</h3>
                          <p>{errorText(run.error)}</p>
                          <small>失败不会被替换成演示结论。可在运行轨迹中定位已完成步骤。</small>
                        </div>
                      )}
                      {run.result && (
                        <>
                          <div className="decision">
                            <span className={`verdict ${run.result.bias}`}>{biases[run.result.bias]}</span>
                            <h3>{verdicts[run.result.verdict]}</h3>
                            <p>{run.result.summary}</p>
                          </div>
                          <div className="detail-block">
                            <h4>
                              支持证据 <small>点击定位</small>
                            </h4>
                            {citations(run.result.evidence)}
                          </div>
                          <div className="detail-block">
                            <h4>反向证据</h4>
                            {citations(run.result.counterEvidence)}
                          </div>
                          <div className="detail-block">
                            <h4>局限与不确定性</h4>
                            {run.result.uncertainties.length ? (
                              <ul>
                                {run.result.uncertainties.map((u, i) => (
                                  <li key={i}>{u}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="muted small">未额外列出</p>
                            )}
                          </div>
                          <div className="next-watch">
                            <h4>下一步观察 ↗</h4>
                            <p>{run.result.nextWatch}</p>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </>
              )}
              {tab === "trace" && (
                <>
                  <div className="section-intro">
                    <h3>执行过程，可检查。</h3>
                    <p>展示模型轮次、工具读取和输出校验，不展示模型私有思考文本。</p>
                  </div>
                  {run ? (
                    <>
                      <div className="metrics">
                        <div>
                          <strong>{completed.length}</strong>
                          <span>模型调用</span>
                        </div>
                        <div>
                          <strong>{run.trace.filter((e) => e.type === "tool.completed").length}</strong>
                          <span>工具读取</span>
                        </div>
                        <div>
                          <strong>{run.mode === "demo" ? "—" : usage.input + usage.output}</strong>
                          <span>实际 tokens</span>
                        </div>
                      </div>
                      {run.mode === "model" && (
                        <p className="small muted">
                          输入 {usage.input} · 输出 {usage.output}（含已报告思考 {usage.reasoning}）
                        </p>
                      )}
                      <div className="timeline">
                        {run.trace.map((e) => (
                          <details key={e.sequence}>
                            <summary>
                              <span className="sequence">{e.sequence}</span>
                              <span title={e.type}>{traceText(e.type)}</span>
                              <small>{e.durationMs !== undefined ? `${e.durationMs} ms` : ""}</small>
                            </summary>
                            <pre>{JSON.stringify({ type: e.type, ...e.data }, null, 2)}</pre>
                          </details>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="muted">分析后展示执行轨迹。</p>
                  )}
                </>
              )}
              {tab === "knowledge" && (
                <>
                  <div className="section-intro">
                    <h3>小而完整的知识链路。</h3>
                    <p>
                      原创简版知识卡，展示适用条件、局限与来源。当前检索：
                      {status?.retrieval === "hybrid" ? "稀疏 + 稠密融合" : "中英文关键词"}。
                    </p>
                  </div>
                  <form
                    className="knowledge-search"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void searchKnowledge();
                    }}
                  >
                    <label htmlFor="knowledge-query">搜索知识卡</label>
                    <div>
                      <input
                        id="knowledge-query"
                        value={search}
                        maxLength={1000}
                        placeholder="例如：突破后的跟进与目标空间"
                        onChange={(e) => setSearch(e.target.value)}
                      />
                      <button className="secondary" disabled={searchBusy || !search.trim()}>
                        {searchBusy ? "检索中…" : "检索"}
                      </button>
                    </div>
                    {searchHits !== null && (
                      <p className="small muted">
                        {searchMode === "hybrid" ? "关键词 + 本机向量融合" : "关键词检索"} · {searchHits.length} 个命中{" "}
                        <button type="button" className="citation" onClick={() => setSearchHits(null)}>
                          浏览全部卡片
                        </button>
                      </p>
                    )}
                  </form>
                  {searchHits?.length === 0 && (
                    <p className="empty-search">没有命中内容。尝试更具体的 PA 主题；空结果不会被当作知识证据。</p>
                  )}
                  {run && run.sources.length > 0 && (
                    <details className="retrieved-sources">
                      <summary>当次分析实际检索来源 · {run.sources.length}</summary>
                      {run.sources.map((source) => (
                        <article key={source.id} className="source-card">
                          <span className="tag">{source.id}</span>
                          <h4>{source.title}</h4>
                          <p>{source.text}</p>
                          <small>
                            {source.sourceId} · #{source.ordinal}
                          </small>
                        </article>
                      ))}
                    </details>
                  )}
                  {(searchHits ?? knowledge).map((chunk) => (
                    <article className={`source-card ${sourceRef === chunk.id ? "highlight" : ""}`} key={chunk.id}>
                      <div>
                        <span className="tag">{chunk.id}</span>
                        <small>
                          {chunk.sourceId} · #{chunk.ordinal}
                        </small>
                      </div>
                      <h4>{chunk.title}</h4>
                      <p>{chunk.text}</p>
                      {run?.provided.includes(chunk.id) && <span className="supplied">✓ 本次已提供给 Agent</span>}
                    </article>
                  ))}
                </>
              )}
            </div>
          </aside>
        </div>
        <footer>
          <span>PA AI AGENT · PUBLIC EVALUATION BASE</span>
          <span>仅供研究演示 · 非投资建议 · 风险由使用者自行承担</span>
        </footer>
      </main>
    </div>
  );
}
