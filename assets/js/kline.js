/* ============================================================
   K 线详情弹窗（移动端底部弹层）
   - 头部：名称 / 代码 / 市场 / 行业 + 现价 + 涨跌
   - 主图：日K蜡烛 + MA5/10/20/60 + 牛熊辅助（牛线 / 熊线 / 多空线）
     图例直接显示各线数值（默认最新一天，滑动光标跟随对应日期）
   - 副图（三图同屏，自上而下）：成交量 → 主力状态 → BOLL
     主力状态 逐字对应 docs/蜻蜓保命12套件.txt「4主力状态」：
       短线上攻(洋红) / 中线强势(红) / 中线控盘(黄) / 短线超跌(蓝) / 中线超跌(白)
     BOLL     20 日 ± 2 倍估算标准差，副图画空心蜡烛 + 上轨(黄)/中轨(白)/下轨(洋红)
     牛熊辅助 逐字对应「1牛熊辅助」：牛线=1.1×LLV(C,21)、熊线=0.9×HHV(C,21)、多空线=(MA3+MA6+MA12+MA24)/4
   - 数据：腾讯日线前复权（JJ.Api.fetchDailyKline）+ 对应指数日线（XA_12 的指数偏离项）
   ============================================================ */
(function () {
  'use strict';
  const JJ = window.JJ = window.JJ || {};
  const VISIBLE = 90;       // 图上显示最近 90 根
  const FETCH = 640;        // 多取用于 MA240 / 主力状态 480 日量能预热
  const MA_COLORS = { 5: '#f5b544', 10: '#4d9dff', 20: '#c77dff', 60: '#64d2ff' };
  const C_NIU = '#ff453a', C_XIONG = '#30d158', C_DK = '#ffffff';
  const C_UP = '#ff453a', C_DOWN = '#30d158';
  /* 主力状态配色（对齐原版）：短线上攻 洋红 / 中线强势 红 / 中线控盘 黄 / 短线超跌 蓝 / 中线超跌 白 */
  const ST_COLORS = { up: '#ff4df0', qs: '#ff453a', kp: '#ffd60a', dd: '#4d9dff', zd: '#f2f2f7' };
  /* 顶部读数用短标签，避免 5 个值挤成两行 */
  const ST_LINES = [['up', '短攻', 1.2], ['qs', '中强', 1.8], ['kp', '中控', 1.5], ['dd', '短跌', 1.5], ['zd', '中跌', 1.5]];
  const ST_BARS = [['kp', .9], ['qs', .92], ['zd', .9], ['dd', .92], ['up', .95]];
  /* BOLL 副图配色（对齐原版）：上轨 黄 / 中轨 白 / 下轨 洋红，阴线 青 */
  const C_BUB = '#ffe600', C_BMID = '#f2f2f7', C_BLB = '#ff4df0', C_BDOWN = '#22d3ee';
  const LEGEND = [
    { k: 'MA5', c: MA_COLORS[5] }, { k: 'MA10', c: MA_COLORS[10] },
    { k: 'MA20', c: MA_COLORS[20] }, { k: 'MA60', c: MA_COLORS[60] },
    { k: '牛线', c: C_NIU }, { k: '熊线', c: C_XIONG }, { k: '多空线', c: '#ffffff' }
  ];
  const CACHE = {};         // code -> { t, rows, ma, ind }
  const IDX_CACHE = {};     // sym -> { t, map, p }
  const IDX_TTL = 600000;

  /* 画布左右各 4px，加上 .kl-cv-wrap 的 16px = 20px，绘图区边缘与卡片/图例严格对齐 */
  const PAD_L = 4, PAD_R = 4;
  /* 三个副图等高，保持一致 */
  const VOL_H = 84, MAIN_H = 84, BOLL_H = 84;

  let cur = null, rows = [], maSeries = null, ind = null, hover = -1, quote = null, unitLots = 1, name = '', token = 0, volMa = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function n2(v) { return (Math.round(v * 100) / 100).toFixed(2); }
  function cls(v) { return v > 0 ? 'up' : (v < 0 ? 'down' : ''); }
  function money(v) {
    v = +v || 0;
    if (Math.abs(v) >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (Math.abs(v) >= 1e4) return (v / 1e4).toFixed(0) + '万';
    return v.toFixed(0);
  }
  function mktName(code) {
    if (/^68/.test(code)) return '科创板';
    if (/^30/.test(code)) return '创业板';
    if (/^[48]/.test(code)) return '北交所';
    if (/^6/.test(code)) return '沪市';
    return '深市';
  }
  function limitRate(code, nm) {
    if (nm && /ST/i.test(nm)) return 0.05;
    if (/^(30|68)/.test(code)) return 0.20;
    if (/^[48]/.test(code)) return 0.30;
    return 0.10;
  }
  function computeMA(list) {
    const out = { 5: [], 10: [], 20: [], 60: [] };
    [5, 10, 20, 60].forEach(function (m) {
      let sum = 0;
      for (let i = 0; i < list.length; i++) {
        sum += list[i].c;
        if (i >= m) sum -= list[i - m].c;
        out[m].push(i >= m - 1 ? sum / m : null);
      }
    });
    return out;
  }
  function computeVolMA(list) {
    const out = { 5: [], 10: [] };
    [5, 10].forEach(function (m) {
      let sum = 0;
      for (let i = 0; i < list.length; i++) {
        sum += list[i].v;
        if (i >= m) sum -= list[i - m].v;
        out[m].push(i >= m - 1 ? sum / m : null);
      }
    });
    return out;
  }
  function detectLots(list) {
    for (let i = list.length - 1; i >= 0 && i >= list.length - 6; i--) {
      const b = list[i];
      if (b.v > 0 && b.a > 0 && b.c > 0) return (b.a / b.v) > b.c * 10 ? 1 : 0.01;
    }
    return 1;
  }

  /* ---------------- 指标序列 ---------------- */
  function prefix(arr) {
    const p = new Array(arr.length + 1); p[0] = 0;
    for (let i = 0; i < arr.length; i++) p[i + 1] = p[i] + arr[i];
    return p;
  }
  function winAvg(p, i, m) { const s = Math.max(0, i - m + 1); return (p[i + 1] - p[s]) / (i + 1 - s); }
  function winSum(p, i, m) { const s = Math.max(0, i - m + 1); return p[i + 1] - p[s]; }

  /* 计算主图（牛熊辅助）与副图（主力状态 / BOLL）全部序列，口径见文件头注释 */
  function computeIndicators(list, capLots, idxRelByDate) {
    const n = list.length;
    const C = new Array(n), O = new Array(n), H = new Array(n), L = new Array(n), V = new Array(n), DK = new Array(n);
    for (let i = 0; i < n; i++) {
      const b = list[i]; O[i] = b.o; C[i] = b.c; H[i] = b.h; L[i] = b.l; V[i] = b.v;
      DK[i] = String(b.d).slice(0, 10);
    }
    const pC = prefix(C), pV = prefix(V), pH = prefix(H), pL = prefix(L), pO = prefix(O);
    const ma = { 3: [], 5: [], 6: [], 10: [], 12: [], 20: [], 24: [], 60: [], 240: [] };
    for (let i = 0; i < n; i++) {
      ma[3][i] = winAvg(pC, i, 3); ma[5][i] = winAvg(pC, i, 5); ma[6][i] = winAvg(pC, i, 6);
      ma[10][i] = winAvg(pC, i, 10); ma[12][i] = winAvg(pC, i, 12); ma[20][i] = winAvg(pC, i, 20);
      ma[24][i] = winAvg(pC, i, 24); ma[60][i] = winAvg(pC, i, 60); ma[240][i] = winAvg(pC, i, 240);
    }

    /* ---- 牛熊辅助 + BOLL ---- */
    const niu = new Array(n), xiong = new Array(n), dk = new Array(n);
    const bollMid = new Array(n), bollUp = new Array(n), bollLow = new Array(n);
    for (let i = 0; i < n; i++) {
      let llv = Infinity, hhv = -Infinity;
      const s = Math.max(0, i - 20);
      for (let j = s; j <= i; j++) { if (C[j] < llv) llv = C[j]; if (C[j] > hhv) hhv = C[j]; }
      niu[i] = 1.1 * llv;
      xiong[i] = 0.9 * hhv;
      dk[i] = (ma[3][i] + ma[6][i] + ma[12][i] + ma[24][i]) / 4;
      const mid = ma[20][i];
      let v = 0;
      const bs = Math.max(0, i - 19);
      for (let j = bs; j <= i; j++) { const d = C[j] - mid; v += d * d; }
      /* 通达信 STD 为估算标准差（除以 N-1） */
      const std = Math.sqrt(v / Math.max(1, i - bs));
      bollMid[i] = mid; bollUp[i] = mid + 2 * std; bollLow[i] = mid - 2 * std;
    }

    /* ---- 主力状态 ---- */
    const xa1 = new Array(n), xa3 = new Array(n), xa4 = new Array(n);
    for (let i = 0; i < n; i++) {
      xa1[i] = C[i] < O[i] ? (C[i] - O[i]) / O[i] : 0;
      if (O[i] > 0) {
        xa3[i] = C[i] > O[i] ? (O[i] - L[i]) / O[i] : (C[i] - L[i]) / O[i];
        xa4[i] = C[i] > O[i] ? (H[i] - C[i]) / O[i] : (H[i] - O[i]) / O[i];
      } else { xa3[i] = 0; xa4[i] = 0; }
    }
    const pXa1 = prefix(xa1), pXa3 = prefix(xa3), pXa4 = prefix(xa4);

    const xa5 = new Array(n), xa6 = new Array(n), xa7 = new Array(n);
    const maLow20 = new Array(n), hhv21 = new Array(n);
    const volTurn = new Array(n);
    let last20 = -1, last60 = -1;
    for (let i = 0; i < n; i++) {
      if (C[i] > ma[20][i]) last20 = i;
      if (C[i] > ma[60][i]) last60 = i;
      xa5[i] = Math.min(last20 >= 0 ? i - last20 : i + 1, 34);           // BARSLAST(C>MA20) 截 34
      xa6[i] = Math.min(last60 >= 0 ? i - last60 : i + 1, 120);          // BARSLAST(C>MA60) 截 120
      maLow20[i] = winAvg(pL, i, 20) * 1.1;                              // XA_9
      let hv = -Infinity;
      for (let j = Math.max(0, i - 20); j <= i; j++) if (C[j] > hv) hv = C[j];
      hhv21[i] = hv;
      let x7 = winSum(pV, i, 480) / 8;                                   // XA_7（满 240 根后 = SUM(VOL,480)/8）
      if (!(x7 > 0) && capLots > 0) x7 = capLots;                        // 新股用流通股本近似
      xa7[i] = x7;
      volTurn[i] = x7 > 0 ? V[i] / x7 : 0;
    }
    const pVT = prefix(volTurn);

    const qs = new Array(n), dd = new Array(n), zd = new Array(n), up = new Array(n), kp = new Array(n);
    const condKp = new Array(n);
    let lastXA9 = -1, lastHH = -1;
    for (let i = 0; i < n; i++) {
      /* XA_12 与中线强势 */
      let sum = 0, cnt = 0;
      for (let k = 0; k < 3; k++) {
        const j = i - k; if (j < 0) break;
        const v = idxRelByDate && idxRelByDate[DK[j]];
        if (v != null) { sum += v; cnt++; }
      }
      const idxTerm = cnt ? sum / cnt : 0;
      const base = 1 + (C[i] / ma[240][i] - 1) - idxTerm;
      const xa12 = base !== 0 ? C[i] / base : C[i];
      qs[i] = xa12 !== 0 ? (C[i] / xa12 - 1) * 50 : 0;

      /* 短线超跌（C<MA20 时才可能为正） */
      let ddv = 0;
      if (C[i] < ma[20][i]) {
        const j = Math.max(0, i - xa5[i]);
        const refC = C[j];
        if (refC > 0) ddv = ((refC - C[i]) / refC + winSum(pXa3, i, Math.max(1, xa5[i])) - winSum(pXa4, i, Math.max(1, xa5[i]))) * 20;
      }
      dd[i] = ddv;

      /* 中线超跌 */
      const j6 = Math.max(0, i - xa6[i]);
      zd[i] = C[j6] > 0 ? (C[j6] - C[i]) / C[i] * 2 : 0;

      /* 短线上攻 */
      if (C[i] > maLow20[i]) lastXA9 = i;
      if (C[i] === hhv21[i]) lastHH = i;
      const bUp = lastXA9 >= 0 ? i - lastXA9 : 999, bH = lastHH >= 0 ? i - lastHH : 999;
      up[i] = (bUp < 4 && C[i] > ma[5][i] && bH < 4 && i > 0 && ma[5][i - 1] > 0)
        ? (ma[5][i] - ma[5][i - 1]) / ma[5][i - 1] * 300 : 0;

      /* 中线控盘 */
      const dev = (C[i] - ma[240][i]) / ma[240][i] + winSum(pXa1, i, 20);
      const vtm = winAvg(pVT, i, 20);
      condKp[i] = (C[i] > ma[240][i] && dev > 0 && vtm > 0) ? dev / vtm / 2.5 : 0;
    }
    const pKp = prefix(condKp);
    for (let i = 0; i < n; i++) kp[i] = winAvg(pKp, i, 10);

    return {
      ma: ma, niu: niu, xiong: xiong, dk: dk,
      bollMid: bollMid, bollUp: bollUp, bollLow: bollLow,
      qs: qs, dd: dd, zd: zd, up: up, kp: kp
    };
  }

  /* 指数 240 日偏离序列（date -> INDEXC/MA(INDEXC,240)-1），供 XA_12 使用 */
  function loadIndex(sym) {
    const hit = IDX_CACHE[sym];
    if (hit && hit.p) return hit.p;
    if (hit && hit.map && Date.now() - hit.t < IDX_TTL) return Promise.resolve(hit.map);
    const p = JJ.Api.fetchIndexKline(sym, FETCH).then(function (list) {
      const map = {};
      if (list && list.length) {
        for (let i = 0; i < list.length; i++) {
          let s = 0, c = 0;
          for (let j = Math.max(0, i - 239); j <= i; j++) { s += list[j].c; c++; }
          const m = c ? s / c : 0;
          if (m > 0) map[String(list[i].d).slice(0, 10)] = list[i].c / m - 1;
        }
      }
      IDX_CACHE[sym] = { t: Date.now(), map: map };
      return map;
    }, function () {
      IDX_CACHE[sym] = { t: Date.now() - IDX_TTL + 60000, map: {} };
      return {};
    });
    IDX_CACHE[sym] = { t: 0, map: null, p: p };
    return p;
  }

  /* ---------------- 打开 / 关闭 ---------------- */
  function open(code, opt) {
    opt = opt || {};
    code = String(code || '').replace(/[^0-9]/g, '').slice(0, 6);
    if (!code || !$('klRoot')) return;
    cur = code; quote = opt.stock || null; name = opt.name || (quote && quote.name) || code;
    token++;
    const my = token;

    $('klName').textContent = name;
    $('klCode').textContent = code;
    $('klTag').textContent = mktName(code);
    const indEl = $('klInd');
    if (indEl) { const t = (quote && quote.industry) || ''; indEl.textContent = t; indEl.hidden = !t; }
    $('klLast').textContent = '—';
    $('klLast').className = 'kl-price';
    $('klChg').textContent = '';
    $('klChg').className = 'kl-chg';
    $('klChgAmt').textContent = '';
    $('klNote').textContent = '正在读取日K…';
    $('klNote').className = 'kl-note';
    $('klGrid').innerHTML = '';
    $('klMeta').innerHTML = '';
    ['klVolV', 'klMainV', 'klBollV'].forEach(function (id) { const el = $(id); if (el) el.innerHTML = ''; });
    buildLegend(true);
    rows = []; maSeries = null; ind = null; hover = -1; unitLots = 1; volMa = null;

    $('klRoot').classList.add('open');
    $('klRoot').setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';

    /* 先用行情快照把头部填上，日K 回来再补全 */
    if (quote) {
      const chg = quote.realChange || 0;
      $('klLast').textContent = n2(quote.price || 0);
      $('klLast').className = 'kl-price ' + cls(chg);
      $('klChg').textContent = (chg > 0 ? '+' : '') + chg.toFixed(2) + '%';
      $('klChg').className = 'kl-chg ' + cls(chg);
      const diff = (quote.price || 0) - (quote.prevClose || 0);
      $('klChgAmt').textContent = (diff > 0 ? '+' : '') + diff.toFixed(2);
      $('klChgAmt').className = 'kl-chg-amt ' + cls(chg);
    }

    const hit = CACHE[code];
    if (hit && hit.ind && Date.now() - hit.t < 300000) { apply(hit.rows, hit.ma, hit.ind, my); return; }

    const market = /^6/.test(code) ? 'sh000001' : 'sz399001';
    const capLots = (quote && quote.circulationMV && quote.price) ? quote.circulationMV * 1e6 / quote.price : 0;
    Promise.all([JJ.Api.fetchDailyKline(code, FETCH), loadIndex(market)]).then(function (res) {
      if (cur !== code || my !== token) return;
      const list = res[0];
      if (!list || !list.length) { fail('未取到日K数据'); return; }
      const ma = computeMA(list);
      const inds = computeIndicators(list, capLots, res[1] || {});
      CACHE[code] = { t: Date.now(), rows: list, ma: ma, ind: inds };
      apply(list, ma, inds, my);
    }, function () {
      if (cur !== code || my !== token) return;
      fail('取日K失败');
    });
  }

  function fail(msg) {
    $('klNote').textContent = msg + '（检查网络后重新点开卡片）';
    $('klNote').className = 'kl-note err';
  }

  function close() {
    const r = $('klRoot'); if (!r) return;
    r.classList.remove('open');
    r.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    cur = null;
  }

  /* ---------------- 数据落地 ---------------- */
  function apply(list, ma, inds, my) {
    if (my !== token) return;
    rows = list; maSeries = ma; ind = inds; hover = -1; unitLots = detectLots(list); volMa = computeVolMA(list);
    const n = rows.length, last = rows[n - 1], prev = n > 1 ? rows[n - 2].c : last.o;
    const chg = prev > 0 ? (last.c - prev) / prev * 100 : 0;

    $('klLast').textContent = n2(last.c);
    $('klLast').className = 'kl-price ' + cls(chg);
    $('klChg').textContent = (chg > 0 ? '+' : '') + chg.toFixed(2) + '%';
    $('klChg').className = 'kl-chg ' + cls(chg);
    const diff = last.c - prev;
    $('klChgAmt').textContent = (diff > 0 ? '+' : '') + diff.toFixed(2);
    $('klChgAmt').className = 'kl-chg-amt ' + cls(chg);

    const eng = JJ.Engine || {};
    const today = eng.todayDateStr ? eng.todayDateStr() : '';
    const ds = String(last.d).replace(/-/g, '');
    const shown = Math.min(VISIBLE, n);
    const afterClose = eng.isAfter15 ? eng.isAfter15() : false;
    const dayTag = ds === today ? (afterClose ? '（今日收盘）' : '（今天，盘中为最新价）') : '（最近交易日收盘）';
    $('klNote').textContent = '数据到 ' + String(last.d).slice(0, 10) + dayTag +
      ' · 日K前复权 · 图内 ' + shown + ' 根';
    $('klNote').className = 'kl-note';

    const zt = prev * (1 + limitRate(cur, name));
    const amp = prev > 0 ? (last.h - last.l) / prev * 100 : 0;
    const amt = last.a || (quote && quote.amount) || 0;
    const vol = last.v * unitLots;

    /* 关键数据网格：只放图上没有重复展示的字段（均线数值已并入图例） */
    const g = [];
    g.push(kv('今开', n2(last.o), cls(last.o - prev)));
    g.push(kv('最高', n2(last.h), 'up'));
    g.push(kv('最低', n2(last.l), 'down'));
    g.push(kv('昨收', n2(prev)));
    g.push(kv('成交量', (vol / 1e4).toFixed(2) + '万手'));
    g.push(kv('成交额', amt > 0 ? money(amt) + '元' : '—'));
    g.push(kv('振幅', amp.toFixed(2) + '%'));
    const turn = turnoverPct(last, vol);
    g.push(kv('换手', turn == null ? '—' : turn.toFixed(2) + '%'));
    g.push(kv('涨停价', n2(zt), 'up'));
    [[5, '近5日'], [10, '近10日'], [20, '近20日']].forEach(function (p) {
      const i = n - 1 - p[0];
      if (i < 0) { g.push(kv(p[1], '—')); return; }
      const base = rows[i].c, v = base > 0 ? (last.c - base) / base * 100 : 0;
      g.push(kv(p[1], (v > 0 ? '+' : '') + v.toFixed(2) + '%', cls(v)));
    });
    $('klGrid').innerHTML = g.join('');
    paint();
  }

  /* 换手率 = 成交量(股) / 流通股本，流通股本由流通市值与收盘价推算 */
  function turnoverPct(last, volLots) {
    const fmv = quote && quote.circulationMV;
    if (!fmv || !last || !last.c) return null;
    const floatShares = fmv * 1e8 / last.c;
    if (!(floatShares > 0)) return null;
    return (volLots * 100) / floatShares * 100;
  }

  function kv(k, v, c) {
    return '<div class="kl-kv"><span class="k">' + esc(k) + '</span><b class="v ' + (c || '') + '">' + esc(v) + '</b></div>';
  }

  /* ---------------- 图例与读数 ---------------- */
  function buildLegend(clear) {
    const box = $('klLegend'); if (!box) return;
    box.innerHTML = LEGEND.map(function (it, i) {
      return '<span class="lg"><i style="background:' + it.c + '"></i>' + esc(it.k) +
        '<b data-lg="' + i + '">' + (clear ? '—' : '—') + '</b></span>';
    }).join('');
  }
  function updateLegend(gi) {
    const box = $('klLegend'); if (!box || !maSeries || !ind) return;
    const vals = [
      maSeries[5][gi], maSeries[10][gi], maSeries[20][gi], maSeries[60][gi],
      ind.niu[gi], ind.xiong[gi], ind.dk[gi]
    ];
    const bs = box.querySelectorAll('b[data-lg]');
    for (let i = 0; i < bs.length; i++) {
      const v = vals[i];
      bs[i].textContent = (v == null || !isFinite(v)) ? '—' : n2(v);
    }
  }
  function subItem(label, val, color) {
    return '<span style="color:' + color + '">' + label + ' <b>' + val + '</b></span>';
  }
  function updateSubLabels(view, start, vn, hi) {
    const gi = start + hi, row = view[hi];
    const volEl = $('klVolV');
    if (volEl) {
      const fv = function (v) { return (v == null || !isFinite(v)) ? '—' : (v * unitLots / 1e4).toFixed(2) + '万手'; };
      volEl.innerHTML = '<span><b>' + fv(row.v) + '</b></span>' +
        subItem('MA5', fv(volMa ? volMa[5][gi] : null), '#f2f2f7') +
        subItem('MA10', fv(volMa ? volMa[10][gi] : null), '#ffd60a');
    }
    const mainEl = $('klMainV');
    if (mainEl && ind) {
      mainEl.innerHTML = ST_LINES.map(function (it) {
        const v = ind[it[0]][gi];
        return subItem(it[1], (v == null || !isFinite(v)) ? '—' : v.toFixed(2), ST_COLORS[it[0]]);
      }).join('');
    }
    const bollEl = $('klBollV');
    if (bollEl && ind) {
      const f = function (v) { return (v == null || !isFinite(v)) ? '—' : n2(v); };
      bollEl.innerHTML =
        subItem('BOLL', f(ind.bollMid[gi]), C_BMID) +
        subItem('UB', f(ind.bollUp[gi]), C_BUB) +
        subItem('LB', f(ind.bollLow[gi]), C_BLB);
    }
  }
  function updateMeta(view, vn) {
    const box = $('klMeta'); if (!box) return;
    if (hover >= 0 && hover < vn) {
      const r = view[hover];
      const prev = hover > 0 ? view[hover - 1].c : r.o;
      const chg = prev > 0 ? (r.c - prev) / prev * 100 : 0;
      box.innerHTML = '<span>' + String(r.d).slice(0, 10) + '</span>' +
        '<span>开 <b>' + n2(r.o) + '</b></span><span>高 <b class="up">' + n2(r.h) + '</b></span>' +
        '<span>低 <b class="down">' + n2(r.l) + '</b></span><span>收 <b>' + n2(r.c) + '</b></span>' +
        '<span>涨跌 <b class="' + cls(chg) + '">' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%</b></span>' +
        '<span>量 <b>' + (r.v * unitLots / 1e4).toFixed(1) + '万手</b></span>';
    } else {
      const last = view[vn - 1], prev = vn > 1 ? view[vn - 2].c : last.o;
      const ch = prev > 0 ? (last.c - prev) / prev * 100 : 0;
      let hiV = -Infinity, loV = Infinity;
      view.forEach(function (r) { if (r.h > hiV) hiV = r.h; if (r.l < loV) loV = r.l; });
      box.innerHTML = '<span>最新 ' + String(last.d).slice(0, 10) + '</span>' +
        '<span>收 <b>' + n2(last.c) + '</b></span>' +
        '<span>涨跌 <b class="' + cls(ch) + '">' + (ch > 0 ? '+' : '') + ch.toFixed(2) + '%</b></span>' +
        '<span>近' + vn + '日高 <b>' + n2(hiV) + '</b></span>' +
        '<span>近' + vn + '日低 <b>' + n2(loV) + '</b></span>';
    }
  }

  /* ---------------- 画图 ---------------- */
  function numFont(px) {
    return px + 'px ' + (getComputedStyle(document.body).getPropertyValue('--num') || 'monospace');
  }
  function prep(cv, h) {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const cssW = Math.round(cv.getBoundingClientRect().width) || 360;
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(h * dpr);
    cv.style.height = h + 'px';
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, h);
    return { ctx: ctx, w: cssW, h: h };
  }
  function strokeLine(ctx, X, Y, arr, color, width, alpha) {
    ctx.strokeStyle = color; ctx.lineWidth = width || 1; ctx.lineJoin = 'round';
    if (alpha != null) ctx.globalAlpha = alpha;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (v == null || !isFinite(v)) continue;
      if (!started) { ctx.moveTo(X(i), Y(v)); started = true; } else ctx.lineTo(X(i), Y(v));
    }
    ctx.stroke();
    if (alpha != null) ctx.globalAlpha = 1;
  }
  function rr(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function vCross(ctx, x, top, h) {
    ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, h); ctx.stroke();
    ctx.setLineDash([]);
  }

  /* 主图：蜡烛 + 四条均线 + 牛熊辅助 */
  function paintMain(view, start, vn) {
    const cv = $('klK'); if (!cv) return;
    const ma = {};
    [5, 10, 20, 60].forEach(function (m) { ma[m] = maSeries[m].slice(start); });

    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const cssW = Math.round(cv.getBoundingClientRect().width) || 360;
    const cssH = Math.max(200, Math.min(280, Math.round(cssW * 0.62)));
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
    cv.style.height = cssH + 'px';
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const PAD_T = 10, PAD_B = 18;
    const plotW = cssW - PAD_L - PAD_R, plotH = cssH - PAD_T - PAD_B;

    const sNiu = ind.niu.slice(start), sXiong = ind.xiong.slice(start), sDk = ind.dk.slice(start);

    let hi = -Infinity, lo = Infinity;
    view.forEach(function (r) {
      if (r.h > hi) hi = r.h;
      if (r.l < lo) lo = r.l;
    });
    [5, 10, 20, 60].forEach(function (m) {
      ma[m].forEach(function (v) { if (v != null) { if (v > hi) hi = v; if (v < lo) lo = v; } });
    });
    [sNiu, sXiong, sDk].forEach(function (arr) {
      arr.forEach(function (v) { if (v != null) { if (v > hi) hi = v; if (v < lo) lo = v; } });
    });
    const pad = (hi - lo) * 0.06 || Math.max(hi * 0.02, 0.01);
    hi += pad; lo -= pad;

    function X(i) { return PAD_L + (plotW / vn) * (i + 0.5); }
    function Y(p) { return PAD_T + plotH * (1 - (p - lo) / (hi - lo)); }
    const bw = Math.max(1.4, (plotW / vn) * 0.66);

    /* 网格线（不占右侧空间，图横向铺满） */
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const y = Math.round(PAD_T + (plotH / 4) * g) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,.06)';
      ctx.beginPath(); ctx.moveTo(PAD_L, y); ctx.lineTo(PAD_L + plotW, y); ctx.stroke();
    }
    /* 日期刻度 */
    ctx.font = numFont(10);
    ctx.fillStyle = '#8e8e93';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    [0, Math.floor(vn / 2), vn - 1].forEach(function (i) {
      if (!view[i]) return;
      const txt = String(view[i].d).slice(5, 10);
      const w = ctx.measureText(txt).width;
      let x = X(i) - w / 2;
      x = Math.max(PAD_L, Math.min(x, PAD_L + plotW - w));
      ctx.fillText(txt, x, cssH - 4);
    });

    /* 均线（先画线，再画蜡烛：所有线条都在蜡烛后面） */
    [5, 10, 20, 60].forEach(function (m) {
      strokeLine(ctx, X, Y, ma[m], MA_COLORS[m], 1.0, 0.9);
    });

    /* 牛熊辅助：熊线（绿）、牛线（红）、多空线（纯白，与牛熊线同粗） */
    strokeLine(ctx, X, Y, sXiong, C_XIONG, 1.7);
    strokeLine(ctx, X, Y, sNiu, C_NIU, 1.7);
    strokeLine(ctx, X, Y, sDk, C_DK, 1.7);

    /* 蜡烛 */
    view.forEach(function (r, i) {
      const up = r.c >= r.o;
      const col = up ? C_UP : C_DOWN;
      const x = X(i);
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, Y(r.h)); ctx.lineTo(x, Y(r.l)); ctx.stroke();
      const y1 = Y(Math.max(r.o, r.c)), y2 = Y(Math.min(r.o, r.c));
      ctx.fillRect(x - bw / 2, y1, bw, Math.max(1, y2 - y1));
    });

    /* 价格刻度：放在图内左侧（不占横向空间），带淡底标签，压在 K 线上也清晰干净
       数字统一放在网格线下方；最下面一条（下方是日期轴）改放到线条上方 */
    ctx.font = numFont(9.5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) {
      const y = Math.round(PAD_T + (plotH / 4) * g) + 0.5;
      const txt = (hi - (hi - lo) / 4 * g).toFixed(2);
      const tw = ctx.measureText(txt).width;
      const lx = PAD_L + 4;
      const ly = g === 4 ? y - 13 : y + 2;   /* 线下方 / 最底一条放线上方 */
      ctx.fillStyle = 'rgba(28,28,30,.72)';
      rr(ctx, lx - 2, ly, tw + 5, 12, 3);
      ctx.fill();
      ctx.fillStyle = '#a1a1aa';
      ctx.fillText(txt, lx, ly + 6);
    }

    /* 十字光标 */
    if (hover >= 0 && hover < vn) {
      const r = view[hover];
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(X(hover), PAD_T); ctx.lineTo(X(hover), PAD_T + plotH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(PAD_L, Y(r.c)); ctx.lineTo(PAD_L + plotW, Y(r.c)); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  /* 副图 1：成交量（红涨绿跌柱 + MA5 白细线 / MA10 黄细线，无网格线、无右侧刻度） */
  function paintVol(view, start, vn) {
    const cv = $('klVol'); if (!cv) return;
    const c = prep(cv, VOL_H), ctx = c.ctx, w = c.w, h = c.h;
    const plotW = w - PAD_L - PAD_R;
    const top = 4, base = h - 4, ph = base - top;
    function X(i) { return PAD_L + (plotW / vn) * (i + 0.5); }
    const m5 = volMa ? volMa[5].slice(start) : null;
    const m10 = volMa ? volMa[10].slice(start) : null;
    let maxV = 0;
    view.forEach(function (r) { if (r.v > maxV) maxV = r.v; });
    [m5, m10].forEach(function (arr) {
      if (!arr) return;
      arr.forEach(function (v) { if (v != null && v > maxV) maxV = v; });
    });
    function VY(v) { return base - (maxV > 0 ? (v / maxV) * ph : 0); }
    const bw = Math.max(1.2, (plotW / vn) * 0.66);

    view.forEach(function (r, i) {
      const up = r.c >= r.o;
      ctx.fillStyle = up ? 'rgba(255,69,58,.82)' : 'rgba(48,209,88,.82)';
      ctx.fillRect(X(i) - bw / 2, VY(r.v), bw, Math.max(1, base - VY(r.v)));
    });
    /* 量均线：MA5 白 / MA10 黄（细线） */
    if (m10) strokeLine(ctx, X, VY, m10, '#ffd60a', 1, 0.95);
    if (m5) strokeLine(ctx, X, VY, m5, '#f2f2f7', 1, 0.95);
    if (hover >= 0 && hover < vn) vCross(ctx, X(hover), 0, h);
  }

  /* 副图 2：主力状态（柱 + 线，配色对齐原版；短线超跌为蓝色） */
  function paintState(start, vn) {
    const cv = $('klMain'); if (!cv) return;
    const c = prep(cv, MAIN_H), ctx = c.ctx, w = c.w, h = c.h;
    const plotW = w - PAD_L - PAD_R;
    const top = 4, base = h - 4, ph = base - top;
    function X(i) { return PAD_L + (plotW / vn) * (i + 0.5); }
    const ser = {
      up: ind.up.slice(start), qs: ind.qs.slice(start), kp: ind.kp.slice(start),
      dd: ind.dd.slice(start), zd: ind.zd.slice(start)
    };
    let mx = 0.8, mn = 0;
    ['kp', 'qs', 'zd', 'dd', 'up'].forEach(function (k) {
      ser[k].forEach(function (v) { if (v > mx) mx = v; if (v < mn) mn = v; });
    });
    mx *= 1.08; mn = mn < 0 ? mn * 1.08 : 0;
    const rng = (mx - mn) || 1;
    function Y(v) { return base - ((Math.max(mn, Math.min(mx, v)) - mn) / rng) * ph; }
    const zeroY = Math.round(Y(0)) + 0.5;

    /* 零轴 */
    ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(PAD_L, zeroY); ctx.lineTo(PAD_L + plotW, zeroY); ctx.stroke();

    /* 柱：中线控盘 黄 → 中线强势 红 → 中线超跌 白 → 短线超跌 蓝 → 短线上攻 洋红 */
    const bw = Math.max(1.4, (plotW / vn) * 0.72);
    ST_BARS.forEach(function (it) {
      const arr = ser[it[0]];
      ctx.fillStyle = ST_COLORS[it[0]]; ctx.globalAlpha = it[1];
      for (let i = 0; i < vn; i++) {
        const v = arr[i];
        if (!(v > 0)) continue;
        const y = Y(v);
        ctx.fillRect(X(i) - bw / 2, y, bw, Math.max(1, zeroY - y));
      }
      ctx.globalAlpha = 1;
    });

    /* 线：短线上攻 → 中线强势 → 中线控盘 → 短线超跌 → 中线超跌（白线最上层） */
    ST_LINES.forEach(function (it) {
      strokeLine(ctx, X, Y, ser[it[0]], ST_COLORS[it[0]], it[2]);
    });

    if (hover >= 0 && hover < vn) vCross(ctx, X(hover), 0, h);
  }

  /* 副图 3：BOLL(20) —— 空心蜡烛 + 上轨 / 中轨 / 下轨（对齐原版样式） */
  function paintBoll(view, start, vn) {
    const cv = $('klBoll'); if (!cv) return;
    const c = prep(cv, BOLL_H), ctx = c.ctx, w = c.w, h = c.h;
    const plotW = w - PAD_L - PAD_R;
    const top = 4, base = h - 4;
    function X(i) { return PAD_L + (plotW / vn) * (i + 0.5); }
    const up = ind.bollUp.slice(start), mid = ind.bollMid.slice(start), low = ind.bollLow.slice(start);
    let bhi = -Infinity, blo = Infinity;
    for (let i = 0; i < vn; i++) {
      if (up[i] > bhi) bhi = up[i];
      if (low[i] < blo) blo = low[i];
      if (view[i].h > bhi) bhi = view[i].h;
      if (view[i].l < blo) blo = view[i].l;
    }
    const bp = (bhi - blo) * 0.06 || Math.max(bhi * 0.01, 0.01);
    bhi += bp; blo -= bp;
    function Y(p) { return top + (base - top) * (1 - (p - blo) / (bhi - blo)); }

    /* 上轨 / 中轨 / 下轨（先画线） */
    strokeLine(ctx, X, Y, up, C_BUB, 1.1);
    strokeLine(ctx, X, Y, mid, C_BMID, 1.1, 0.95);
    strokeLine(ctx, X, Y, low, C_BLB, 1.1);

    /* 蜡烛：阳红 / 阴青 实心小蜡烛（90 根下每根槽宽仅约 3px，空心描边会错位变形）
       所有坐标对齐到整数像素，保证窄蜡烛锐利不糊、不错位 */
    const bw = Math.max(2, Math.round((plotW / vn) * 0.62));
    ctx.lineWidth = 1;
    view.forEach(function (r, i) {
      const col = r.c >= r.o ? C_UP : C_BDOWN;
      const left = Math.round(X(i) - bw / 2);
      const xs = left + Math.floor(bw / 2) + 0.5;
      ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(xs, Math.round(Y(r.h)) + 0.5);
      ctx.lineTo(xs, Math.round(Y(r.l)) + 0.5);
      ctx.stroke();
      const yT = Math.round(Y(Math.max(r.o, r.c)));
      const yB = Math.round(Y(Math.min(r.o, r.c)));
      ctx.fillRect(left, yT, bw, Math.max(1, yB - yT));
    });

    if (hover >= 0 && hover < vn) vCross(ctx, X(hover), 0, h);
  }

  function paint() {
    if (!rows.length || !ind) return;
    const n = rows.length, start = Math.max(0, n - VISIBLE);
    const view = rows.slice(start), vn = view.length;
    const hi = (hover >= 0 && hover < vn) ? hover : vn - 1;
    paintMain(view, start, vn);
    paintVol(view, start, vn);
    paintState(start, vn);
    paintBoll(view, start, vn);
    updateLegend(start + hi);
    updateSubLabels(view, start, vn, hi);
    updateMeta(view, vn);
  }

  function pick(clientX) {
    const cv = $('klK'); if (!cv || !rows.length) return;
    const rect = cv.getBoundingClientRect();
    const n = Math.min(VISIBLE, rows.length);
    const plotW = rect.width - PAD_L - PAD_R;
    const frac = (clientX - rect.left - PAD_L) / (plotW / n);
    const i = Math.floor(frac);
    hover = (i >= 0 && i < n) ? i : -1;
    paint();
  }

  /* ---------------- 绑定 ---------------- */
  function bind() {
    const root = $('klRoot'); if (!root || root.dataset.bound) return;
    root.dataset.bound = '1';
    root.addEventListener('click', function (e) {
      if (e.target.closest('[data-kl-close]')) close();
    });
    ['klK', 'klVol', 'klMain', 'klBoll'].forEach(function (id) {
      const el = $(id); if (!el) return;
      el.addEventListener('mousemove', function (e) { pick(e.clientX); });
      el.addEventListener('mouseleave', function () { hover = -1; paint(); });
      el.addEventListener('touchstart', function (e) { if (e.touches && e.touches.length) pick(e.touches[0].clientX); }, { passive: true });
      el.addEventListener('touchmove', function (e) { if (e.touches && e.touches.length) pick(e.touches[0].clientX); }, { passive: true });
    });
    window.addEventListener('resize', function () {
      if (root.classList.contains('open') && rows.length) paint();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && root.classList.contains('open')) close();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();

  window.JJ.KlineModal = { open: open, close: close, _paint: paint, _state: function () { return { rows: rows, ind: ind, ma: maSeries }; } };
})();
