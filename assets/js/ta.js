/* 指标计算 · 牛熊辅助（主图）+ 主力状态（副图）+ BOLL 中轨 + 均线多头
 * 口径逐字对应 docs/蜻蜓保命12套件.txt 的「1牛熊辅助」「4主力状态」：
 *   牛线   = FORCAST(LLV(CLOSE*1.1,21),2)   → 两点线性回归在当前点的拟合值恒等于当前点，故 = 1.1*LLV(CLOSE,21)
 *   熊线   = FORCAST(HHV(CLOSE*0.9,21),2)   → = 0.9*HHV(CLOSE,21)
 *   多空线 = (MA(CLOSE,3)+MA(CLOSE,6)+MA(CLOSE,12)+MA(CLOSE,24))/4
 *   BOLL中轨 = MA(CLOSE,20)
 *   主力状态：中线强势 L_QS、短线超跌 L_DD、中线超跌 L_ZD（XA_1..XA_12 同源）
 * 日线使用前复权（腾讯 qfq），与通达信「前复权」口径一致。
 */
(function () {
  'use strict';
  const JJ = window.JJ = window.JJ || {};

  /* 以 i 为最后一根，取最近 n 根的简单平均；不足 n 根时按实际根数平均（避免新股 MA240 失真） */
  function MA(arr, n, i) {
    const s = Math.max(0, i - n + 1);
    let sum = 0, cnt = 0;
    for (let j = s; j <= i; j++) { sum += arr[j]; cnt++; }
    return cnt ? sum / cnt : 0;
  }
  function HHV(arr, n, i) {
    let m = -Infinity;
    for (let j = Math.max(0, i - n + 1); j <= i; j++) if (arr[j] > m) m = arr[j];
    return m === -Infinity ? 0 : m;
  }
  function LLV(arr, n, i) {
    let m = Infinity;
    for (let j = Math.max(0, i - n + 1); j <= i; j++) if (arr[j] < m) m = arr[j];
    return m === Infinity ? 0 : m;
  }
  function SUM(arr, n, i) {
    let sum = 0;
    for (let j = Math.max(0, i - n + 1); j <= i; j++) sum += arr[j];
    return sum;
  }
  /* 上次条件成立到当前的周期数（当前成立=0）；窗口内从未成立返回 1e9，交给外层 MIN 截断 */
  function BARSLAST(pred, i) {
    for (let j = i; j >= 0; j--) if (pred(j)) return i - j;
    return 1e9;
  }

  /* 指数相对 240 日线的偏离序列（最近 3 日，旧→新），对应 MA(INDEXC/MA(INDEXC,240)-1,3) */
  function indexRel(bars) {
    if (!bars || bars.length < 30) return null;
    const C = bars.map(function (b) { return b.c; });
    const n = C.length, out = [];
    for (let j = Math.max(0, n - 3); j < n; j++) out.push(C[j] / MA(C, 240, j) - 1);
    return out.length ? out : null;
  }

  /* 单只股票最新一根日线的指标值；bars 升序 [{d,o,c,h,l,v}]，idxRel 为对应市场指数的偏离序列 */
  function calc(bars, idxRel) {
    if (!bars || bars.length < 60) return null;
    const n = bars.length, i = n - 1;
    const C = new Array(n), O = new Array(n), H = new Array(n), L = new Array(n);
    for (let j = 0; j < n; j++) { const b = bars[j]; O[j] = b.o; C[j] = b.c; H[j] = b.h; L[j] = b.l; }
    const close = C[i];
    if (!(close > 0)) return null;

    /* ---- 1 牛熊辅助 ---- */
    const llv21 = LLV(C, 21, i), hhv21 = HHV(C, 21, i);
    const niu = 1.1 * llv21;        /* 牛线 */
    const xiong = 0.9 * hhv21;      /* 熊线 */
    const ma3 = MA(C, 3, i), ma6 = MA(C, 6, i), ma12 = MA(C, 12, i), ma24 = MA(C, 24, i);
    const dk = (ma3 + ma6 + ma12 + ma24) / 4;   /* 多空线 */
    const dkPrev = i > 0 ? (function () {
      const a = MA(C, 3, i - 1), b = MA(C, 6, i - 1), c = MA(C, 12, i - 1), d = MA(C, 24, i - 1);
      return (a + b + c + d) / 4;
    })() : dk;

    /* ---- BOLL 中轨 / 均线 ---- */
    const ma5 = MA(C, 5, i), ma10 = MA(C, 10, i), ma20 = MA(C, 20, i), ma240 = MA(C, 240, i);
    const bollMid = ma20;

    /* ---- 4 主力状态 ---- */
    const xa3 = new Array(n), xa4 = new Array(n);
    for (let j = 0; j < n; j++) {
      if (O[j] > 0) {
        xa3[j] = C[j] > O[j] ? (O[j] - L[j]) / O[j] : (C[j] - L[j]) / O[j];
        xa4[j] = C[j] > O[j] ? (H[j] - C[j]) / O[j] : (H[j] - O[j]) / O[j];
      } else { xa3[j] = 0; xa4[j] = 0; }
    }
    const ma20At = function (j) { return MA(C, 20, j); };
    const ma60At = function (j) { return MA(C, 60, j); };
    const xa5 = Math.min(BARSLAST(function (j) { return C[j] > ma20At(j); }, i), 34, i);
    const xa6 = Math.min(BARSLAST(function (j) { return C[j] > ma60At(j); }, i), 120, i);

    /* XA_12 = CLOSE/(1+(CLOSE/MA(CLOSE,240)-1)-MA(INDEXC/MA(INDEXC,240)-1,3)) */
    let idxTerm = 0;
    if (idxRel && idxRel.length) {
      let s = 0; for (let k = 0; k < idxRel.length; k++) s += idxRel[k];
      idxTerm = s / idxRel.length;
    }
    const base = 1 + (close / ma240 - 1) - idxTerm;
    const xa12 = base !== 0 ? close / base : close;
    const qs = xa12 !== 0 ? (close / xa12 - 1) * 50 : 0;                 /* 中线强势 */

    /* 短线超跌：C < MA20 时才可能为正；C ≥ MA20（BOLL 中轨之上）时恒为 0 */
    let dd = 0;
    if (close < ma20) {
      const refC = C[i - xa5];
      dd = refC > 0 ? ((refC - close) / refC + SUM(xa3, xa5, i) - SUM(xa4, xa5, i)) * 20 : 0;
    }
    /* 中线超跌 */
    const refC6 = C[i - xa6];
    const zd = refC6 > 0 ? (refC6 - close) / close * 2 : 0;

    return {
      close: close, ma5: ma5, ma10: ma10, ma20: ma20, bollMid: bollMid,
      niu: niu, xiong: xiong, dk: dk, dkPrev: dkPrev,
      hhv21: hhv21, qs: qs, dd: dd, zd: zd
    };
  }

  /* 尾盘N 五条件（全部满足才入选）
   * 1 均线多头 MA5>MA10>MA20
   * 2 股价 > BOLL 中轨（MA20）
   * 3 股价 > 熊线
   * 4 中线强势 ≥ 1 且 短线超跌 = 0 且 中线超跌 = 0
   * 5 股价 > 多空线
   */
  function pass(t) {
    if (!t) return false;
    const EPS = 1e-9;
    return t.ma5 > t.ma10 && t.ma10 > t.ma20 &&
      t.close > t.bollMid && t.close > t.xiong &&
      t.qs >= 1 && t.dd <= EPS && t.zd <= EPS &&
      t.close > t.dk;
  }

  /* 逐条核验（与 pass 同口径，供详情页展示） */
  function checks(t, close) {
    if (!t) return { ma: false, boll: false, xiong: false, qs: false, dd: false, zd: false, dk: false };
    const EPS = 1e-9, c = close || t.close;
    return {
      ma: t.ma5 > t.ma10 && t.ma10 > t.ma20,
      boll: c > t.bollMid,
      xiong: c > t.xiong,
      qs: t.qs >= 1,
      dd: t.dd <= EPS,
      zd: t.zd <= EPS,
      dk: c > t.dk
    };
  }

  JJ.TA = { calc: calc, pass: pass, checks: checks, indexRel: indexRel, MA: MA, HHV: HHV, LLV: LLV };
})();
