/* 界面层 · 移动端优先：选股 / 市场 / 记录 三视图 + 底部弹层 + 本地快照 */
(function () {
  'use strict';
  const JJ = window.JJ, E = JJ.Engine, S = E.S;
  const $ = function (id) { return document.getElementById(id); };
  const pad2 = function (n) { return String(n).padStart(2, '0'); };
  const STORAGE_STATE = 'jj_state_v2';
  const STORAGE_ARCH = 'jj_arch_v1';
  const ICON = {
    chev: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9.5 6 6 6-6"/></svg>',
    chevR: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M7 7l10 10M17 7 7 17"/></svg>',
    alert: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.3v.2"/></svg>',
    inbox: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13.5 6.5 5h11L20 13.5V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18v-4.5Z"/><path d="M4 13.5h4.5l1 2.5h5l1-2.5H20"/></svg>',
    chart: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3v3M7 17v4"/><rect x="5" y="6" width="4" height="11" rx="1.2"/><path d="M17 2v4M17 15v7"/><rect x="15" y="6" width="4" height="9" rx="1.2"/></svg>'
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function pct(v) { v = +v || 0; return (v >= 0 ? '+' : '') + v.toFixed(2) + '%'; }
  function tone(v) { return (+v || 0) >= 0 ? 'up' : 'down'; }
  function bjHMS(ts) {
    const d = new Date(ts + 8 * 3600000 + new Date(ts).getTimezoneOffset() * 60000);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  /* ================= 状态 ================= */
  const state = {
    tab: 'pick', mode: 'weipanG', board: 'all',
    filters: null, stocks: [], funnel: [], openCode: null,
    ready: false, loading: false, error: null,
    advice: null, hot: [], tomorrow: null, lastAutoMin: '', spin: false, limit: 24,
    pendingTA: [], ta: { running: false, done: 0, total: 0, token: 0 }
  };
  function baseFilters() {
    return { bidMin: 4, bidMax: 9, chgMin: 0, chgMax: 19.5, vrMin: 0, vrMax: 99, toMin: 0, toMax: 99, prMin: 0, prMax: 999, mvMin: 10, mvMax: 300, filterST: true, filterNew: true, filterAvg: true, filterInflow: false, certOnly: false };
  }
  /* 尾盘系（尾盘 / 尾盘N / 尾盘G）的默认口径：主板 · 主力净流入(含暗盘)>0 · 只看 S/A 级
   * 其余模式保持「全部板块 + 两个开关关闭」的宽口径默认 */
  const MODE_FILTER_DEFAULTS = {
    weipan: { board: 'main', filterInflow: true, certOnly: true },
    weipanN: { board: 'main', filterInflow: true, certOnly: true },
    weipanG: { board: 'main', filterInflow: true, certOnly: true }
  };
  function applyModeDefaults(mode) {
    const c = E.MODE_CONFIG[mode], f = state.filters;
    if (c.type === 'board') { f.bidMin = c.bidMin; f.bidMax = c.bidMax; } else { f.chgMin = c.chgMin; f.chgMax = c.chgMax; }
    f.mvMin = c.mvMin; f.mvMax = c.mvMax;
    f.vrMin = 0; f.vrMax = 99; f.toMin = 0; f.toMax = 99; f.prMin = 0; f.prMax = 999;
    f.filterST = true; f.filterNew = true; f.filterAvg = true;
    const d = MODE_FILTER_DEFAULTS[mode];
    state.board = d ? d.board : 'all';
    f.filterInflow = d ? !!d.filterInflow : false;
    f.certOnly = d ? !!d.certOnly : false;
  }
  function resetFilters() {
    /* 重置 = 回到当前模式的默认口径（区间 / 市值 / 板块 / 全部开关） */
    applyModeDefaults(state.mode);
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_STATE, JSON.stringify({ mode: state.mode, board: state.board, filters: state.filters })); } catch (e) { /* ignore */ }
  }
  function loadState() {
    /* 每次打开都是「尾盘G + 该模式默认筛选」，不跨会话继承上次筛选，保证候选口径可复现 */
    state.mode = 'weipanG';
    state.board = 'all';
    state.filters = baseFilters();
    applyModeDefaults(state.mode);
  }

  /* ================= Toast ================= */
  let toastTimer = 0;
  function toast(msg, type) {
    const el = $('toast');
    el.innerHTML = '<i></i><span>' + esc(msg) + '</span>';
    el.className = 'toast on' + (type === 'err' ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast' + (type === 'err' ? ' err' : ''); }, 2400);
  }

  /* ================= 顶部状态 ================= */
  function renderHeaderStatus() {
    $('btnRefresh').classList.toggle('spin', state.loading);
  }

  /* ================= 选股视图 ================= */
  function renderModes() {
    const box = $('modeScroll'), keep = box.scrollLeft;
    const rec = state.advice ? state.advice.recommendMode : null;
    box.innerHTML = E.MODE_LIST.map(function (m) {
      const c = E.MODE_CONFIG[m];
      return '<button type="button" class="mode-chip' + (m === state.mode ? ' active' : '') + '" role="tab" aria-selected="' + (m === state.mode) + '" data-mode="' + m + '">' + esc(c.name) + (m === rec ? '<i class="rec" aria-label="当前推荐"></i>' : '') + '</button>';
    }).join('');
    /* 重建后保留原横向滚动位置；仅当选中项跑出可视区才归位（首屏保持左对齐不主动滚动） */
    box.scrollLeft = keep;
    const chip = box.querySelector('.mode-chip.active');
    if (chip) {
      const br = box.getBoundingClientRect(), cr = chip.getBoundingClientRect();
      if (cr.left < br.left - 1 || cr.right > br.right + 1) centerModeChip(false);
    }
    syncModeFade();
  }
  /* 模式条两端渐隐：对越过容器左右边缘的 chip 逐个写同元素 alpha mask（真透明渐隐，且保留其毛玻璃；容器级 mask 会让后代 backdrop-filter 失效）。
     完全在可视区内的 chip 清掉 mask；先统一读 rect 再统一写 style，避免读写交错抖动。 */
  function syncModeFade() {
    const box = $('modeScroll'); if (!box) return;
    const br = box.getBoundingClientRect();
    if (!br.width) return;
    const F = 20, chips = box.querySelectorAll('.mode-chip'), jobs = [];
    for (let i = 0; i < chips.length; i++) {
      const ch = chips[i], r = ch.getBoundingClientRect();
      if (r.left >= br.left - 0.5 && r.right <= br.right + 0.5) { jobs.push([ch, '']); continue; }
      const w = r.width, a = br.left - r.left, b = w - (r.right - br.right);
      const pts = [0, w];
      [a, a + F, b - F, b].forEach(function (v) { if (v > 0 && v < w) pts.push(v); });
      pts.sort(function (p, q) { return p - q; });
      const stops = [];
      let last = -1;
      pts.forEach(function (px) {
        if (px === last) return; last = px;
        const al = Math.min(Math.min(1, Math.max(0, (px - a) / F)), Math.min(1, Math.max(0, (b - px) / F)));
        stops.push('rgba(0,0,0,' + al.toFixed(3) + ') ' + px.toFixed(2) + 'px');
      });
      jobs.push([ch, 'linear-gradient(to right,' + stops.join(',') + ')']);
    }
    jobs.forEach(function (j) {
      if (j[0].style.maskImage !== j[1]) { j[0].style.webkitMaskImage = j[1]; j[0].style.maskImage = j[1]; }
    });
  }
  /* 只改选中态，不重建节点（保证横向滑动连续） */
  function updateModeChips() {
    document.querySelectorAll('#modeScroll .mode-chip').forEach(function (b) {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on));
    });
  }
  /* 把选中 chip 居中到模式条可视区：只滚容器自身，不带动页面滚动 */
  function centerModeChip(smooth) {
    const box = $('modeScroll'); if (!box) return;
    const chip = box.querySelector('.mode-chip.active'); if (!chip) return;
    const br = box.getBoundingClientRect(), cr = chip.getBoundingClientRect();
    if (!br.width) return;
    const max = box.scrollWidth - box.clientWidth;
    /* 目标 = 让选中 chip 落在容器正中，首尾越界则贴边收住 */
    let target = box.scrollLeft + (cr.left + cr.width / 2) - (br.left + br.width / 2);
    target = Math.max(0, Math.min(max, target));
    if (Math.abs(target - box.scrollLeft) < 1) return;
    if (smooth) { try { box.scrollTo({ left: target, behavior: 'smooth' }); } catch (e) { box.scrollLeft = target; } }
    else box.scrollLeft = target;
  }
  function renderCtx() {
    const t = S.temp, cfg = E.MODE_CONFIG[state.mode];
    const card = $('ctxCard');
    if (t) {
      card.dataset.level = t.levelKey;
      $('ctxTempVal').textContent = t.temp + '°';
      $('ctxTempPill').textContent = t.level + ' · ' + t.advice;
    } else { $('ctxTempVal').textContent = '--'; $('ctxTempPill').textContent = '加载中'; }
    $('ctxRule').innerHTML = '<b>' + esc(cfg.full) + '</b> · ' + esc(cfg.rule);
  }
  function activeFilterList() {
    const f = state.filters, c = E.MODE_CONFIG[state.mode], out = [];
    if (state.board !== 'all') out.push({ k: 'board', t: state.board === 'main' ? '主板' : '创业板', active: true });
    if (c.type === 'board') {
      if (+f.bidMin !== c.bidMin || +f.bidMax !== c.bidMax) out.push({ k: 'range', t: '竞价 ' + f.bidMin + '~' + f.bidMax + '%' });
    } else {
      if (+f.chgMin !== c.chgMin || +f.chgMax !== c.chgMax) out.push({ k: 'range', t: '涨幅 ' + f.chgMin + '~' + f.chgMax + '%' });
    }
    if (+f.vrMin !== 0 || +f.vrMax !== 99) out.push({ k: 'vr', t: '量比 ' + f.vrMin + '~' + f.vrMax });
    if (+f.toMin !== 0 || +f.toMax !== 99) out.push({ k: 'to', t: '换手 ' + f.toMin + '~' + f.toMax + '%' });
    if (+f.prMin !== 0 || +f.prMax !== 999) out.push({ k: 'pr', t: '价格 ' + f.prMin + '~' + f.prMax });
    if (+f.mvMin !== c.mvMin || +f.mvMax !== c.mvMax) out.push({ k: 'mv', t: '市值 ' + f.mvMin + '~' + f.mvMax + '亿' });
    if (!f.filterST) out.push({ k: 'st', t: '含 ST' });
    if (!f.filterNew) out.push({ k: 'new', t: '含次新' });
    if (!f.filterAvg) out.push({ k: 'avg', t: '不限均价' });
    if ((state.mode === 'weipan' || state.mode === 'weipanN' || state.mode === 'weipanG') && f.filterInflow) out.push({ k: 'inflow', t: '主力净流入(含暗盘)>0' });
    if (f.certOnly) out.push({ k: 'cert', t: '只看 S/A', warn: true });
    return out;
  }
  function renderResultBar() {
    const stocks = state.stocks;
    const sCnt = stocks.filter(function (s) { return s.certainty.level === 'S'; }).length;
    const aCnt = stocks.filter(function (s) { return s.certainty.level === 'A'; }).length;
    const buyCnt = stocks.filter(function (s) { return s._buyStatus && s._buyStatus.status === 'buy'; }).length;
    const waitCnt = stocks.filter(function (s) { return s._buyStatus && s._buyStatus.status === 'wait'; }).length;
    $('candCount').textContent = state.ready ? stocks.length : '--';
    const w = E.checkBuyWindow(state.mode);
    let tags = '';
    if (state.ready) {
      if (sCnt) tags += '<span class="tag gold">S ' + sCnt + '</span>';
      if (aCnt) tags += '<span class="tag">A ' + aCnt + '</span>';
      if (buyCnt) tags += '<span class="tag up">可买 ' + buyCnt + '</span>';
      if (w.inWindow) tags += '<span class="tag gold" id="winTag">窗口剩 ' + E.hhmm(w.remainSec) + '</span>';
      else if (waitCnt && !buyCnt) tags += '<span class="tag">观望 ' + waitCnt + '</span>';
    }
    $('resultTags').innerHTML = tags;
    const af = activeFilterList();
    const badge = $('filterBadge');
    badge.textContent = af.length ? String(af.length) : '';
    badge.className = af.length ? '' : 'zero';
    /* 生效筛选标签行不再展示（占地方），口径统一收在「筛选」浮层与角标里 */
    const row = $('activeFilters');
    if (row) { row.hidden = true; row.innerHTML = ''; }
  }

  function stockTags(s, mode) {
    const tags = [];
    if (s.industry) tags.push({ t: s.industry });
    if ((mode === 'yijiner' || mode === 'erjinsan')) {
      if (s._sectorPos) {
        const sp = s._sectorPos;
        if (sp.isLeader) tags.push({ t: '昨日龙头', gold: true });
        else if (sp.rank > 0 && sp.rank <= 2) tags.push({ t: '昨日次龙' });
        else if (sp.rank > 2) tags.push({ t: '跟风' + sp.rank + '/' + sp.total });
      }
      if (s._todayPos && s._todayPos.stats.available && s._todayPos.stats.count > 0) {
        tags.push({ t: '板块' + E.getSectorStrengthLabel(s._todayPos.stats) });
      }
    }
    if ((mode === 'weipanN' || mode === 'weipanG') && s._ta) tags.push({ t: '中线强势 ' + s._ta.qs.toFixed(1), gold: s._ta.qs >= 3 });
    return tags.map(function (x) { return '<span class="tag' + (x.gold ? ' gold' : '') + '">' + esc(x.t) + '</span>'; }).join('');
  }

  function fmtSigned(v) { v = +v || 0; return v === 0 ? '0' : E.fmtMoneySign(v); }
  /* 主力构成：明盘主力（超大单+大单，东财 f62）+ 暗盘资金（东财算法估算） */
  function fundSplitHTML(s) {
    if (S.darkStatus === 'ready') {
      return '<div class="m-split"><span>明盘主力<b class="' + tone(s.mainInflow) + '">' + fmtSigned(s.mainInflow) + '</b></span><i></i>' +
        '<span>暗盘资金<b class="' + tone(s.darkInflow) + '">' + fmtSigned(s.darkInflow) + '</b></span></div>';
    }
    return '<div class="m-split"><span>暗盘数据暂不可用 · 当前仅明盘口径</span></div>';
  }
  function metricsHTML(s, mode) {
    const board = (mode === 'yijiner' || mode === 'erjinsan');
    const darkReady = S.darkStatus === 'ready';
    const fundCell = { k: darkReady ? '主力(明+暗)' : '主力(仅明盘)', v: fmtSigned(darkReady ? s.allInflow : s.mainInflow), c: tone(darkReady ? s.allInflow : s.mainInflow) };
    let cells;
    if (board) cells = [
      { k: '竞价', v: pct(s.bidChange), c: tone(s.bidChange) },
      { k: '量比', v: s.volumeRatio.toFixed(2) },
      { k: '换手', v: s.turnover.toFixed(2) + '%' },
      { k: '封单', v: E.fmtMoney(s.yesterdayFund) }
    ];
    else if (mode === 'weipanN') { const t = s._ta || {}; cells = [
      { k: '涨幅', v: pct(s.realChange), c: tone(s.realChange) },
      { k: '中线强势', v: t.qs != null ? t.qs.toFixed(1) : '--', c: t.qs >= 3 ? 'acc' : '' },
      { k: '量比', v: s.volumeRatio.toFixed(2) },
      fundCell
    ]; }
    else cells = [
      { k: '涨幅', v: pct(s.realChange), c: tone(s.realChange) },
      { k: '量比', v: s.volumeRatio.toFixed(2) },
      { k: '换手', v: s.turnover.toFixed(2) + '%' },
      fundCell
    ];
    return '<div class="metrics' + (board ? ' no-split' : '') + '"><div class="metrics-row">' + cells.map(function (c) {
      return '<div class="metric"><span class="m-k">' + c.k + '</span><b class="m-v ' + (c.c || '') + '">' + c.v + '</b></div>';
    }).join('') + '</div>' + (board ? '' : fundSplitHTML(s)) + '</div>';
  }

  function fundRowsHTML(s) {
    const ready = S.darkStatus === 'ready';
    const rows = [{ k: ready ? '主力(明+暗)' : '主力(仅明盘)', v: s.allInflow, em: true }];
    if (ready) rows.push({ k: '明盘主力', v: s.mainInflow }, { k: '暗盘资金', v: s.darkInflow || 0 });
    rows.push({ k: '超大单', v: s.superInflow }, { k: '大单', v: s.bigInflow }, { k: '中单', v: s.midInflow }, { k: '小单', v: s.smallInflow });
    const max = Math.max.apply(null, rows.map(function (r) { return Math.abs(r.v); }).concat([1]));
    return '<div class="fund-rows">' + rows.map(function (r) {
      const w = Math.max(2, Math.round(Math.abs(r.v) / max * 50));
      const cls = r.v >= 0 ? 'up' : 'down';
      return '<div class="fr"><span class="' + (r.em ? 'em' : '') + '">' + r.k + '</span><div class="fr-bar"><i class="' + (r.v >= 0 ? 'pos' : 'neg') + '" style="width:' + w + '%"></i></div><b class="' + cls + '">' + E.fmtMoneySign(r.v) + '</b></div>';
    }).join('') + '</div>';
  }
  function fundNoteHTML() {
    if (S.darkStatus === 'ready') {
      const dd = (S.darkDate && S.darkDate.length === 8) ? S.darkDate.slice(4, 6) + '-' + S.darkDate.slice(6, 8) : '';
      return '<p class="d-note">主力(明+暗) = 明盘主力（超大单+大单）+ 暗盘资金；暗盘为东财算法估算（大单拆单识别），非交易所数据' + (dd ? ' · 暗盘数据 ' + dd : '') + '。</p>';
    }
    return '<p class="d-note">暗盘资金暂不可用，当前按明盘主力（超大单+大单）口径展示与计算。</p>';
  }

  function buyVerdictHTML(s) {
    const bs = s._buyStatus;
    if (!bs) return '';
    const st = bs.status, reqs = bs.reqs || [], vetoes = bs.vetoes || [];
    const hit = vetoes.filter(function (v) { return v.v; });
    const miss = reqs.filter(function (r) { return !r.v; });
    let body = '';
    if (st === 'reject') {
      body = '<div class="bv-sum">命中否决项，本模式不下单</div><div class="check-grid">' +
        hit.map(function (v) { return '<span class="chk no">' + ICON.x + esc(v.k) + '</span>'; }).join('') + '</div>';
    } else if (st === 'buy') {
      body = '<div class="bv-sum">判定条件全部满足，按交易计划执行</div><div class="check-grid">' +
        reqs.map(function (r) { return '<span class="chk ok">' + ICON.check + esc(r.k) + '</span>'; }).join('') + '</div>';
    } else {
      body = '<div class="bv-sum">还差 ' + miss.length + ' 项未满足，暂不买入</div><div class="check-grid">' +
        reqs.map(function (r) { return '<span class="chk ' + (r.v ? 'ok' : 'no') + '">' + (r.v ? ICON.check : ICON.x) + esc(r.k) + '</span>'; }).join('') + '</div>';
    }
    return '<div class="d-sec buy-verdict ' + st + '"><div class="d-head"><span>可买判定</span><em class="bv-pill">' + esc(bs.label) + '</em></div>' + body +
      '<p class="d-note">最终执行以这里为准：未触否决且条件全满足 = 可买入；未触否决但有欠缺 = 观望；命中否决 = 不买。</p></div>';
  }

  function detailHTML(s, mode) {
    const cert = s.certainty, adv = s._tradeAdvice, bt = E.BUY_TIME[mode];
    const date = S.latestDate || '';
    let html = '';
    if (s.redFlag) {
      html += '<div class="d-sec warnbox"><div class="d-head"><span>红线提示</span></div><p>该股触发评分红线（竞价 / 量比 / 炸板 / 温度 / 资金等条件不满足），评分已被压制，不建议参与。</p></div>';
    }
    html += buyVerdictHTML(s);
    html += '<div class="d-sec"><div class="d-head"><span>买入条件核验</span><em>' + cert.pass + '/' + cert.total + ' 项满足</em></div><div class="check-grid">' +
      cert.checks.map(function (c) { return '<span class="chk ' + (c.v ? 'ok' : 'no') + '">' + (c.v ? ICON.check : ICON.x) + esc(c.k) + '</span>'; }).join('') + '</div>' +
      '<p class="d-note">评级只由核验通过数决定：全过 S · 差 1 项 A · 差 2 项 B · 差≥3 项或触红线 C。评分是模式内排序分，两者都不等于可买。</p></div>';
    if (adv) {
      html += '<div class="d-sec"><div class="d-head"><span>交易计划</span><em>' + esc(adv.buyNote) + ' · ' + esc(adv.timeTag) + '</em></div><div class="plan-grid">' +
        '<div><span>买点</span><b>' + adv.buy.toFixed(2) + '</b><i>现价</i></div>' +
        '<div><span>止盈一</span><b class="up">' + adv.tp1.toFixed(2) + '</b><i>+' + adv.tp1Pct + '%</i></div>' +
        '<div><span>止盈二</span><b class="up">' + adv.tp2.toFixed(2) + '</b><i>+' + adv.tp2Pct + '%</i></div>' +
        '<div><span>止损</span><b class="down">' + adv.stop.toFixed(2) + '</b><i>-' + adv.stopPct + '%</i></div></div>' +
        (bt ? '<p class="d-warn">' + ICON.alert + '<span>窗口 ' + bt.window + ' · ' + esc(bt.warn) + '</span></p>' : '') + '</div>';
    }
    if ((mode === 'weipanN' || mode === 'weipanG') && s._ta) {
      const t = s._ta;
      const rows = [
        ['MA5 / MA10', t.ma5.toFixed(2) + ' / ' + t.ma10.toFixed(2)],
        ['BOLL中轨 MA20', t.bollMid.toFixed(2)],
        ['多空线', t.dk.toFixed(2)],
        ['熊线', t.xiong.toFixed(2)],
        ['牛线', t.niu.toFixed(2)],
        ['21日高', t.hhv21.toFixed(2)],
        ['中线强势', t.qs.toFixed(2)],
        ['短线超跌', t.dd.toFixed(2)],
        ['中线超跌', t.zd.toFixed(2)],
        ['现价', s.price.toFixed(2)]
      ];
      html += '<div class="d-sec"><div class="d-head"><span>指标共振</span><em>牛熊辅助 · 主力状态</em></div><div class="kv-grid">' +
        rows.map(function (p) { return '<div class="kv"><span>' + p[0] + '</span><b>' + p[1] + '</b></div>'; }).join('') + '</div></div>';
    }
    const fs = s._fundStrength || { label: '--', tone: '' };
    const fsTxt = fs.label + (S.darkStatus === 'ready' ? ' · 含暗盘' : ' · 仅明盘');
    html += '<div class="d-sec"><div class="d-head"><span>资金结构</span><em class="' + (fs.tone === 'up' ? 'up' : fs.tone === 'down' ? 'down' : fs.tone === 'warn' ? 'warn-t' : '') + '">' + esc(fsTxt) + '</em></div>' + fundRowsHTML(s) + fundNoteHTML() + '</div>';
    if (mode !== 'weipan' && mode !== 'weipanN' && mode !== 'weipanG' && mode !== 'dixi' && mode !== 'dixi_dt') {
      const zt = E.getZTReason(s.code, s.industry);
      let extra = '';
      if (s.zttj && s.zttj.days) extra = ' · ' + s.zttj.days + '天' + s.zttj.ct + '板';
      else if (zt.zttj) extra = ' · ' + zt.zttj;
      const srcLabel = (zt.source === 'api' || zt.source === 'ths') ? '题材' : zt.source === 'sector' ? '板块' : '行业';
      html += '<div class="d-sec"><div class="d-head"><span>涨停原因</span><em>' + srcLabel + '</em></div><p style="font-size:13px;color:var(--text-2);line-height:1.6">' + esc(zt.text) + esc(extra) + '</p></div>';
    }
    // 昨日封板 / 近期涨停
    const kv = [];
    if (s.yesterdayLbc > 0) {
      kv.push(['封板', E.fbtHHMMSS({ fbt: s.yesterdayFbt }).slice(0, 5)]);
      const mvY = s.circulationMV * 1e8, fr = mvY > 0 ? s.yesterdayFund / mvY * 100 : 0;
      kv.push(['封单', E.fmtMoney(s.yesterdayFund) + '<i>' + fr.toFixed(1) + '%</i>']);
      kv.push(['炸板', s.yesterdayZbc + '<i>次</i>']);
      kv.push(['昨换手', s.yesterdayHs.toFixed(1) + '<i>%</i>']);
    } else {
      const hist = S.ztHistory.get(s.code) || [];
      if (hist.length) {
        kv.push(['近8日涨停', hist.length + '<i>次</i>']);
        kv.push(['最近涨停', hist[0].date.slice(4, 6) + '-' + hist[0].date.slice(6, 8)]);
        kv.push(['当时连板', hist[0].lbc + '<i>板</i>']);
        kv.push(['距今', (s._rd != null ? s._rd : '') + '']);
      }
    }
    if (kv.length) {
      html += '<div class="d-sec"><div class="d-head"><span>' + (s.yesterdayLbc > 0 ? '昨日封板' : '近期涨停') + '</span></div><div class="kv-grid">' +
        kv.map(function (p) { return '<div class="kv"><span>' + p[0] + '</span><b>' + p[1] + '</b></div>'; }).join('') + '</div></div>';
    }
    if (s.yesterdayLbc > 0) {
      html += '<div class="d-sec"><div class="d-head"><span>连板高度</span><em>截至上一交易日</em></div><p style="font-size:13px;color:var(--text-2)">' + (date ? date.slice(4, 6) + '-' + date.slice(6, 8) + ' ' : '') + '收盘 ' + s.yesterdayLbc + ' 连板 · 昨日成交额 ' + E.fmtMoney(s.amount) + '</p></div>';
    }
    return '<div class="sc-detail">' + html + '</div>';
  }

  function stockCardHTML(s, i, mode) {
    const rank = i === 0 ? '<span class="sc-rank top">首选</span>' : (i === 1 ? '<span class="sc-rank">备选</span>' : '<span class="sc-rank">#' + (i + 1) + '</span>');
    const bs = s._buyStatus || { status: 'wait', label: '观望' };
    const grade = s.certainty.level;
    const adv = s._tradeAdvice;
    const open = state.openCode === s.code;
    let reason = '';
    if (mode !== 'weipan' && mode !== 'weipanN' && mode !== 'weipanG' && mode !== 'dixi' && mode !== 'dixi_dt') {
      const zt = E.getZTReason(s.code, s.industry);
      const srcLabel = (zt.source === 'api' || zt.source === 'ths') ? '题材' : zt.source === 'sector' ? '板块' : '行业';
      let txt = zt.text;
      if (s.zttj && s.zttj.days) txt += ' · ' + s.zttj.days + '天' + s.zttj.ct + '板';
      reason = '<p class="sc-reason"><span class="r-tag">' + srcLabel + '</span><span>' + esc(txt) + '</span></p>';
    }
    const plan = adv ? '<div class="plan-strip">' +
      '<div class="pi"><span>买点</span><b>' + adv.buy.toFixed(2) + '</b></div>' +
      '<div class="pi grow"><span>止盈一 / 二</span><b>' + adv.tp1.toFixed(2) + ' / ' + adv.tp2.toFixed(2) + '</b></div>' +
      '<div class="pi"><span>止损</span><b class="down">' + adv.stop.toFixed(2) + '</b></div>' +
      '<span class="tag">' + esc(adv.timeTag) + '</span></div>' : '';
    return '<article class="stock-card card' + (open ? ' open' : '') + '" data-code="' + s.code + '" tabindex="0" aria-expanded="' + open + '">' +
      '<div class="sc-head"><div class="sc-id">' + rank + '<h3 class="sc-name">' + esc(s.name) + '</h3><span class="sc-code">' + s.code + '</span></div>' +
      '<span class="status-pill ' + bs.status + '">' + esc(bs.label) + '</span></div>' +
      '<div class="sc-score-row"><div class="sc-score"><b>' + s.total + '</b><span>分</span></div><span class="grade ' + grade + '">' + grade + '</span><div class="chip-row">' + stockTags(s, mode) + '</div></div>' +
      reason + metricsHTML(s, mode) + plan +
      '<div class="sc-more"><span class="sc-kl" role="button" tabindex="0" aria-label="查看K线图">' + ICON.chart + 'K线图</span>' +
      '<span class="sc-exp"><span>' + (open ? '收起详情' : '核验 · 计划 · 资金') + '</span>' + ICON.chev + '</span></div>' +
      detailHTML(s, mode) + '</article>';
  }

  function renderExport() {
    const wrap = $('exportWrap'); if (!wrap) return;
    const n = (state.ready && !state.error) ? state.stocks.length : 0;
    if (!n) { wrap.hidden = true; return; }
    wrap.hidden = false;
    $('exportCount').textContent = n + ' 只';
  }
  function exportRows() {
    return state.stocks.map(function (s) {
      const t = E.getTradeAdvice(s, state.mode) || {};
      return [
        s.total, s.name, s.code, s.realChange,
        Math.round(s.allInflow / 100) / 100,
        t.buy, t.tp1, t.tp2, t.stop,
        s.industry || '--'
      ];
    });
  }
  function doExport() {
    if (!state.stocks.length) return;
    try {
      const name = E.MODE_CONFIG[state.mode].name;
      const stamp = E.todayDateStr() + '_' + bjHMS(Date.now()).replace(/:/g, '');
      const bytes = JJ.Export.exportStocks(name, exportRows(), '金姐打板_' + name + '_' + stamp + '.xlsx');
      toast('已导出 ' + state.stocks.length + ' 只 · ' + (bytes / 1024).toFixed(1) + ' KB');
    } catch (e) {
      toast('导出失败，请重试', 'err');
    }
  }

  function renderPick() {
    renderExport();
    const box = $('stockList');
    if (state.error) {
      box.innerHTML = '<div class="card err-card"><b>行情加载失败</b><p>未能从东方财富取到行情。请检查网络后重试；若开启了广告拦截插件，请将本站加入白名单。</p><button class="btn primary sm" type="button" data-retry>重新加载</button></div>';
      return;
    }
    if (!state.ready) {
      box.innerHTML = '<div class="skel sm"></div><div class="skel"></div><div class="skel"></div>';
      return;
    }
    if (!state.stocks.length) {
      if (isTAMode(state.mode) && (state.ta.running || (state.pendingTA && state.pendingTA.length))) {
        box.innerHTML = '<div class="skel sm"></div><div class="skel"></div><div class="skel"></div>';
        return;
      }
      box.innerHTML = '<div class="card empty"><div class="empty-ico">' + ICON.inbox + '</div><b>暂无符合条件的股票</b><p>' + esc(E.MODE_CONFIG[state.mode].full) + ' 当前筛选下没有候选，可放宽条件或切换模式。</p><button class="btn ghost sm" type="button" data-reset-filters>放宽筛选</button></div>';
      return;
    }
    const mode = state.mode;
    const shown = state.stocks.slice(0, state.limit);
    let html = shown.map(function (s, i) { return stockCardHTML(s, i, mode); }).join('');
    if (state.stocks.length > shown.length) {
      html += '<button class="btn ghost more-btn" type="button" data-more>显示更多 · 还有 ' + (state.stocks.length - shown.length) + ' 只</button>';
    }
    box.innerHTML = html;
  }

  /* ================= 尾盘N / 尾盘G · 日线指标同步 ================= */
  function isTAMode(m) { return m === 'weipanN' || m === 'weipanG'; }
  function renderTABar() {
    const el = $('taBar'); if (!el) return;
    if (!isTAMode(state.mode) || !state.ready) { el.hidden = true; return; }
    el.hidden = false;
    const ta = state.ta;
    if (ta.running) {
      const pct = ta.total ? Math.min(100, Math.round(ta.done / ta.total * 100)) : 0;
      el.className = 'ta-bar running';
      el.innerHTML = '<div class="ta-top"><span class="ta-k">日线指标同步<i>牛熊辅助 · 主力状态 · BOLL中轨</i></span><b class="ta-v num">' + ta.done + ' / ' + ta.total + '</b></div>' +
        '<div class="ta-track"><i style="width:' + pct + '%"></i></div>';
    } else {
      const at = E.S.taAt ? bjHMS(E.S.taAt).slice(0, 5) : '--';
      const synced = Object.keys(E.S.taMap).length;
      el.className = 'ta-bar';
      el.innerHTML = '<div class="ta-info"><span class="ta-k">日线指标</span><span class="ta-meta">已同步 ' + synced + ' 只 · 更新 ' + at + '</span></div>' +
        '<button class="ta-refresh" type="button" data-ta-refresh>重新同步</button>';
    }
  }
  function maybeScanTA(opts) {
    if (!isTAMode(state.mode) || !state.ready || state.ta.running) return;
    let force = !!(opts && opts.force);
    const pending = state.pendingTA || [];
    /* 缓存过期（盘中 20 分钟）时，进入尾盘N 自动重新同步 */
    if (!force && !pending.length && !E.taFresh()) force = true;
    if (!force && !pending.length) return;
    startTAScan(force);
  }
  async function startTAScan(force) {
    if (!isTAMode(state.mode) || !state.ready || state.ta.running) return;
    let codes = (state.pendingTA || []).slice();
    if (force) {
      codes = codes.concat(state.stocks.map(function (s) { return s.code; }));
      E.clearTA(codes);
      codes = Array.from(new Set(codes));
      recompute();
    }
    if (!codes.length) { renderTABar(); return; }
    const token = ++state.ta.token;
    state.ta = { running: true, done: 0, total: codes.length, token: token };
    renderTABar();
    let lastRender = 0;
    try {
      await E.ensureTA(codes, function (done, total) {
        if (state.ta.token !== token) return;
        state.ta.done = done; state.ta.total = total;
        renderTABar();
        const now = Date.now();
        if ((now - lastRender > 300 || done === total) && isTAMode(state.mode)) {
          lastRender = now;
          recompute(); renderResultBar(); renderPick();
        }
      });
    } catch (e) { /* 网络异常：保留已完成部分 */ }
    if (state.ta.token !== token) return;
    state.ta.running = false;
    if (!isTAMode(state.mode)) { renderTABar(); return; }
    recompute(); renderResultBar(); renderPick(); renderTABar();
    toast('指标同步完成 · 共振 ' + state.stocks.length + ' 只');
    if (state.pendingTA && state.pendingTA.length) maybeScanTA();
  }

  /* ================= 市场视图 ================= */
  function renderTemp() {
    const t = S.temp;
    if (!t) return;
    $('tempCard').dataset.level = t.levelKey;
    $('tempVal').textContent = t.temp;
    $('tempLv').textContent = t.level;
    $('tempAdv').textContent = t.advice;
    $('tempFill').style.width = Math.max(0, Math.min(100, t.temp)) + '%';
    $('tempTag').textContent = t.pre ? '早盘 · 昨日情绪' : '今日实时';
    $('tempMeter').setAttribute('aria-valuenow', t.temp);
    $('tempMeter').setAttribute('aria-valuetext', '温度 ' + t.temp + '，' + t.level + '，建议' + t.advice);
    const tm = $('tempMetrics');
    tm.className = 'temp-metrics' + (t.metrics.length === 3 ? ' n3' : '');
    const toneCls = { up: 'up', down: 'down', accent: 'acc', warn: 'warn-t' };
    tm.innerHTML = t.metrics.map(function (m) {
      return '<div class="tm"><b class="' + (toneCls[m.tone] || '') + '">' + m.num + '</b><span>' + m.label + '</span></div>';
    }).join('');
  }
  function renderAdvice() {
    const a = state.advice;
    const body = $('adviceBody');
    if (!a || !state.ready) { body.innerHTML = '<div class="empty" style="padding:20px 0"><p>加载中…</p></div>'; return; }
    $('adviceTime').textContent = '更新 ' + bjHMS(S.loadedAt).slice(0, 5);
    let html = '';
    if (a.topSector) {
      html += '<div class="adv-block"><div class="adv-k">方向</div><div class="adv-v">' + esc(a.topSector.name) + '</div>' +
        '<div class="adv-sub">' + a.topSector.count + ' 家涨停 · 最高 ' + a.topSector.maxLbc + ' 板</div>' +
        '<div class="chip-row" style="margin-top:6px">' + a.topSector.leaders.map(function (l, i) {
          return '<span class="tag' + (i === 0 ? ' gold' : '') + '">' + ['龙一', '龙二', '龙三'][i] + ' ' + esc(l.n) + '</span>';
        }).join('') + '</div></div>';
    } else {
      html += '<div class="adv-block"><div class="adv-k">方向</div><div class="adv-v">暂无明确方向<small>今日涨停池尚未生成</small></div></div>';
    }
    html += '<div class="adv-div"></div><div class="adv-block"><div class="adv-k">推荐模式</div><div class="adv-v">' + esc(E.MODE_CONFIG[a.recommendMode].full) + '<small>' + esc(a.modeReason) + '</small></div></div>';
    if (a.stock) {
      const s = a.stock, bs = s._buyStatus || { label: '观望' }, adv = s._tradeAdvice;
      html += '<div class="adv-stock"><div class="adv-stock-id"><div class="adv-stock-name">' + esc(s.name) + '<span>' + s.code + '</span></div>' +
        '<div class="adv-stock-sub">' + esc(s.industry || '--') + ' · ' + esc(bs.label) + '</div></div>' +
        '<div class="adv-stock-stats"><div><span>评分</span><b class="acc">' + s.total + '</b></div><div><span>买点</span><b>' + (adv ? adv.buy.toFixed(2) : '--') + '</b></div><div><span>止损</span><b class="down">' + (adv ? adv.stop.toFixed(2) : '--') + '</b></div></div></div>';
    } else {
      html += '<div class="adv-stock"><div class="adv-stock-id"><div class="adv-stock-sub">当前模式与筛选下暂无候选个股</div></div></div>';
    }
    html += '<div class="adv-div"></div><div class="adv-block"><div class="adv-k">操作理由</div><ul class="adv-reason">' + a.reasons.map(function (r) { return '<li><span>' + esc(r) + '</span></li>'; }).join('') + '</ul></div>';
    body.innerHTML = html;
  }
  function renderHot() {
    const box = $('hotSectors');
    if (!state.ready) return;
    const list = state.hot.slice(0, 7);
    if (!list.length) { box.innerHTML = '<div class="empty" style="padding:20px 0"><p>今日涨停池尚未生成，暂无热点板块</p></div>'; return; }
    box.innerHTML = list.map(function (h, i) {
      return '<div class="hs-row"><div class="hs-top"><span class="hs-rank' + (i < 3 ? ' top' : '') + '">' + (i + 1) + '</span><b class="hs-name">' + esc(h.name) + '</b><span class="hs-badge ' + h.strength + '">' + h.strengthLabel + '</span><span class="hs-num"><b>' + h.count + '</b> 涨停 · 最高 <b>' + h.maxLbc + '</b> 板</span></div>' +
        '<div class="hs-leaders">' + h.leaders.map(function (l, j) { return '<span class="hs-leader l' + (j + 1) + '"><i>' + ['龙一', '龙二', '龙三'][j] + '</i>' + esc(l.n) + '</span>'; }).join('') + '</div></div>';
    }).join('');
  }
  function renderTomorrow() {
    const box = $('psBody'), badge = $('psBadge');
    if (!state.ready) return;
    const tw = state.tomorrow;
    if (!tw || !tw.available) { badge.textContent = '待开盘'; box.innerHTML = '<div class="empty" style="padding:20px 0"><p>今日涨停池尚未生成，9:25 后自动更新</p></div>'; return; }
    if (!tw.firsts.length) { badge.textContent = '今日首板 0 只'; box.innerHTML = '<div class="empty" style="padding:20px 0"><p>今日无符合条件的主板首板</p></div>'; return; }
    badge.textContent = '今日首板 ' + tw.firsts.length + ' 只';
    const st = tw.strongest;
    const zbc = parseInt(st.zbc, 10) || 0;
    const seal = E.validateLimitUpStatus(st);
    const sealChip = seal.status === 'broken' ? '<span class="tag up">已炸板</span>' : (zbc > 0 ? '<span class="tag warn">炸板' + zbc + '次</span>' : '<span class="tag">零炸板</span>');
    const sector = st.hybk ? st.hybk.split(',')[0] : '—';
    const sc = (tw.firsts.length && S.todayZTPool) ? S.todayZTPool.filter(function (i) { return i.hybk && i.hybk.includes(sector); }).length : 0;
    let html = '<div class="ps-strong"><div class="ps-strong-head"><span class="ps-strong-name">' + esc(st.n) + '</span><span class="ps-strong-code">' + st.c + '</span><span class="ps-strong-score">一进二评分 <b>' + Math.round(st._preScore) + '</b></span></div>' +
      '<div class="chip-row"><span class="tag">封板 ' + E.fbtHHMMSS(st).slice(0, 5) + '</span><span class="tag">封单 ' + E.fmtMoney(st.fund) + '</span><span class="tag">' + esc(sector) + ' · ' + sc + ' 家涨停</span>' + sealChip + '</div>' +
      '<ul class="ps-reasons">' + E.tomorrowReasons(st, 1).map(function (r) { return '<li class="' + (r.warn ? 'warn' : '') + '"><b>' + esc(r.title) + '</b><span>' + esc(r.text) + '</span></li>'; }).join('') + '</ul></div>';
    const rest = tw.firsts.slice(1, 10);
    if (rest.length) {
      html += '<div class="ps-rest">' + rest.map(function (it, idx) {
        const zb = parseInt(it.zbc, 10) || 0, sec = it.hybk ? it.hybk.split(',')[0] : '—';
        const seal2 = E.validateLimitUpStatus(it);
        const zbTxt = seal2.status === 'broken' ? '<span class="up">已炸</span>' : (zb > 0 ? '<span class="warn-t">炸' + zb + '次</span>' : '<span>零炸板</span>');
        return '<div class="ps-row"><span class="hs-rank' + (idx < 2 ? ' top' : '') + '">' + (idx + 2) + '</span><span class="ps-row-name">' + esc(it.n) + '</span><span class="ps-row-meta"><span>' + E.fbtHHMMSS(it).slice(0, 5) + '</span><span>' + E.fmtMoney(it.fund) + '</span>' + zbTxt + '<span>' + esc(sec) + '</span></span><span class="ps-row-score">' + Math.round(it._preScore) + '</span></div>';
      }).join('') + '</div>';
    }
    box.innerHTML = html;
  }
  function renderMarket() {
    if (!state.ready) return;
    renderTemp(); renderAdvice(); renderHot(); renderTomorrow();
  }

  /* ================= 记录视图 ================= */
  function loadArch() { try { const a = JSON.parse(localStorage.getItem(STORAGE_ARCH) || '{}'); return a && typeof a === 'object' ? a : {}; } catch (e) { return {}; } }
  function saveArch(a) { try { localStorage.setItem(STORAGE_ARCH, JSON.stringify(a)); } catch (e) { /* 超出配额忽略 */ } }
  function archiveWindowNow() {
    if (E.isWeekend()) return false;
    const m = E.getBJDate().getHours() * 60 + E.getBJDate().getMinutes();
    return (m >= 9 * 60 + 15 && m < 11 * 60 + 30) || (m >= 13 * 60 && m < 15 * 60 + 5);
  }
  function snapTag() {
    const m = S.snapMode;
    if (m === 'locked') return '9:25 已锁定';
    if (m === 'recovered') return '9:25 快照';
    if (m === 'rebuild') return '分时重建';
    return '实时行情';
  }
  function buildSnapshot(auto) {
    const t = S.temp || {};
    const stocks = state.stocks.slice(0, 12).map(function (s) {
      const adv = s._tradeAdvice || {};
      return { code: s.code, name: s.name, total: s.total, level: s.certainty.level, buy: s._buyStatus ? s._buyStatus.status : '', buyLabel: s._buyStatus ? s._buyStatus.label : '', price: s.price, bid: +s.bidChange.toFixed(2), chg: +s.realChange.toFixed(2), vr: +s.volumeRatio.toFixed(2), turn: +s.turnover.toFixed(2), ind: s.industry || '', adv: { buy: adv.buy, tp1: adv.tp1, tp2: adv.tp2, stop: adv.stop } };
    });
    return {
      mode: state.mode, modeName: E.MODE_CONFIG[state.mode].name, auto: !!auto,
      temp: t.temp != null ? t.temp : null, level: t.level || '', levelKey: t.levelKey || '', advice: t.advice || '',
      total: state.stocks.length,
      sCount: stocks.filter(function (x) { return x.level === 'S'; }).length,
      buyCount: state.stocks.filter(function (x) { return x._buyStatus && x._buyStatus.status === 'buy'; }).length,
      stocks: stocks
    };
  }
  function saveSnapshot(auto) {
    if (!state.ready) return false;
    const d = E.getBJDate(), date = E.todayISO(), hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    const arch = loadArch();
    if (!arch[date]) arch[date] = { items: {} };
    arch[date].items[hm] = buildSnapshot(auto);
    const dates = Object.keys(arch).sort();
    while (dates.length > 7) delete arch[dates.shift()];
    saveArch(arch);
    if (state.tab === 'rec') renderRec();
    return true;
  }
  function renderRec() {
    const date = E.todayISO(), arch = loadArch(), day = arch[date];
    const keys = day ? Object.keys(day.items).sort().reverse() : [];
    $('recCount').textContent = keys.length;
    $('recLast').textContent = keys.length ? keys[0] : '--:--';
    $('recMode').textContent = E.MODE_CONFIG[state.mode].name;
    $('snapPill').textContent = state.ready ? snapTag() : '--';
    const box = $('recList');
    if (!keys.length) {
      box.innerHTML = '<div class="empty" style="padding:26px 0 8px"><p>今日还没有快照。交易时段（09:15–11:30 / 13:00–15:05）每分钟自动存档，也可点「立即存档」。</p></div>';
      return;
    }
    box.innerHTML = keys.slice(0, 40).map(function (k) {
      const it = day.items[k];
      const top = it.stocks && it.stocks[0];
      const sub = '候选 ' + it.total + ' 只' + (top ? ' · 首选 ' + esc(top.name) + ' ' + top.total + ' 分' : '') + (it.temp != null ? ' · 温度 ' + it.temp : '');
      return '<button type="button" class="rec-item" data-snap="' + k + '"><span class="rec-time">' + k + '</span><span class="rec-main"><b>' + esc(it.modeName) + (it.auto ? '' : ' · 手动') + '</b><span>' + sub + '</span></span>' + ICON.chevR + '</button>';
    }).join('');
  }
  function exportCsv() {
    const date = E.todayISO(), arch = loadArch(), day = arch[date];
    if (!day || !Object.keys(day.items).length) { toast('今日还没有快照，先点「立即存档」', 'err'); return; }
    const head = ['日期', '时间', '方式', '模式', '温度', '级别', '候选数', '可买数', 'S级数', '代码', '名称', '评分', '等级', '信号', '现价', '竞价', '涨幅', '量比', '换手', '行业', '买点', '止盈一', '止盈二', '止损'];
    const cell = function (v) { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const lines = [head.join(',')];
    Object.keys(day.items).sort().forEach(function (k) {
      const it = day.items[k];
      const base = [date, k, it.auto ? '自动' : '手动', it.modeName, it.temp == null ? '' : it.temp, it.level, it.total, it.buyCount, it.sCount];
      if (!it.stocks || !it.stocks.length) { lines.push(base.concat(['', '', '', '', '', '', '', '', '', '', '', '', '', '', '']).map(cell).join(',')); return; }
      it.stocks.forEach(function (s) {
        const a = s.adv || {};
        lines.push(base.concat([s.code, s.name, s.total, s.level, s.buyLabel, s.price, s.bid, s.chg, s.vr, s.turn, s.ind, a.buy == null ? '' : a.buy.toFixed(2), a.tp1 == null ? '' : a.tp1.toFixed(2), a.tp2 == null ? '' : a.tp2.toFixed(2), a.stop == null ? '' : a.stop.toFixed(2)]).map(cell).join(','));
      });
    });
    try {
      const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = '金姐打板快照_' + date + '.csv'; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      toast('已导出今日 ' + Object.keys(day.items).length + ' 条快照');
    } catch (e) { toast('导出失败', 'err'); }
  }

  /* ================= 底部弹层 ================= */
  let sheetPrevFocus = null;
  function openSheet(title, bodyHTML, footHTML, onMount) {
    sheetPrevFocus = document.activeElement;
    $('toast').className = 'toast';
    $('sheetTitle').textContent = title;
    $('sheetBody').innerHTML = bodyHTML;
    const foot = $('sheetFoot');
    if (footHTML) { foot.innerHTML = footHTML; foot.hidden = false; } else { foot.innerHTML = ''; foot.hidden = true; }
    $('sheetRoot').classList.add('open');
    $('sheetRoot').setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    if (onMount) onMount();
  }
  function closeSheet() {
    $('sheetRoot').classList.remove('open');
    $('sheetRoot').setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (sheetPrevFocus && sheetPrevFocus.focus) { try { sheetPrevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  function rangeRow(label, kMin, kMax, unit, step) {
    const f = state.filters;
    return '<div class="f-row"><span class="f-label">' + label + '</span><div class="f-inputs"><input type="number" inputmode="decimal" step="' + step + '" id="f_' + kMin + '" value="' + esc(f[kMin]) + '" aria-label="' + label + '最小值"><i>~</i><input type="number" inputmode="decimal" step="' + step + '" id="f_' + kMax + '" value="' + esc(f[kMax]) + '" aria-label="' + label + '最大值"><em>' + unit + '</em></div></div>';
  }
  function toggleRow(k, label, sub) {
    return '<button type="button" class="f-toggle" data-toggle="' + k + '" role="switch" aria-checked="' + !!state.filters[k] + '"><span>' + label + (sub ? '<small>' + sub + '</small>' : '') + '</span><span class="switch' + (state.filters[k] ? ' on' : '') + '"></span></button>';
  }
  function openFilterSheet() {
    const c = E.MODE_CONFIG[state.mode], board = state.board;
    const rangeHtml = c.type === 'board' ? rangeRow('竞价区间', 'bidMin', 'bidMax', '%', 0.5) : rangeRow('涨幅区间', 'chgMin', 'chgMax', '%', 0.5);
    const body = '<div class="f-group"><div class="f-title">板块</div><div class="seg" id="fBoard">' +
      [['all', '全部'], ['main', '主板'], ['gem', '创业板']].map(function (b) { return '<button type="button" data-board="' + b[0] + '" class="' + (board === b[0] ? 'on' : '') + '">' + b[1] + '</button>'; }).join('') + '</div></div>' +
      '<div class="f-group"><div class="f-title">区间条件</div>' + rangeHtml + rangeRow('量比', 'vrMin', 'vrMax', '', 0.1) + rangeRow('换手率', 'toMin', 'toMax', '%', 0.5) + rangeRow('股价', 'prMin', 'prMax', '元', 1) + rangeRow('流通市值', 'mvMin', 'mvMax', '亿', 5) + '</div>' +
      '<div class="f-group"><div class="f-title">附加条件</div><div class="f-toggles">' +
      toggleRow('filterST', '剔除 ST', '名称含 ST / *ST 不参与') +
      toggleRow('filterNew', '剔除次新', '上市不足 60 个交易日') +
      toggleRow('filterAvg', '站上分时均价', '现价低于均价的不保留') +
      ((state.mode === 'weipan' || state.mode === 'weipanN' || state.mode === 'weipanG') ? toggleRow('filterInflow', '主力净流入(含暗盘) > 0', '明盘主力 + 暗盘资金 合计 > 0') : '') +
      toggleRow('certOnly', '只看 S / A 级', '仅按核验等级筛，不代表可买') +
      '</div></div>';
    const foot = '<button type="button" class="btn ghost" id="fReset">重置</button><button type="button" class="btn primary" id="fApply">应用筛选</button>';
    openSheet('筛选条件', body, foot, function () {
      const root = $('sheetBody');
      root.addEventListener('click', function (e) {
        const b = e.target.closest('[data-board]');
        if (b) { root.querySelectorAll('[data-board]').forEach(function (x) { x.classList.toggle('on', x === b); }); return; }
        const t = e.target.closest('[data-toggle]');
        if (t) { const sw = t.querySelector('.switch'); const on = !sw.classList.contains('on'); sw.classList.toggle('on', on); t.setAttribute('aria-checked', String(on)); }
      });
      $('fReset').onclick = function () { resetFilters(); saveState(); recompute(); renderAll(); closeSheet(); toast('已重置为默认条件'); maybeScanTA(); };
      $('fApply').onclick = function () {
        const num = function (id, def) { const el = $('f_' + id); const v = parseFloat(el.value); return isNaN(v) ? def : v; };
        const f = state.filters;
        const readPair = function (a, b) {
          let x = num(a, f[a]), y = num(b, f[b]);
          if (x > y) { const t = x; x = y; y = t; }
          f[a] = x; f[b] = y;
        };
        if (c.type === 'board') readPair('bidMin', 'bidMax'); else readPair('chgMin', 'chgMax');
        readPair('vrMin', 'vrMax'); readPair('toMin', 'toMax'); readPair('prMin', 'prMax'); readPair('mvMin', 'mvMax');
        // 清理越界默认值
        if (f.vrMax > 99) f.vrMax = 99; if (f.toMax > 99) f.toMax = 99; if (f.prMax > 999) f.prMax = 999;
        const onBoard = root.querySelector('#fBoard .on');
        state.board = onBoard ? onBoard.dataset.board : 'all';
        ['filterST', 'filterNew', 'filterAvg', 'filterInflow', 'certOnly'].forEach(function (k) {
          const el = root.querySelector('[data-toggle="' + k + '"]');
          if (el) f[k] = el.querySelector('.switch').classList.contains('on');
        });
        saveState(); recompute(); renderAll(); closeSheet(); toast('已应用筛选 · 候选 ' + state.stocks.length + ' 只'); maybeScanTA();
      };
    });
  }

  function openSnapshotSheet(hm) {
    const date = E.todayISO(), arch = loadArch(), it = arch[date] && arch[date].items[hm];
    if (!it) return;
    let html = '<div class="stat-row" style="margin-bottom:0">' +
      '<div class="stat"><b>' + (it.temp == null ? '--' : it.temp + '°') + '</b><span>' + esc(it.level || '温度') + '</span></div>' +
      '<div class="stat"><b>' + it.total + '</b><span>候选</span></div>' +
      '<div class="stat"><b>' + it.buyCount + '</b><span>可买</span></div></div>';
    if (it.stocks && it.stocks.length) {
      html += '<div class="f-group"><div class="f-title">候选明细 · ' + esc(it.modeName) + (it.auto ? ' · 自动' : ' · 手动') + '</div><div>' + it.stocks.map(function (s) {
        const adv = s.adv || {};
        return '<div class="snap-stock"><b>' + esc(s.name) + ' <span class="st">' + s.code + '</span></b><span class="tag' + (s.level === 'S' ? ' gold' : '') + '">' + s.level + '</span><span class="st">' + esc(s.buyLabel || '') + '</span><span class="sc">' + s.total + '</span></div>';
      }).join('') + '</div></div>';
      const top = it.stocks[0], adv = top.adv || {};
      if (top && adv.buy != null) {
        html += '<div class="f-group"><div class="f-title">首选交易计划 · ' + esc(top.name) + '</div><div class="plan-grid"><div><span>买点</span><b>' + adv.buy.toFixed(2) + '</b><i>快照价</i></div><div><span>止盈一</span><b class="up">' + adv.tp1.toFixed(2) + '</b></div><div><span>止盈二</span><b class="up">' + adv.tp2.toFixed(2) + '</b></div><div><span>止损</span><b class="down">' + adv.stop.toFixed(2) + '</b></div></div></div>';
      }
    } else {
      html += '<div class="empty" style="padding:16px 0"><p>该分钟没有候选股票</p></div>';
    }
    openSheet('快照 ' + hm, html);
  }

  /* ================= 计算与加载 ================= */
  async function syncDark(force) {
    if (!JJ.Dark) { E.setDark(null); return false; }
    try { const r = await JJ.Dark.ensure(!!force); E.setDark(r); return true; }
    catch (e) { E.setDark(null); return false; }
  }
  function recompute() {
    const r = E.computeMode(state.mode, state.filters, state.board);
    state.stocks = r.stocks; state.funnel = r.funnel; state.pendingTA = r.pending || [];
    state.limit = 24;
    state.advice = E.buildAdvice(state.stocks, state.mode);
    state.hot = E.computeHotSectors();
    state.tomorrow = E.computeTomorrow();
    if (state.openCode && !state.stocks.some(function (s) { return s.code === state.openCode; })) state.openCode = null;
  }
  function renderAll() {
    renderHeaderStatus(); renderModes(); renderCtx(); renderResultBar(); renderPick(); renderTABar(); renderMarket(); renderRec();
  }

  /* 原版规则：9:26 后仍无 9:25 快照 → 打板模式用分时重建 9:25 竞价口径 */
  function needRebuild() {
    return state.ready && !S.snapActive && E.isAfterAuction() && E.MODE_CONFIG[state.mode].type === 'board';
  }
  let rebuilding = false, rebuildKey = '';
  async function tryRebuild() {
    const key = E.todayDateStr() + '|' + state.mode;
    if (rebuilding || rebuildKey === key) return;
    rebuildKey = key;
    rebuilding = true;
    try {
      const ok = await E.rebuildBoardSnapshot(state.mode);
      if (ok) { recompute(); renderAll(); toast('已按 9:25 竞价分时重建评分'); }
    } catch (e) { /* 分时接口不可用时保持实时口径 */ }
    finally { rebuilding = false; }
  }

  async function loadAll(silent) {
    if (state.loading) return;
    state.loading = true; state.error = null;
    rebuildKey = '';
    renderHeaderStatus();
    if (!silent) { $('stockList').innerHTML = '<div class="skel sm"></div><div class="skel"></div><div class="skel"></div>'; }
    try {
      const darkP = syncDark(false);
      await E.loadAll(function () {});
      await darkP;
      state.ready = true;
      recompute();
      renderAll();
      if (isTAMode(state.mode)) maybeScanTA();
      if (needRebuild()) tryRebuild();
    } catch (err) {
      state.error = (err && err.message) || '行情加载失败';
      state.ready = false;
      renderPick();
      toast(state.error, 'err');
    } finally {
      state.loading = false;
      renderHeaderStatus();
    }
  }

  async function refresh(manual) {
    if (state.loading) return;
    if (!state.ready) { loadAll(); return; }
    state.loading = true; renderHeaderStatus();
    try {
      await E.refreshQuotes();
      await syncDark(manual === true);
      recompute(); renderAll();
      toast('已刷新 · ' + E.MODE_CONFIG[state.mode].name + ' 候选 ' + state.stocks.length + ' 只');
      if (manual === true && isTAMode(state.mode) && !E.taFresh()) startTAScan(true);
      if (needRebuild()) tryRebuild();
    } catch (e) {
      toast('刷新失败：' + ((e && e.message) || '网络异常'), 'err');
    } finally { state.loading = false; renderHeaderStatus(); }
  }

  /* ================= 导航 ================= */
  /* 底部胶囊指示器：贴到当前 tab 的位置与宽度（滑动由 .tab-glider 的 transition 完成） */
  function syncTabGlider(instant) {
    const mb = document.getElementById('modeBar');
    if (mb) mb.hidden = state.tab !== 'pick';
    const rb = document.getElementById('btnRefresh');
    if (rb) rb.hidden = state.tab !== 'pick';
    const bar = document.querySelector('.tabbar'), gl = document.getElementById('tabGlider');
    if (!bar || !gl) return;
    if (state.tab !== 'pick') {
      document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + state.tab); });
      document.querySelectorAll('.tab').forEach(function (t) {
        const on = t.dataset.tab === state.tab;
        t.classList.toggle('active', on); t.setAttribute('aria-selected', String(on));
      });
    }
    const btn = bar.querySelector('.tab.active');
    if (!btn) return;
    const br = btn.getBoundingClientRect(), tr = bar.getBoundingClientRect();
    if (!br.width) return;
    if (instant) gl.style.transition = 'none';
    gl.style.width = br.width + 'px';
    gl.style.transform = 'translateX(' + (br.left - tr.left) + 'px)';
    if (instant) {
      requestAnimationFrame(function () { requestAnimationFrame(function () { gl.style.transition = ''; }); });
    }
  }
  function switchTab(tab) {
    if (state.tab === tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    state.tab = tab;
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + tab); });
    document.querySelectorAll('.tab').forEach(function (t) {
      const on = t.dataset.tab === tab;
      t.classList.toggle('active', on); t.setAttribute('aria-selected', String(on));
    });
    syncTabGlider();
    if (tab === 'pick') syncModeFade();
    if (tab === 'market') renderMarket();
    if (tab === 'rec') renderRec();
    window.scrollTo(0, 0);
  }

  function switchMode(mode) {
    if (mode === state.mode || !E.MODE_CONFIG[mode]) return;
    state.mode = mode;
    state.openCode = null;
    applyModeDefaults(mode);
    saveState();
    if (state.ready) recompute();
    updateModeChips(); renderCtx(); renderResultBar(); renderPick(); renderTABar();
    if (state.ready) renderRec();
    if (isTAMode(mode)) maybeScanTA();
    centerModeChip(true);
    // 切到打板模式且 9:26 后仍无 9:25 快照时，尝试用分时重建竞价口径
    if (needRebuild()) tryRebuild();
  }

  /* ================= 事件 ================= */
  function bind() {
    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { switchTab(t.dataset.tab); });
    });
    $('modeScroll').addEventListener('click', function (e) {
      const b = e.target.closest('.mode-chip'); if (b) switchMode(b.dataset.mode);
    });
    $('modeScroll').addEventListener('scroll', syncModeFade, { passive: true });
    $('ctxTempBtn').addEventListener('click', function () { switchTab('market'); });
    $('ctxGoMarket').addEventListener('click', function () { switchTab('market'); });
    $('openFilter').addEventListener('click', openFilterSheet);
    $('activeFilters').addEventListener('click', function (e) { if (e.target.closest('[data-open-filter]')) openFilterSheet(); });
    $('btnRefresh').addEventListener('click', function () { refresh(true); });
    $('taBar').addEventListener('click', function (e) { if (e.target.closest('[data-ta-refresh]')) startTAScan(true); });
    $('btnExport').addEventListener('click', doExport);
    $('stockList').addEventListener('click', function (e) {
      if (e.target.closest('[data-retry]')) { loadAll(); return; }
      if (e.target.closest('[data-reset-filters]')) { resetFilters(); saveState(); if (state.ready) recompute(); renderAll(); toast('已重置筛选条件'); maybeScanTA(); return; }
      if (e.target.closest('[data-more]')) { state.limit += 24; renderPick(); return; }
      const card = e.target.closest('.stock-card'); if (!card) return;
      const code = card.dataset.code;
      /* 展开/收起：只认「核验 · 计划 · 资金」这一行 */
      if (e.target.closest('.sc-exp')) {
        state.openCode = (state.openCode === code) ? null : code;
        renderPick();
        if (state.openCode) {
          const el = document.querySelector('.stock-card[data-code="' + code + '"]');
          if (el && el.scrollIntoView) { try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e2) { /* ignore */ } }
        }
        return;
      }
      /* 其余区域（含「K线图」）：弹出 K 线详情 */
      const st = state.stocks.filter(function (x) { return x.code === code; })[0] || null;
      if (window.JJ.KlineModal) window.JJ.KlineModal.open(code, { name: st ? st.name : '', stock: st });
    });
    $('stockList').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.stock-card'); if (card) { e.preventDefault(); card.click(); }
    });
    $('sheetRoot').addEventListener('click', function (e) { if (e.target.closest('[data-close]')) closeSheet(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('sheetRoot').classList.contains('open')) closeSheet(); });
    $('btnSave').addEventListener('click', function () {
      if (!state.ready) { toast('行情尚未加载完成', 'err'); return; }
      if (saveSnapshot(false)) toast('已存档 ' + pad2(E.getBJDate().getHours()) + ':' + pad2(E.getBJDate().getMinutes()));
    });
    $('btnCsv').addEventListener('click', exportCsv);
    $('recList').addEventListener('click', function (e) {
      const b = e.target.closest('[data-snap]'); if (b) openSnapshotSheet(b.dataset.snap);
    });
    // 模态：点击背景 / 关闭按钮统一由上面的委托处理
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { state.lastAutoMin = ''; }
    });
  }

  /* ================= 定时任务 ================= */
  function tick() {
    renderHeaderStatus();
    // 买入窗口倒计时
    const w = E.checkBuyWindow(state.mode);
    const wt = $('winTag');
    if (wt) wt.textContent = '窗口剩 ' + E.hhmm(w.remainSec);
    // 自动存档（每分钟一条）
    if (state.ready && archiveWindowNow()) {
      const d = E.getBJDate(), hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      if (hm !== state.lastAutoMin) { state.lastAutoMin = hm; saveSnapshot(true); }
    }
    // 9:26 后仍无 9:25 快照（如页面在 9:25 窗口外打开/切到打板模式）→ 自动按分时重建
    if (needRebuild()) tryRebuild();
  }
  function autoRefresh() {
    if (!state.ready || state.loading) return;
    if (document.visibilityState !== 'visible') return;
    if (E.isWeekend()) return;
    const m = E.getBJDate().getHours() * 60 + E.getBJDate().getMinutes();
    if (m >= 9 * 60 + 15 && m <= 15 * 60 + 5) refresh();
  }

  /* ================= 启动 ================= */
  function init() {
    loadState();
    bind();
    renderModes(); renderCtx(); renderHeaderStatus();
    // 先渲染一次（无数据状态），数据到达后 renderAll
    loadAll();
    setInterval(tick, 1000);
    setInterval(autoRefresh, 60000);
    syncTabGlider(true);
    window.addEventListener('resize', function () { syncTabGlider(true); syncModeFade(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { syncTabGlider(true); });
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* ignore */ });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
