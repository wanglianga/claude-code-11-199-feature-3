import { useEffect, useRef, useState } from 'react';
import {
  AREA,
  HEIGHT,
  WIDTH,
  drawSlots,
  clearCanvas,
  positionLabel,
} from '../proof/imaging';
import { loadPanelSlice } from '../proof/panels';
import { planRectangles, rectArea, type Rect } from '../proof/rectPlan';
import {
  UPDATE_FILE_BUDGET_BYTES,
  applyUpdateFile,
  makeUpdateFile,
  parseUpdateFile,
  UpdateFormatError,
} from '../proof/updateCodec';

/**
 * 局部更新预演工作台。
 *
 * 馆员拿着旧牌（A 版）也能预演 A→B 的局部刷新：
 *   1. 载入现场 A 版原图与同位置 B 版校样，规划 1..2 个差异矩形；
 *   2. 点击「预演更新」生成模拟屏既有格式的更新文件（2 bit 打包色号），
 *      只写矩形内色槽，矩形外保持 A 原值，并在预演画布上叠加出更新后画面；
 *   3. 下载 .epd 后交给「模拟屏」读取：模拟屏在 A 原图上套用该文件，
 *      复现结果必须与同处 B 版逐像素一致；
 *   4. 每份实送文件硬性 ≤ 3 KiB，覆盖像素 / 字节 / 等待均如实计量。
 */

interface LoadedSlice {
  key: string;
  slots: Uint8Array;
}

interface PreviewMetric {
  position: number;
  changed: number;
  covered: number;
  bytes: number;
  rects: readonly Rect[];
  waitMs: number;
}

interface SimMetric {
  position: number;
  fileName: string;
  bytes: number;
  rectCount: number;
  waitMs: number;
  matchesB: boolean;
}

function downloadBytes(bytes: Uint8Array, name: string): void {
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function slotsEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const POSITION_OPTIONS = [0, 1, 2];

export function UpdateStudio() {
  const [position, setPosition] = useState<number>(0);
  const [baseA, setBaseA] = useState<LoadedSlice | null>(null);
  const [targetB, setTargetB] = useState<LoadedSlice | null>(null);
  const [preview, setPreview] = useState<{ key: string; slots: Uint8Array } | null>(null);
  const [simulator, setSimulator] = useState<{ key: string; slots: Uint8Array } | null>(null);
  const [packet, setPacket] = useState<{ bytes: Uint8Array; name: string } | null>(null);
  const [metric, setMetric] = useState<PreviewMetric | null>(null);
  const [simMetric, setSimMetric] = useState<SimMetric | null>(null);
  const [simState, setSimState] = useState('等待读取更新文件');
  const [error, setError] = useState<string | null>(null);

  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const simCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadToken = useRef(0);

  const positionKey = String(position);
  const ready = baseA?.key === positionKey && targetB?.key === positionKey;

  // 载入所选展位的 A 原图与 B 校样（切换展位即作废上一轮预演与模拟屏结果）。
  useEffect(() => {
    const generation = ++loadToken.current;
    setBaseA(null);
    setTargetB(null);
    setPreview(null);
    setSimulator(null);
    setPacket(null);
    setMetric(null);
    setSimMetric(null);
    setError(null);
    setSimState('等待读取更新文件');
    if (previewCanvasRef.current) clearCanvas(previewCanvasRef.current);
    if (simCanvasRef.current) clearCanvas(simCanvasRef.current);
    if (fileInputRef.current) fileInputRef.current.value = '';

    Promise.all([loadPanelSlice('A', position), loadPanelSlice('B', position)])
      .then(([aSlots, bSlots]) => {
        if (generation !== loadToken.current) return;
        setBaseA({ key: positionKey, slots: aSlots });
        setTargetB({ key: positionKey, slots: bSlots });
      })
      .catch((err: unknown) => {
        if (generation === loadToken.current) {
          setError(`展牌色槽加载失败：${err instanceof Error ? err.message : String(err)}`);
        }
      });
  }, [position, positionKey]);

  useEffect(() => {
    if (baseA && baseA.key === positionKey && baseCanvasRef.current) {
      drawSlots(baseCanvasRef.current, baseA.slots);
    }
  }, [baseA, positionKey]);

  useEffect(() => {
    if (preview && preview.key === positionKey && previewCanvasRef.current) {
      drawSlots(previewCanvasRef.current, preview.slots);
    }
  }, [preview, positionKey]);

  useEffect(() => {
    if (simulator && simulator.key === positionKey && simCanvasRef.current) {
      drawSlots(simCanvasRef.current, simulator.slots);
    }
  }, [simulator, positionKey]);

  // —— 预演：规划矩形 -> 生成更新文件 -> 在 A 原图上套用 -> 与 B 逐像素核对 ——
  function handlePreview(): void {
    if (!ready || !baseA || !targetB) return;
    const started = performance.now();
    try {
      const nextPlan = planRectangles(baseA.slots, targetB.slots);
      const bytes = makeUpdateFile(targetB.slots, nextPlan.rects);
      if (bytes.length > UPDATE_FILE_BUDGET_BYTES) {
        throw new UpdateFormatError(`更新文件 ${bytes.length} 字节超出 3 KiB 预算`);
      }
      const merged = applyUpdateFile(baseA.slots, bytes);
      if (!slotsEqual(merged, targetB.slots)) {
        throw new Error('预演结果与 B 版校样存在色槽差异，禁止交付该更新文件');
      }
      const name = `update-A-to-B-${position === 0 ? 'east' : position === 2 ? 'north' : `pos${position}`}.epd`;
      const waitMs = Math.max(0, Math.round(performance.now() - started));
      setPacket({ bytes, name });
      setPreview({ key: positionKey, slots: merged });
      setMetric({
        position,
        changed: nextPlan.changedPixels,
        covered: nextPlan.coveredPixels,
        bytes: bytes.length,
        rects: nextPlan.rects,
        waitMs,
      });
      setSimulator(null);
      setSimMetric(null);
      setSimState('等待读取更新文件');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setError(null);
    } catch (err) {
      setError(`预演失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function handleDownload(): void {
    if (!packet) return;
    downloadBytes(packet.bytes, packet.name);
  }

  // —— 模拟屏：读取实送更新文件，在 A 原图上叠加复现 ——
  async function handleSimFile(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    if (!file || !baseA || !targetB) return;
    const started = performance.now();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = parseUpdateFile(bytes);
      const merged = applyUpdateFile(baseA.slots, bytes);
      const matchesB = slotsEqual(merged, targetB.slots);
      const waitMs = Math.max(0, Math.round(performance.now() - started));
      setSimulator({ key: positionKey, slots: merged });
      setSimMetric({
        position,
        fileName: file.name,
        bytes: bytes.length,
        rectCount: parsed.rects.length,
        waitMs,
        matchesB,
      });
      setSimState(
        matchesB
          ? `模拟屏复现成功：${file.name} 套用后与 ${positionLabel(position)} B 版逐像素一致`
          : `模拟屏复现与 B 版不一致：${file.name}`,
      );
      setError(null);
    } catch (err) {
      if (simCanvasRef.current) clearCanvas(simCanvasRef.current);
      setSimulator(null);
      setSimMetric(null);
      setSimState(`更新文件不可读：${file.name}`);
      setError(`模拟屏读取失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const budgetOk = !metric || metric.bytes <= UPDATE_FILE_BUDGET_BYTES;

  return (
    <section className="studio" aria-label="局部更新预演">
      <div className="controls" aria-label="预演条件">
        <label className="control">
          <span className="control-label">现场展位（旧牌为 A 版）</span>
          <select id="update-panel" value={position} onChange={(e) => setPosition(Number(e.target.value))}>
            {POSITION_OPTIONS.map((value) => (
              <option key={value} value={value}>
                {positionLabel(value)}（位置 {value}）
              </option>
            ))}
          </select>
        </label>
        <div className="control control-flow">
          <button
            id="preview-update"
            type="button"
            className="btn primary"
            onClick={handlePreview}
            disabled={!ready}
          >
            预演更新（A → B）
          </button>
          <button
            id="download-update"
            type="button"
            className="btn"
            onClick={handleDownload}
            disabled={!packet}
          >
            下载更新文件
          </button>
          <label className="file-pick">
            模拟屏读取更新文件
            <input
              id="update-file"
              ref={fileInputRef}
              type="file"
              accept=".epd,application/octet-stream"
              onChange={(e) => void handleSimFile(e)}
            />
          </label>
        </div>
      </div>

      {error && (
        <p className="alert" role="alert" data-testid="update-fatal">
          {error}
        </p>
      )}

      <div className="studio-board">
        <figure className="canvas-figure">
          <figcaption>
            现场旧牌原图（A 版）
            <span className="canvas-tag" id="base-tag">
              A-{position}
            </span>
          </figcaption>
          <canvas
            id="base-panel"
            ref={baseCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label={`${positionLabel(position)} A 版原图画布`}
          />
          <p className="canvas-note">馆员手持旧牌的当前画面，更新文件只改矩形内色槽</p>
        </figure>

        <figure className="canvas-figure">
          <figcaption>
            预演：A 原图叠加更新文件
            <span className="canvas-tag" id="destination-tag">
              {metric ? `${metric.rects.length} 矩形 / ${metric.bytes} B` : '待预演'}
            </span>
          </figcaption>
          <canvas
            id="destination"
            ref={previewCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label="预演更新后的展牌画面"
          />
          <p className="canvas-note">预演结果须与同处 B 版校样逐像素一致</p>
        </figure>

        <figure className="canvas-figure">
          <figcaption>
            模拟屏实读复现
            <span className="canvas-tag" id="simulator-tag">
              {simMetric ? `${simMetric.matchesB ? '一致' : '不一致'} / ${simMetric.bytes} B` : '待读取'}
            </span>
          </figcaption>
          <canvas
            id="simulator"
            ref={simCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label="模拟屏读取更新文件后的画面"
          />
          <p className="canvas-note">模拟屏在 A 原图上套用实送 .epd 的最终显示</p>
        </figure>
      </div>

      <output
        id="update-size"
        className={`metric-line ${budgetOk ? 'metric-ok' : 'metric-bad'}`}
        data-position={metric ? metric.position : ''}
        data-rects={metric ? metric.rects.length : ''}
        data-changed={metric ? metric.changed : ''}
        data-covered={metric ? metric.covered : ''}
        data-bytes={metric ? metric.bytes : ''}
        data-budget={UPDATE_FILE_BUDGET_BYTES}
        data-within-budget={metric ? String(budgetOk) : ''}
        data-wait-ms={metric ? metric.waitMs : ''}
      >
        {metric
          ? `矩形 ${metric.rects.length} 个 · 实际差异 ${metric.changed} px · 矩形覆盖 ${metric.covered} px` +
            ` · 文件 ${metric.bytes} / ${UPDATE_FILE_BUDGET_BYTES} 字节 · 预演耗时 ${metric.waitMs} ms`
          : `尚未预演（每份更新文件预算 ${UPDATE_FILE_BUDGET_BYTES} 字节）`}
      </output>

      <ul id="update-rects" className="rect-list" aria-label="矩形明细">
        {!metric && <li className="empty">预演后列出每个矩形的 x/y/宽/高与覆盖像素</li>}
        {metric?.rects.map((rect, index) => (
          <li
            key={`${rect.x}-${rect.y}-${rect.w}-${rect.h}`}
            className="rect-item"
            data-index={index}
            data-x={rect.x}
            data-y={rect.y}
            data-w={rect.w}
            data-h={rect.h}
            data-pixels={rectArea(rect)}
          >
            矩形 {index + 1}：x={rect.x}，y={rect.y}，宽={rect.w}，高={rect.h}，覆盖 {rectArea(rect)} px
          </li>
        ))}
      </ul>

      <output
        id="sim-status"
        className={`metric-line ${simMetric ? (simMetric.matchesB ? 'metric-ok' : 'metric-bad') : ''}`}
        data-filename={simMetric?.fileName ?? ''}
        data-position={simMetric ? simMetric.position : ''}
        data-rects={simMetric ? simMetric.rectCount : ''}
        data-bytes={simMetric ? simMetric.bytes : ''}
        data-match-b={simMetric ? String(simMetric.matchesB) : ''}
        data-wait-ms={simMetric ? simMetric.waitMs : ''}
      >
        {simState}
        {simMetric ? `（读取套用 ${simMetric.waitMs} ms）` : ''}
      </output>

      <p className="footnote">
        更新文件格式：2 字节头（编码 1＝每字节四个两位色号、低位先写；矩形数 1..2），每个矩形 8 字节
        uint16-LE 的 x/y/宽/高 + 矩形内逐行色号；矩形之外的色槽模拟屏保持 A 版原值。
        画布均为 {WIDTH}×{HEIGHT}＝{AREA.toLocaleString('en-US')} 原生色槽。
      </p>
    </section>
  );
}
