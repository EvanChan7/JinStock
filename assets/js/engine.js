/* 选股引擎 · 六模式评分 / 情绪温度 / 操盘建议 / 明日预选 / 9:25 快照
 * 与旧版评分口径保持一致：评分是相对排序，不构成投资建议。
 */
(function () {
  'use strict';
  const JJ = window.JJ = window.JJ || {};
  const Api = JJ.Api;
  const TA = JJ.TA;

  /* ================= 时间 ================= */
  function getBJDate() { const n = new Date(); return new Date(n.getTime() + 8 * 3600000 + n.getTimezoneOffset() * 60000); }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtDate(d) { return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()); }
  function todayDateStr() { return fmtDate(getBJDate()); }
  function todayISO() { const b = getBJDate(); return b.getFullYear() + '-' + pad2(b.getMonth() + 1) + '-' + pad2(b.getDate()); }
  function getBJTimeStr() { const b = getBJDate(); return pad2(b.getHours()) + pad2(b.getMinutes()) + pad2(b.getSeconds()); }
  function getNowMinutes() { const b = getBJDate(); return b.getHours() * 100 + b.getMinutes(); }
  function isAfter15() { return getBJTimeStr() >= '150000'; }
  function isWeekend() { const d = getBJDate().getDay(); return d === 0 || d === 6; }
  function isPreMarket() { return getNowMinutes() < 930; }
  function hhmm(sec) { return pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60); }
  function sessionPhase() {
    const b = getBJDate(), wd = b.getDay(), m = b.getHours() * 60 + b.getMinutes();
    if (wd === 0 || wd === 6) return { key: 'closed', label: '休市' };
    if (m < 9 * 60 + 15) return { key: 'pre', label: '盘前' };
    if (m < 9 * 60 + 25) return { key: 'auction', label: '集合竞价' };
    if (m < 9 * 60 + 30) return { key: 'auction', label: '竞价结束' };
    if (m < 11 * 60 + 30) return { key: 'open', label: '交易中' };
    if (m < 13 * 60) return { key: 'break', label: '午间休市' };
    if (m < 15 * 60) return { key: 'open', label: '交易中' };
    return { key: 'closed', label: '已收盘' };
  }

  /* ================= 板块 / 涨跌停 ================= */
  function isMainBoard(c) { if (!c) return false; if (c.startsWith('300') || c.startsWith('301') || c.startsWith('688') || c.startsWith('8') || c.startsWith('4')) return false; return c.startsWith('60') || c.startsWith('00'); }
  function isGemBoard(c) { return !!c && (c.startsWith('300') || c.startsWith('301')); }
  function isTradableBoard(c) { if (!c) return false; if (c.startsWith('688') || c.startsWith('8') || c.startsWith('4')) return false; return c.startsWith('60') || c.startsWith('00') || c.startsWith('300') || c.startsWith('301'); }
  function is20cm(c) { return c.startsWith('300') || c.startsWith('301') || c.startsWith('688'); }
  function getBoardType(c) { return (c.startsWith('300') || c.startsWith('301')) ? 'gem' : 'main'; }
  function isST(n) { return !!n && (n.includes('ST') || n.includes('*ST')); }
  function getListingDays(s) { if (!s) return null; const t = String(s); if (t.length !== 8) return null; const y = parseInt(t.slice(0, 4), 10), m = parseInt(t.slice(4, 6), 10) - 1, d = parseInt(t.slice(6, 8), 10); return (Date.now() - new Date(y, m, d).getTime()) / 86400000; }
  function getLimitPct(code, name) { if (code.startsWith('300') || code.startsWith('301') || code.startsWith('688')) return 20; if (code.startsWith('8') || code.startsWith('4')) return 30; if (isST(name)) return 5; return 10; }
  function isLimitUp(q) { const chg = parseFloat(q.f3) || 0; return chg >= getLimitPct(q.f12 || '', q.f14 || '') - 0.3; }
  function limUp(c, n, pc) { return pc * (1 + getLimitPct(c, n) / 100); }
  function limDown(c, n, pc) { return pc * (1 - getLimitPct(c, n) / 100); }

  function fmtMoney(yuan) {
    const v = parseFloat(yuan) || 0, abs = Math.abs(v);
    if (abs >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (abs >= 1e4) return (v / 1e4).toFixed(0) + '万';
    return v.toFixed(0);
  }
  function fmtMoneySign(yuan) { const v = parseFloat(yuan) || 0; return (v >= 0 ? '+' : '') + fmtMoney(v); }

  /* ================= 数据仓库 ================= */
  const STORAGE_SNAP = 'jj_snap925_v2';
  const S = {
    quotes: [], quoteMap: new Map(), ztHistory: new Map(), tradingDaySet: new Set(),
    latestZTPool: [], latestDate: '', todayZTPool: [], todayDate: '',
    temp: null, ztReasons: {},
    snapActive: false, snapMode: 'live', snapQuoteMap: null, snapTemp: null,
    loadedAt: 0,
    darkMap: null, darkDate: '', darkAt: 0, darkStatus: 'idle'
  };
  /* 暗盘资金（东财暗盘资金榜）：map[code] = [暗盘(元), 明盘(元)]；明盘 = 主力净流入 f62 */
  function setDark(res) {
    S.darkMap = (res && res.map) ? res.map : null;
    S.darkDate = (res && res.date) || '';
    S.darkAt = (res && res.at) || 0;
    S.darkStatus = S.darkMap ? 'ready' : 'error';
    return S.darkStatus;
  }

  function tradingDaysAgo(dateStr) {
    if (!dateStr || dateStr.length !== 8) return 999;
    if (S.tradingDaySet.size > 1) {
      const arr = Array.from(S.tradingDaySet).sort();
      const today = todayDateStr();
      const j = arr.indexOf(dateStr);
      if (j >= 0) {
        const i = arr.indexOf(today);
        if (i >= 0) return i - j;
        return arr.length - j;
      }
    }
    const d1 = new Date(parseInt(dateStr.slice(0, 4), 10), parseInt(dateStr.slice(4, 6), 10) - 1, parseInt(dateStr.slice(6, 8), 10));
    const d2 = getBJDate();
    d1.setHours(0, 0, 0, 0); d2.setHours(0, 0, 0, 0);
    if (d1 >= d2) return 0;
    let days = 0;
    while (d1 < d2) { d1.setDate(d1.getDate() + 1); const wd = d1.getDay(); if (wd !== 0 && wd !== 6) days++; }
    return days;
  }

  /* 情绪温度五档 —— 与原版逐字一致：
   * 盘前（昨日情绪口径）30/45/60/78；盘中/盘后（今日实时口径）20/40/60/80 */
  function tempLevelOf(t, pre) {
    if (pre) {
      if (t < 30) return { key: 'freeze', level: '冰点', advice: '空仓' };
      if (t < 45) return { key: 'ebb', level: '退潮', advice: '极轻仓' };
      if (t < 60) return { key: 'shock', level: '震荡', advice: '轻仓快进快出' };
      if (t < 78) return { key: 'warm', level: '回暖', advice: '正常操作' };
      return { key: 'hot', level: '过热', advice: '警惕退潮' };
    }
    if (t < 20) return { key: 'freeze', level: '冰点', advice: '空仓' };
    if (t < 40) return { key: 'ebb', level: '退潮', advice: '极轻仓' };
    if (t < 60) return { key: 'shock', level: '震荡', advice: '轻仓' };
    if (t < 80) return { key: 'warm', level: '回暖', advice: '正常操作' };
    return { key: 'hot', level: '过热', advice: '减仓' };
  }
  function calcTemp(quotes, ztPool, yPool) {
    const pre = isPreMarket();
    let temp, metrics;
    if (pre || !ztPool || ztPool.length === 0) {
      const pool = yPool || [];
      const ztn = pool.length;
      let mx = 0, zb = 0;
      pool.forEach(function (i) { mx = Math.max(mx, parseInt(i.lbc, 10) || 0); zb += parseInt(i.zbc, 10) || 0; });
      const zbr = (ztn + zb) > 0 ? zb / (ztn + zb) : 0;
      const s1 = ztn >= 80 ? 40 : ztn >= 60 ? 34 : ztn >= 40 ? 28 : ztn >= 20 ? 20 : ztn >= 10 ? 14 : 6;
      const s2 = mx >= 6 ? 30 : mx >= 5 ? 26 : mx >= 4 ? 22 : mx >= 3 ? 16 : mx >= 2 ? 10 : 4;
      const s3 = zbr < 0.1 ? 30 : zbr < 0.15 ? 25 : zbr < 0.2 ? 20 : zbr < 0.3 ? 12 : 5;
      temp = Math.round(s1 + s2 + s3);
      metrics = [
        { num: ztn, label: '昨日涨停', tone: 'up', unit: '家' },
        { num: mx, label: '连板', tone: 'accent', unit: '板' },
        { num: Math.round(zbr * 100) + '%', label: '炸板率', tone: zbr >= 0.3 ? 'warn' : '' }
      ];
    } else {
      let up = 0, dn = 0, lu = 0, ld = 0;
      quotes.forEach(function (x) {
        const c = parseFloat(x.f3) || 0;
        if (c > 0) up++; else if (c < 0) dn++;
        const lp = getLimitPct(x.f12 || '', x.f14 || '');
        if (c >= lp - 0.2) lu++;
        if (c <= -lp + 0.2) ld++;
      });
      let mx = 0, zb = 0;
      ztPool.forEach(function (i) { mx = Math.max(mx, parseInt(i.lbc, 10) || 0); zb += parseInt(i.zbc, 10) || 0; });
      const zbr = (ztPool.length + zb) > 0 ? zb / (ztPool.length + zb) : 0;
      const s1 = Math.min(lu / 80, 1) * 30, s2 = Math.max(0, 1 - ld / 30) * 20, s3 = ((up + dn) > 0 ? up / (up + dn) : 0.5) * 20, s4 = Math.min(mx / 6, 1) * 15, s5 = (1 - zbr) * 15;
      temp = Math.round(Math.max(0, Math.min(100, s1 + s2 + s3 + s4 + s5)));
      metrics = [
        { num: lu, label: '涨停', tone: 'up', unit: '家' },
        { num: ld, label: '跌停', tone: 'down', unit: '家' },
        { num: up, label: '上涨', tone: 'up', unit: '家' },
        { num: mx, label: '连板', tone: 'accent', unit: '板' },
        { num: Math.round(zbr * 100) + '%', label: '炸板率', tone: zbr >= 0.3 ? 'warn' : '' }
      ];
    }
    const lv = tempLevelOf(temp, pre);
    return { temp: temp, level: lv.level, levelKey: lv.key, advice: lv.advice, metrics: metrics, pre: pre };
  }
  function getActiveTemp() {
    if (S.snapActive && typeof S.snapTemp === 'number') return S.snapTemp;
    return S.temp ? S.temp.temp : null;
  }
  function getTempFactor() { const t = getActiveTemp(); if (t == null) return 1; if (t >= 70) return 0.9; if (t >= 50) return 1; if (t >= 40) return 0.9; if (t >= 30) return 0.7; return 0.4; }

  /* ================= 板块热度 ================= */
  function getSectorLimitUpCount(ind) {
    if (!ind || !S.todayZTPool.length) return 0;
    let n = 0;
    S.todayZTPool.forEach(function (i) { if (i.hybk && i.hybk.includes(ind)) n++; });
    return n;
  }
  function getYesterdaySectorLeader(industry) {
    if (!industry || !S.latestZTPool.length) return null;
    const arr = S.latestZTPool.filter(function (i) { return i.hybk && i.hybk.includes(industry); });
    if (!arr.length) return null;
    arr.sort(function (a, b) {
      const lA = parseInt(a.lbc, 10) || 0, lB = parseInt(b.lbc, 10) || 0;
      if (lB !== lA) return lB - lA;
      return (parseInt(a.fbt, 10) || 999999) - (parseInt(b.fbt, 10) || 999999);
    });
    return arr[0];
  }
  function getSectorPosition(s) {
    if (!s.industry || !S.latestZTPool.length) return { isLeader: false, rank: 0, total: 0 };
    const arr = S.latestZTPool.filter(function (i) { return i.hybk && i.hybk.includes(s.industry); });
    const total = arr.length;
    if (!total) return { isLeader: false, rank: 0, total: 0 };
    const leader = getYesterdaySectorLeader(s.industry);
    const rank = arr.findIndex(function (i) { return i.c === s.code; }) + 1;
    return { isLeader: !!(leader && leader.c === s.code), rank: rank, total: total };
  }
  function getTodaySectorStats(industry) {
    if (!industry) return { count: 0, maxLbc: 0, leaders: [], available: false };
    if (!S.todayZTPool || !S.todayZTPool.length) return { count: 0, maxLbc: 0, leaders: [], available: false };
    const arr = S.todayZTPool.filter(function (i) { return i.hybk && (i.hybk.includes(industry) || industry.includes(i.hybk)); });
    if (!arr.length) return { count: 0, maxLbc: 0, leaders: [], available: true };
    arr.sort(function (a, b) {
      const lA = parseInt(a.lbc, 10) || 0, lB = parseInt(b.lbc, 10) || 0;
      if (lB !== lA) return lB - lA;
      return (parseInt(a.fbt, 10) || 999999) - (parseInt(b.fbt, 10) || 999999);
    });
    const leaders = arr.slice(0, 3).map(function (item, idx) {
      return { code: item.c, name: item.n, lbc: parseInt(item.lbc, 10) || 0, rank: idx + 1, label: ['龙一', '龙二', '龙三'][idx] };
    });
    const maxLbc = Math.max.apply(null, arr.map(function (i) { return parseInt(i.lbc, 10) || 0; }));
    return { count: arr.length, maxLbc: maxLbc, leaders: leaders, available: true };
  }
  function getSectorStrengthLevel(stats) {
    if (!stats.available) return 'wait';
    if (stats.count === 0) return 'weak';
    let score = 0;
    if (stats.count >= 5) score += 40; else if (stats.count >= 3) score += 30; else if (stats.count >= 2) score += 20; else score += 10;
    if (stats.maxLbc >= 4) score += 40; else if (stats.maxLbc >= 3) score += 30; else if (stats.maxLbc >= 2) score += 20; else score += 10;
    score += 20;
    if (score >= 80) return 'extreme';
    if (score >= 60) return 'strong';
    if (score >= 40) return 'mid';
    return 'weak';
  }
  function getSectorStrengthLabel(stats) {
    const lv = getSectorStrengthLevel(stats);
    return { extreme: '极强', strong: '强', mid: '中', weak: '弱', wait: '--' }[lv];
  }
  function getCandidateTodayPosition(s) {
    const stats = getTodaySectorStats(s.industry);
    if (!stats.available) return { isLeader: false, rank: 0, stats: stats };
    if (stats.count === 0) return { isLeader: false, rank: 0, stats: stats };
    const inPool = stats.leaders.find(function (l) { return l.code === s.code; });
    if (inPool) return { isLeader: inPool.rank === 1, rank: inPool.rank, stats: stats };
    const same = S.quotes.filter(function (q) {
      const ind = q.f100 || '';
      if (!ind) return false;
      return ind.includes(s.industry) || s.industry.includes(ind);
    });
    if (!same.length) return { isLeader: false, rank: 0, stats: stats };
    same.sort(function (a, b) { return (parseFloat(b.f3) || 0) - (parseFloat(a.f3) || 0); });
    const myRank = same.findIndex(function (q) { return q.f12 === s.code; }) + 1;
    return { isLeader: myRank === 1, rank: myRank, stats: stats };
  }
  function getTodayLeaderBonus(s, mode) {
    if (S.snapActive) return 0;
    const pos = getCandidateTodayPosition(s);
    let bonus = 0;
    if (mode === 'yijiner') {
      if (pos.rank === 1 && pos.stats.leaders.length > 0) bonus += 8; else if (pos.rank === 2) bonus += 5; else if (pos.rank === 3) bonus += 3; else if (pos.isLeader) bonus += 6;
    } else if (mode === 'erjinsan') {
      if (pos.rank === 1 && pos.stats.leaders.length > 0) bonus += 10; else if (pos.rank === 2) bonus += 7; else if (pos.rank === 3) bonus += 4; else if (pos.isLeader) bonus += 8;
    }
    const lv = getSectorStrengthLevel(pos.stats);
    if (lv === 'extreme') bonus += 6; else if (lv === 'strong') bonus += 4; else if (lv === 'mid') bonus += 2;
    return bonus;
  }
  function get20cmBonus(s) {
    if (S.snapActive) return 0;
    if (!s.industry) return 0;
    const arr = (isPreMarket() ? S.latestZTPool : S.todayZTPool).filter(function (i) { return i.c && is20cm(i.c) && i.hybk && (i.hybk.includes(s.industry) || s.industry.includes(i.hybk)); });
    if (!arr.length) return 0;
    const top = arr.sort(function (a, b) { return (parseInt(b.lbc, 10) || 0) - (parseInt(a.lbc, 10) || 0); })[0];
    const l = parseInt(top.lbc, 10) || 0;
    if (l >= 3) return 6; if (l === 2) return 4; return 3;
  }
  function checkBidAnomaly(s) { if (!s.circulationMV || s.circulationMV <= 0) return false; const mvY = s.circulationMV * 1e8; return s.amount / mvY * 100 > 0.6 && s.bidChange > 2; }
  function getGoodNewsBonus(s) { return checkBidAnomaly(s) ? 8 : 0; }

  /* ================= 模式配置 ================= */
  const MODE_CONFIG = {
    yijiner: { name: '一进二', full: '一进二打板', type: 'board', lbc: 1, bidMin: 4, bidMax: 9, mvMin: 10, mvMax: 300, rule: '9:25 定盘 · 主板昨日首板 · 竞价 4–9% · 剔一字' },
    erjinsan: { name: '二进三', full: '二进三打板', type: 'board', lbc: 2, bidMin: 3.5, bidMax: 9.8, mvMin: 10, mvMax: 300, rule: '9:25 定盘 · 主板昨日二板 · 竞价 3.5–9.8% · 剔一字' },
    huidiao: { name: '反包', full: '涨停反包', type: 'reverse', chgMin: 3, chgMax: 19.5, mvMin: 10, mvMax: 300, rule: '7 日内涨停 · 缩量回调 · 今日放量反包站上昨收' },
    weipan: { name: '尾盘', full: '尾盘 2:50', type: 'reverse', chgMin: -3, chgMax: 7, mvMin: 20, mvMax: 300, rule: '强势横盘 · 站上均价 · 抢筹 · 次日溢价' },
    weipanN: { name: '尾盘N', full: '尾盘N · 趋势共振', type: 'reverse', chgMin: -3, chgMax: 7, mvMin: 20, mvMax: 300, rule: '均线多头 · 站上BOLL中轨/熊线/多空线 · 中线强势≥1 · 无超跌' },
    weipanG: { name: '尾盘G', full: '尾盘G · 尾盘 + 趋势门槛', type: 'reverse', chgMin: -3, chgMax: 7, mvMin: 20, mvMax: 300, rule: '原尾盘评分与买点 · 叠加均线多头 / BOLL中轨 / 熊线 / 多空线 / 中线强势≥1 / 无超跌 硬门槛' },
    dixi: { name: '低吸', full: '绿盘低吸', type: 'reverse', chgMin: -7, chgMax: 0.5, mvMin: 20, mvMax: 200, rule: '昨日涨停 · 今日低开企稳 · 主力净流入' },
    dixi_dt: { name: '跌停', full: '跌停低吸', type: 'reverse', chgMin: -20, chgMax: 0.5, mvMin: 20, mvMax: 200, rule: '触及跌停 · 撬板放量 · 昨日涨停' }
  };
  const MODE_LIST = ['weipan', 'weipanN', 'weipanG', 'yijiner', 'erjinsan', 'huidiao', 'dixi', 'dixi_dt'];

  const BUY_TIME = {
    yijiner: { window: '09:25:00 - 09:25:59', deadline: '09:26:00', warn: '9:26 后涨停买不到，不追' },
    erjinsan: { window: '09:25:00 - 09:25:59', deadline: '09:26:00', warn: '条件不满足立即放弃' },
    huidiao: { window: '10:00:00 - 14:30:00', deadline: '14:30:00', warn: '未突破昨收的慢慢涨不算反包' },
    weipan: { window: '14:50:00 - 14:55:00', deadline: '14:55:00', warn: '14:55 后急拉不追，容易骗炮' },
    weipanN: { window: '14:50:00 - 14:55:00', deadline: '14:55:00', warn: '跌破多空线即止损，不补仓' },
    weipanG: { window: '14:50:00 - 14:55:00', deadline: '14:55:00', warn: '14:55 后急拉不追，容易骗炮' },
    dixi: { window: '09:30:00 - 09:32:00', deadline: '09:32:00', warn: '9:32 后没企稳放弃' },
    dixi_dt: { window: '09:40:00 - 10:00:00', deadline: '10:00:00', warn: '10 点后二次撬板仓位减半' }
  };
  const TRADE_ADVICE = {
    yijiner: { buyNote: '9:25 竞价', tp1Pct: 3, tp2Pct: 5, stopPct: 3, timeTag: '今买明卖' },
    erjinsan: { buyNote: '9:25 竞价', tp1Pct: 3, tp2Pct: 6, stopPct: 3, timeTag: '今买明卖' },
    huidiao: { buyNote: '破昨收', tp1Pct: 5, tp2Pct: 10, stopPct: 3, timeTag: '盘中打板' },
    weipan: { buyNote: '14:50 现价', tp1Pct: 2, tp2Pct: 4, stopPct: 2, timeTag: '今买明卖' },
    weipanN: { buyNote: '14:50 现价', tp1Pct: 2, tp2Pct: 4, stopPct: 2, timeTag: '今买明卖' },
    weipanG: { buyNote: '14:50 现价', tp1Pct: 2, tp2Pct: 4, stopPct: 2, timeTag: '今买明卖' },
    dixi: { buyNote: '绿盘现价', tp1Pct: 2, tp2Pct: 5, stopPct: 3, timeTag: '早盘买' },
    dixi_dt: { buyNote: '撬板瞬间', tp1Pct: 5, tp2Pct: 10, stopPct: 4, timeTag: '撬板买' }
  };
  /* 可买判定（最终执行口径）
   * 每个模式两类条件：
   *   vetoReqs(s)：任一 v=true（命中）→ 不买
   *   buyReqs(s) ：未命中否决 + 全部 v=true → 可买入；否则 → 观望
   * 条件统一为 { k: 条件名, v: 是否满足 }，界面直接展示判定依据。 */
  function isLevelSA(s) { return s.certainty && (s.certainty.level === 'S' || s.certainty.level === 'A'); }
  function tempAtLeast(n) { const t = getActiveTemp(); return t != null && t >= n; }
  function closePos(s) { return s.high > s.low ? (s.price - s.low) / (s.high - s.low) : 0; }
  function riseFromLow(s) { return s.low > 0 ? (s.price - s.low) / s.low * 100 : 0; }
  function smallInflowRatio(s) { const mvY = s.circulationMV * 1e8; return mvY > 0 ? s.smallInflow / mvY * 100 : 0; }
  const BUY_LOGIC = {
    yijiner: {
      mustHave: ['竞价5-8%', '量比≥1.5', '封单≥3%', '温度≥40'],
      vetoReqs: function (s) { return [{ k: '触发评分红线', v: s.redFlag }, { k: '评分<50', v: s.total < 50 }]; },
      buyReqs: function (s) { return [{ k: '评分≥65', v: s.total >= 65 }, { k: '评级S/A', v: isLevelSA(s) }, { k: '温度≥40', v: tempAtLeast(40) }]; }
    },
    erjinsan: {
      mustHave: ['竞价6-9%', '量比≥1.5', '昨日换手≤20%', '温度≥40'],
      vetoReqs: function (s) { return [{ k: '触发评分红线', v: s.redFlag }, { k: '评分<50', v: s.total < 50 }]; },
      buyReqs: function (s) { return [{ k: '评分≥65', v: s.total >= 65 }, { k: '评级S/A', v: isLevelSA(s) }, { k: '温度≥40', v: tempAtLeast(40) }]; }
    },
    huidiao: {
      mustHave: ['7日内涨停', '今日突破昨收', '量比≥1.5', '今日未涨停', '站上均价'],
      vetoReqs: function (s) { return [{ k: '触发评分红线', v: s.redFlag }, { k: '涨幅≤0', v: s.realChange <= 0 }, { k: '跌破昨收1%', v: s.price < s.prevClose * 0.99 }]; },
      buyReqs: function (s) { return [{ k: '评分≥60', v: s.total >= 60 }, { k: '现价>昨收', v: s.price > s.prevClose }, { k: '量比≥1.5', v: s.volumeRatio >= 1.5 }, { k: '现价>均价', v: s.price > s.avgPrice }, { k: '距最低≥1%', v: riseFromLow(s) >= 1 }, { k: '涨幅>0', v: s.realChange > 0 }]; }
    },
    weipan: {
      mustHave: ['涨幅2-6%', '量比1.2-2.5', '现价>均价', '主力净流入(含暗盘)>0', '收盘近最高'],
      vetoReqs: function (s) { return [{ k: '触发评分红线', v: s.redFlag }, { k: '涨幅<0', v: s.realChange < 0 }, { k: '现价<均价', v: s.price < s.avgPrice }]; },
      buyReqs: function (s) { return [{ k: '评分≥60', v: s.total >= 60 }, { k: '主力净流入(含暗盘)>0', v: s.allInflow > 0 }, { k: '收盘位置≥85%', v: closePos(s) >= 0.85 }, { k: '量比1.2-2.5', v: s.volumeRatio >= 1.2 && s.volumeRatio <= 2.5 }]; }
    },
    weipanN: {
      mustHave: ['均线多头', '站上BOLL中轨', '站上熊线', '中线强势≥1', '无超跌', '站上多空线'],
      vetoReqs: function (s) { return [{ k: '触发评分红线', v: s.redFlag }, { k: '指标缺失', v: !s._ta }, { k: '现价<均价', v: s.avgPrice > 0 && s.price < s.avgPrice }]; },
      buyReqs: function (s) { const t = s._ta; return [{ k: '评分≥60', v: s.total >= 60 }, { k: '指标可用', v: !!t }, { k: '中线强势≥2', v: !!t && t.qs >= 2 }, { k: '主力净流入(含暗盘)>0', v: s.allInflow > 0 }]; }
    },
    weipanG: {
      mustHave: ['涨幅2-6%', '量比1.2-2.5', '现价>均价', '主力净流入(含暗盘)>0', '收盘近最高'],
      vetoReqs: function (s) { return [{ k: '触发评分红线', v: s.redFlag }, { k: '涨幅<0', v: s.realChange < 0 }, { k: '现价<均价', v: s.price < s.avgPrice }]; },
      buyReqs: function (s) { return [{ k: '评分≥60', v: s.total >= 60 }, { k: '主力净流入(含暗盘)>0', v: s.allInflow > 0 }, { k: '收盘位置≥85%', v: closePos(s) >= 0.85 }, { k: '量比1.2-2.5', v: s.volumeRatio >= 1.2 && s.volumeRatio <= 2.5 }]; }
    },
    dixi: {
      mustHave: ['昨日涨停', '低开-2~-6%', '站上均价', '主力净流入(含暗盘)>0', '小单净流出'],
      vetoReqs: function (s) { return [{ k: '触发评分红线', v: s.redFlag }, { k: '评分<45', v: s.total < 45 }, { k: '主力净流出(含暗盘)', v: s.allInflow < 0 }]; },
      buyReqs: function (s) { return [{ k: '评分≥60', v: s.total >= 60 }, { k: '评级S/A', v: isLevelSA(s) }, { k: '主力净流入(含暗盘)>0', v: s.allInflow > 0 }, { k: '小单净流出', v: smallInflowRatio(s) <= 0 }, { k: '距最低≥1%', v: riseFromLow(s) >= 1 }, { k: '温度≥30', v: tempAtLeast(30) }]; }
    },
    dixi_dt: {
      mustHave: ['今日触及跌停', '跌停已撬开', '昨日涨停', '量比>1'],
      vetoReqs: function (s) { const ld = limDown(s.code, s.name, s.prevClose); return [{ k: '触发评分红线', v: s.redFlag }, { k: '评分<45', v: s.total < 45 }, { k: '未触及跌停', v: s.low > ld * 1.005 }]; },
      buyReqs: function (s) { const ld = limDown(s.code, s.name, s.prevClose); return [{ k: '评分≥60', v: s.total >= 60 }, { k: '评级S/A', v: isLevelSA(s) }, { k: '跌停已撬开', v: s.low <= ld * 1.005 }, { k: '高于跌停2%', v: s.price > ld * 1.02 }, { k: '量比>1', v: s.volumeRatio > 1 }, { k: '温度≥20', v: tempAtLeast(20) }]; }
    }
  };
  function getBuyStatus(s, mode) {
    const cfg = BUY_LOGIC[mode];
    if (!cfg) return { status: 'unknown', label: '--', vetoes: [], reqs: [] };
    const vetoes = cfg.vetoReqs(s);
    const reqs = cfg.buyReqs(s);
    const hit = vetoes.filter(function (x) { return x.v; });
    if (hit.length) return { status: 'reject', label: '不买', vetoes: vetoes, reqs: reqs };
    if (reqs.every(function (x) { return x.v; })) return { status: 'buy', label: '可买入', vetoes: vetoes, reqs: reqs };
    return { status: 'wait', label: '观望', vetoes: vetoes, reqs: reqs };
  }
  function getTradeAdvice(s, mode) {
    const cfg = TRADE_ADVICE[mode];
    if (!cfg) return null;
    const buy = s.price;
    let tp1 = buy * (1 + cfg.tp1Pct / 100), tp2 = buy * (1 + cfg.tp2Pct / 100), stop = buy * (1 - cfg.stopPct / 100);
    if (mode === 'dixi') { tp1 = Math.min(s.prevClose * 1.02, buy * 1.05); tp2 = Math.max(s.prevClose * 1.05, buy * 1.08); stop = Math.min(s.low * 0.995, buy * 0.97); }
    else if (mode === 'dixi_dt') { const ld = limDown(s.code, s.name, s.prevClose); tp1 = s.prevClose; tp2 = Math.min(limUp(s.code, s.name, s.prevClose), s.prevClose * 1.05); stop = Math.max(ld * 0.995, buy * 0.96); }
    else if (mode === 'huidiao') { stop = Math.min(s.avgPrice * 0.98, s.low * 0.99); }
    return { buy: buy, tp1: tp1, tp2: tp2, stop: stop, tp1Pct: ((tp1 - buy) / buy * 100).toFixed(1), tp2Pct: ((tp2 - buy) / buy * 100).toFixed(1), stopPct: ((buy - stop) / buy * 100).toFixed(1), buyNote: cfg.buyNote, timeTag: cfg.timeTag };
  }
  function checkBuyWindow(mode) {
    const cfg = BUY_TIME[mode];
    if (!cfg) return { inWindow: false, urgent: false, remainSec: 0 };
    const b = getBJDate();
    const curSec = b.getHours() * 3600 + b.getMinutes() * 60 + b.getSeconds();
    const parseT = function (t) { const p = t.split(':'); return parseInt(p[0], 10) * 3600 + parseInt(p[1], 10) * 60 + (p[2] ? parseInt(p[2], 10) : 0); };
    const ws = parseT(cfg.window.split(' - ')[0]), we = parseT(cfg.deadline);
    const inWindow = curSec >= ws && curSec <= we;
    return { inWindow: inWindow, urgent: inWindow && (we - curSec) <= 60, remainSec: inWindow ? we - curSec : 0 };
  }
  function getFundStrength(s) {
    const mvY = s.circulationMV * 1e8;
    if (mvY <= 0) return { level: 'none', label: '--', tone: '' };
    const mainR = s.allInflow / mvY * 100;
    if (mainR >= 0.5) return { level: 'strong', label: '主力强流入', tone: 'up' };
    if (mainR >= 0.1) return { level: 'mid', label: '主力流入', tone: 'warn' };
    if (mainR > -0.1) return { level: 'flat', label: '资金平衡', tone: '' };
    if (mainR > -0.5) return { level: 'out', label: '主力流出', tone: 'down' };
    return { level: 'strongout', label: '主力大流出', tone: 'down' };
  }

  /* ================= 涨停原因 ================= */
  const SECTOR_REASON_MAP = { '半导体': '芯片国产替代', '电子元件': '消费电子/PCB', '光学光电子': '面板/LED', '软件开发': 'AI应用/信创', '计算机设备': '信创/算力', '互联网服务': 'AI应用', '通信设备': '算力/5G', '消费电子': '消费电子', '汽车零部件': '新能源车/智驾', '汽车整车': '汽车', '电池': '锂电池/固态电池', '光伏设备': '光伏/储能', '风电设备': '风电', '电力': '电力改革', '医疗服务': '创新药/医疗', '化学制药': '创新药', '生物制品': '生物医药', '中药': '中药', '证券': '券商旗手', '银行': '大金融', '保险': '保险', '房地产': '地产政策', '军工': '国防军工', '航天航空': '航天军工', '船舶制造': '船舶周期', '机器人': '人形机器人', '通用设备': '工业母机', '专用设备': '高端制造', '自动化设备': '自动化', '有色金属': '资源涨价', '煤炭': '能源', '石油行业': '油气', '钢铁': '钢铁重组', '化工': '化工涨价', '食品饮料': '消费复苏', '白酒': '白酒消费', '旅游酒店': '旅游复苏', '游戏': 'AI游戏', '传媒': '传媒/短剧', '教育': '教育政策', '农业': '粮食安全', '化肥': '农化', '养殖': '猪周期', '纺织服装': '出口/消费', '家用电器': '家电', '商业百货': '消费', '环保': '环保政策', '公用事业': '公用事业', '工程建设': '基建', '装修装饰': '地产链', '水泥建材': '基建', '塑料制品': '新材料', '橡胶制品': '轮胎', '电源设备': '电源', '电网设备': '电网', '电机': '电机', '仪器仪表': '仪器仪表', '珠宝首饰': '黄金珠宝' };
  function getZTReason(code, hybk) {
    const r = S.ztReasons[code];
    if (r && r.reason) return { text: r.reason, source: r._src === 'ths' ? 'ths' : 'api', zttj: r.zttj || '' };
    if (hybk && SECTOR_REASON_MAP[hybk]) return { text: SECTOR_REASON_MAP[hybk], source: 'sector', zttj: '' };
    return { text: hybk || '题材待确认', source: 'industry', zttj: '' };
  }

  /* ================= 行情合并 ================= */
  function mergeQuote(q, poolItem) {
    const price = parseFloat(q.f2) || 0, high = parseFloat(q.f15) || 0, low = parseFloat(q.f16) || 0;
    const open = parseFloat(q.f17) || 0, prevClose = parseFloat(q.f18) || 0;
    const volume = parseFloat(q.f5) || 0, amount = parseFloat(q.f6) || 0;
    const avgPrice = (amount > 0 && volume > 0) ? amount / (volume * 100) : price;
    const bidChange = (open > 0 && prevClose > 0) ? (open - prevClose) / prevClose * 100 : (parseFloat(q.f3) || 0);
    const fundDataMissing = (q._source === 'tencent' || q.f62 === null || q.f62 === undefined || q.f62 === '');
    const mainInflow = parseFloat(q.f62) || 0;
    const dk = S.darkMap ? S.darkMap[q.f12] : null;
    const darkInflow = (dk && dk[0]) ? dk[0] : 0;
    return {
      code: q.f12, name: q.f14, price: price, high: high, low: low, open: open, prevClose: prevClose, avgPrice: avgPrice, bidChange: bidChange,
      realChange: parseFloat(q.f3) || 0, circulationMV: (parseFloat(q.f21) || 0) / 1e8, turnover: parseFloat(q.f8) || 0, volumeRatio: parseFloat(q.f10) || 0,
      amount: amount, volume: volume, mainInflow: mainInflow, darkInflow: darkInflow, allInflow: mainInflow + darkInflow, superInflow: parseFloat(q.f66) || 0, bigInflow: parseFloat(q.f72) || 0, midInflow: parseFloat(q.f78) || 0, smallInflow: parseFloat(q.f84) || 0,
      industry: q.f100 || '', listingDate: q.f26, boardType: getBoardType(q.f12), rawQuote: q, _fundDataMissing: fundDataMissing,
      yesterdayLbc: poolItem ? (parseInt(poolItem.lbc, 10) || 0) : 0, yesterdayFund: poolItem ? (parseFloat(poolItem.fund) || 0) : 0,
      yesterdayFbt: poolItem ? (poolItem.fbt || '') : '', yesterdayZbc: poolItem ? (parseInt(poolItem.zbc, 10) || 0) : 0,
      yesterdayHs: poolItem ? (parseFloat(poolItem.hs) || 0) : 0, zttj: poolItem && poolItem.zttj ? poolItem.zttj : null
    };
  }
  function validateLimitUpStatus(item) {
    const q = S.quoteMap.get(item.c);
    if (!q) return { status: 'unknown', note: '无行情' };
    const price = parseFloat(q.f2) || 0, high = parseFloat(q.f15) || 0, prevClose = parseFloat(q.f18) || 0;
    if (prevClose <= 0) return { status: 'unknown', note: '无昨收' };
    const limitPct = getLimitPct(item.c, item.n), limitPrice = prevClose * (1 + limitPct / 100);
    const isStillLimitUp = price >= limitPrice * 0.995, hasTouched = high >= limitPrice * 0.995;
    if (!hasTouched) return { status: 'no_touch', note: '未触板' };
    if (!isStillLimitUp) return { status: 'broken', note: '已炸板' };
    return { status: 'sealed', note: '封板中' };
  }

  /* ================= 评分 ================= */
  function scoreYiJinEr(s) {
    let A = 0;
    const f = parseInt(s.yesterdayFbt, 10) || 999999, mvY = s.circulationMV * 1e8, fr = mvY > 0 ? s.yesterdayFund / mvY * 100 : 0;
    if (f > 0 && f <= 93500) A += 10; else if (f <= 100000) A += 8; else if (f <= 103000) A += 6; else if (f <= 133000) A += 3; else A += 1;
    if (fr >= 5) A += 15; else if (fr >= 3) A += 12; else if (fr >= 2) A += 9; else if (fr >= 1) A += 5; else A += 1;
    if (s.yesterdayZbc === 0) A += 10; else if (s.yesterdayZbc === 1) A += 5;
    let B = 0; const bid = s.bidChange;
    if (bid >= 5 && bid <= 7) B += 15; else if ((bid >= 4 && bid < 5) || (bid > 7 && bid <= 8)) B += 12; else if ((bid >= 3 && bid < 4) || (bid > 8 && bid <= 9)) B += 8; else if (bid > 9 && bid <= 9.5) B += 5; else B += 2;
    const ar = mvY > 0 ? s.amount / mvY * 100 : 0;
    if (ar >= 0.5) B += 12; else if (ar >= 0.3) B += 9; else if (ar >= 0.2) B += 6; else if (ar >= 0.1) B += 3; else B += 1;
    let C = 0;
    if (s.volumeRatio >= 3) C += 8; else if (s.volumeRatio >= 2) C += 6; else if (s.volumeRatio >= 1.5) C += 4; else if (s.volumeRatio >= 1) C += 2;
    if (s.turnover >= 0.5 && s.turnover <= 2) C += 7; else if (s.turnover <= 3) C += 5; else if (s.turnover <= 5) C += 3; else if (s.turnover > 0) C += 1;
    let D = 0;
    if (s.bidChange >= 5 && s.price > s.avgPrice) D += 5; else if (s.bidChange >= 3 && s.price > s.avgPrice) D += 3; else D += 1;
    let E = 0; const sc = getSectorLimitUpCount(s.industry);
    if (sc >= 3) E += 10; else if (sc >= 2) E += 7; else if (sc >= 1) E += 4;
    let total = (A + B + C + D + E) * getTempFactor() + getGoodNewsBonus(s) + getTodayLeaderBonus(s, 'yijiner') + get20cmBonus(s);
    s._todayPos = getCandidateTodayPosition(s); s._sectorPos = getSectorPosition(s);
    let red = false;
    if (s.bidChange < 0) { total = Math.min(total, 20); red = true; }
    if (s.volumeRatio < 0.5) { total = Math.min(total, 30); red = true; }
    if (s.yesterdayZbc >= 2) { total = Math.min(total, 40); red = true; }
    if (getActiveTemp() != null && getActiveTemp() < 30) { total = Math.min(total, 30); red = true; }
    return { total: Math.max(0, Math.min(100, Math.round(total))), redFlag: red, redReasons: red ? ['红线触发'] : [] };
  }
  function scoreErJinSan(s) {
    let A = 0;
    const f = parseInt(s.yesterdayFbt, 10) || 999999, mvY = s.circulationMV * 1e8, fr = mvY > 0 ? s.yesterdayFund / mvY * 100 : 0;
    if (f > 0 && f <= 100000) A += 8; else if (f <= 110000) A += 6; else if (f <= 133000) A += 3; else A += 1;
    if (fr >= 3) A += 12; else if (fr >= 2) A += 9; else if (fr >= 1) A += 6; else if (fr >= 0.5) A += 3; else A += 1;
    if (s.turnover <= 10) A += 10; else if (s.turnover <= 20) A += 7; else if (s.turnover <= 30) A += 4; else A += 1;
    let B = 0; const bid = s.bidChange;
    if (bid >= 6 && bid <= 8) B += 20; else if ((bid >= 5 && bid < 6) || (bid > 8 && bid <= 9)) B += 16; else if (bid >= 4 && bid < 5) B += 12; else if (bid > 9 && bid <= 9.8) B += 10; else if (bid >= 3.5) B += 8; else B += 3;
    const ar = mvY > 0 ? s.amount / mvY * 100 : 0;
    if (ar >= 0.5) B += 12; else if (ar >= 0.3) B += 9; else if (ar >= 0.2) B += 6; else if (ar >= 0.1) B += 3; else B += 1;
    let C = 0;
    if (s.volumeRatio >= 3) C += 8; else if (s.volumeRatio >= 2) C += 6; else if (s.volumeRatio >= 1.5) C += 4; else if (s.volumeRatio >= 1) C += 2;
    if (s.turnover >= 1 && s.turnover <= 2) C += 7; else if (s.turnover <= 3) C += 5; else if (s.turnover > 0) C += 2;
    let D = 0; const sc = getSectorLimitUpCount(s.industry);
    if (sc >= 3) D += 13; else if (sc >= 2) D += 9; else if (sc >= 1) D += 5;
    let total = (A + B + C + D) * getTempFactor() + getGoodNewsBonus(s) + getTodayLeaderBonus(s, 'erjinsan') + get20cmBonus(s);
    s._todayPos = getCandidateTodayPosition(s); s._sectorPos = getSectorPosition(s);
    let red = false;
    if (getActiveTemp() != null && getActiveTemp() < 40) { total -= 10; red = true; }
    if (bid > 9.8) { total = Math.min(total, 45); red = true; }
    if (s.volumeRatio < 0.5) { total = Math.min(total, 30); red = true; }
    if (bid < 2) { total = Math.min(total, 30); red = true; }
    return { total: Math.max(0, Math.min(100, Math.round(total))), redFlag: red, redReasons: red ? ['红线触发'] : [] };
  }
  function scoreHuiDiao(s) {
    const h = S.ztHistory.get(s.code) || [];
    let rd = 999; if (h.length) rd = tradingDaysAgo(h[0].date);
    let A = 0; if (h.length >= 2) A += 10; else if (h.length >= 1) A += 7;
    if (rd === 1) A += 8; else if (rd === 2) A += 6; else if (rd <= 3) A += 4; else if (rd <= 7) A += 2;
    let B = 0; if (rd >= 1 && rd <= 2) B += 8; else if (rd === 3) B += 6; else if (rd <= 5) B += 4; else if (rd <= 7) B += 2;
    if (s.volumeRatio >= 1 && s.volumeRatio <= 2.5) B += 7; else if (s.volumeRatio < 1) B += 4;
    if (s.realChange >= 3 && s.realChange <= 8) B += 6; else if (s.realChange > 8) B += 4;
    let C = 0; if (s.price > s.prevClose * 1.03) C += 15; else if (s.price > s.prevClose) C += 10; else if (s.price > s.prevClose * 0.99) C += 3;
    const chg = s.realChange, lp = getLimitPct(s.code, s.name);
    if (chg >= lp - 0.3) C += 15; else if (chg >= lp * 0.7) C += 13; else if (chg >= lp * 0.5) C += 10; else if (chg >= 3) C += 6; else C += 2;
    if (s.volumeRatio >= 2.5) C += 15; else if (s.volumeRatio >= 2) C += 12; else if (s.volumeRatio >= 1.5) C += 8; else if (s.volumeRatio >= 1) C += 3;
    let D = 0; if (s.price > s.avgPrice) D += 4; if (s.price > s.open) D += 4;
    let E = 0; const sc = getSectorLimitUpCount(s.industry); if (sc >= 2) E += 8; else if (sc >= 1) E += 5;
    let total = A + B + C + D + E + getGoodNewsBonus(s);
    let red = false;
    if (s.realChange < 0) { total = 0; red = true; }
    if (s.volumeRatio < 1) { total = Math.min(total, 30); red = true; }
    if (rd < 1 || rd > 7) { total = Math.min(total, 40); red = true; }
    return { total: Math.max(0, Math.min(100, Math.round(total))), redFlag: red, redReasons: red ? ['红线触发'] : [] };
  }
  function scoreWeiPan(s) {
    let A = 0; const ch = s.realChange;
    if (ch >= 2 && ch <= 6) A += 30; else if ((ch >= 1 && ch < 2) || (ch > 6 && ch <= 7)) A += 20; else if (ch >= 0) A += 10; else A += 2;
    let B = 0; const aa = s.avgPrice > 0 ? (s.price - s.avgPrice) / s.avgPrice * 100 : 0;
    if (aa > 0 && aa <= 2) B += 15; else if (aa > 2 && aa <= 3) B += 10; else if (aa > 0) B += 5;
    const pos = (s.high > s.low) ? (s.price - s.low) / (s.high - s.low) : 0.5;
    if (pos >= 0.95) B += 15; else if (pos >= 0.85) B += 10; else if (pos >= 0.7) B += 5;
    const sh = s.high > 0 ? (s.high - s.price) / s.high * 100 : 0;
    if (sh <= 1) B += 10; else if (sh <= 2) B += 5;
    let C = 0; const lb = s.volumeRatio;
    if (lb >= 1.2 && lb <= 2.5) C += 15; else if ((lb >= 1 && lb < 1.2) || (lb > 2.5 && lb <= 3)) C += 10; else if (lb > 0) C += 2;
    const t = s.turnover;
    if (t >= 3 && t <= 10) C += 10; else if (t >= 1 && t < 3) C += 5; else if (t > 0) C += 1;
    let D = 0; const mvY = s.circulationMV * 1e8;
    if (s._fundDataMissing) D = 10;
    else {
      const ir = mvY > 0 ? s.allInflow / mvY * 100 : 0;
      if (ir >= 0.5) D += 15; else if (ir >= 0.1) D += 10; else if (ir >= 0) D += 5;
    }
    let E = 0; const sc = getSectorLimitUpCount(s.industry);
    if (sc >= 3) E += 10; else if (sc >= 2) E += 7; else if (sc >= 1) E += 4;
    let total = A + B + C + D + E + getGoodNewsBonus(s);
    let red = false;
    if (s.realChange < 0 || s.realChange > 8) { total = 0; red = true; }
    if (pos < 0.6) { total = Math.min(total, 30); red = true; }
    if (lb > 5) { total = Math.min(total, 40); red = true; }
    if (s.price < s.avgPrice) { total = 0; red = true; }
    return { total: Math.max(0, Math.min(100, Math.round(total))), redFlag: red, redReasons: red ? ['红线触发'] : [] };
  }
  /* 尾盘N · 趋势共振评分（100 分）
   * 入选池已满足五条件，评分用于在池内排序：
   * A 趋势强度 30（均线发散度 + 多空线斜率）· B 主力状态 25（中线强势）· C 位置 20（距21日高 + 相对多空线）
   * D 量能 15（量比 + 换手）· E 资金/板块 10（主力净流入占比 + 板块涨停数） */
  function scoreWeiPanN(s) {
    const t = s._ta;
    if (!t) return { total: 0, redFlag: true, redReasons: ['指标缺失'] };
    let A = 0;
    const spread = t.ma20 > 0 ? (t.ma5 / t.ma20 - 1) * 100 : 0;
    if (spread >= 4) A += 15; else if (spread >= 2.5) A += 12; else if (spread >= 1.5) A += 9; else if (spread >= 0.8) A += 6; else A += 3;
    const slope = t.dkPrev > 0 ? (t.dk / t.dkPrev - 1) * 100 : 0;
    if (slope >= 1) A += 15; else if (slope >= 0.5) A += 12; else if (slope >= 0.2) A += 8; else if (slope > 0) A += 4; else A += 1;
    let B = 0;
    if (t.qs >= 8) B += 25; else if (t.qs >= 5) B += 21; else if (t.qs >= 3) B += 17; else if (t.qs >= 2) B += 13; else B += 8;
    let C = 0;
    const nearHigh = t.hhv21 > 0 ? s.price / t.hhv21 : 0;
    if (nearHigh >= 0.99) C += 12; else if (nearHigh >= 0.96) C += 9; else if (nearHigh >= 0.93) C += 6; else C += 3;
    const dkDev = t.dk > 0 ? (s.price / t.dk - 1) * 100 : 0;
    if (dkDev > 0 && dkDev <= 2) C += 8; else if (dkDev > 2 && dkDev <= 5) C += 6; else if (dkDev > 5) C += 3;
    let D = 0; const lb = s.volumeRatio, to = s.turnover;
    if (lb >= 1.2 && lb <= 2.5) D += 10; else if (lb >= 1 && lb < 1.2) D += 7; else if (lb > 2.5 && lb <= 4) D += 6; else if (lb > 0) D += 3;
    if (to >= 3 && to <= 10) D += 5; else if (to >= 1 && to < 3) D += 3; else if (to > 10 && to <= 15) D += 2;
    let E = 0; const mvY = s.circulationMV * 1e8;
    if (!s._fundDataMissing) {
      const ir = mvY > 0 ? s.allInflow / mvY * 100 : 0;
      if (ir >= 0.5) E += 6; else if (ir >= 0.1) E += 4; else if (ir >= 0) E += 2;
    }
    const sc = getSectorLimitUpCount(s.industry);
    if (sc >= 3) E += 4; else if (sc >= 2) E += 3; else if (sc >= 1) E += 1;
    let total = A + B + C + D + E;
    let red = false;
    if (lb > 5) { total = Math.min(total, 40); red = true; }
    if (s.realChange > 9.5) { total = Math.min(total, 45); red = true; }
    if (s.avgPrice > 0 && s.price < s.avgPrice) { total = 0; red = true; }
    if (getActiveTemp() != null && getActiveTemp() < 20) { total = Math.min(total, 30); red = true; }
    if (!s._fundDataMissing && mvY > 0 && s.allInflow / mvY * 100 < -0.5) { total = Math.min(total, 40); red = true; }
    return { total: Math.max(0, Math.min(100, Math.round(total))), redFlag: red, redReasons: red ? ['红线触发'] : [] };
  }
  function lastZTYesterday(code) {
    const h = S.ztHistory.get(code) || [];
    for (let i = 0; i < h.length; i++) { if (tradingDaysAgo(h[i].date) === 1) return h[i]; }
    return null;
  }
  function scoreDiXi(s) {
    const h = S.ztHistory.get(s.code) || [];
    const lastZT = lastZTYesterday(s.code);
    const mvY = s.circulationMV * 1e8;
    let A = 0;
    if (lastZT && lastZT.lbc >= 1) { A += 15; const fr = mvY > 0 ? lastZT.fund / mvY * 100 : 0; if (fr >= 2) A += 5; if (lastZT.zbc === 0) A += 5; }
    else { let r3 = false; for (let i = 0; i < h.length; i++) { const d = tradingDaysAgo(h[i].date); if (d >= 1 && d <= 3) { r3 = true; break; } } if (r3) A += 8; }
    let B = 0; const oc = s.prevClose > 0 ? (s.open - s.prevClose) / s.prevClose * 100 : 0;
    if (oc >= -5 && oc <= -3) B += 22; else if ((oc >= -6 && oc < -5) || (oc >= -3 && oc < -2)) B += 15; else if (oc >= -2 && oc < -1) B += 8; else if (oc >= -7 && oc < -6) B += 5; else B += 2;
    let C = 0; const fo = s.open > 0 ? (s.price - s.open) / s.open * 100 : 0, fl = s.low > 0 ? (s.price - s.low) / s.low * 100 : 0;
    if (fo >= 0.5) C += 6; else if (fo >= 0) C += 4; else if (fo >= -0.5) C += 2;
    if (s.avgPrice > 0 && s.price > s.avgPrice) C += 6; else if (s.avgPrice > 0 && s.price > s.avgPrice * 0.99) C += 3;
    if (fl >= 1.5) C += 6; else if (fl >= 0.8) C += 3; else if (fl >= 0.3) C += 1;
    let D = 0; const lb = s.volumeRatio;
    if (lb >= 0.8 && lb <= 1.5) D += 10; else if (lb > 1.5 && lb <= 2) D += 7; else if (lb < 0.8 && lb > 0) D += 5; else if (lb <= 2.5) D += 3;
    let E = 0; const sc = getSectorLimitUpCount(s.industry); if (sc >= 1) E += 5;
    if (s.circulationMV >= 20 && s.circulationMV <= 150) E += 5; else if (s.circulationMV <= 200) E += 2;
    let F = 0;
    if (s._fundDataMissing) F = 7.5;
    else {
      const mainR = mvY > 0 ? s.allInflow / mvY * 100 : 0, smallR = mvY > 0 ? s.smallInflow / mvY * 100 : 0;
      if (mainR >= 1) F += 7.5; else if (mainR >= 0.5) F += 6; else if (mainR >= 0.2) F += 4.5; else if (mainR >= 0) F += 3;
      const bigTotal = s.superInflow + s.bigInflow; if (bigTotal > 0) F += 4; else if (bigTotal === 0) F += 1.5;
      if (smallR <= -0.3) F += 3.5; else if (smallR <= -0.1) F += 3; else if (smallR <= 0) F += 1.5;
    }
    let total = (A + B + C + D + E + F) * getTempFactor() + getGoodNewsBonus(s);
    let red = false;
    if (!s._fundDataMissing) { if (s.allInflow < 0 && s.smallInflow > 0 && Math.abs(s.smallInflow) > Math.abs(s.allInflow) * 0.5) { total = 0; red = true; } }
    if (oc < -7) { total = 0; red = true; }
    if (s.realChange < -9.5) { total = 0; red = true; }
    if (lb > 3) { total = 0; red = true; }
    if (s.turnover > 25) { total = 0; red = true; }
    if (s.price < s.avgPrice * 0.98) { total = Math.min(total, 40); red = true; }
    if (!lastZT) { total = Math.min(total, 40); red = true; }
    if (getActiveTemp() != null && getActiveTemp() < 20) { total = Math.min(total, 30); red = true; }
    return { total: Math.max(0, Math.min(100, Math.round(total))), redFlag: red, redReasons: red ? ['红线触发'] : [] };
  }
  function scoreDiXiDT(s) {
    const lastZT = lastZTYesterday(s.code);
    const ld = limDown(s.code, s.name, s.prevClose), mvY = s.circulationMV * 1e8;
    let A = 0;
    if (lastZT && lastZT.lbc >= 1) { A += 20; const fr = mvY > 0 ? lastZT.fund / mvY * 100 : 0; if (fr >= 2) A += 5; if (lastZT.zbc === 0) A += 5; }
    let B = 0; if (s.price > ld * 1.005) B += 10;
    const flD = ld > 0 ? (s.price - ld) / ld * 100 : 0;
    if (flD >= 3) B += 15; else if (flD >= 1) B += 10; else if (flD >= 0.3) B += 5;
    let C = 0; if (s.price > s.avgPrice) C += 10; else if (s.price > s.avgPrice * 0.98) C += 5;
    const fl = s.low > 0 ? (s.price - s.low) / s.low * 100 : 0;
    if (fl >= 2) C += 10; else if (fl >= 1) C += 7; else if (fl >= 0.5) C += 4;
    let D = 0; const lb = s.volumeRatio;
    if (lb >= 1.5 && lb <= 4) D += 10; else if (lb > 4) D += 5; else if (lb >= 1) D += 7; else D += 3;
    let E = 0; const sc = getSectorLimitUpCount(s.industry); if (sc >= 1) E += 5;
    if (s.circulationMV >= 20 && s.circulationMV <= 150) E += 5; else if (s.circulationMV <= 200) E += 2;
    let total = (A + B + C + D + E) * getTempFactor() + getGoodNewsBonus(s);
    let red = false;
    const opened = s.low <= ld * 1.005 && s.price > ld * 1.02;
    if (!opened) { total = 0; red = true; }
    if (lb < 0.5) { total = Math.min(total, 30); red = true; }
    if (!lastZT) { total = Math.min(total, 40); red = true; }
    if (getActiveTemp() != null && getActiveTemp() < 20) { total = Math.min(total, 20); red = true; }
    return { total: Math.max(0, Math.min(100, Math.round(total))), redFlag: red, redReasons: red ? ['红线触发'] : [] };
  }

  /* ================= 确定性核验 ================= */
  function getCertainty(s, mode) {
    let checks = [];
    const temp = getActiveTemp();
    if (mode === 'yijiner') {
      const f = parseInt(s.yesterdayFbt, 10) || 999999, mvY = s.circulationMV * 1e8, fr = mvY > 0 ? s.yesterdayFund / mvY * 100 : 0, rb = s.amount / (s.yesterdayFund || 1);
      checks = [
        { k: '封板≤10:00', v: f > 0 && f <= 100000 }, { k: '零炸板', v: s.yesterdayZbc === 0 }, { k: '封单≥3%', v: fr >= 3 }, { k: '竞价5-8%', v: s.bidChange >= 5 && s.bidChange <= 8 },
        { k: '量比≥1.5', v: s.volumeRatio >= 1.5 }, { k: '换手0.5-3%', v: s.turnover >= 0.5 && s.turnover <= 3 }, { k: '竞价/封单≥0.5', v: rb >= 0.5 }, { k: '温度≥40', v: temp != null && temp >= 40 }
      ];
    } else if (mode === 'erjinsan') {
      const f = parseInt(s.yesterdayFbt, 10) || 999999, mvY = s.circulationMV * 1e8, fr = mvY > 0 ? s.yesterdayFund / mvY * 100 : 0, rb = s.amount / (s.yesterdayFund || 1);
      checks = [
        { k: '封板≤10:00', v: f > 0 && f <= 100000 }, { k: '零炸板', v: s.yesterdayZbc === 0 }, { k: '封单≥2%', v: fr >= 2 }, { k: '昨换手≤20%', v: s.turnover <= 20 },
        { k: '竞价≥4%', v: s.bidChange >= 4 }, { k: '量比≥1.5', v: s.volumeRatio >= 1.5 }, { k: '竞价/封单≥0.7', v: rb >= 0.7 }, { k: '温度≥40', v: temp != null && temp >= 40 }
      ];
    } else if (mode === 'huidiao') {
      const h = S.ztHistory.get(s.code) || [];
      let rd = 999; if (h.length) rd = tradingDaysAgo(h[0].date);
      const lp = getLimitPct(s.code, s.name), isLU = s.realChange >= lp - 0.3;
      checks = [
        { k: '近7日涨停', v: h.length > 0 }, { k: '距今1-7日', v: rd >= 1 && rd <= 7 }, { k: '突破昨收', v: s.price > s.prevClose }, { k: '量比≥1.5', v: s.volumeRatio >= 1.5 },
        { k: '站上均价', v: s.price > s.avgPrice }, { k: '今日未涨停', v: !isLU }, { k: '涨幅≥3%', v: s.realChange >= 3 }, { k: '温度≥40', v: temp != null && temp >= 40 }
      ];
    } else if (mode === 'weipan' || mode === 'weipanG') {
      const aa = s.avgPrice > 0 ? (s.price - s.avgPrice) / s.avgPrice * 100 : 0;
      const pos = (s.high > s.low) ? (s.price - s.low) / (s.high - s.low) : 0.5;
      const mvY = s.circulationMV * 1e8, ir = mvY > 0 ? s.allInflow / mvY * 100 : 0;
      const sh = s.high > 0 ? (s.high - s.price) / s.high * 100 : 0;
      checks = [
        { k: '涨幅2-6%', v: s.realChange >= 2 && s.realChange <= 6 }, { k: '量比1.2-2.5', v: s.volumeRatio >= 1.2 && s.volumeRatio <= 2.5 }, { k: '换手3-10%', v: s.turnover >= 3 && s.turnover <= 10 },
        { k: '现价>均价', v: aa > 0 }, { k: '主力流入(含暗盘)>0', v: ir > 0 }, { k: '收盘位置≥85%', v: pos >= 0.85 }, { k: '距高点<2%', v: sh <= 2 }, { k: '温度≥40', v: temp != null && temp >= 40 }
      ];
    } else if (mode === 'weipanN') {
      const t = s._ta || null;
      const ck = (t && TA) ? TA.checks(t) : { ma: false, boll: false, xiong: false, qs: false, dd: false, zd: false, dk: false };
      checks = [
        { k: '均线多头', v: ck.ma }, { k: '站上BOLL中轨', v: ck.boll }, { k: '站上熊线', v: ck.xiong }, { k: '中线强势≥1', v: ck.qs },
        { k: '短线超跌=0', v: ck.dd }, { k: '中线超跌=0', v: ck.zd }, { k: '站上多空线', v: ck.dk }, { k: '强势加速≥3', v: !!(t && t.qs >= 3) },
        { k: '量比≥1.2', v: s.volumeRatio >= 1.2 }, { k: '温度≥40', v: temp != null && temp >= 40 }
      ];
    } else if (mode === 'dixi') {
      const lastZT = lastZTYesterday(s.code);
      const oc = s.prevClose > 0 ? (s.open - s.prevClose) / s.prevClose * 100 : 0;
      const fo = s.open > 0 ? (s.price - s.open) / s.open * 100 : 0;
      const fl = s.low > 0 ? (s.price - s.low) / s.low * 100 : 0;
      const mvY = s.circulationMV * 1e8, smallR = mvY > 0 ? (s.smallInflow / mvY * 100) : 0;
      checks = [
        { k: '昨日涨停', v: !!(lastZT && lastZT.lbc >= 1) }, { k: '低开-2~-6%', v: oc >= -6 && oc <= -2 }, { k: '现价≥开盘', v: fo >= 0 }, { k: '距最低>1%', v: fl >= 1 },
        { k: '现价>均价', v: s.avgPrice > 0 && s.price > s.avgPrice }, { k: '量比0.8-2', v: s.volumeRatio >= 0.8 && s.volumeRatio <= 2 }, { k: '主力净流入(含暗盘)>0', v: s.allInflow > 0 }, { k: '小单净流出', v: smallR <= 0 }, { k: '温度≥30', v: temp != null && temp >= 30 }
      ];
    } else {
      const lastZT = lastZTYesterday(s.code);
      const ld = limDown(s.code, s.name, s.prevClose);
      const opened = s.low <= ld * 1.005 && s.price > ld * 1.02;
      const fl = s.low > 0 ? (s.price - s.low) / s.low * 100 : 0;
      checks = [
        { k: '触及跌停', v: s.low <= ld * 1.005 }, { k: '跌停已撬开', v: opened }, { k: '高于跌停2%', v: s.price > ld * 1.02 }, { k: '昨日涨停', v: !!(lastZT && lastZT.lbc >= 1) },
        { k: '量比>1', v: s.volumeRatio > 1 }, { k: '现价>均价', v: s.price > s.avgPrice }, { k: '距最低>1%', v: fl >= 1 }, { k: '温度≥20', v: temp != null && temp >= 20 }
      ];
    }
    const pass = checks.filter(function (c) { return c.v; }).length, total = checks.length;
    let level;
    if (s.redFlag || pass <= total - 3) level = 'C';
    else if (pass === total) level = 'S';
    else if (pass === total - 1) level = 'A';
    else level = 'B';
    return { level: level, pass: pass, total: total, checks: checks };
  }

  /* ================= 核心计算 ================= */
  function computeMode(mode, filters, board) {
    const cfg = MODE_CONFIG[mode];
    const F = filters || {};
    const funnel = [];
    let merged = [], pending = [];
    /* 筛选口径与原版逐字一致（原版读 DOM 输入，空值/0 回落到默认值的语义也一并保留） */
    const bMin = parseFloat(F.bidMin) || 0, bMax = parseFloat(F.bidMax) || 20;
    const cMin2 = parseFloat(F.chgMin) || -99, cMax2 = parseFloat(F.chgMax) || 99;
    const mvMin = parseFloat(F.mvMin) || 0, mvMax = parseFloat(F.mvMax) || 9999;
    const vrMin = parseFloat(F.vrMin) || 0, vrMax = parseFloat(F.vrMax) || 999;
    const toMin = parseFloat(F.toMin) || 0, toMax = parseFloat(F.toMax) || 999;
    const prMin = parseFloat(F.prMin) || 0, prMax = parseFloat(F.prMax) || 99999;
    function passCommon(s) {
      if (mode === 'yijiner' || mode === 'erjinsan') {
        if (s.bidChange < bMin || s.bidChange > bMax) return false;
      } else {
        if (s.realChange < cMin2 || s.realChange > cMax2) return false;
      }
      if (s.circulationMV > 0 && (s.circulationMV < mvMin || s.circulationMV > mvMax)) return false;
      if (s.volumeRatio < vrMin || s.volumeRatio > vrMax) return false;
      if (s.turnover < toMin || s.turnover > toMax) return false;
      if (s.price < prMin || s.price > prMax) return false;
      if (board === 'main' && !isMainBoard(s.code)) return false;
      if (board === 'gem' && !isGemBoard(s.code)) return false;
      if (F.filterAvg && s.avgPrice > 0 && s.price < s.avgPrice) return false;
      if (F.filterNew) { const d = getListingDays(s.listingDate); if (d !== null && d < 60) return false; }
      if ((mode === 'weipan' || mode === 'weipanN' || mode === 'weipanG') && F.filterInflow && s.allInflow <= 0) return false;
      return true;
    }
    if (mode === 'yijiner' || mode === 'erjinsan') {
      const base = S.latestZTPool.filter(function (item) { return (parseInt(item.lbc, 10) || 0) === cfg.lbc && isMainBoard(item.c) && !isST(item.n); });
      funnel.push({ n: base.length, l: '昨日' + cfg.lbc + '板' });
      const noY = base.filter(function (item) { const f = parseInt(item.fbt, 10) || 0; return !(f > 0 && f <= 92500); });
      funnel.push({ n: noY.length, l: '剔一字' });
      let qm = S.quoteMap;
      if (S.snapActive) {
        if (!S.snapQuoteMap) {
          const snap = loadSnapshotIfToday();
          if (snap && snap.quotes) {
            S.snapQuoteMap = new Map();
            S.quotes.forEach(function (q) { const f = snap.quotes[q.f12]; if (f) S.snapQuoteMap.set(q.f12, Object.assign({}, q, f)); });
          }
        }
        if (S.snapQuoteMap) qm = S.snapQuoteMap;
      }
      merged = noY.map(function (item) { const q = qm.get(item.c); if (!q) return null; const m = mergeQuote(q, item); return m.price > 0 ? m : null; }).filter(Boolean);
      funnel.push({ n: merged.length, l: '行情匹配' });
      merged = merged.filter(function (m) { return m.open > 0 && m.prevClose > 0; });
      funnel.push({ n: merged.length, l: '竞价有效' });
    } else if (mode === 'huidiao') {
      const cands = [];
      S.ztHistory.forEach(function (h, code) {
        if (!isTradableBoard(code)) return;
        const q = S.quoteMap.get(code); if (!q) return; if (isST(q.f14)) return; if (isLimitUp(q)) return;
        const m = mergeQuote(q, null); if (m.price <= 0 || m.realChange < 3) return;
        if (!h.length) return;
        const rd = tradingDaysAgo(h[0].date); if (rd < 1 || rd > 7) return;
        cands.push(m);
      });
      funnel.push({ n: cands.length, l: '回调+启动' });
      merged = cands;
    } else if (mode === 'weipan' || mode === 'weipanN' || mode === 'weipanG') {
      const base = S.quotes.map(function (q) { return mergeQuote(q, null); }).filter(function (s) {
        if (!isTradableBoard(s.code)) return false; if (isST(s.name)) return false;
        if (!s.price || s.price <= 0) return false; if (!s.volume || s.volume <= 0) return false; return true;
      });
      funnel.push({ n: base.length, l: '有效行情' });
      let cMin = parseFloat(F.chgMin); let cMax = parseFloat(F.chgMax);
      if (isNaN(cMin)) cMin = -3; if (isNaN(cMax)) cMax = 7;
      const chgFiltered = base.filter(function (s) { return s.realChange >= cMin && s.realChange <= cMax; });
      funnel.push({ n: chgFiltered.length, l: '涨幅' + cMin + '~' + cMax + '%' });
      merged = chgFiltered.filter(function (s) { if (!s.circulationMV || s.circulationMV <= 0) return true; return s.circulationMV >= mvMin && s.circulationMV <= mvMax; });
      funnel.push({ n: merged.length, l: '市值' + mvMin + '-' + mvMax + '亿' });
      if (mode === 'weipanN' || mode === 'weipanG') {
        /* 先过通用筛选，只对可能入选的股票拉日线指标；指标缺失的进 pending 由界面层异步同步 */
        const cands = merged.filter(passCommon);
        const withTA = [], noTA = [];
        cands.forEach(function (s) {
          const t = S.taMap[s.code];
          if (t === undefined) noTA.push(s);
          else if (t && TA.pass(t)) withTA.push(s);
        });
        merged = withTA;
        pending = noTA.map(function (s) { return s.code; });
        funnel.push({ n: withTA.length, l: '指标共振' });
      }
    } else if (mode === 'dixi') {
      const cands = [];
      S.quotes.forEach(function (q) {
        const code = q.f12; if (!isTradableBoard(code) || isST(q.f14)) return;
        const m = mergeQuote(q, null); if (m.price <= 0 || m.realChange > 0.5 || m.realChange < -9) return;
        const h = S.ztHistory.get(code) || []; let has = false;
        for (let i = 0; i < h.length; i++) { const d = tradingDaysAgo(h[i].date); if (d >= 1 && d <= 3) { has = true; break; } }
        if (!has) return;
        cands.push(m);
      });
      funnel.push({ n: cands.length, l: '绿盘+资金' });
      merged = cands;
    } else {
      const cands = [];
      S.quotes.forEach(function (q) {
        const code = q.f12; if (!isTradableBoard(code) || isST(q.f14)) return;
        const m = mergeQuote(q, null); if (m.price <= 0) return;
        const ld = limDown(code, q.f14, m.prevClose); if (ld <= 0) return;
        if (m.low > ld * 1.005) return; if (m.price > ld * 1.15) return;
        const h = S.ztHistory.get(code) || []; let has = false;
        for (let i = 0; i < h.length; i++) { const d = tradingDaysAgo(h[i].date); if (d >= 1 && d <= 3) { has = true; break; } }
        if (!has) return;
        cands.push(m);
      });
      funnel.push({ n: cands.length, l: '跌停+资金' });
      merged = cands;
    }

    const scored = merged.map(function (s) {
      let sc;
      if (mode === 'yijiner') sc = scoreYiJinEr(s);
      else if (mode === 'erjinsan') sc = scoreErJinSan(s);
      else if (mode === 'huidiao') sc = scoreHuiDiao(s);
      else if (mode === 'weipan') sc = scoreWeiPan(s);
      else if (mode === 'weipanG') { s._ta = S.taMap[s.code] || null; sc = scoreWeiPan(s); }
      else if (mode === 'weipanN') { s._ta = S.taMap[s.code] || null; sc = scoreWeiPanN(s); }
      else if (mode === 'dixi') sc = scoreDiXi(s);
      else sc = scoreDiXiDT(s);
      return Object.assign({}, s, sc);
    });
    scored.forEach(function (s) {
      s.certainty = getCertainty(s, mode);
      s._buyStatus = getBuyStatus(s, mode);
      s._tradeAdvice = getTradeAdvice(s, mode);
      s._fundStrength = getFundStrength(s);
    });
    funnel.push({ n: scored.length, l: '评分完成' });

    let result = scored.filter(passCommon);
    funnel.push({ n: result.length, l: '筛选后' });
    if (F.certOnly) {
      result = result.filter(function (s) { return s.certainty.level === 'S' || s.certainty.level === 'A'; });
      funnel.push({ n: result.length, l: 'S/A级' });
    }
    result.sort(function (a, b) { return b.total - a.total; });
    return { stocks: result, funnel: funnel, pending: pending };
  }

  /* ================= 明日一进二预选 ================= */
  function computeTomorrowScore(item) {
    const fbt = parseInt(item.fbt, 10) || 999999;
    let score = 0;
    if (fbt <= 93000) score += 35; else if (fbt <= 93500) score += 30; else if (fbt <= 94000) score += 25; else if (fbt <= 100000) score += 20; else if (fbt <= 103000) score += 15; else if (fbt <= 110000) score += 10; else if (fbt <= 133000) score += 6; else score += 2;
    const fund = parseFloat(item.fund) || 0;
    if (fund >= 5e8) score += 25; else if (fund >= 2e8) score += 20; else if (fund >= 1e8) score += 15; else if (fund >= 5e7) score += 10; else if (fund >= 1e7) score += 5;
    const sector = item.hybk ? item.hybk.split(',')[0] : '';
    score += Math.min(getSectorLimitUpCount(sector) * 3, 15);
    const zbcKnown = item.zbc !== undefined && item.zbc !== null && item.zbc !== '';
    if (zbcKnown) score -= (parseInt(item.zbc, 10) || 0) * 10;
    const seal = validateLimitUpStatus(item);
    if (seal.status === 'broken') score -= 25; else if (seal.status === 'no_touch') score -= 15;
    return Math.max(0, Math.min(100, score));
  }
  function fbtHHMMSS(item) { const f = parseInt(item.fbt, 10) || 0; const s = String(f).padStart(6, '0'); return s.slice(0, 2) + ':' + s.slice(2, 4) + ':' + s.slice(4, 6); }
  function tomorrowReasons(item, rank) {
    const out = [];
    const fbt = parseInt(item.fbt, 10) || 0, t = fbtHHMMSS(item);
    if (fbt > 0 && fbt <= 93000) out.push({ title: '封板极早', text: t + ' 封板，开盘即封，资金抢筹意愿强烈' });
    else if (fbt <= 93500) out.push({ title: '封板早', text: t + ' 封板，属于强势首板' });
    else if (fbt <= 100000) out.push({ title: '封板正常', text: t + ' 封板，上午完成封板' });
    else out.push({ warn: true, title: '封板偏晚', text: t + ' 封板，午后封板关注次日承接' });
    const fund = parseFloat(item.fund) || 0;
    if (fund >= 2e8) out.push({ title: '封单巨大', text: '封单 ' + fmtMoney(fund) + '，资金锁仓决心强' });
    else if (fund >= 1e8) out.push({ title: '封单充足', text: '封单 ' + fmtMoney(fund) + '，承接良好' });
    else if (fund >= 5e7) out.push({ title: '封单一般', text: '封单 ' + fmtMoney(fund) + '，需观察次日竞价' });
    else out.push({ warn: true, title: '封单偏小', text: '封单 ' + fmtMoney(fund) + '，次日承接需谨慎' });
    const seal = validateLimitUpStatus(item);
    const zbc = parseInt(item.zbc, 10) || 0;
    if (seal.status === 'broken') out.push({ warn: true, title: '已炸板', text: '行情校验显示当前已炸板，谨慎打板' });
    else if (zbc === 0) out.push({ title: '零炸板', text: '全天未炸板，走势强势' });
    else out.push({ warn: true, title: '炸板' + zbc + '次', text: '封板稳定性一般，次日需警惕' });
    const sector = item.hybk ? item.hybk.split(',')[0] : '';
    const sc = getSectorLimitUpCount(sector);
    if (sc >= 5) out.push({ title: '板块极热', text: sector + ' 今日 ' + sc + ' 家涨停，板块处于最强风口' });
    else if (sc >= 3) out.push({ title: '板块强势', text: sector + ' 今日 ' + sc + ' 家涨停，板块热度高' });
    else if (sc >= 1) out.push({ title: '板块有热度', text: sector + ' 今日 ' + sc + ' 家涨停' });
    else out.push({ warn: true, title: '板块孤票', text: (sector || '无行业') + ' 无其他涨停，题材独立性待验证' });
    if (rank === 1) out.push({ title: '综合第一', text: '封板时间 + 封单 + 板块热度 + 炸板校验综合评分最高' });
    return out;
  }
  function computeTomorrow() {
    if (!S.todayZTPool || !S.todayZTPool.length) return { available: false, firsts: [], strongest: null };
    const firsts = S.todayZTPool.filter(function (i) {
      const lbc = parseInt(i.lbc, 10) || 0;
      if (lbc !== 1) return false;
      if (!isMainBoard(i.c)) return false;
      if (isST(i.n)) return false;
      const fbt = parseInt(i.fbt, 10) || 0;
      if (fbt > 0 && fbt <= 92500) return false;
      return true;
    });
    firsts.forEach(function (i) { i._preScore = computeTomorrowScore(i); });
    firsts.sort(function (a, b) { return b._preScore - a._preScore; });
    return { available: true, firsts: firsts, strongest: firsts[0] || null };
  }

  /* ================= 热点板块 ================= */
  function computeHotSectors() {
    if (!S.todayZTPool || !S.todayZTPool.length) return [];
    const map = {};
    S.todayZTPool.forEach(function (i) {
      if (!i.hybk) return;
      const k = i.hybk.split(',')[0];
      if (!map[k]) map[k] = { count: 0, maxLbc: 0, stocks: [] };
      map[k].count++; map[k].maxLbc = Math.max(map[k].maxLbc, parseInt(i.lbc, 10) || 0); map[k].stocks.push(i);
    });
    return Object.keys(map).map(function (name) {
      const info = map[name];
      info.stocks.sort(function (a, b) {
        const lA = parseInt(a.lbc, 10) || 0, lB = parseInt(b.lbc, 10) || 0;
        if (lB !== lA) return lB - lA;
        return (parseInt(a.fbt, 10) || 999999) - (parseInt(b.fbt, 10) || 999999);
      });
      const strength = info.count >= 5 && info.maxLbc >= 3 ? 'extreme' : info.count >= 3 && info.maxLbc >= 2 ? 'strong' : info.count >= 2 ? 'mid' : 'weak';
      return { name: name, count: info.count, maxLbc: info.maxLbc, strength: strength, strengthLabel: { extreme: '极强', strong: '强', mid: '温', weak: '弱' }[strength], leaders: info.stocks.slice(0, 3) };
    }).sort(function (a, b) { if (b.maxLbc !== a.maxLbc) return b.maxLbc - a.maxLbc; return b.count - a.count; });
  }

  /* ================= 操盘建议 ================= */
  function recommendModeByTime(temp) {
    const nowMin = getNowMinutes();
    if (nowMin < 930) {
      if (temp >= 60) return { mode: 'yijiner', reason: '早盘温度回暖，一进二竞价接力首板' };
      if (temp >= 40) return { mode: 'yijiner', reason: '早盘温度震荡，一进二轻仓' };
      return { mode: 'dixi', reason: '温度偏低，绿盘低吸博错杀' };
    }
    if (nowMin < 1000) {
      if (temp >= 55) return { mode: 'erjinsan', reason: '早盘回暖，二进三竞价一致性强' };
      return { mode: 'huidiao', reason: '盘中反包板更稳' };
    }
    if (nowMin < 1430) return { mode: 'huidiao', reason: '盘中时段，涨停回调反包打板最佳' };
    if (temp >= 50) return { mode: 'weipan', reason: '尾盘情绪正常，尾盘 2:50 接力' };
    return { mode: 'dixi', reason: '尾盘温度偏低，谨慎低吸' };
  }
  function buildAdvice(stocks, mode) {
    if (!S.temp) return null;
    const t = S.temp;
    const sectors = computeHotSectors();
    const top = sectors[0] || null;
    const rec = recommendModeByTime(t.temp);
    // 与原版一致：推荐个股取「当前模式当前筛选」的 Top1（_buyStatus / _tradeAdvice 均按当前模式计算）
    const stock = (stocks && stocks.length) ? stocks[0] : null;
    const reasons = [];
    if (t.temp < 20) reasons.push('温度冰点，建议空仓，等情绪修复');
    else if (t.temp < 40) reasons.push('温度退潮，仓位控制在 2 成以内');
    else if (t.temp < 60) reasons.push('温度震荡，只做最强板块的最强个股');
    else if (t.temp < 80) reasons.push('温度回暖，可正常操作，仓位 5–7 成');
    else reasons.push('温度过热，逢高减仓，警惕退潮');
    if (top) reasons.push('最强方向是' + top.name + '，' + top.count + ' 家涨停，资金聚焦于此');
    if (stock) reasons.push('推荐 ' + stock.name + '，属于「' + MODE_CONFIG[rec.mode].full + '」Top1，评分 ' + stock.total + ' 分');
    const tw = computeTomorrow();
    if (tw.strongest) {
      const seal = validateLimitUpStatus(tw.strongest);
      const tip = seal.status === 'broken' ? '（已炸板）' : (seal.status === 'sealed' ? '（封板中）' : '');
      reasons.push('明日一进二最强：' + tw.strongest.n + '（' + tw.strongest.c + '）' + tip + '，明日竞价观察');
    }
    return { temp: t, topSector: top, recommendMode: rec.mode, modeReason: rec.reason, stock: stock, reasons: reasons };
  }

  /* ================= 快照（9:25 竞价锁定） ================= */
  /* 今日涨停池缓存：与原版一致 —— 仅缓存「15:00 后拉到的最终池」，盘后回看不再漂移 */
  const STORAGE_TODAYPOOL = 'jj_todaypool_v1';
  function loadTodayPoolCache() {
    try {
      const c = JSON.parse(localStorage.getItem(STORAGE_TODAYPOOL) || 'null');
      if (c && c.date === todayDateStr() && c.savedAfter15) return c.pool;
    } catch (e) { /* ignore */ }
    return null;
  }
  function saveTodayPoolCache(pool) {
    try { localStorage.setItem(STORAGE_TODAYPOOL, JSON.stringify({ date: todayDateStr(), at: Date.now(), savedAfter15: isAfter15(), pool: pool })); } catch (e) { /* ignore */ }
  }
  function loadSnapshotIfToday() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_SNAP) || 'null');
      if (s && s.date === todayDateStr() && s.quotes) { S.snapTemp = (typeof s.temp === 'number') ? s.temp : null; return s; }
    } catch (e) { /* ignore */ }
    S.snapTemp = null;
    return null;
  }
  function takeSnapshot(quotes, temp) {
    const map = {};
    quotes.forEach(function (q) { map[q.f12] = { f2: q.f2, f5: q.f5, f6: q.f6, f8: q.f8, f10: q.f10, f62: q.f62, f66: q.f66, f72: q.f72, f78: q.f78, f84: q.f84 }; });
    S.snapTemp = (temp && temp.pre && typeof temp.temp === 'number') ? temp.temp : null;
    const snap = { date: todayDateStr(), at: Date.now(), quotes: map, temp: S.snapTemp };
    try { localStorage.setItem(STORAGE_SNAP, JSON.stringify(snap)); } catch (e) { /* 存储超限时忽略 */ }
    return snap;
  }
  /* 刷新行情时若正处 09:25 竞价窗口且尚未锁快照 → 立即锁定（保证 9:25 定盘不漂移） */
  function maybeLockSnapshot() {
    if (S.snapActive || !S.quotes.length || !S.temp) return false;
    const ts = getBJTimeStr();
    if (ts < '092500' || ts > '092559') return false;
    takeSnapshot(S.quotes, S.temp);
    S.snapActive = true; S.snapMode = 'locked'; S.snapQuoteMap = null;
    return true;
  }
  async function rebuildBoardSnapshot(mode) {
    const cfg = MODE_CONFIG[mode];
    const codes = S.latestZTPool.filter(function (i) { return (parseInt(i.lbc, 10) || 0) === cfg.lbc && isMainBoard(i.c) && !isST(i.n); }).map(function (i) { return i.c; });
    if (!codes.length) return false;
    const map = await Api.mapPool(codes, async function (c) {
      const d = await Api.fetchTrends2(c);
      if (!d) return null;
      const q = S.quoteMap.get(c);
      const mvY = q ? (parseFloat(q.f21) || 0) : 0;
      d.f8 = mvY > 0 ? (parseFloat(d.f6) / mvY * 100).toFixed(2) : '0';
      return d;
    }, 6);
    /* 与原版一致：即使分时部分/全部失败也落快照（失败代码用当前行情兜底），进入 9:25 定盘口径 */
    const snap = { date: todayDateStr(), at: Date.now(), quotes: {}, temp: null, rebuild: true };
    S.quotes.forEach(function (q) { snap.quotes[q.f12] = map[q.f12] || { f2: q.f2, f5: q.f5, f6: q.f6, f8: q.f8, f10: q.f10, f62: q.f62, f66: q.f66, f72: q.f72, f78: q.f78, f84: q.f84 }; });
    try { localStorage.setItem(STORAGE_SNAP, JSON.stringify(snap)); } catch (e) { /* ignore */ }
    S.snapActive = true; S.snapMode = 'rebuild'; S.snapQuoteMap = null; S.snapTemp = null;
    return true;
  }

  /* ================= 尾盘N · 日线指标（牛熊辅助 / 主力状态 / BOLL中轨 / 均线） ================= */
  const TA_CACHE_KEY = 'jj_ta_v1';
  S.taMap = {}; S.taAt = 0; S.taDate = ''; S.taFinal = false; S.taInflight = {}; S.idxRel = null;
  function loadTACache() {
    try {
      const c = JSON.parse(localStorage.getItem(TA_CACHE_KEY) || 'null');
      if (c && c.date === todayDateStr() && c.map && typeof c.map === 'object') { S.taMap = c.map; S.taAt = c.at || 0; S.taDate = c.date; S.taFinal = !!c.final; }
    } catch (e) { /* ignore */ }
  }
  function saveTACache() {
    try { localStorage.setItem(TA_CACHE_KEY, JSON.stringify({ date: todayDateStr(), at: S.taAt, final: S.taFinal, map: S.taMap })); } catch (e) { /* 超配额忽略 */ }
  }
  /* 盘中 20 分钟内视为新鲜；收盘后同步过的当日有效 */
  function taFresh() {
    if (S.taDate !== todayDateStr() || !S.taAt) return false;
    if (S.taFinal) return true;
    return (Date.now() - S.taAt) < 20 * 60 * 1000;
  }
  function clearTA(codes) {
    (codes || Object.keys(S.taMap)).forEach(function (c) { delete S.taMap[c]; });
    S.taAt = 0; S.taFinal = false;
  }
  async function ensureIndexRel() {
    if (S.idxRel) return S.idxRel;
    const res = await Promise.all([Api.fetchIndexKline('sh000001', 280), Api.fetchIndexKline('sz399001', 280)]);
    S.idxRel = { sh: TA.indexRel(res[0]), sz: TA.indexRel(res[1]) };
    return S.idxRel;
  }
  /* 拉取日线并计算指标；已有缓存的跳过，进行中的不重复拉 */
  async function ensureTA(codes, onProgress) {
    const need = (codes || []).filter(function (c) { return S.taMap[c] === undefined && !S.taInflight[c]; });
    if (!need.length) return { total: 0 };
    const idx = await ensureIndexRel();
    let done = 0; const total = need.length;
    need.forEach(function (c) { S.taInflight[c] = 1; });
    await Api.mapPool(need, async function (code) {
      try {
        const bars = await Api.fetchDailyKline(code, 280);
        let t = null;
        if (bars && bars.length >= 60) t = TA.calc(bars, code.charAt(0) === '6' ? idx.sh : idx.sz);
        S.taMap[code] = t || null;
      } catch (e) { S.taMap[code] = null; }
      delete S.taInflight[code];
      done++;
      if (onProgress) onProgress(done, total);
    }, 10);
    S.taAt = Date.now(); S.taDate = todayDateStr(); S.taFinal = isAfter15();
    saveTACache();
    return { total: total };
  }

  /* ================= 数据加载 ================= */
  async function loadAll(progress) {
    progress = progress || function () {};
    progress('行情');
    loadTACache();
    const quotesP = Api.fetchQuotes();
    const poolsP = Api.fetchRecentZTPools(8, getBJDate, fmtDate);
    quotesP.catch(function () {}); poolsP.catch(function () {});
    let quotes;
    try { quotes = await quotesP; } catch (e) { throw new Error('行情获取失败，请检查网络后重试'); }
    S.quotes = quotes;
    S.quoteMap.clear();
    S.quotes.forEach(function (q) { if (q && q.f12) S.quoteMap.set(q.f12, q); });
    progress('涨停池');
    const recentPools = await poolsP;
    S.ztHistory.clear(); S.tradingDaySet = new Set();
    recentPools.forEach(function (r) {
      r.pool.forEach(function (item) {
        if (!S.ztHistory.has(item.c)) S.ztHistory.set(item.c, []);
        S.ztHistory.get(item.c).push({ date: r.date, lbc: parseInt(item.lbc, 10) || 0, fbt: item.fbt || '', fund: parseFloat(item.fund) || 0, zbc: parseInt(item.zbc, 10) || 0, n: item.n });
      });
      S.tradingDaySet.add(r.date);
    });
    S.latestZTPool = recentPools.length ? recentPools[0].pool : [];
    S.latestDate = recentPools.length ? recentPools[0].date : '';
    progress('今日涨停池');
    const todayStr = todayDateStr();
    /* 与原版一致：15:00 后拿到过的最终涨停池缓存复用，避免盘后回看漂移 */
    let tp = loadTodayPoolCache();
    if (!tp) tp = await Api.fetchZTPool(todayStr);
    S.todayZTPool = tp || [];
    S.todayDate = todayStr;
    saveTodayPoolCache(S.todayZTPool);
    if (S.todayZTPool.length) S.tradingDaySet.add(todayStr);
    progress('涨停原因');
    S.ztReasons = S.latestZTPool.length ? await Api.fetchZTReasons(S.latestDate) : {};
    S.temp = calcTemp(S.quotes, S.todayZTPool, S.latestZTPool);
    // 9:25 竞价快照
    S.snapQuoteMap = null;
    const snap = loadSnapshotIfToday();
    if (snap) { S.snapActive = true; S.snapMode = snap.rebuild ? 'rebuild' : 'recovered'; }
    else if (getBJTimeStr() >= '092500' && getBJTimeStr() <= '092559') { takeSnapshot(S.quotes, S.temp); S.snapActive = true; S.snapMode = 'locked'; }
    else { S.snapActive = false; S.snapMode = 'live'; }
    S.loadedAt = Date.now();
    return S.temp;
  }

  /* 实时刷新：只更新行情与今日涨停池、温度（与原版 refreshRealTime 口径一致） */
  async function refreshQuotes() {
    const quotes = await Api.fetchQuotes();
    if (!quotes || !quotes.length) throw new Error('行情接口返回空');
    S.quotes = quotes;
    S.quoteMap.clear();
    S.quotes.forEach(function (q) { if (q && q.f12) S.quoteMap.set(q.f12, q); });
    try {
      if (!loadTodayPoolCache()) {
        const tp = await Api.fetchZTPool(todayDateStr());
        if (tp && tp.length) { S.todayZTPool = tp; saveTodayPoolCache(tp); }
      }
    } catch (e) { /* 涨停池刷新失败沿用旧值 */ }
    S.temp = calcTemp(S.quotes, S.todayZTPool, S.latestZTPool);
    maybeLockSnapshot();
    S.loadedAt = Date.now();
    return S.temp;
  }

  window.JJ.Engine = {
    S: S,
    MODE_CONFIG: MODE_CONFIG, MODE_LIST: MODE_LIST, BUY_TIME: BUY_TIME, TRADE_ADVICE: TRADE_ADVICE, BUY_LOGIC: BUY_LOGIC, setDark: setDark,
    loadAll: loadAll, refreshQuotes: refreshQuotes, computeMode: computeMode, rebuildBoardSnapshot: rebuildBoardSnapshot, maybeLockSnapshot: maybeLockSnapshot,
    ensureTA: ensureTA, clearTA: clearTA, taFresh: taFresh,
    calcTemp: calcTemp, tempLevelOf: tempLevelOf, getActiveTemp: getActiveTemp,
    checkBuyWindow: checkBuyWindow, getBuyStatus: getBuyStatus, getTradeAdvice: getTradeAdvice, getFundStrength: getFundStrength, getSectorStrengthLabel: getSectorStrengthLabel,
    getZTReason: getZTReason, validateLimitUpStatus: validateLimitUpStatus,
    computeTomorrow: computeTomorrow, tomorrowReasons: tomorrowReasons, computeHotSectors: computeHotSectors, buildAdvice: buildAdvice,
    fbtHHMMSS: fbtHHMMSS,
    fmtMoney: fmtMoney, fmtMoneySign: fmtMoneySign,
    getBJDate: getBJDate, getBJTimeStr: getBJTimeStr, todayDateStr: todayDateStr, todayISO: todayISO, sessionPhase: sessionPhase,
    hhmm: hhmm, isAfter15: isAfter15, isAfterAuction: function () { return getBJTimeStr() > '092559'; }, isWeekend: isWeekend, isMainBoard: isMainBoard, isGemBoard: isGemBoard, isST: isST
  };
})();
