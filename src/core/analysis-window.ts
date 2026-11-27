/** 公开版固定窗口：完整提供背景范围，重点解释最近部分。 */
export const analysisPolicy = Object.freeze({ maxBars: 50, targetFocusBars: 20 });
export type AnalysisWindow = {
  maxBars: number;
  targetFocusBars: number;
  range: { first: string; last: string; count: number };
  focus: { first: string; last: string; count: number };
};
