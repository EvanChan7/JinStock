/* ============================================================
   K 线详情弹窗（移动端底部弹层）
   - 内容参照「逆天改命炒股工具终极版」的个股详情卡：
     名称 / 代码 / 市场 + 现价 + 涨跌 + 关键数据网格（今开·最高·最低·昨收·成交量·成交额·振幅·涨停价·MA5/10/20/60·近5/10/20日）
     + 日K蜡烛图（MA5/10/20/60 均线）+ 成交量 + 按住滑动看某一天 + 当日资金结构
   - 数据：腾讯日线前复权（JJ.Api.fetchDailyKline）+ 当前行情快照（资金结构）
   ============================================================ */
(function () {
  'use strict';
  const JJ = window.JJ = window.JJ || {};
  const VISIBLE = 120;      // 图上显示最近 120 根
  const FETCH = 180;        // 多取 60 根用于 MA60 预热，保证可见区间均线完整
  const MA_COLORS = { 5: '#f5b544', 10: '#4d9dff', 20: '#c77dff', 60: '#64d2ff' };
  const C_UP = '#ff453a', C_DOWN = '#30d158';
  const CACHE = {};         // code -> { t, rows, ma }

  let cur = null, rows = [], maSeries = null, hover = -1, quote = null, unitLots = 1, name = '', token = 0;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function n2(v) { return (Math.round(v * 100) / 100).toFixed(2); }
  function sgn(v) { return (v > 0 ? '+' : '') + v.toFixed(2); }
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
  function detectLots(list) {
    for (let i = list.length - 1; i >= 0 && i >= list.length - 6; i--) {
      const b = list[i];
      if (b.v > 0 && b.a > 0 && b.c > 0) return (b.a / b.v) > b.c * 10 ? 1 : 0.01;
    }
    return 1;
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
    const ind = $('klInd');
    if (ind) { const t = (quote && quote.industry) || ''; ind.textContent = t; ind.hidden = !t; }
    $('klLast').textContent = '—';
    $('klLast').className = 'kl-price';
    $('klChg').textContent = '';
    $('klChg').className = 'kl-chg';
    $('klChgAmt').textContent = '';
    $('klNote').textContent = '正在读取日K…';
    $('klNote').className = 'kl-note';
    $('klGrid').innerHTML = '';
    $('klMeta').innerHTML = '';
    $('klFund').innerHTML = '';
    rows = []; maSeries = null; hover = -1; unitLots = 1;

    $('klRoot').classList.add('open');
    $('klRoot').setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';

    /* 先用行情快照把头部和资金填上，日K 回来再补全 */
    if (quote) {
      const chg = quote.realChange || 0;
      $('klLast').textContent = n2(quote.price || 0);
      $('klLast').className = 'kl-price ' + cls(chg);
      $('klChg').textContent = (chg > 0 ? '+' : '') + chg.toFixed(2) + '%';
      $('klChg').className = 'kl-chg ' + cls(chg);
      const diff = (quote.price || 0) - (quote.prevClose || 0);
      $('klChgAmt').textContent = (diff > 0 ? '+' : '') + diff.toFixed(2);
      renderFund(quote);
    }

    const hit = CACHE[code];
    if (hit && Date.now() - hit.t < 300000) { apply(hit.rows, hit.ma, my); return; }

    JJ.Api.fetchDailyKline(code, FETCH).then(function (list) {
      if (cur !== code || my !== token) return;
      if (!list || !list.length) { fail('未取到日K数据'); return; }
      const ma = computeMA(list);
      CACHE[code] = { t: Date.now(), rows: list, ma: ma };
      apply(list, ma, my);
    }, function () {
      if (cur !== code || my !== token) return;
      fail('取日K失败');
    });
  }

  function fail(msg) {
    $('klNote').textContent = msg + '（检查网络后重新点开卡片，或点下方按钮去外部查看）';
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
  function apply(list, ma, my) {
    if (my !== token) return;
    rows = list; maSeries = ma; hover = -1; unitLots = detectLots(list);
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

    const g = [];
    g.push(kv('今开', n2(last.o), cls(last.o - prev)));
    g.push(kv('最高', n2(last.h), 'up'));
    g.push(kv('最低', n2(last.l), 'down'));
    g.push(kv('昨收', n2(prev)));
    g.push(kv('成交量', (vol / 1e4).toFixed(2) + '万手'));
    g.push(kv('成交额', amt > 0 ? money(amt) + '元' : '—'));
    g.push(kv('振幅', amp.toFixed(2) + '%'));
    g.push(kv('涨停价', n2(zt), 'up'));
    [5, 10, 20, 60].forEach(function (m) {
      const v = ma[m][n - 1];
      g.push(kv('MA' + m, v == null ? '—' : n2(v), v == null ? '' : (last.c >= v ? 'up' : 'down')));
    });
    [[5, '近5日'], [10, '近10日'], [20, '近20日']].forEach(function (p) {
      const i = n - 1 - p[0];
      if (i < 0) { g.push(kv(p[1], '—')); return; }
      const base = rows[i].c, v = base > 0 ? (last.c - base) / base * 100 : 0;
      g.push(kv(p[1], (v > 0 ? '+' : '') + v.toFixed(2) + '%', cls(v)));
    });
    $('klGrid').innerHTML = g.join('');
    if (quote) renderFund(quote);
    paint();
  }

  function kv(k, v, c) {
    return '<div class="kl-kv"><span class="k">' + esc(k) + '</span><b class="v ' + (c || '') + '">' + esc(v) + '</b></div>';
  }

  /* 当日资金结构（复用 .fund-rows 样式） */
  function renderFund(s) {
    const box = $('klFund'); if (!box) return;
    if (s._fundDataMissing) { box.innerHTML = ''; return; }
    const list = [
      { k: '主力净流入', v: s.mainInflow, em: true },
      { k: '超大单', v: s.superInflow },
      { k: '大单', v: s.bigInflow },
      { k: '中单', v: s.midInflow },
      { k: '小单', v: s.smallInflow }
    ];
    const max = Math.max.apply(null, list.map(function (r) { return Math.abs(r.v); }).concat([1]));
    const fmt = (JJ.Engine && JJ.Engine.fmtMoneySign) ? JJ.Engine.fmtMoneySign : function (v) { return money(v); };
    box.innerHTML = '<div class="kl-sec">' +
      '<div class="kl-sec-h"><span>资金结构</span><em>当日 · 现价 ' + n2(s.price || 0) + '</em></div>' +
      '<div class="fund-rows">' + list.map(function (r) {
        const w = Math.max(2, Math.round(Math.abs(r.v) / max * 50));
        return '<div class="fr"><span class="' + (r.em ? 'em' : '') + '">' + r.k + '</span>' +
          '<div class="fr-bar"><i class="' + (r.v >= 0 ? 'pos' : 'neg') + '" style="width:' + w + '%"></i></div>' +
          '<b class="' + (r.v >= 0 ? 'up' : 'down') + '">' + fmt(r.v) + '</b></div>';
      }).join('') + '</div></div>';
  }

  /* ---------------- 画图 ---------------- */
  const PAD_L = 4, PAD_R = 46, PAD_T = 10, PAD_B = 18;

  function paint() {
    const cv = $('klK'), vc = $('klV');
    if (!cv || !rows.length) return;
    const n = rows.length, start = Math.max(0, n - VISIBLE);
    const view = rows.slice(start);
    const vn = view.length;
    const ma = {};
    [5, 10, 20, 60].forEach(function (m) { ma[m] = maSeries[m].slice(start); });

    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const cssW = Math.round(cv.getBoundingClientRect().width) || 360;
    const cssH = Math.max(200, Math.min(280, Math.round(cssW * 0.62)));
    const vH = 70;

    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
    cv.style.height = cssH + 'px';
    vc.width = Math.round(cssW * dpr); vc.height = Math.round(vH * dpr);
    vc.style.height = vH + 'px';

    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const vctx = vc.getContext('2d');
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    vctx.clearRect(0, 0, cssW, vH);

    const plotW = cssW - PAD_L - PAD_R, plotH = cssH - PAD_T - PAD_B;

    let hi = -Infinity, lo = Infinity, maxV = 0;
    view.forEach(function (r) {
      if (r.h > hi) hi = r.h;
      if (r.l < lo) lo = r.l;
      if (r.v > maxV) maxV = r.v;
    });
    [5, 10, 20, 60].forEach(function (m) {
      ma[m].forEach(function (v) { if (v != null) { if (v > hi) hi = v; if (v < lo) lo = v; } });
    });
    const pad = (hi - lo) * 0.06 || Math.max(hi * 0.02, 0.01);
    hi += pad; lo -= pad;

    function X(i) { return PAD_L + (plotW / vn) * (i + 0.5); }
    function Y(p) { return PAD_T + plotH * (1 - (p - lo) / (hi - lo)); }
    const bw = Math.max(1.2, (plotW / vn) * 0.66);

    /* 网格 + 价格刻度 */
    ctx.font = '10px ' + (getComputedStyle(document.body).getPropertyValue('--num') || 'monospace');
    ctx.lineWidth = 1;
    ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) {
      const y = Math.round(PAD_T + (plotH / 4) * g) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,.06)';
      ctx.beginPath(); ctx.moveTo(PAD_L, y); ctx.lineTo(PAD_L + plotW, y); ctx.stroke();
      ctx.fillStyle = '#8e8e93';
      ctx.fillText((hi - (hi - lo) / 4 * g).toFixed(2), PAD_L + plotW + 6, y);
    }
    /* 日期刻度 */
    ctx.fillStyle = '#8e8e93';
    ctx.textBaseline = 'alphabetic';
    [0, Math.floor(vn / 2), vn - 1].forEach(function (i) {
      if (!view[i]) return;
      const txt = String(view[i].d).slice(5, 10);
      const w = ctx.measureText(txt).width;
      let x = X(i) - w / 2;
      x = Math.max(PAD_L, Math.min(x, PAD_L + plotW - w));
      ctx.fillText(txt, x, cssH - 4);
    });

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

    /* 均线 */
    [5, 10, 20, 60].forEach(function (m) {
      ctx.strokeStyle = MA_COLORS[m]; ctx.lineWidth = 1.1; ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < vn; i++) {
        const v = ma[m][i];
        if (v == null) continue;
        if (!started) { ctx.moveTo(X(i), Y(v)); started = true; } else ctx.lineTo(X(i), Y(v));
      }
      ctx.stroke();
    });

    /* 成交量 */
    const vh = vH - 16;
    view.forEach(function (r, i) {
      const up = r.c >= r.o;
      vctx.fillStyle = up ? 'rgba(255,69,58,.75)' : 'rgba(48,209,88,.75)';
      const h = maxV > 0 ? (r.v / maxV) * vh : 0;
      vctx.fillRect(X(i) - bw / 2, vh - h + 10, bw, Math.max(1, h));
    });
    vctx.fillStyle = '#8e8e93'; vctx.font = '10px ' + (getComputedStyle(document.body).getPropertyValue('--num') || 'monospace');
    vctx.fillText('成交量 ' + (maxV * unitLots / 1e4).toFixed(1) + '万手', 4, 10);

    /* 十字光标 */
    if (hover >= 0 && hover < vn) {
      const r = view[hover];
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(X(hover), PAD_T); ctx.lineTo(X(hover), PAD_T + plotH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(PAD_L, Y(r.c)); ctx.lineTo(PAD_L + plotW, Y(r.c)); ctx.stroke();
      ctx.setLineDash([]);
      const prev = hover > 0 ? view[hover - 1].c : r.o;
      const chg = prev > 0 ? (r.c - prev) / prev * 100 : 0;
      $('klMeta').innerHTML = '<span>' + String(r.d).slice(0, 10) + '</span>' +
        '<span>开 <b>' + n2(r.o) + '</b></span><span>高 <b class="up">' + n2(r.h) + '</b></span>' +
        '<span>低 <b class="down">' + n2(r.l) + '</b></span><span>收 <b>' + n2(r.c) + '</b></span>' +
        '<span>涨跌 <b class="' + cls(chg) + '">' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%</b></span>' +
        '<span>量 <b>' + (r.v * unitLots / 1e4).toFixed(1) + '万手</b></span>';
    } else {
      const last = view[vn - 1], prev = vn > 1 ? view[vn - 2].c : last.o;
      const ch = prev > 0 ? (last.c - prev) / prev * 100 : 0;
      let hiV = -Infinity, loV = Infinity;
      view.forEach(function (r) { if (r.h > hiV) hiV = r.h; if (r.l < loV) loV = r.l; });
      $('klMeta').innerHTML = '<span>最新 ' + String(last.d).slice(0, 10) + '</span>' +
        '<span>收 <b>' + n2(last.c) + '</b></span>' +
        '<span>涨跌 <b class="' + cls(ch) + '">' + (ch > 0 ? '+' : '') + ch.toFixed(2) + '%</b></span>' +
        '<span>近' + vn + '日高 <b>' + n2(hiV) + '</b></span>' +
        '<span>近' + vn + '日低 <b>' + n2(loV) + '</b></span>';
    }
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
    const cv = $('klK');
    cv.addEventListener('mousemove', function (e) { pick(e.clientX); });
    cv.addEventListener('mouseleave', function () { hover = -1; paint(); });
    cv.addEventListener('touchstart', function (e) { if (e.touches && e.touches.length) pick(e.touches[0].clientX); }, { passive: true });
    cv.addEventListener('touchmove', function (e) { if (e.touches && e.touches.length) pick(e.touches[0].clientX); }, { passive: true });
    window.addEventListener('resize', function () {
      if (root.classList.contains('open') && rows.length) paint();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && root.classList.contains('open')) close();
    });
    $('klCopy').addEventListener('click', function () {
      if (!cur) return;
      const btn = $('klCopy'), code = cur;
      function done(ok) {
        btn.textContent = ok ? '已复制' : '复制失败';
        setTimeout(function () { btn.textContent = '复制代码'; }, 1200);
      }
      function legacy() {
        try {
          const ta = document.createElement('textarea');
          ta.value = code; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          const ok = document.execCommand('copy');
          ta.remove(); done(!!ok);
        } catch (e) { done(false); }
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(function () { done(true); }, legacy);
      } else legacy();
    });
    $('klEm').addEventListener('click', function () {
      if (!cur) return;
      const mk = /^[69]/.test(cur) ? 'sh' : (/^[48]/.test(cur) ? 'bj' : 'sz');
      window.open('https://quote.eastmoney.com/' + mk + cur + '.html', '_blank', 'noopener');
    });
    $('klThs').addEventListener('click', function () {
      if (!cur) return;
      window.open('http://stockpage.10jqka.com.cn/' + cur + '/', '_blank', 'noopener');
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();

  window.JJ.KlineModal = { open: open, close: close, _paint: paint };
})();
