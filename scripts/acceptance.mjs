/**
 * 题目规定的 800×640 Chromium 六步现场回读验收。
 *
 * 流程（与题面完全一致）：
 *   S1 B 版东厅 × 东厅未更新 · 正装        -> 241 差异，拒收
 *   S2 B 版东厅 × 东厅未更新 · 倒装        -> 对齐后 241 差异，拒收（同设备换装向）
 *   S3 B 版东厅 × 东厅已更新 · 倒装        -> 0 差异，签认 #1
 *   S4 B 版北门 × 东厅已更新 · 正装        -> 来源位置不符（且 600 差异），拒收
 *   S5 B 版北门 × 北门未更新 · 倒装        -> 对齐后 162 差异，拒收（换设备+装向）
 *   S6 B 版北门 × 北门已更新 · 正装        -> 0 差异，签认 #2
 *   重开页面 -> localStorage 中两条「位置 + 回读」签认仍在。
 *
 * 每一步都：
 *   - 从浏览器真实画布 getImageData 读回三画布像素，与由 public/panels/*.raw
 *     独立计算的期望 RGBA 逐字节比对（目标 / 设备实际装向回读 / 目标坐标差异图）；
 *   - 比对 #status 的 data-key/data-affected/data-pass 与文案、#sign 门禁态；
 *   - 记录应用读回预算账（window.__proofReadback）与点击期间全局 getImageData 调用；
 * 最终断言六次核对应用侧累计读回原生像素 == 6*18432 = 110592（<= 130000 预算）。
 *
 * 用法：
 *   npm run verify                 # 先 build，再自动起 vite preview 并验收
 *   BASE_URL=http://127.0.0.1:4173 npm run acceptance   #  against 已运行的服务
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = 192;
const H = 96;
const AREA = W * H;
const BUDGET = 130_000;
const PORT = process.env.ACCEPT_PORT || '4173';
const BASE_URL = process.env.BASE_URL || `http://127.0.0.1:${PORT}/`;
const SHOT_DIR = join(ROOT, 'scripts', 'shots');
const REPORT_PATH = join(ROOT, 'scripts', 'acceptance-report.json');

const PALETTE = [
  [247, 244, 231, 255],
  [23, 29, 26, 255],
  [164, 36, 46, 255],
];

const rawCache = new Map();
function rawSlice(file, position) {
  if (!rawCache.has(file)) {
    rawCache.set(file, readFileSync(join(ROOT, 'public', 'panels', `${file}.raw`)));
  }
  const buf = rawCache.get(file);
  return Uint8Array.from(buf.subarray(position * AREA, (position + 1) * AREA));
}
function rot180(slots) {
  const out = new Uint8Array(AREA);
  for (let i = 0; i < AREA; i += 1) out[i] = slots[AREA - 1 - i];
  return out;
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
function diffSlots(target, aligned) {
  const out = new Uint8Array(AREA);
  let total = 0;
  let red = 0;
  let black = 0;
  for (let i = 0; i < AREA; i += 1) {
    if (target[i] === aligned[i]) continue;
    out[i] = target[i] === 2 || aligned[i] === 2 ? 2 : 1;
    total += 1;
    if (out[i] === 2) red += 1;
    else black += 1;
  }
  return { slots: out, total, red, black };
}

/** 六步脚本：actions 为要设置的控件值；expect 为独立计算的验收期望。 */
const STEPS = [
  {
    id: 'S1',
    title: 'B版东厅 × 东厅未更新·正装',
    actions: { edition: 'B', panel: '0', device: 'east-old', invert: false },
    target: { file: 'B', pos: 0 },
    readback: { file: 'A', pos: 0, inverted: false },
    expect: { total: 241, red: 208, black: 33, pass: false, status: '存在差异', signable: false, positionMatch: true },
    transition: { kind: 'initial', note: '首次核对：B 版目标·东厅(位置0)，设备 east-old 东厅未更新，正装' },
  },
  {
    id: 'S2',
    title: 'B版东厅 × 东厅未更新·倒装',
    actions: { edition: 'B', panel: '0', device: 'east-old', invert: true },
    target: { file: 'B', pos: 0 },
    readback: { file: 'A', pos: 0, inverted: true },
    expect: { total: 241, red: 208, black: 33, pass: false, status: '存在差异', signable: false, positionMatch: true },
    transition: { kind: 'same-device-orientation', note: '同一设备 east-old 切换装向：正装 → 倒装（行列均反向）' },
  },
  {
    id: 'S3',
    title: 'B版东厅 × 东厅已更新·倒装（签认①）',
    actions: { edition: 'B', panel: '0', device: 'east-new', invert: true },
    target: { file: 'B', pos: 0 },
    readback: { file: 'B', pos: 0, inverted: true },
    expect: { total: 0, red: 0, black: 0, pass: true, status: '可以签认', signable: true, positionMatch: true },
    transition: { kind: 'device-change', note: '更换设备：east-old(东厅未更新) → east-new(东厅已更新)，装向保持倒装' },
    sign: true,
    record: { key: 'B-0', device: 'east-new', position: 0, inverted: true },
  },
  {
    id: 'S4',
    title: 'B版北门 × 东厅已更新·正装（邻牌/错位置）',
    actions: { edition: 'B', panel: '2', device: 'east-new', invert: false },
    target: { file: 'B', pos: 2 },
    readback: { file: 'B', pos: 0, inverted: false },
    expect: { total: 600, red: 195, black: 405, pass: false, status: '回读位置不符', signable: false, positionMatch: false },
    transition: {
      kind: 'position-and-same-device-orientation',
      note: '目标展位切到北门(位置2)；同一设备 east-new 由倒装切回正装；回读来源仍是东厅(位置0)',
    },
  },
  {
    id: 'S5',
    title: 'B版北门 × 北门未更新·倒装',
    actions: { edition: 'B', panel: '2', device: 'north-old', invert: true },
    target: { file: 'B', pos: 2 },
    readback: { file: 'A', pos: 2, inverted: true },
    expect: { total: 162, red: 129, black: 33, pass: false, status: '存在差异', signable: false, positionMatch: true },
    transition: { kind: 'device-change-and-orientation', note: '更换设备：east-new → north-old(北门未更新)，同时正装 → 倒装' },
  },
  {
    id: 'S6',
    title: 'B版北门 × 北门已更新·正装（签认②）',
    actions: { edition: 'B', panel: '2', device: 'north-new', invert: false },
    target: { file: 'B', pos: 2 },
    readback: { file: 'B', pos: 2, inverted: false },
    expect: { total: 0, red: 0, black: 0, pass: true, status: '可以签认', signable: true, positionMatch: true },
    transition: { kind: 'device-change-and-orientation', note: '更换设备：north-old(北门未更新) → north-new(北门已更新)，同时倒装 → 正装' },
    sign: true,
    record: { key: 'B-2', device: 'north-new', position: 2, inverted: false },
  },
];

const failures = [];
const checks = [];
function assert(cond, message, details) {
  checks.push({ ok: Boolean(cond), message, details: details ?? null });
  if (!cond) failures.push(`${message}${details ? ` :: ${JSON.stringify(details)}` : ''}`);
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

async function compareCanvas(page, canvasId, expectedBuffer, label, stepId) {
  const b64 = expectedBuffer.toString('base64');
  const result = await page.evaluate(
    async ({ canvasId, b64 }) => {
      const bin = atob(b64);
      const expected = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) expected[i] = bin.charCodeAt(i);
      const canvas = document.getElementById(canvasId);
      if (!canvas) return { ok: false, reason: 'canvas-missing' };
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const got = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let mismatchedBytes = 0;
      let firstIndex = -1;
      let firstExpected = null;
      let firstActual = null;
      for (let i = 0; i < expected.length; i += 1) {
        if (got[i] !== expected[i]) {
          mismatchedBytes += 1;
          if (firstIndex < 0) {
            firstIndex = i;
            firstExpected = expected[i];
            firstActual = got[i];
          }
        }
      }
      return {
        ok: mismatchedBytes === 0 && got.length === expected.length,
        mismatchedBytes,
        firstIndex,
        firstExpected,
        firstActual,
        canvasW: canvas.width,
        canvasH: canvas.height,
      };
    },
    { canvasId, b64 },
  );
  assert(
    result.ok,
    `${stepId} ${label} 画布像素逐字节一致（#${canvasId}）`,
    result.ok ? null : result,
  );
  return result;
}

async function main() {
  mkdirSync(SHOT_DIR, { recursive: true });

  let server = null;
  if (!process.env.BASE_URL) {
    const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    server = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', PORT], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let serverLog = '';
    server.stdout.on('data', (d) => {
      serverLog += d.toString();
    });
    server.stderr.on('data', (d) => {
      serverLog += d.toString();
    });
    server.on('exit', (code) => {
      if (code !== 0 && !process.env.ACCEPTANCE_KEEP_SERVER) {
        // 退出时的正常 kill 可能产生非零码，忽略；仅在早夭时留日志
      }
    });
    await waitForServer();
    // 给静态资源一点就绪时间
    await new Promise((r) => setTimeout(r, 400));
    console.log(`[acceptance] preview server up at ${BASE_URL}`);
  } else {
    await waitForServer();
    console.log(`[acceptance] using external BASE_URL=${BASE_URL}`);
  }

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 800, height: 640 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  // 全局统计页面内所有 getImageData 调用（含验收脚本自身的比对读取），
  // 用于核对「点击核对期间」应用自身的读回次数与像素量。
  await context.addInitScript(() => {
    window.__gidLog = [];
    const proto = CanvasRenderingContext2D.prototype;
    const original = proto.getImageData;
    proto.getImageData = function patchedGetImageData(x, y, w, h) {
      try {
        window.__gidLog.push({
          canvasId: this.canvas && this.canvas.id ? this.canvas.id : '(unlabeled)',
          pixels: w * h,
          ts: performance.now(),
        });
      } catch {
        /* ignore */
      }
      return original.call(this, x, y, w, h);
    };
  });

  const stepReports = [];
  try {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__proofReadback), { timeout: 10_000 });
    // 应用默认打开「局部更新预演」；六步回读验收先切到「现场回读校样台」。
    await page.click('#mode-proof');
    await page.waitForSelector('main.desk[data-ready]', { timeout: 8000 });

    for (const step of STEPS) {
      const a = step.actions;
      const identity = `${a.edition}-${a.panel}/${a.device}/${a.invert ? 1 : 0}`;
      console.log(`\n=== ${step.id} ${step.title} ===`);
      console.log(`  切换语境：${step.transition.note}`);

      // 1) 设置控件（与馆员操作等价；Playwright 触发真实 change/click 事件）
      await page.selectOption('#edition', a.edition);
      await page.selectOption('#panel', a.panel);
      await page.selectOption('#device', a.device);
      await page.locator('#invert').setChecked(a.invert);

      // 2) 等待目标与回读都按新身份绘制完成（main[data-ready]）
      await page.waitForFunction(
        (expected) => document.querySelector('main')?.getAttribute('data-ready') === expected,
        identity,
        { timeout: 8000 },
      );

      const meterBefore = await page.evaluate(() => window.__proofReadback.snapshot());
      const gidBefore = await page.evaluate(() => window.__gidLog.length);

      // 3) 点击核对，等待状态落到本步期望
      await page.click('#inspect');
      await page.waitForFunction(
        ({ id, total }) => {
          const s = document.querySelector('#status');
          return s && s.dataset.key === id && s.dataset.affected === String(total);
        },
        { id: identity, total: step.expect.total },
        { timeout: 8000 },
      );

      // 点击处理同步完成后、验收脚本自身读画布之前，先抓全局 getImageData 增量
      const gidDuring = await page.evaluate((n) => window.__gidLog.slice(n), gidBefore);
      const meterAfter = await page.evaluate(() => window.__proofReadback.snapshot());
      const newReads = meterAfter.reads.slice(meterBefore.reads.length);

      // 4) 状态文案 / 门禁属性 / 签认按钮
      const statusText = (await page.locator('#status').textContent())?.trim() ?? '';
      const statusAttrs = await page.locator('#status').evaluate((el) => ({
        key: el.getAttribute('data-key'),
        affected: el.getAttribute('data-affected'),
        red: el.getAttribute('data-red'),
        black: el.getAttribute('data-black'),
        positionMatch: el.getAttribute('data-position-match'),
        pass: el.getAttribute('data-pass'),
      }));
      const signDisabled = await page.locator('#sign').isDisabled();

      assert(statusText === step.expect.status, `${step.id} #status 文案为「${step.expect.status}」`, { actual: statusText });
      assert(statusAttrs.key === identity, `${step.id} data-key=${identity}`, statusAttrs);
      assert(Number(statusAttrs.affected) === step.expect.total, `${step.id} data-affected=${step.expect.total}`, statusAttrs);
      assert(Number(statusAttrs.red) === step.expect.red, `${step.id} data-red=${step.expect.red}`, statusAttrs);
      assert(Number(statusAttrs.black) === step.expect.black, `${step.id} data-black=${step.expect.black}`, statusAttrs);
      assert(statusAttrs.pass === String(step.expect.pass), `${step.id} data-pass=${step.expect.pass}`, statusAttrs);
      assert(statusAttrs.positionMatch === String(step.expect.positionMatch), `${step.id} data-position-match=${step.expect.positionMatch}`, statusAttrs);
      assert(signDisabled === !step.expect.signable, `${step.id} #sign 禁用态=${!step.expect.signable}`, { signDisabled });

      // 5) 三画布像素逐字节比对（期望由原始 .raw 独立计算）
      const targetSlots = rawSlice(step.target.file, step.target.pos);
      const sourceSlots = rawSlice(step.readback.file, step.readback.pos);
      const displayedSlots = step.readback.inverted ? rot180(sourceSlots) : sourceSlots;
      const alignedSlots = step.readback.inverted ? rot180(displayedSlots) : displayedSlots;
      const expectedDiff = diffSlots(targetSlots, alignedSlots);
      assert(expectedDiff.total === step.expect.total && expectedDiff.red === step.expect.red && expectedDiff.black === step.expect.black,
        `${step.id} Node 参考差异计数自洽`, { computed: expectedDiff });

      const targetCmp = await compareCanvas(page, 'target', rgbaOf(targetSlots), '目标校样', step.id);
      const deviceCmp = await compareCanvas(page, 'device-view', rgbaOf(displayedSlots), '设备回读(实际装向)', step.id);
      const diffCmp = await compareCanvas(page, 'difference', rgbaOf(expectedDiff.slots), '差异图(目标坐标)', step.id);

      // 6) 读回记账：每次核对恰好一次应用画布读回，对象是 #device-view，18432 原生像素
      assert(newReads.length === 1, `${step.id} 应用 meter 记录恰好 1 次读回`, { count: newReads.length });
      if (newReads[0]) {
        assert(newReads[0].canvasId === 'device-view', `${step.id} 读回画布为 #device-view`, newReads[0]);
        assert(newReads[0].pixels === AREA, `${step.id} 单次读回 ${AREA} 原生像素`, newReads[0]);
        assert(newReads[0].cumulative === meterAfter.totalPixels, `${step.id} 累计账一致`, {
          entry: newReads[0].cumulative,
          meter: meterAfter.totalPixels,
        });
      }
      const appGidCalls = gidDuring.filter((c) => c.canvasId === 'device-view');
      assert(gidDuring.length === 1 && appGidCalls.length === 1 && gidDuring[0].pixels === AREA,
        `${step.id} 点击核对期间全局 getImageData 仅 1 次 #device-view/${AREA}`, gidDuring);

      // 7) 签认步骤
      let recordAfterSign = null;
      let recordsText = null;
      if (step.sign) {
        await page.click('#sign');
        await page.waitForFunction(
          (key) => document.querySelector('#records')?.textContent?.includes(key) ?? false,
          step.record.key,
          { timeout: 5000 },
        );
        recordsText = (await page.locator('#records').textContent())?.trim() ?? '';
        const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('verified-panels') || '[]'));
        recordAfterSign = stored;
        const hit = stored.find((r) => r.key === step.record.key);
        assert(Boolean(hit), `${step.id} localStorage 存在签认 ${step.record.key}`, stored);
        if (hit) {
          assert(hit.device === step.record.device, `${step.id} 签认回读设备=${step.record.device}`, hit);
          assert(Number(hit.position) === step.record.position, `${step.id} 签认位置=${step.record.position}`, hit);
          assert(Boolean(hit.inverted) === step.record.inverted, `${step.id} 签认装向 inverted=${step.record.inverted}`, hit);
          assert(hit.affected === 0, `${step.id} 签认记录差异数为 0`, hit);
        }
        console.log(`  签认完成：#records = ${recordsText}`);
      }

      await page.screenshot({ path: join(SHOT_DIR, `${step.id}.png`) });

      stepReports.push({
        id: step.id,
        title: step.title,
        transition: step.transition,
        identity,
        expected: step.expect,
        statusText,
        statusAttrs,
        signDisabled,
        canvas: {
          target: { ok: targetCmp.ok, mismatchedBytes: targetCmp.mismatchedBytes },
          device: { ok: deviceCmp.ok, mismatchedBytes: deviceCmp.mismatchedBytes },
          difference: { ok: diffCmp.ok, mismatchedBytes: diffCmp.mismatchedBytes },
        },
        readback: {
          newEntries: newReads.map((r) => ({ seq: r.seq, canvasId: r.canvasId, pixels: r.pixels, cumulative: r.cumulative, context: r.context })),
          gidDuring,
          meterTotal: meterAfter.totalPixels,
        },
        recordsText,
        storedRecords: recordAfterSign,
      });
      console.log(
        `  结果：${statusText} | 差异 ${statusAttrs.affected}(红${statusAttrs.red}/黑${statusAttrs.black}) | ` +
          `像素比对 目标${targetCmp.ok ? '✓' : '✗'} 回读${deviceCmp.ok ? '✓' : '✗'} 差异图${diffCmp.ok ? '✓' : '✗'} | ` +
          `读回累计 ${meterAfter.totalPixels}`,
      );
    }

    // —— 预算总断言：六次核对 ——
    const finalMeter = await page.evaluate(() => window.__proofReadback.snapshot());
    assert(finalMeter.reads.length === 6, '六次核对共 6 次应用画布读回', { reads: finalMeter.reads.length });
    assert(finalMeter.totalPixels === 6 * AREA, `累计读回恰为 6×${AREA}=${6 * AREA}`, { total: finalMeter.totalPixels });
    assert(finalMeter.totalPixels <= BUDGET, `读回预算 ${BUDGET} 不被突破`, finalMeter);
    console.log(`\n[budget] 应用侧累计读回 ${finalMeter.totalPixels}/${BUDGET}（剩余 ${finalMeter.remaining}），明细：`);
    for (const r of finalMeter.reads) {
      console.log(`  #${r.seq} ${r.canvasId} ${r.pixels}px cumulative=${r.cumulative} identity=${r.context.identity}`);
    }

    // —— 重开：两条签认仍可查到，且位置/回读身份完整 ——
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__proofReadback), { timeout: 10_000 });
    // 刷新后默认落在「局部更新预演」，切回校样台再查签认持久化。
    await page.click('#mode-proof');
    await page.waitForSelector('main.desk[data-ready]', { timeout: 8000 });
    await page.waitForFunction(
      () => {
        const text = document.querySelector('#records')?.textContent ?? '';
        return text.includes('B-0/east-new') && text.includes('B-2/north-new');
      },
      null,
      { timeout: 10_000 },
    );
    const reopenedText = (await page.locator('#records').textContent())?.trim() ?? '';
    const reopenedRecords = await page.evaluate(() => JSON.parse(localStorage.getItem('verified-panels') || '[]'));
    const itemCount = await page.locator('#sign-records .sign-item').count();
    const itemAttrs = await page.locator('#sign-records .sign-item').evaluateAll((els) =>
      els.map((el) => ({
        key: el.getAttribute('data-key'),
        position: el.getAttribute('data-position'),
        device: el.getAttribute('data-device'),
        inverted: el.getAttribute('data-inverted'),
        orientation: el.getAttribute('data-orientation'),
      })),
    );
    assert(reopenedText === 'B-0/east-new · B-2/north-new', '重开后 #records 为两条对应位置与回读的签认', { reopenedText });
    assert(reopenedRecords.length === 2, '重开后 localStorage 仍为 2 条签认', reopenedRecords);
    assert(itemCount === 2, '重开后明细列表渲染 2 条', { itemCount });
    assert(
      JSON.stringify(itemAttrs) ===
        JSON.stringify([
          { key: 'B-0', position: '0', device: 'east-new', inverted: '1', orientation: '倒装' },
          { key: 'B-2', position: '2', device: 'north-new', inverted: '0', orientation: '正装' },
        ]),
      '重开后两条记录的位置/设备/装向属性正确',
      itemAttrs,
    );
    const meterAfterReload = await page.evaluate(() => window.__proofReadback.snapshot());
    assert(meterAfterReload.totalPixels === 0, '重开后读回计量会话重置（预算按六次核对会话计）', meterAfterReload);
    await page.screenshot({ path: join(SHOT_DIR, 'R-reopened.png'), fullPage: true });
    stepReports.push({ id: 'R', title: '重开持久化', reopenedText, reopenedRecords, itemAttrs, meterAfterReload });

    const report = {
      generatedAt: new Date().toISOString(),
      viewport: { width: 800, height: 640 },
      budget: { limit: BUDGET, expectedSixChecks: 6 * AREA, actual: finalMeter.totalPixels },
      allPassed: failures.length === 0,
      assertionCount: checks.length,
      failures,
      steps: stepReports,
      readbackEvents: finalMeter.reads.map((r) => ({
        seq: r.seq,
        canvasId: r.canvasId,
        pixels: r.pixels,
        cumulative: r.cumulative,
        context: r.context,
      })),
    };
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');

    console.log(`\n[acceptance] 断言 ${checks.length} 项，失败 ${failures.length} 项`);
    if (failures.length) {
      console.error('[acceptance] FAILURES:\n - ' + failures.join('\n - '));
      process.exitCode = 1;
    } else {
      console.log('[acceptance] ALL SIX CHECKS + PERSISTENCE + BUDGET PASSED');
    }
  } finally {
    await browser.close();
    if (server) {
      server.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      try {
        process.kill(server.pid, 'SIGKILL');
      } catch {
        /* already exited */
      }
    }
  }
}

main().catch((err) => {
  console.error('[acceptance] 运行异常：', err);
  process.exit(2);
});
