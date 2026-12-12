/**
 * 题目规定的 800×640 Chromium 局部更新交接验收。
 *
 * 对东厅(位置 0)与北门(位置 2)各完成一次完整交接：
 *   1. 在「局部更新预演」工作台选现场 A 版展位，核对 A 原图画布；
 *   2. 点击「预演更新」，等待预演画布与同处 B 版逐像素一致，记录等待；
 *   3. 断言矩形数 1..2、覆盖像素/字节计量与 3 KiB 预算；
 *   4. 下载 .epd，用独立 Node 解析器（不引用应用代码）核验：
 *      头两字节、uint16-LE 矩形目录、2 bit 打包像素、文件总长、
 *      在 A 原图上套用后与 B.raw 对应切片逐字节相等、矩形外色槽保持 A 原值；
 *   5. 把同一份文件经 #update-file 交给「模拟屏」，等模拟屏画布与 B 逐像素一致；
 *   6. 记录两块牌的矩形覆盖像素、文件字节与点击预演 -> 模拟屏出结果的等待。
 * 最后回到「现场回读校样台」，确认原 A 图（东厅、北门）仍可打开。
 *
 * 用法：
 *   node scripts/acceptance-update.mjs                 # 自起 vite preview
 *   BASE_URL=http://127.0.0.1:4173 node scripts/acceptance-update.mjs
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = 192;
const H = 96;
const AREA = W * H;
const BUDGET = 3 * 1024;
const PORT = process.env.ACCEPT_PORT || '4174';
const BASE_URL = process.env.BASE_URL || `http://127.0.0.1:${PORT}/`;
const SHOT_DIR = join(ROOT, 'scripts', 'shots');
const REPORT_PATH = join(ROOT, 'scripts', 'acceptance-update-report.json');
const DOWNLOAD_DIR = join(tmpdir(), 'epd-acceptance');

const PALETTE = [
  [247, 244, 231, 255],
  [23, 29, 26, 255],
  [164, 36, 46, 255],
];

const PANELS = [
  { pos: 0, slug: 'east', label: '东厅', fileSlug: 'east' },
  { pos: 2, slug: 'north', label: '北门', fileSlug: 'north' },
];

const failures = [];
const checks = [];
function assert(cond, message, details) {
  checks.push({ ok: Boolean(cond), message, details: details ?? null });
  if (!cond) failures.push(`${message}${details ? ` :: ${JSON.stringify(details)}` : ''}`);
}

const rawCache = new Map();
function rawSlice(file, position) {
  if (!rawCache.has(file)) {
    rawCache.set(file, readFileSync(join(ROOT, 'public', 'panels', `${file}.raw`)));
  }
  return Uint8Array.from(rawCache.get(file).subarray(position * AREA, (position + 1) * AREA));
}
function rgbaOf(slots) {
  const out = Buffer.alloc(AREA * 4);
  for (let i = 0; i < AREA; i += 1) {
    const [r, g, b, a] = PALETTE[slots[i]] ?? PALETTE[0];
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return out;
}

async function waitForCanvas(page, canvasId, expectedBuffer, label) {
  const b64 = expectedBuffer.toString('base64');
  return page.waitForFunction(
    ({ canvasId, b64 }) => {
      const bin = atob(b64);
      const expected = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) expected[i] = bin.charCodeAt(i);
      const canvas = document.getElementById(canvasId);
      if (!canvas) return false;
      const got = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
      if (got.length !== expected.length) return false;
      for (let i = 0; i < expected.length; i += 1) if (got[i] !== expected[i]) return false;
      return true;
    },
    { canvasId, b64, label },
    { timeout: 8000 },
  );
}

/**
 * 独立 Node 解析器：完全按随题更新文件格式约定实现，不引用应用内代码。
 * 头两字节为编码、矩形数；每矩形 8 字节 uint16-LE 的 x/y/w/h，其后为像素数据。
 * 编码 1：每字节四个两位色号，低位先写；末字节未用高位不参与显示。
 */
function parseAndApplyIndependently(base, bytes) {
  const problems = [];
  if (bytes.length < 2) throw new Error('文件短于 2 字节头');
  const encoding = bytes[0];
  const rectCount = bytes[1];
  if (encoding !== 1) problems.push(`编码应为 1（2bit 打包），实际 ${encoding}`);
  if (rectCount < 1 || rectCount > 2) problems.push(`矩形数必须为 1..2，实际 ${rectCount}`);
  const rects = [];
  const merged = Uint8Array.from(base);
  const covered = new Uint8Array(AREA);
  let offset = 2;
  for (let i = 0; i < rectCount; i += 1) {
    if (offset + 8 > bytes.length) throw new Error(`矩形 ${i} 头数据不足`);
    const rect = {
      x: bytes.readUInt16LE(offset),
      y: bytes.readUInt16LE(offset + 2),
      w: bytes.readUInt16LE(offset + 4),
      h: bytes.readUInt16LE(offset + 6),
    };
    offset += 8;
    if (rect.w < 1 || rect.h < 1 || rect.x + rect.w > W || rect.y + rect.h > H) {
      problems.push(`矩形 ${i} 越界：${JSON.stringify(rect)}`);
    }
    rects.push(rect);

    // 每个矩形头之后紧跟其逐行像素，再到下一个矩形（交错布局）。
    const slotCount = rect.w * rect.h;
    const dataLength = Math.ceil(slotCount / 4);
    if (offset + dataLength > bytes.length) {
      throw new Error(`矩形 ${i} 像素数据不足：offset=${offset} need=${dataLength} fileLen=${bytes.length}`);
    }
    const packed = bytes.subarray(offset, offset + dataLength);
    offset += dataLength;
    const pixels = new Uint8Array(slotCount);
    for (let p = 0; p < slotCount; p += 1) {
      pixels[p] = (packed[Math.floor(p / 4)] >> (2 * (p % 4))) & 0b11;
    }
    for (let row = 0; row < rect.h; row += 1) {
      for (let col = 0; col < rect.w; col += 1) {
        const idx = (rect.y + row) * W + rect.x + col;
        if (covered[idx]) problems.push(`矩形 ${i} 与其他矩形重叠于 ${idx}`);
        covered[idx] = 1;
        merged[idx] = pixels[row * rect.w + col];
      }
    }
  }
  if (offset !== bytes.length) problems.push(`文件长度 ${bytes.length} 与解析偏移 ${offset} 不一致（含额外/缺失字节）`);

  // 矩形外色槽必须保持 A 原值。
  let untouchedChanged = 0;
  for (let i = 0; i < AREA; i += 1) {
    if (!covered[i] && merged[i] !== base[i]) untouchedChanged += 1;
  }
  if (untouchedChanged) problems.push(`矩形外 ${untouchedChanged} 个色槽被改动`);

  const coveredPixels = rects.reduce((n, r) => n + r.w * r.h, 0);
  return { encoding, rectCount, rects, merged, coveredPixels, problems };
}

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE_URL, { signal: AbortSignal.timeout(1500) });
      if (res.ok || res.status === 404) return;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error(`预览服务未在 ${BASE_URL} 就绪`);
}

async function main() {
  mkdirSync(SHOT_DIR, { recursive: true });
  mkdirSync(DOWNLOAD_DIR, { recursive: true });

  let server = null;
  if (!process.env.BASE_URL) {
    const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    server = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', PORT], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let serverLog = '';
    server.stdout.on('data', (d) => { serverLog += d.toString(); });
    server.stderr.on('data', (d) => { serverLog += d.toString(); });
    server.on('exit', () => {});
    await waitForServer();
    await new Promise((r) => setTimeout(r, 400));
    console.log(`[acceptance-update] preview server up at ${BASE_URL}`);
  } else {
    await waitForServer();
    console.log(`[acceptance-update] using external BASE_URL=${BASE_URL}`);
  }

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({
    viewport: { width: 800, height: 640 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const reports = [];

  try {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.waitForSelector('#mode-update.active', { timeout: 8000 });

    for (const panel of PANELS) {
      console.log(`\n=== ${panel.label}（位置 ${panel.pos}）A -> B 局部更新交接 ===`);
      const aSlots = rawSlice('A', panel.pos);
      const bSlots = rawSlice('B', panel.pos);

      // 1) 选择现场展位，等待 A 原图上屏
      await page.selectOption('#update-panel', String(panel.pos));
      await waitForCanvas(page, 'base-panel', rgbaOf(aSlots), 'A 原图');

      // 2) 点击预演，测到预演画布与 B 逐像素一致的等待
      await page.evaluate(() => { window.__updateT0 = performance.now(); });
      await page.click('#preview-update');
      await waitForCanvas(page, 'destination', rgbaOf(bSlots), '预演结果=B');
      const previewExternalWait = await page.evaluate(() => Math.round(performance.now() - window.__updateT0));

      const metric = await page.locator('#update-size').evaluate((el) => ({ ...el.dataset }));
      const rectItems = await page.locator('#update-rects .rect-item').evaluateAll((els) =>
        els.map((el) => ({
          index: Number(el.dataset.index),
          x: Number(el.dataset.x),
          y: Number(el.dataset.y),
          w: Number(el.dataset.w),
          h: Number(el.dataset.h),
          pixels: Number(el.dataset.pixels),
        })),
      );

      // 3) 界面计量断言
      assert(Number(metric.rects) >= 1 && Number(metric.rects) <= 2, `${panel.slug} 矩形数为 1..2`, metric);
      assert(metric.withinBudget === 'true', `${panel.slug} 界面标记 3 KiB 预算内`, metric);
      assert(Number(metric.bytes) <= BUDGET, `${panel.slug} 文件字节 <= ${BUDGET}`, metric);
      assert(Number(metric.bytes) > 0, `${panel.slug} 文件字节为正`, metric);
      assert(rectItems.length === Number(metric.rects), `${panel.slug} 矩形明细条数一致`, { rectItems, metric });
      const listedCovered = rectItems.reduce((n, r) => n + r.pixels, 0);
      assert(listedCovered === Number(metric.covered), `${panel.slug} 明细覆盖像素合计与计量一致`, { listedCovered, metric });
      for (const r of rectItems) {
        assert(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H && r.w > 0 && r.h > 0,
          `${panel.slug} 矩形 ${r.index} 在 192×96 界内`, r);
        assert(r.pixels === r.w * r.h, `${panel.slug} 矩形 ${r.index} 覆盖像素=w*h`, r);
      }
      assert(Number(metric.changed) > 0 && Number(metric.changed) <= Number(metric.covered),
        `${panel.slug} 实际差异像素不超过矩形覆盖`, metric);
      assert(Number(metric.waitMs) >= 0, `${panel.slug} 界面预演等待非负`, metric);

      // 4) 下载更新文件并独立解析
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 8000 }),
        page.click('#download-update'),
      ]);
      const suggested = download.suggestedFilename();
      const filePath = join(DOWNLOAD_DIR, `${panel.slug}-${suggested}`);
      await download.saveAs(filePath);
      const bytes = readFileSync(filePath);
      const independent = parseAndApplyIndependently(aSlots, bytes);

      assert(suggested.endsWith('.epd'), `${panel.slug} 下载文件名为 .epd`, { suggested });
      assert(bytes.length === Number(metric.bytes), `${panel.slug} 实落盘字节与界面计量一致`, {
        disk: bytes.length, ui: Number(metric.bytes),
      });
      assert(bytes.length <= BUDGET, `${panel.slug} 实送文件 <= 3 KiB`, { bytes: bytes.length, budget: BUDGET });
      assert(independent.problems.length === 0, `${panel.slug} 独立格式解析无问题`, independent.problems);
      assert(independent.rectCount === Number(metric.rects), `${panel.slug} 独立解析矩形数与界面一致`, {
        independent: independent.rectCount, ui: Number(metric.rects),
      });
      assert(independent.coveredPixels === Number(metric.covered), `${panel.slug} 独立计算覆盖像素一致`, {
        independent: independent.coveredPixels, ui: Number(metric.covered),
      });
      let equalsB = true;
      for (let i = 0; i < AREA; i += 1) if (independent.merged[i] !== bSlots[i]) { equalsB = false; break; }
      assert(equalsB, `${panel.slug} 独立套用更新后与 B.raw 切片逐字节一致`);

      // 5) 同一份文件交给模拟屏
      await page.evaluate(() => { window.__simT0 = performance.now(); });
      await page.locator('#update-file').setInputFiles(filePath);
      await page.waitForFunction(
        () => document.querySelector('#sim-status')?.dataset.matchB === 'true',
        null,
        { timeout: 8000 },
      );
      const handoverWallMs = await page.evaluate(() => Math.round(performance.now() - window.__updateT0));
      const simExternalWait = await page.evaluate(() => Math.round(performance.now() - window.__simT0));
      await waitForCanvas(page, 'simulator', rgbaOf(bSlots), '模拟屏复现=B');

      const simMetric = await page.locator('#sim-status').evaluate((el) => ({ ...el.dataset }));
      assert(simMetric.matchB === 'true', `${panel.slug} 模拟屏自报与 B 一致`, simMetric);
      assert(Number(simMetric.bytes) === bytes.length, `${panel.slug} 模拟屏读取字节一致`, simMetric);
      assert(Number(simMetric.rects) === independent.rectCount, `${panel.slug} 模拟屏矩形数一致`, simMetric);
      assert(Number(simMetric.waitMs) >= 0, `${panel.slug} 模拟屏等待非负`, simMetric);

      await page.screenshot({ path: join(SHOT_DIR, `update-${panel.slug}.png`) });

      reports.push({
        panel: panel.label,
        position: panel.pos,
        changedPixels: Number(metric.changed),
        coveredPixels: Number(metric.covered),
        rectCount: Number(metric.rects),
        rects: rectItems,
        fileName: suggested,
        fileBytes: bytes.length,
        budgetBytes: BUDGET,
        withinBudget: bytes.length <= BUDGET,
        preview: {
          appReportedWaitMs: Number(metric.waitMs),
          externalWaitMs: previewExternalWait,
        },
        simulator: {
          appReportedWaitMs: Number(simMetric.waitMs),
          externalWaitMs: simExternalWait,
        },
        handoverWallMs,
        independentParse: {
          encoding: independent.encoding,
          rectCount: independent.rectCount,
          coveredPixels: independent.coveredPixels,
          equalsB,
          problems: independent.problems,
        },
      });
      console.log(
        `  矩形 ${metric.rects} 个/覆盖 ${metric.covered} px（实差异 ${metric.changed}）｜文件 ${bytes.length} B` +
        `（预算 ${BUDGET}）｜预演等待 ${metric.waitMs} ms（外测 ${previewExternalWait}）` +
        `｜模拟屏等待 ${simMetric.waitMs} ms（外测 ${simExternalWait}）｜交接墙钟 ${handoverWallMs} ms`,
      );
    }

    // 6) 回到校样台：原 A 图（东厅、北门）仍可打开
    await page.click('#mode-proof');
    await page.waitForSelector('main.desk[data-ready]', { timeout: 8000 });
    for (const panel of PANELS) {
      const aSlots = rawSlice('A', panel.pos);
      await page.selectOption('#edition', 'A');
      await page.selectOption('#panel', String(panel.pos));
      const identity = `A-${panel.pos}/east-old/0`;
      await page.waitForFunction(
        (expected) => document.querySelector('main')?.getAttribute('data-ready') === expected,
        identity,
        { timeout: 8000 },
      );
      await waitForCanvas(page, 'target', rgbaOf(aSlots), `校样台 A-${panel.pos}`);
      assert(true, `校样台可打开 A 版${panel.label}原图（#target 逐像素一致）`);
    }
    await page.screenshot({ path: join(SHOT_DIR, 'update-proof-desk-a.png') });

    const report = {
      generatedAt: new Date().toISOString(),
      viewport: { width: 800, height: 640 },
      budgetBytes: BUDGET,
      allPassed: failures.length === 0,
      assertionCount: checks.length,
      failures,
      handovers: reports,
    };
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');

    console.log(`\n[acceptance-update] 断言 ${checks.length} 项，失败 ${failures.length} 项`);
    if (failures.length) {
      console.error('[acceptance-update] FAILURES:\n - ' + failures.join('\n - '));
      process.exitCode = 1;
    } else {
      console.log('[acceptance-update] BOTH HANDOVERS + FORMAT + 3KIB BUDGET + PROOF-DESK A PASSED');
    }
  } finally {
    await browser.close();
    rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
    if (server) {
      server.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      try { process.kill(server.pid, 'SIGKILL'); } catch { /* already exited */ }
    }
  }
}

main().catch((err) => {
  console.error('[acceptance-update] 运行异常：', err);
  process.exit(2);
});
