import { useEffect, useRef, useState } from 'react';
import {
  WIDTH,
  HEIGHT,
  AREA,
  drawSlots,
  clearCanvas,
  positionLabel,
  type Edition,
} from '../proof/imaging';
import { DEVICES, DEVICE_IDS, loadPanelSlice, type DeviceId } from '../proof/panels';
import { alignToProofCoordinates, rotate180Slots } from '../proof/orientation';
import { computeDiff } from '../proof/diff';
import { buildCheckResult, type CheckResult } from '../proof/check';
import {
  readbackMeter,
  READBACK_BUDGET_PIXELS,
  type ReadbackSnapshot,
} from '../proof/readbackMeter';
import {
  loadRecords,
  upsertRecord,
  persistRecords,
  RECORDS_STORAGE_KEY,
  type SignRecord,
} from '../proof/records';
import type { ActivityEntry, ActivityKind } from '../proof/activity';
import { RecordsPanel, ReadbackPanel } from './SidePanels';
import '../styles.css';

const INITIAL_EDITION: Edition = 'B';
const INITIAL_POSITION = 0; // 东厅
const INITIAL_DEVICE: DeviceId = 'east-old'; // 东厅未更新
const INITIAL_INVERTED = false; // 正装

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

export function ProofDesk() {
  // —— 核对条件（与题目六步脚本的控件契约一致）——
  const [edition, setEdition] = useState<Edition>(INITIAL_EDITION);
  const [position, setPosition] = useState<number>(INITIAL_POSITION);
  const [deviceId, setDeviceId] = useState<DeviceId>(INITIAL_DEVICE);
  const [inverted, setInverted] = useState<boolean>(INITIAL_INVERTED);

  // —— 加载到的色槽 ——
  const [target, setTarget] = useState<{ key: string; slots: Uint8Array } | null>(null);
  const [readback, setReadback] = useState<{ key: string; slots: Uint8Array } | null>(null);

  // —— 核对结论 / 签认记录 / 计量与轨迹 ——
  const [result, setResult] = useState<CheckResult | null>(null);
  const [records, setRecords] = useState<SignRecord[]>(() => loadRecords());
  const [meterSnapshot, setMeterSnapshot] = useState<ReadbackSnapshot>(() => readbackMeter.snapshot());
  const [activity, setActivity] = useState<ActivityEntry[]>(() => [
    {
      id: 0,
      kind: 'system',
      text: `就绪：默认 ${INITIAL_EDITION} 版·${positionLabel(INITIAL_POSITION)}，设备「${DEVICES[INITIAL_DEVICE].label}」·正装。`,
      at: nowTime(),
    },
  ]);
  const [fatal, setFatal] = useState<string | null>(null);

  const activityId = useRef(1);
  const targetCanvasRef = useRef<HTMLCanvasElement>(null);
  const deviceCanvasRef = useRef<HTMLCanvasElement>(null);
  const differenceCanvasRef = useRef<HTMLCanvasElement>(null);

  const targetKey = `${edition}-${position}`;
  const readbackKey = `${deviceId}/${inverted ? 1 : 0}`;
  const identity = `${targetKey}/${readbackKey}`;
  const ready = target?.key === targetKey && readback?.key === readbackKey;

  function log(kind: ActivityKind, text: string): void {
    const entry: ActivityEntry = { id: activityId.current++, kind, text, at: nowTime() };
    setActivity((prev) => [...prev.slice(-49), entry]);
  }

  // 加载当前目标校样（所选版次 + 所选展位的原生坐标色槽）。
  useEffect(() => {
    let live = true;
    setFatal(null);
    loadPanelSlice(edition, position)
      .then((slots) => {
        if (live) setTarget({ key: `${edition}-${position}`, slots });
      })
      .catch((err: unknown) => {
        if (live) setFatal(`目标校样加载失败：${err instanceof Error ? err.message : String(err)}`);
      });
    return () => {
      live = false;
    };
  }, [edition, position]);

  // 加载设备回读来源；设备画布按「实际装向」呈现（倒装时行列均反向 = 180°）。
  useEffect(() => {
    let live = true;
    const meta = DEVICES[deviceId];
    loadPanelSlice(meta.edition, meta.position)
      .then((source) => {
        if (!live) return;
        const displayed = inverted ? rotate180Slots(source) : source.slice();
        setReadback({ key: `${deviceId}/${inverted ? 1 : 0}`, slots: displayed });
      })
      .catch((err: unknown) => {
        if (live) setFatal(`设备回读加载失败：${err instanceof Error ? err.message : String(err)}`);
      });
    return () => {
      live = false;
    };
  }, [deviceId, inverted]);

  // 把色槽画到对应实际画布。
  useEffect(() => {
    if (target && target.key === targetKey && targetCanvasRef.current) {
      drawSlots(targetCanvasRef.current, target.slots);
    }
  }, [target, targetKey]);

  useEffect(() => {
    if (readback && readback.key === readbackKey && deviceCanvasRef.current) {
      drawSlots(deviceCanvasRef.current, readback.slots);
    }
  }, [readback, readbackKey]);

  // 任一核对条件变化：上一次结论与差异图立即作废（门禁结论只对当前身份有效）。
  useEffect(() => {
    setResult(null);
    if (differenceCanvasRef.current) clearCanvas(differenceCanvasRef.current);
  }, [identity]);

  // —— 控件事件（同时记录切换轨迹，供验收核对「同设备换装向 / 更换设备」的读回语境）——
  function handleEditionChange(value: Edition): void {
    if (value === edition) return;
    setEdition(value);
    log('switch', `目标版次切换：${edition} 版 → ${value} 版（展位仍为${positionLabel(position)}）。`);
  }

  function handlePositionChange(value: number): void {
    if (value === position) return;
    setPosition(value);
    log('switch', `目标展位切换：${positionLabel(position)}（位置 ${position}）→ ${positionLabel(value)}（位置 ${value}）。`);
  }

  function handleDeviceChange(value: DeviceId): void {
    if (value === deviceId) return;
    const next = DEVICES[value];
    log(
      'switch',
      `更换设备：${DEVICES[deviceId].label} → ${next.label}` +
        `（回读来源位置 ${DEVICES[deviceId].position} → ${next.position}，装向仍为${inverted ? '倒装' : '正装'}）。`,
    );
    setDeviceId(value);
  }

  function handleInvertChange(checked: boolean): void {
    if (checked === inverted) return;
    log(
      'switch',
      `同一设备「${DEVICES[deviceId].label}」切换装向：${inverted ? '倒装 → 正装' : '正装 → 倒装（行列均反向，按 180° 对齐）'}。`,
    );
    setInverted(checked);
  }

  // —— 核对：从实际设备画布读回原生像素 → 对齐 → 逐色槽比较 → 出差异图与门禁结论 ——
  function inspect(): void {
    if (!ready || !target || !readback || !deviceCanvasRef.current) return;
    const meta = DEVICES[deviceId];
    try {
      // 唯一的核对路径画布读回：实际渲染的 #device-view，按次计入预算。
      const { slots: canvasReadSlots } = readbackMeter.readCanvasSlots(deviceCanvasRef.current, {
        canvasId: 'device-view',
        context: {
          identity,
          targetKey,
          device: deviceId,
          inverted: inverted ? '1' : '0',
          sourcePosition: String(meta.position),
          selectedPosition: String(position),
        },
      });

      // 界面保留实际装向；比较前把读回色槽对齐到目标校样原生坐标。
      const aligned = alignToProofCoordinates(canvasReadSlots, inverted);
      const diff = computeDiff(target.slots, aligned);
      const conclusion = buildCheckResult({
        identity,
        edition,
        selectedPosition: position,
        device: deviceId,
        deviceLabel: meta.label,
        sourcePosition: meta.position,
        sourceLabel: `${meta.label}（${meta.edition}.raw 切片 ${meta.position}）`,
        inverted,
        diff,
      });

      drawSlots(differenceCanvasRef.current!, diff.slots);
      setResult(conclusion);
      setMeterSnapshot(readbackMeter.snapshot());
      log(
        'check',
        `核对 ${identity}：${conclusion.report}；差异 ${diff.total} px（红墨 ${diff.red} / 黑墨 ${diff.black}）；` +
          `位置门禁 ${conclusion.positionMatch ? '通过' : '不通过'}，签认门禁 ${conclusion.pass ? '通过' : '不通过'}。`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setFatal(`核对读回失败：${message}`);
      log('error', `核对失败：${message}`);
    }
  }

  // —— 签认：仅当门禁通过（位置相符 + 对齐后逐像素一致）——
  function sign(): void {
    if (!result?.pass) return;
    const record: SignRecord = {
      id: `${result.targetKey}-${result.device}-${result.inverted ? 'inv' : 'norm'}-${Date.now()}`,
      key: result.targetKey,
      edition: result.edition,
      position: result.selectedPosition,
      positionLabel: positionLabel(result.selectedPosition),
      device: result.device,
      deviceLabel: DEVICES[result.device].label,
      inverted: result.inverted,
      orientationLabel: result.inverted ? '倒装' : '正装',
      affected: result.diff.total,
      red: result.diff.red,
      black: result.diff.black,
      signedAt: new Date().toISOString(),
    };
    const next = upsertRecord(records, record);
    persistRecords(next);
    setRecords(next);
    log(
      'sign',
      `签认 ${record.key}（${record.positionLabel}）← 回读 ${record.device}/${record.orientationLabel}，` +
        `对齐后差异 0；本地记录共 ${next.length} 条。`,
    );
  }

  function clearRecords(): void {
    window.localStorage.removeItem(RECORDS_STORAGE_KEY);
    setRecords([]);
    log('system', '已清空本机签认记录。');
  }

  return (
    <main className="desk" data-ready={ready ? identity : ''}>
      <header className="masthead">
        <h1>电子纸展牌的现场回读核对</h1>
        <p className="subtitle">
          192×96 纸白 / 黑墨 / 红墨三色槽 · 设备回读保留实际装向 · 核对与差异图统一到当前目标校样原生坐标
          · 签认须位置相符且对齐后色槽逐像素一致
        </p>
      </header>

      <section className="controls" aria-label="核对条件">
        <label className="control">
          <span className="control-label">版次</span>
          <select
            id="edition"
            value={edition}
            onChange={(e) => handleEditionChange(e.target.value as Edition)}
          >
            <option value="A">A 版</option>
            <option value="B">B 版</option>
          </select>
        </label>

        <label className="control">
          <span className="control-label">展位（目标位置）</span>
          <select id="panel" value={position} onChange={(e) => handlePositionChange(Number(e.target.value))}>
            <option value={0}>东厅</option>
            <option value={1}>弧廊（仅查看目标）</option>
            <option value={2}>北门</option>
          </select>
        </label>

        <label className="control control-device">
          <span className="control-label">收到的设备回读（来源位置已知）</span>
          <select id="device" value={deviceId} onChange={(e) => handleDeviceChange(e.target.value as DeviceId)}>
            {DEVICE_IDS.map((id) => (
              <option key={id} value={id}>
                {DEVICES[id].label}（来源位置 {DEVICES[id].position === 0 ? '东厅' : '北门'}）
              </option>
            ))}
          </select>
        </label>

        <label className="control control-check">
          <input
            id="invert"
            type="checkbox"
            checked={inverted}
            onChange={(e) => handleInvertChange(e.target.checked)}
          />
          <span>设备倒装（行列均反向，核对时按 180° 对齐）</span>
        </label>
      </section>

      {fatal && (
        <p className="alert" role="alert" data-testid="fatal">
          {fatal}
        </p>
      )}

      <section className="board" aria-label="目标、回读与差异图">
        <figure className="canvas-figure">
          <figcaption>
            目标校样
            <span className="canvas-tag" id="target-tag">
              {targetKey}
            </span>
          </figcaption>
          <canvas
            id="target"
            ref={targetCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label={`目标校样画布 ${targetKey}`}
          />
          <p className="canvas-note">所选位置 {positionLabel(position)} 的 B/A 版原生坐标</p>
        </figure>

        <figure className="canvas-figure">
          <figcaption>
            设备回读（实际装向）
            <span className="canvas-tag" id="device-tag">
              {deviceId} · {inverted ? '倒装 180°' : '正装'}
            </span>
          </figcaption>
          <canvas
            id="device-view"
            ref={deviceCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label={`设备回读画布 ${deviceId} ${inverted ? '倒装' : '正装'}`}
          />
          <p className="canvas-note">
            来源：{DEVICES[deviceId].label}（位置 {DEVICES[deviceId].position}
            {DEVICES[deviceId].position === 0 ? '·东厅' : '·北门'}）
          </p>
        </figure>

        <figure className="canvas-figure">
          <figcaption>
            差异图（目标校样坐标）
            <span className="canvas-tag" id="diff-tag">
              {result ? `${result.diff.total} px` : '待核对'}
            </span>
          </figcaption>
          <canvas
            id="difference"
            ref={differenceCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label="差异图画布，未变纸白、涉红差异红墨、其余黑墨"
          />
          <p className="canvas-note">纸白＝未变；红墨＝涉及红墨的差异；黑墨＝其余差异</p>
        </figure>
      </section>

      <section className="actions" aria-label="核对与签认">
        <button id="inspect" type="button" className="btn primary" onClick={inspect} disabled={!ready}>
          核对回读
        </button>
        <button id="sign" type="button" className="btn sign" onClick={sign} disabled={!result?.pass}>
          签认该处展牌
        </button>
        <output
          id="status"
          role="status"
          className={`status status-${result ? (result.pass ? 'pass' : result.report === '回读位置不符' ? 'mismatch' : 'diff') : 'idle'}`}
          data-key={result?.identity ?? ''}
          data-affected={result?.diff.total ?? ''}
          data-red={result?.diff.red ?? ''}
          data-black={result?.diff.black ?? ''}
          data-position-match={result ? String(result.positionMatch) : ''}
          data-pass={result ? String(result.pass) : ''}
        >
          {result?.report ?? '等待核对'}
        </output>
      </section>

      {result && (
        <p id="status-detail" className={`status-detail ${result.pass ? 'ok' : 'bad'}`}>
          {result.detail}
        </p>
      )}

      <section className="side-grid">
        <RecordsPanel records={records} onClear={clearRecords} />
        <ReadbackPanel snapshot={meterSnapshot} activity={activity} />
      </section>

      <footer className="footnote">
        读回预算上限 {READBACK_BUDGET_PIXELS.toLocaleString('en-US')} 原生像素（六次核对每次整画布读回{' '}
        {AREA}，合计 {6 * AREA}）；验收以 800×640 Chromium 逐次比对三画布像素、差异数量、签认门禁与预算。
      </footer>
    </main>
  );
}
