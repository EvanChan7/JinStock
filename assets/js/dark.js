/* ============================================================
   暗盘资金（东方财富数据中心 · 暗盘资金榜）
   口径（与东财一致）：
     明盘资金 = 主力净流入 = 超大单 + 大单（即行情 f62）
     暗盘资金 = 算法识别的大单拆单 / 隐蔽委托净额（模型估算，非交易所数据）
     主力净流入(含暗盘) = 明盘 + 暗盘
   接口：quotederivates.eastmoney.com/datacenter/darktrade
     全市场约 5400 行 / 每页 100 / 约 54 页；GBK；Access-Control-Allow-Origin: *
   缓存：内存 + localStorage jj_dark_v1_<date>，10 分钟 TTL
   对外：JJ.Dark.ensure(force, onProgress) → { date, map: { code: [暗盘(元), 明盘(元)] }, at }
   ============================================================ */
(function () {
  'use strict';
  const JJ = window.JJ = window.JJ || {};
  const TTL = 10 * 60 * 1000;
  const LS_PREFIX = 'jj_dark_v1_';
  const PER_PAGE = 100;
  const CONCURRENCY = 8;
  const PAGE_TIMEOUT = 7000;
  const TOTAL_TIMEOUT = 9000;
  const BASE = 'https://quotederivates.eastmoney.com/datacenter/darktrade?version=100&NumPerPage=100&sortflag=6&desc=1&market=0&label=' + encodeURIComponent('个股');
  const H = { date: '', map: null, at: 0, busy: null };

  function pad2(n) { return String(n).padStart(2, '0'); }
  function bjNow() { const n = new Date(); return new Date(n.getTime() + 8 * 3600000 + n.getTimezoneOffset() * 60000); }
  function ymd(d) { return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()); }
  /* 候选交易日：从今天往前最多 8 个工作日（盘前 / 节假日的当日没有数据，往前找） */
  function dateCandidates() {
    const now = bjNow(), out = [];
    for (let off = 0; off < 20 && out.length < 8; off++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - off), w = d.getDay();
      if (w !== 0 && w !== 6) out.push(ymd(d));
    }
    return out;
  }
  function lsGet(k) { try { const s = localStorage.getItem(k); return s ? JSON.parse(s) : null; } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }

  function pageUrl(date, page) { return BASE + '&date=' + date + '&StartPage=' + page; }

  async function fetchPage(date, page) {
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(function () { ctrl.abort(); }, PAGE_TIMEOUT) : 0;
    try {
      const res = await fetch(pageUrl(date, page), ctrl ? { signal: ctrl.signal, cache: 'no-store' } : { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = await res.arrayBuffer();
      const txt = new TextDecoder('gbk').decode(buf);
      return JSON.parse(txt);
    } finally { if (timer) clearTimeout(timer); }
  }

  /* 行字段：4 代码 · 6 暗盘资金(元) · 7 明盘资金(元) · 8 合计 */
  function absorb(map, rows) {
    if (!rows) return;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]; if (!r) continue;
      const c = String(r['4'] || '').replace(/\D/g, '').slice(0, 6);
      if (c.length !== 6) continue;
      map[c] = [Math.round(parseFloat(r['6']) || 0), Math.round(parseFloat(r['7']) || 0)];
    }
  }

  async function scan(date, onProgress) {
    let first;
    try { first = await fetchPage(date, 1); }
    catch (e) { const err = new Error('网络异常'); err.net = true; throw err; }
    if (!first || Number(first.errid) !== 0 || !first.data || !first.data.length) {
      const err = new Error('该日无暗盘数据'); err.nodata = true; throw err;
    }
    const total = Number(first['2']) || first.data.length;
    const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    const map = {};
    absorb(map, first.data);
    if (pages <= 1) return map;
    const list = []; for (let p = 2; p <= pages; p++) list.push(p);
    let cursor = 0, done = 1, failed = 0;
    if (onProgress) onProgress(done, pages);
    async function worker() {
      while (cursor < list.length) {
        const p = list[cursor++];
        let ok = false;
        for (let attempt = 0; attempt < 2 && !ok; attempt++) {
          try { const j = await fetchPage(date, p); if (j && Number(j.errid) === 0) { absorb(map, j.data); ok = true; } } catch (e) { /* retry */ }
        }
        if (!ok) failed++;
        done++;
        if (onProgress) onProgress(done, pages);
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
    /* 缺页过多 → 认为数据不完整，不用于计算（避免把缺页股票误算成「暗盘=0」） */
    if (failed > Math.max(2, Math.floor(pages * 0.08))) throw new Error('暗盘数据不完整');
    return map;
  }

  async function load(force, onProgress) {
    if (!force) {
      if (H.map && Date.now() - H.at < TTL) return { date: H.date, map: H.map, at: H.at };
      if (H.busy) return H.busy;
    }
    const p = (async function () {
      const cands = dateCandidates();
      let lastErr = null;
      for (let i = 0; i < cands.length; i++) {
        const d = cands[i];
        if (!force) {
          const c = lsGet(LS_PREFIX + d);
          if (c && c.map && c.at && Date.now() - c.at < TTL) { H.date = d; H.map = c.map; H.at = c.at; return { date: d, map: c.map, at: c.at }; }
        }
        try {
          const map = await scan(d, onProgress);
          const at = Date.now();
          lsSet(LS_PREFIX + d, { at: at, map: map });
          H.date = d; H.map = map; H.at = at;
          return { date: d, map: map, at: at };
        } catch (e) {
          lastErr = e;
          if (e && e.nodata) continue;   /* 当日还没数据（盘前 / 节假日）→ 往前找 */
          break;                          /* 网络问题不提前翻日期 */
        }
      }
      throw lastErr || new Error('暗盘数据不可用');
    })();
    H.busy = p;
    try { return await p; } finally { H.busy = null; }
  }

  /* 首屏保护：总耗时上限 9s，超时按明盘口径继续（下次刷新会重试） */
  function ensure(force, onProgress) {
    const task = load(!!force, onProgress);
    return new Promise(function (resolve, reject) {
      let done = false;
      const timer = setTimeout(function () { if (!done) { done = true; reject(new Error('暗盘接口超时')); } }, TOTAL_TIMEOUT);
      task.then(function (r) { if (done) return; done = true; clearTimeout(timer); resolve(r); },
        function (e) { if (done) return; done = true; clearTimeout(timer); reject(e); });
    });
  }

  JJ.Dark = { ensure: ensure, TTL: TTL };
})();
