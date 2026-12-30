/* 数据层 · 全部优先使用东方财富行情接口
 * 行情快照   : push2dycalc.eastmoney.com/api/qt/clist/get  （全市场 5500+ 一次返回，含主力资金）
 * 涨停池     : push2ex.eastmoney.com/getTopicZTPool         （含封板时间/封单/连板/炸板次数/行业）
 * 分时(盘后重建): push2his.eastmoney.com/api/qt/stock/trends2/get
 * 涨停原因   : datacenter-web.eastmoney.com（RPTA_WEB_ZT_GC，与原版同源，报表已下线时自动降级）
 *              失败时用 data.10jqka.com.cn 题材补充，再失败由引擎按东财行业 hybk 归因
 * 所有接口先用 fetch（东财回显 CORS），失败自动降级 JSONP(cb=)，以适配 GitHub Pages 等任意静态域名。
 */
(function () {
  'use strict';
  window.JJ = window.JJ || {};
  const UA_UT_CLIST = 'c92c50e6b0fab2c17cd5e276e9a79c42';
  const UT_ZT = '7eea3edcaed734bea9cbfc24409ed989';
  const UT_TRENDS = 'fa5fd1943c7b386f172d6893dbfba10b';

  function jsonp(url, cbParam, timeout) {
    cbParam = cbParam || 'cb';
    timeout = timeout || 8000;
    return new Promise(function (resolve, reject) {
      const cbName = 'jq_' + Math.random().toString(36).slice(2);
      const sep = url.indexOf('?') >= 0 ? '&' : '?';
      const script = document.createElement('script');
      let done = false;
      const timer = setTimeout(function () { if (!done) { done = true; cleanup(); reject(new Error('请求超时')); } }, timeout);
      function cleanup() {
        clearTimeout(timer);
        try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      }
      window[cbName] = function (data) { if (done) return; done = true; cleanup(); resolve(data); };
      script.onerror = function () { if (done) return; done = true; cleanup(); reject(new Error('网络请求失败')); };
      script.src = url + sep + cbParam + '=' + cbName;
      document.body.appendChild(script);
    });
  }

  function fetchOnce(url, timeout) {
    return new Promise(function (resolve, reject) {
      const ctl = new AbortController();
      const tid = setTimeout(function () { ctl.abort(); }, timeout);
      fetch(url, { signal: ctl.signal, cache: 'no-store' })
        .then(function (r) { clearTimeout(tid); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(resolve)
        .catch(function (e) { clearTimeout(tid); reject(e); });
    });
  }

  /* fetch 优先 → JSONP 兜底 */
  async function getJSON(url, timeout) {
    timeout = timeout || 9000;
    try {
      const j = await fetchOnce(url, Math.min(timeout, 8000));
      if (j != null) return j;
    } catch (e) { /* 继续尝试 JSONP */ }
    return jsonp(url, 'cb', timeout);
  }

  function stamp(url) { return url + (url.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now(); }

  /* 全市场 A 股快照（沪深主板 / 创业板 / 科创板）
   * fs 顺序、fields 集合与原版保持逐字一致（原版注释：移除 f124 以免接口返回空） */
  async function fetchQuotes() {
    const fs = 'm:1+t:2,m:0+t:6,m:1+t:23,m:0+t:80';
    const fields = 'f2,f3,f4,f5,f6,f8,f10,f12,f14,f15,f16,f17,f18,f20,f21,f26,f62,f66,f72,f78,f84,f100,f103,f184';
    const url = stamp('https://push2dycalc.eastmoney.com/api/qt/clist/get?fs=' + fs + '&fltt=2&invt=2&fields=' + fields + '&fid=f3&po=1&pn=1&pz=6000&np=1&ut=' + UA_UT_CLIST);
    const j = await getJSON(url, 12000);
    const diff = j && j.data && j.data.diff;
    if (!Array.isArray(diff) || diff.length < 500) throw new Error('行情数据为空');
    return diff;
  }

  /* 指定交易日涨停池 */
  async function fetchZTPool(dateStr) {
    const url = stamp('https://push2ex.eastmoney.com/getTopicZTPool?ut=' + UT_ZT + '&dpt=wz.ztzt&Pageindex=0&Pagesize=1000&sort=fbt%3Aasc&date=' + dateStr);
    try {
      const j = await getJSON(url, 8000);
      return (j && j.data && Array.isArray(j.data.pool)) ? j.data.pool : [];
    } catch (e) { return []; }
  }

  /* 近 N 个交易日涨停池（从昨日往前数，跳过周末，取有数据的交易日） */
  async function fetchRecentZTPools(nDays, getBJDate, fmtDate) {
    const days = [];
    const d = getBJDate();
    for (let t = 0; t < 30 && days.length < nDays + 4; t++) {
      d.setDate(d.getDate() - 1);
      if (d.getDay() !== 0 && d.getDay() !== 6) days.push(fmtDate(d));
    }
    const out = [];
    for (let i = 0; i < days.length && out.length < nDays; i += 4) {
      const part = await Promise.all(days.slice(i, i + 4).map(async function (date) {
        return { date: date, pool: await fetchZTPool(date) };
      }));
      part.forEach(function (r) { if (r.pool && r.pool.length && out.length < nDays) out.push(r); });
    }
    return out;
  }

  /* 涨停原因（与原版同源：东财 datacenter RPTA_WEB_ZT_GC 优先；报表已下线时自动降级）
   * 源2：同花顺涨停题材（仅作补充，失败静默）；源3 由引擎按东财行业 hybk 归因 */
  async function fetchZTReasons(dateStr) {
    const map = {};
    /* 源1：东财涨停原因（原版逻辑，jsonp 参数名 callback） */
    try {
      const ymd = dateStr.slice(0, 4) + '-' + dateStr.slice(4, 6) + '-' + dateStr.slice(6, 8);
      const url = stamp('https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_WEB_ZT_GC&columns=ALL&filter=(TRADE_DATE%3D%27' + ymd + '%27)&pageNumber=1&pageSize=500&sortColumns=SECURITY_CODE&sortTypes=1&source=WEB&client=WEB');
      let j = null;
      try { j = await jsonp(url, 'callback', 6000); } catch (e) { j = await fetchOnce(url, 6000); }
      const rows = j && j.result && j.result.data;
      if (Array.isArray(rows) && rows.length) {
        rows.forEach(function (item) {
          const code = item.SECURITY_CODE || '';
          if (!code) return;
          map[code] = { reason: item.ZT_REASON || item.EXPLAIN || '', industry: item.INDUSTRY || '', zttj: item.ZT_STATISTICS || '', _src: 'em' };
        });
        if (Object.keys(map).length) return map;
      }
    } catch (e) { /* 报表下线 / 网络异常：继续降级 */ }
    /* 源2：同花顺题材（补充，浏览器端常被风控，静默降级） */
    try {
      const url = stamp('https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1&limit=300&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=' + dateStr);
      const j = await fetchOnce(url, 2500);
      if (j && j.status_code === 0 && j.data && Array.isArray(j.data.info)) {
        j.data.info.forEach(function (item) {
          const code = item.code || '';
          if (!code) return;
          map[code] = { reason: item.reason_type || '', industry: item.reason_type || '', zttj: item.high_days || '', _src: 'ths' };
        });
      }
    } catch (e) { /* 风控/超时：静默降级到东财行业归因 */ }
    return map;
  }

  /* 双日分时（盘后重建 9:25 竞价快照用） */
  async function fetchTrends2(code) {
    const secid = (code.startsWith('6') ? '1' : '0') + '.' + code;
    const url = stamp('https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=' + secid + '&fields1=f1,f2,f3&fields2=f51,f53,f56,f57&iscca=0&ndays=2&ut=' + UT_TRENDS);
    let j = null;
    try { j = await jsonp(url, 'cb', 6000); } catch (e) {
      try { j = await fetchOnce(url, 6000); } catch (e2) { return null; }
    }
    if (!j || !j.data || !Array.isArray(j.data.trends) || !j.data.trends.length) return null;
    const groups = {};
    j.data.trends.forEach(function (line) {
      const p = line.split(',');
      const d = p[0].slice(0, 10);
      (groups[d] = groups[d] || []).push(p);
    });
    const dates = Object.keys(groups).sort();
    if (!dates.length) return null;
    const today = dates[dates.length - 1];
    const yday = dates.length > 1 ? dates[dates.length - 2] : null;
    const first = groups[today][0];
    const price = parseFloat(first[1]) || 0;
    const vol = parseFloat(first[2]) || 0;
    const amt = parseFloat(first[3]) || 0;
    let yAmt = 0;
    if (yday) groups[yday].forEach(function (p) { yAmt += parseFloat(p[3]) || 0; });
    const vr = yAmt > 0 ? Math.max(0.2, Math.min(9, (amt / 5) / (yAmt / 240))) : 1;
    return { f2: String(price), f5: String(vol), f6: String(amt), f10: vr.toFixed(2) };
  }

  async function mapPool(list, fn, concurrency) {
    const out = {};
    let idx = 0;
    async function worker() {
      while (idx < list.length) {
        const c = list[idx++];
        try { const d = await fn(c); if (d) out[c] = d; } catch (e) { /* ignore */ }
      }
    }
    await Promise.all(Array.from({ length: concurrency || 6 }, worker));
    return out;
  }

  /* 腾讯日线（前复权）· 逐只拉取，用于「尾盘N」的牛熊辅助 / 主力状态 / BOLL 指标
   * 主源 proxy.finance.qq.com（CORS 开放，实测 1200 次并发 12 无拦截），备用 web.ifzq.gtimg.cn
   * 返回升序 [{ d, o, c, h, l, v }] */
  async function fetchTencentKline(sym, count) {
    const q = 'param=' + sym + ',day,,,' + (count || 280) + ',qfq';
    const urls = [
      'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?' + q,
      'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?' + q
    ];
    for (let k = 0; k < urls.length; k++) {
      let j = null;
      try { j = await fetchOnce(stamp(urls[k]), 8000); } catch (e) { continue; }
      const d = j && j.data && j.data[sym];
      const rows = d && (d.qfqday || d.day);
      if (!Array.isArray(rows) || !rows.length) continue;
      const out = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r || r.length < 6) continue;
        const c = parseFloat(r[2]);
        if (!(c > 0)) continue;
        out.push({ d: r[0], o: parseFloat(r[1]) || 0, c: c, h: parseFloat(r[3]) || 0, l: parseFloat(r[4]) || 0, v: parseFloat(r[5]) || 0, a: (parseFloat(r[8]) || 0) * 10000 });
      }
      if (out.length) return out;
    }
    return null;
  }
  function fetchDailyKline(code, count) {
    const sym = (code && code.charAt(0) === '6' ? 'sh' : 'sz') + code;
    return fetchTencentKline(sym, count);
  }
  function fetchIndexKline(sym, count) { return fetchTencentKline(sym, count); }

  window.JJ.Api = {
    fetchQuotes: fetchQuotes,
    fetchZTPool: fetchZTPool,
    fetchRecentZTPools: fetchRecentZTPools,
    fetchZTReasons: fetchZTReasons,
    fetchTrends2: fetchTrends2,
    fetchDailyKline: fetchDailyKline,
    fetchIndexKline: fetchIndexKline,
    mapPool: mapPool
  };
})();
