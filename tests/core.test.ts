import { describe, expect, it } from "vitest";
import { buildSnapshot, demoBars } from "../src/core/snapshot";
import { chunkDocuments, lexicalRank, rrf } from "../src/core/knowledge";

describe("immutable replay snapshot", () => {
  it("keeps only the last fifty revealed bars with stable dataset references and a twenty-bar focus", () => {
    const bars = demoBars();
    const snapshot = buildSnapshot(bars, 99);
    expect(snapshot.bars).toHaveLength(50);
    expect(snapshot.bars[0]!.ref).toBe("B051");
    expect(snapshot.bars.at(-1)!.ref).toBe("B100");
    expect(snapshot.analysisWindow).toEqual({ maxBars: 50, targetFocusBars: 20,
      range: { first: "B051", last: "B100", count: 50 }, focus: { first: "B081", last: "B100", count: 20 } });
    expect(snapshot.facts.count).toBe(50);
    bars[0]!.close = bars[0]!.low; bars[100]!.close = bars[100]!.low;
    expect(buildSnapshot(bars, 99).id).toBe(snapshot.id);
    expect(Object.isFrozen(snapshot.analysisWindow.focus)).toBe(true);
    expect(buildSnapshot(bars, 109).bars[0]!.ref).toBe("B061");
  });
  it("uses actual counts for short history without padding", () => {
    const snapshot = buildSnapshot(demoBars(), 11);
    expect(snapshot.analysisWindow).toEqual({ maxBars: 50, targetFocusBars: 20,
      range: { first: "B001", last: "B012", count: 12 }, focus: { first: "B001", last: "B012", count: 12 } });
  });
  it("never exposes candles after the selected closed cutoff", () => {
    const bars = demoBars();
    const snapshot = buildSnapshot(bars, 29);
    expect(snapshot.bars).toHaveLength(30);
    expect(snapshot.bars.at(-1)!.time).toBe(bars[29]!.time);
    expect(snapshot.cutoffAt).toBe(bars[29]!.time + 300000);
    expect(snapshot.bars.at(-1)!.ref).toBe("B030");
    expect(JSON.stringify(snapshot)).not.toContain(JSON.stringify(bars[30]));
    expect(buildSnapshot(bars, 29).id).toBe(snapshot.id);
    bars[0]!.close = 999;
    expect(snapshot.bars[0]!.close).not.toBe(999);
  });
  it("rejects malformed OHLC, out-of-order candles, invalid cutoffs and string coercion", () => {
    const bars = demoBars();
    expect(() => buildSnapshot([{ ...bars[0]!, high: 1 }], 0)).toThrow();
    expect(() => buildSnapshot([bars[1]!, bars[0]!], 1)).toThrow();
    expect(() => buildSnapshot(bars, bars.length)).toThrow();
    expect(() => buildSnapshot([{ ...bars[0]!, open: "100" }], 0)).toThrow();
  });
});

describe("original demo knowledge", () => {
  it("chunks at sentence boundaries and preserves source references", () => {
    const chunks = chunkDocuments(
      [{ id: "doc", title: "Test", text: "First sentence. Second sentence. 第三句话。第四句话。" }],
      25,
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.sourceId === "doc" && /[.。]$/.test(c.text))).toBe(true);
    expect(
      chunks
        .map((c) => c.text)
        .join(" ")
        .replace(/\s/g, ""),
    ).toBe("Firstsentence.Secondsentence.第三句话。第四句话。");
  });
  it("ranks meaningful bilingual matches without interpreting scores as probabilities", () => {
    const chunks = chunkDocuments([
      { id: "a", title: "Evidence 证据", text: "Inspect source evidence and citations. 检查证据与引用。" },
      { id: "b", title: "Volume", text: "Volume is not price." },
    ]);
    expect(lexicalRank("证据 evidence", chunks)[0]!.sourceId).toBe("a");
    expect(lexicalRank("完全不相关 zzzzzz", chunks)).toEqual([]);
    expect(
      rrf([
        ["a", "b"],
        ["b", "c"],
      ])[0]!.id,
    ).toBe("b");
  });
});

it("fuses real dense and lexical rankings and rejects stale vector indices", async () => {
  const { corpusHash, Retriever } = await import("../src/core/knowledge");
  const chunks = chunkDocuments([
    { id: "one", title: "Evidence", text: "Evidence reference." },
    { id: "two", title: "Replay", text: "Replay cutoff." },
  ]);
  const port = {
    model: "test-v1",
    async embed() {
      return [[0, 1]];
    },
  };
  const index = {
    version: 1 as const,
    model: port.model,
    corpusHash: corpusHash(chunks),
    vectors: [
      { id: "K1", values: [1, 0] },
      { id: "K2", values: [0, 1] },
    ],
  };
  const retriever = new Retriever(chunks, port, index);
  expect(retriever.mode).toBe("hybrid");
  expect((await retriever.search("replay", 1, new AbortController().signal))[0]!.sourceId).toBe("two");
  expect(() => new Retriever(chunks, port, { ...index, corpusHash: "stale" })).toThrow(/rebuild/);
  await expect(
    new Retriever(
      chunks,
      {
        model: port.model,
        async embed() {
          return [[1, 2, 3]];
        },
      },
      index,
    ).search("query", 1, new AbortController().signal),
  ).rejects.toThrow(/dimensions/);
});
it('binds symbol to snapshot identity, while fetch time does not change identical market content', () => {
  const market={provider:'tradingview' as const,symbol:'COMEX_MINI:MGC1!',timeframeMs:300000 as const,delaySeconds:600,fetchedAt:1000,closedBarPolicy:'successor-or-feed-clock' as const};
  const first=buildSnapshot(demoBars(),39,market);
  expect(buildSnapshot(demoBars(),39,{...market,symbol:'BINANCE:ETHUSDT'}).id).not.toBe(first.id);
  expect(buildSnapshot(demoBars(),39,{...market,fetchedAt:2000}).id).toBe(first.id);
  expect(first.market?.symbol).toBe('COMEX_MINI:MGC1!');
});
