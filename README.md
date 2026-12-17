# 金姐打板 · A 股打板选股器（移动端 Web 版）

面向手机浏览器的 A 股短线打板选股工具：六种模式评分、市场情绪温度、今日操盘建议、热点板块、明日一进二预选、本地快照回看。纯静态站点，零构建、零后端，直接部署到 GitHub Pages 即可通过链接使用，也可"添加到主屏幕"当作 App 使用（PWA）。

> 评分是相对排序，「可买入」是多条件核验结果，不构成任何投资建议。

## 功能

| 视图 | 内容 |
| --- | --- |
| **选股**（默认） | 六模式切换（一进二 / 二进三 / 反包 / 尾盘 / 低吸 / 跌停）· 筛选底部弹层（板块、竞价/涨幅、量比、换手、股价、市值、剔 ST、剔次新、站上均价、只看 S/A）· 候选卡片（评分 / 等级 / 买入信号 / 核心指标 / 买卖计划）· 展开查看买入条件核验、交易计划、资金结构、涨停原因、昨日封板 |
| **市场** | 情绪温度（大数字 + 五档配色 + 指标格）· 今日操盘建议（方向 / 推荐模式 + 个股 / 理由）· 热点板块（最高连板 · 涨停家数 · 龙一至龙三）· 明日一进二预选 |
| **记录** | 今日快照列表（交易时段每分钟自动存档 + 立即存档）· 快照详情 · 导出 CSV · 数据来源与说明 |

其他：交易时段每 60 秒自动刷新、顶部手动刷新、买入窗口倒计时、9:25 竞价快照锁定（盘后尝试用东财分时重建）、设置与快照均保存在浏览器 `localStorage`。

## 数据源（优先东方财富）

| 数据 | 接口 | 说明 |
| --- | --- | --- |
| 全市场行情 + 主力资金 | `push2dycalc.eastmoney.com/api/qt/clist/get` | 沪深主板 / 创业板 / 科创板 5500+ 只一次返回，含超大 / 大 / 中 / 小单净流入 |
| 今日 / 近 8 日涨停池 | `push2ex.eastmoney.com/getTopicZTPool` | 封板时间、封单、连板数、炸板次数、行业 |
| 双日分时 | `push2his.eastmoney.com/api/qt/stock/trends2/get` | 仅用于盘后 9:25 竞价评分重建，不可用时自动降级为实时口径 |
| 涨停题材 | `data.10jqka.com.cn/dataapi/limit_up/limit_up_pool` | 东财涨停池无"涨停原因"字段，仅作题材文字补充；失败自动降级为东财行业 |

所有接口先 `fetch`（东财回显 CORS），失败自动降级 JSONP（`cb=`），无需任何代理或后端。

## 本地预览

```bash
cd 金姐打板选股器
python3 -m http.server 8765
# 打开 http://127.0.0.1:8765/
```

手机预览：手机与电脑同一 Wi-Fi，访问 `http://<电脑局域网IP>:8765/`（需把上面的 `--bind 127.0.0.1` 去掉）。

## 部署到 GitHub Pages

### 方式一：GitHub Actions（推荐，仓库已内置）

1. 在 GitHub 新建仓库（如 `jinjie-daban`），推送本目录：

   ```bash
   git remote add origin https://github.com/<你的用户名>/jinjie-daban.git
   git push -u origin main
   ```

2. 打开仓库 **Settings → Pages → Build and deployment → Source**，选择 **GitHub Actions**。
3. 推送 `main` 分支后自动触发 `.github/workflows/pages.yml`，部署完成后链接为：
   `https://<你的用户名>.github.io/jinjie-daban/`

### 方式二：分支直接发布

**Settings → Pages → Source** 选择 `Deploy from a branch` → `main` / `(root)`。根目录的 `index.html` 即入口（`.nojekyll` 已就位），`legacy/` 等目录不会被入口引用。

### 手机使用

- Safari / Chrome 打开链接 → 分享 → **添加到主屏幕**，即以全屏独立 App 形式启动（manifest + Service Worker 已配置）。
- 行情接口来自东方财富，若所在网络访问受限，请切换网络后重试。

## 目录结构

```
index.html                 页面骨架（三视图 + 底部导航 + 底部弹层）
manifest.webmanifest       PWA 清单
sw.js                      应用外壳缓存（行情接口不缓存）
assets/
  css/app.css              设计系统与组件样式（深色 / 大圆角 / 4pt 间距）
  js/api.js                数据层：东财接口 + fetch→JSONP 降级
  js/engine.js             选股引擎：六模式评分 / 温度 / 建议 / 预选 / 9:25 快照
  js/app.js                界面层：渲染 / 交互 / 筛选弹层 / 本地快照 / CSV
  fonts/                   MiSans 数字字体子集
  icons/                   PWA 图标
legacy/                    旧版本地 App 与单文件 HTML 归档（不参与部署）
.github/workflows/pages.yml
```

## 维护提示

- 修改 `assets/` 下的样式或脚本后，请同步把 `sw.js` 里的 `CACHE = 'jj-shell-v1'` 版本号 +1，否则手机端可能继续使用旧缓存。
- 评分口径、模式阈值、温度公式集中在 `assets/js/engine.js`，与旧版保持一致。
- 快照与设置保存在本机浏览器：清理站点数据 / 换浏览器会丢失，重要快照请导出 CSV。

## 已知限制

- 涨停原因依赖同花顺补充接口，可能被其风控拦截，此时仅显示东财行业。
- 盘后分时重建依赖 `push2his` 接口，若被限流则沿用实时收盘口径，不阻塞页面。
- 非交易日 / 节假日不自动存档；没有交易日历接口，节假日可能被当作普通工作日处理。
- 东方财富接口为公开网页接口，无 SLA，字段或风控策略可能变化。
