/* 极简 XLSX 导出：不依赖任何第三方库
 * Store 方式手写 ZIP + SpreadsheetML，Excel / WPS / Numbers 均可直接打开
 * 代码列写成文本（保留前导 0），涨幅 / 主力 / 价格列带数字格式 */
(function () {
  'use strict';
  const JJ = window.JJ = window.JJ || {};

  /* ---------- CRC32 ---------- */
  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  const ENC = new TextEncoder();
  function u8(s) { return ENC.encode(s); }

  /* ---------- ZIP（store，无压缩） ---------- */
  function zipStore(files) {
    const chunks = [], central = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
    const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;

    files.forEach(function (f) {
      const name = u8(f.name), data = f.data, crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, dosTime, true);
      dv.setUint16(12, dosDate, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, name.length, true);
      dv.setUint16(28, 0, true);
      local.set(name, 30);
      chunks.push(local, data);
      central.push({ name: name, crc: crc, size: data.length, offset: offset });
      offset += local.length + data.length;
    });

    const cdChunks = [];
    let cdSize = 0;
    central.forEach(function (e) {
      const cd = new Uint8Array(46 + e.name.length);
      const dv = new DataView(cd.buffer);
      dv.setUint32(0, 0x02014b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 20, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, dosTime, true);
      dv.setUint16(14, dosDate, true);
      dv.setUint32(16, e.crc, true);
      dv.setUint32(20, e.size, true);
      dv.setUint32(24, e.size, true);
      dv.setUint16(28, e.name.length, true);
      dv.setUint16(30, 0, true);
      dv.setUint16(32, 0, true);
      dv.setUint16(34, 0, true);
      dv.setUint16(36, 0, true);
      dv.setUint32(38, 0, true);
      dv.setUint32(42, e.offset, true);
      cd.set(e.name, 46);
      cdChunks.push(cd);
      cdSize += cd.length;
    });

    const eocd = new Uint8Array(22);
    const dv2 = new DataView(eocd.buffer);
    dv2.setUint32(0, 0x06054b50, true);
    dv2.setUint16(4, 0, true);
    dv2.setUint16(6, 0, true);
    dv2.setUint16(8, central.length, true);
    dv2.setUint16(10, central.length, true);
    dv2.setUint32(12, cdSize, true);
    dv2.setUint32(16, offset, true);
    dv2.setUint16(20, 0, true);

    const out = new Uint8Array(offset + cdSize + 22);
    let p = 0;
    chunks.concat(cdChunks, [eocd]).forEach(function (c) { out.set(c, p); p += c.length; });
    return out;
  }

  /* ---------- 表格列定义 ----------
   * t: 'int' 整数 | 's' 文本 | 'pct' 百分比（值 4.14 显示 4.14%）| 'wan' 万元 | 'p2' 两位小数 */
  const COLUMNS = [
    { k: '评分', w: 8, t: 'int' },
    { k: '股名', w: 14, t: 's' },
    { k: '代码', w: 11, t: 's' },
    { k: '涨幅', w: 10, t: 'pct' },
    { k: '主力', w: 13, t: 'wan' },
    { k: '买点', w: 9, t: 'p2' },
    { k: '止盈一', w: 9, t: 'p2' },
    { k: '止盈二', w: 9, t: 'p2' },
    { k: '止损', w: 9, t: 'p2' },
    { k: '所属行业', w: 16, t: 's' }
  ];
  /* cellXfs 下标：0 文本/默认 · 1 表头 · 2 百分比 · 3 万元 · 4 两位小数 */
  const STYLE_OF = { int: 0, s: 0, pct: 2, wan: 3, p2: 4 };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  }
  function colName(i) {
    let s = '';
    let n = i + 1;
    while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  function num(v) {
    const n = Number(v);
    if (!isFinite(n)) return null;
    return Math.round(n * 100) / 100;
  }

  function cellXml(ref, col, value, style) {
    if (col.t === 's') {
      const txt = value == null ? '' : String(value);
      if (!txt) return '';
      return '<c r="' + ref + '" t="inlineStr" s="' + style + '"><is><t xml:space="preserve">' + esc(txt) + '</t></is></c>';
    }
    const n = num(value);
    if (n === null) return '';
    return '<c r="' + ref + '" s="' + style + '"><v>' + n + '</v></c>';
  }

  function sheetXml(name, rows) {
    const cols = COLUMNS;
    const lastCol = colName(cols.length - 1);
    let out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    out += '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
    out += '<dimension ref="A1:' + lastCol + (rows.length + 1) + '"/>';
    out += '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
      '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>';
    out += '<sheetFormatPr defaultRowHeight="18"/>';
    out += '<cols>' + cols.map(function (c, i) {
      return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + c.w + '" customWidth="1"/>';
    }).join('') + '</cols>';
    out += '<sheetData>';
    /* 表头 */
    out += '<row r="1" ht="24" customHeight="1">' + cols.map(function (c, i) {
      return '<c r="' + colName(i) + '1" t="inlineStr" s="1"><is><t>' + esc(c.k) + '</t></is></c>';
    }).join('') + '</row>';
    /* 数据 */
    rows.forEach(function (row, ri) {
      const r = ri + 2;
      let line = '<row r="' + r + '">';
      cols.forEach(function (c, ci) {
        line += cellXml(colName(ci) + r, c, row[ci], STYLE_OF[c.t]);
      });
      line += '</row>';
      out += line;
    });
    out += '</sheetData>';
    out += '<autoFilter ref="A1:' + lastCol + (rows.length + 1) + '"/>';
    out += '</worksheet>';
    return out;
  }

  const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="3">' +
    '<numFmt numFmtId="164" formatCode="0.00&quot;%&quot;"/>' +
    '<numFmt numFmtId="165" formatCode="#,##0.00&quot;万&quot;"/>' +
    '<numFmt numFmtId="166" formatCode="0.00"/>' +
    '</numFmts>' +
    '<fonts count="2">' +
    '<font><sz val="11"/><color rgb="FF1C1C1E"/><name val="Arial"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF1C1C1E"/><name val="Arial"/></font>' +
    '</fonts>' +
    '<fills count="3">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFFD60A"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="5">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

  function buildXlsx(sheetName, rows) {
    const files = [
      { name: '[Content_Types].xml', data: u8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>') },
      { name: '_rels/.rels', data: u8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>') },
      { name: 'xl/workbook.xml', data: u8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="' + esc(sheetName) + '" sheetId="1" r:id="rId1"/></sheets></workbook>') },
      { name: 'xl/_rels/workbook.xml.rels', data: u8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>') },
      { name: 'xl/styles.xml', data: u8(STYLES_XML) },
      { name: 'xl/worksheets/sheet1.xml', data: u8(sheetXml(sheetName, rows)) }
    ];
    return zipStore(files);
  }

  /* ---------- 下载 ---------- */
  function download(bytes, filename, mime) {
    const blob = new Blob([bytes], { type: mime || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 4000);
  }

  /* rows: [[评分, 股名, 代码, 涨幅, 主力(万元), 买点, 止盈一, 止盈二, 止损, 行业], ...] */
  function exportStocks(sheetName, rows, filename) {
    const bytes = buildXlsx(sheetName, rows);
    download(bytes, filename);
    return bytes.length;
  }

  window.JJ.Export = { COLUMNS: COLUMNS, buildXlsx: buildXlsx, exportStocks: exportStocks, download: download, zipStore: zipStore, crc32: crc32 };
})();
