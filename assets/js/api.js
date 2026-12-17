/* 数据层 · 全部优先使用东方财富行情接口
 * 行情快照   : push2dycalc.eastmoney.com/api/qt/clist/get  （全市场 5500+ 一次返回，含主力资金）
 * 涨停池     : push2ex.eastmoney.com/getTopicZTPool         （含封板时间/封单/连板/炸板次数/行业）
 * 分时(盘后重建): push2his.eastmoney.com/api/qt/stock/trends2/get
 * 涨停原因   : data.10jqka.com.cn（东财涨停池无此字段，仅作题材补充；失败自动降级到东财行业）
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

  /* 全市场 A 股快照（沪深主板 / 创业板 / 科创板） */
  async function fetchQuotes() {
    const fs = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23';
    const fields = 'f2,f3,f4,f5,f6,f8,f10,f12,f14,f15,f16,f17,f18,f20,f21,f26,f62,f66,f72,f78,f84,f100,f124';
    const url = stamp('https://push2dycalc.eastmoney.com/api/qt/clist/get?pn=1&pz=6000&po=1&np=1&fltt=2&invt=2&fid=f3&fs=' + fs + '&fields=' + fields + '&ut=' + UA_UT_CLIST);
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

  /* 涨停原因（同花顺题材接口，仅作补充；失败静默返回空） */
  async function fetchZTReasons(dateStr) {
    const map = {};
    try {
      const url = stamp('https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1&limit=300&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=' + dateStr);
      const j = await fetchOnce(url, 3500);
      if (j && j.status_code === 0 && j.data && Array.isArray(j.data.info)) {
        j.data.info.forEach(function (item) {
          const code = item.code || '';
          if (!code) return;
          map[code] = { reason: item.reason_type || '', zttj: item.high_days || '', _src: 'ths' };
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

  window.JJ.Api = {
    fetchQuotes: fetchQuotes,
    fetchZTPool: fetchZTPool,
    fetchRecentZTPools: fetchRecentZTPools,
    fetchZTReasons: fetchZTReasons,
    fetchTrends2: fetchTrends2,
    mapPool: mapPool
  };
})();
