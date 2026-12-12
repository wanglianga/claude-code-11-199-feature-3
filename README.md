# 电子纸展牌校样台 · 现场回读核对与局部更新预演（React + TypeScript + Vite）

馆员在布展现场完成两件事：核对电子纸屏是否真的刷成 B 版（现场回读校样台），
以及拿着旧牌（A 版）预演一次 A→B 的局部刷新并把更新文件交给模拟屏（局部更新预演）。
目标校样、设备回读与更新画面均为 **192×96** 的三色合成色槽：
**纸白 `0 = #F7F4E7`、黑墨 `1 = #171D1A`、红墨 `2 = #A4242E`**。

应用顶部两个标签页切换工作台，共用同一份 `public/panels/*.raw` 色槽数据：

| 工作台 | 职责 |
| --- | --- |
| 局部更新预演（默认） | 从现场 A 版原图与同处 B 版校样规划 **1..2 个差异矩形**，生成并下载模拟屏既有格式的 `.epd` 更新文件；模拟屏读取该文件在 A 原图上复现 B 版；每份实送文件硬性 **≤ 3 KiB** |
| 现场回读校样台 | 0-1 交付保留：设备回读保留实际装向、核对时按 180° 对齐到目标校样原生坐标、位置 + 逐像素双门禁签认、画布读回 130 000 原生像素预算 |

## 本次修订：局部更新预演与可下载更新文件

随题基线（`fixture.zip` 根应用 case 3「局部更新预演」）的缺陷与本修订：

| 基线缺陷 | 后果 | 本修订 |
| --- | --- | --- |
| `strategy.update()` 无视差异分布，恒以 `{x:0,y:0,w:192,h:96}` 整块牌生成更新（旧校样只画对了 B 版，交给模拟屏的却是整块色槽） | 整块打包 4 618 字节，远超模拟屏 3 KiB 接收预算；未改色槽也被重写 | 新增 `src/proof/rectPlan.ts`：在 A/B 差异掩码上枚举单矩形与「无差异整行横切 / 无差异整列竖切」的双矩形外接框，选覆盖像素最小的确定性方案，保证矩形数 **1..2** 且覆盖全部差异像素 |
| 预演不校验结果是否真的等于 B 版 | 错误文件也能下载交付 | 预演后在 A 原图上套用生成文件并与 B 版色槽逐槽比对，不一致直接报错且不产出可下载文件 |
| 没有「模拟屏读取实送文件」的交接闭环与计量 | 无法证明文件可被模拟屏消费、无法回答覆盖像素/字节/等待 | 新增模拟屏画布与文件读取控件：独立解析文件、在 A 原图上叠加，复现结果与 B 逐像素一致才报成功；界面与验收均记录矩形覆盖像素、文件字节与等待 |
| 矩形外色槽可能被改动 | 旧牌未变区域被误刷 | 更新文件只含矩形内色槽；应用与验收独立解析器都校验矩形外色槽保持 A 原值 |

## 更新文件格式（模拟屏既有约定，未扩展）

```
byte 0   编码：0 = 每像素一个色号字节；1 = 每字节打包四个两位色号，低位先写
byte 1   矩形数（本应用始终为 1..2）
每个矩形依次：
  x、y、宽、高 —— 4 × uint16 小端无符号整数（8 字节）
  矩形内逐行色槽 —— 编码 1 时按 2 bit 打包，末字节未用的高位不参与显示
```

矩形之外的色槽不出现在文件里，由模拟屏在 A 原图上保持原值。本应用固定使用编码 1
（2 bit 打包）；`src/proof/updateCodec.ts` 同时保留编码 0 的读写能力以便互通。
编码 2（长度、色号分段）属于整块成品 `.ep` 格式，不出现在局部更新文件中。

## 目录结构

```
.
├── Dockerfile                 # 多阶段构建：node:22 构建 -> nginx:alpine 托管 dist
├── docker-compose.yml         # 一键启动（宿主机 8080 -> 容器 8）
├── docker/nginx.conf          # 静态资源与 panels/*.raw 托管
├── index.html
├── vite.config.ts             # base './'，可静态托管到任意路径
├── public/panels/             # 随题合成数据 A.raw / B.raw（各 3 切片）+ history-*.raw
├── scripts/
│   ├── acceptance.mjs            # 800×640 Chromium 六步现场回读验收（120 项断言）
│   ├── acceptance-update.mjs     # 800×640 Chromium 两块牌局部更新交接验收（48 项断言）
│   ├── acceptance-report.json    # 六步验收机器可读报告（运行产物）
│   ├── acceptance-update-report.json # 更新交接报告（运行产物）
│   └── shots/                    # 验收截图（运行产物）
└── src/
    ├── App.tsx                 # 模式外壳：#mode-update / #mode-proof 标签切换
    ├── main.tsx                # 入口，安装 window.__proofReadback 预算钩子
    ├── styles.css / studio.css
    ├── components/
    │   ├── ProofDesk.tsx       # 现场回读校样台（保留 0-1 全部控件契约 id）
    │   ├── UpdateStudio.tsx    # 局部更新预演 + 下载 + 模拟屏交接
    │   └── SidePanels.tsx
    └── proof/
        ├── imaging.ts         # 192×96 常量、调色板、色槽画画布 / RGBA 解码
        ├── panels.ts          # raw 切片加载与缓存、设备目录
        ├── rectPlan.ts        # 差异掩码与 1..2 矩形规划（本次新增）
        ├── updateCodec.ts     # .epd 打包/解析/套用与 3 KiB 预算（本次新增）
        ├── orientation.ts     # 180° 旋转与装向对齐
        ├── diff.ts            # 差异图色槽与准确计数
        ├── check.ts           # 签认门禁判定
        ├── readbackMeter.ts   # 画布读回记账 + 130000 预算
        ├── records.ts         # localStorage 签认记录
        └── activity.ts
```

现场回读页保留基线全部自动化契约 id：`#edition`、`#panel`、`#device`、`#invert`、
`#target`、`#device-view`、`#difference`、`#inspect`、`#sign`、`#status`、`#records`、
`main[data-ready]`、`#readback-meter` 等。局部更新页契约 id：
`#update-panel`、`#preview-update`、`#download-update`、`#update-file`、
`#base-panel`、`#destination`、`#simulator`、`#update-size`
（`data-rects/data-changed/data-covered/data-bytes/data-budget/data-within-budget/data-wait-ms`）、
`#update-rects .rect-item`（`data-x/data-y/data-w/data-h/data-pixels`）、
`#sim-status`（`data-filename/data-rects/data-bytes/data-match-b/data-wait-ms`）。

## 本地开发与构建（Node 22）

运行时已预装 Node 22.14.0 / npm 10.9.2（`/opt/node-22/bin`）。依赖源已配置为
`https://registry.npmmirror.com`，手工安装可显式指定：

```bash
# 1. 安装依赖（Playwright 浏览器下载可跳过：验收使用环境中已缓存的 Chromium）
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --registry=https://registry.npmmirror.com

# 2. 本地开发（http://127.0.0.1:5173 ，热更新）
npm run dev

# 3. 严格类型检查 + 生产构建，产物在 dist/（相对路径 base ./）
npm run build

# 4. 本地静态发布版预览（http://127.0.0.1:4173 ）
npm run preview
```

## Docker 一键启动（交付的静态发布版）

```bash
docker compose up --build        # 构建并启动，访问 http://127.0.0.1:8080
PORT=9000 docker compose up --build   # 自定义宿主机端口
```

或不用 Compose：

```bash
docker build -t e-paper-proof-desk:1.2.0 .
docker run --rm -p 8080:80 e-paper-proof-desk:1.2.0
```

多阶段构建：`node:22-alpine` 内 `npm ci && npm run build`，最终仅用 `nginx:alpine`
托管 `dist/`，带健康检查。纯前端应用，不依赖 PostgreSQL/Redis，数据仅存浏览器 localStorage。

## 测试账号

**本应用无登录/账号体系，不需要测试账号。** 所有操作均在浏览器本地完成；
签认记录保存在 `localStorage["verified-panels"]`，可用「清空记录」按钮复位。

## 本题验证方式（800×640 Chromium）

### 局部更新交接验收（本题主验收）

`scripts/acceptance-update.mjs` 以 Playwright 启动 Chromium，视口固定
**800×640、deviceScaleFactor=1**，对东厅（位置 0）与北门（位置 2）各完成一次完整交接：

1. 选现场展位，断言 `#base-panel` 与 `A.raw` 对应切片的 RGBA 逐字节一致；
2. 点击 `#preview-update`，等待 `#destination` 与 `B.raw` 对应切片逐像素一致，记录等待；
3. 断言矩形数 1..2、矩形均在 192×96 界内、覆盖像素与界面计量、文件 ≤ 3072 字节；
4. 监听真实下载事件落盘 `.epd`，用**不引用应用代码的独立 Node 解析器**核验：
   头两字节、uint16-LE 矩形目录、2 bit 打包像素、总长自洽、矩形互不重叠、
   矩形外色槽保持 A 原值、在 A 原图套用后与 B 切片逐字节相等；
5. 把同一份落盘文件经 `#update-file` 交给模拟屏，等待 `#simulator` 与 B 逐像素一致、
   `#sim-status[data-match-b="true"]`，记录读取等待；
6. 切回现场回读校样台，确认东厅、北门的原 A 图仍可打开且逐像素一致。

### 现场回读六步验收（回归保护）

`scripts/acceptance.mjs` 保持 0-1 交付的六步核对（S1–S6）+ 重开持久化 + 读回预算，
共 120 项断言；因应用默认页改为更新预演，脚本在进入与刷新后各点一次 `#mode-proof`。

运行：

```bash
# 一键：构建 -> 六步回读验收 -> 两块牌更新交接验收（各自起停 vite preview）
npm run verify

# 单独运行
node scripts/acceptance-update.mjs
node scripts/acceptance.mjs
# 或对已运行的静态服务
BASE_URL=http://127.0.0.1:4173 npm run acceptance:update
```

### 实际执行结果（本容器内已真实运行）

环境：Node v22.14.0、Playwright 1.65.1 + 缓存 Chromium 1255、`npm run build` 通过
（`tsc --noEmit` 严格模式无错误）。`npm run verify` 结果：
六步回读 **120 项断言失败 0**、更新交接 **48 项断言失败 0**。

两块牌的更新交接（最新一次运行，机器相关耗时以 `acceptance-update-report.json` 为准）：

| 展牌 | 实际差异色槽 | 矩形（x,y,宽,高） | 矩形覆盖像素 | 下载文件 | 预演等待（界面/外测） | 模拟屏等待（界面/外测） |
| --- | --- | --- | --- | --- | --- | --- |
| 东厅(0) | 241 px | 矩形1 (37,34,3,11)＝33 px；矩形2 (150,39,20,30)＝600 px | **633 px** | `update-A-to-B-east.epd` **177 B** | 4 ms / 49 ms | 1 ms / 15 ms |
| 北门(2) | 162 px | 矩形1 (37,34,3,11)＝33 px；矩形2 (150,39,19,30)＝570 px | **603 px** | `update-A-to-B-north.epd` **170 B** | 2 ms / 54 ms | 1 ms / 14 ms |

- 两份实送文件分别 177 / 170 字节，均远低于 **3072 字节（3 KiB）** 硬预算；
  作为对照，基线整块牌方案打包后为 4 618 字节，必然超标。
- 独立解析器结论：两份文件均为编码 1、2 个矩形，套用 A 原图后与同处 B 版
  **192×96 色槽逐字节相等**，矩形外色槽零改动；模拟屏画布逐像素等于 B。
- 等待口径：界面值为应用内 `performance.now()` 包住的纯计算耗时；外测值为
  Playwright 从点击/投文件到画布像素达标的墙钟等待（含 React 提交与画布绘制）。
  从点击预演到模拟屏出结果的整段交接墙钟：东厅 123 ms、北门 116 ms（同次运行）。
  耗时随机器波动，每次运行的真实数值写入 `scripts/acceptance-update-report.json`。
- 回校样台后，东厅与北门的 A 版原图（`A.raw` 切片 0、2）均能重新打开并逐像素一致。

> 说明：本沙箱未安装 docker/podman 守护进程，Docker 镜像未在本次会话实际构建；
> 容器配置按题目运行时约定编写，静态产物已由 `npm run build` 与 preview + Chromium 验收实证。

## 数据与判定口径

- `panels/A.raw`、`panels/B.raw` 各 55 296 字节 = 3 × 192×96 色槽，切片顺序
  `0=东厅、1=弧廊、2=北门`；色槽值即 0/1/2。`history-*.raw` 为历史单帧，本流程不使用。
- 矩形规划只沿「整行/整列无差异」切分，两矩形互不重叠；单矩形更省像素时保留单矩形，
  因此矩形数恒为 1..2。规划器对结果有兜底断言：每个差异像素都必须落在某个矩形内。
- 预演门禁：生成文件 ≤ 3 KiB **且** 在 A 原图套用后与 B 逐像素一致，二者缺一不可下载。
- 现场回读签认门禁（校样台）是硬 AND：`设备来源位置 === 所选展位` 且
  `对齐后差异总数 === 0`；按钮在门禁不通过时 `disabled`，处理函数内二次校验。
