import type { DiffResult } from './diff';
import type { DeviceId } from './panels';

/**
 * 一次「核对回读」的完整结论。
 *
 * 签认门禁是 AND 条件，二者必须同时成立：
 *   1. 来源位置门禁：回读设备对应的展位 == 当前选择的目标展位
 *      （实际回读必须来自所选位置，防止邻近另一块牌 / 到货标签误导）；
 *   2. 色槽一致门禁：设备实际装向对齐到目标校样原生坐标后，
 *      192×96 全部色槽逐像素一致（防止未刷新的旧画面被收下）。
 */
export interface CheckResult {
  /** 完整核对标识：`<目标key>/<设备>/<倒装0|1>` */
  readonly identity: string;
  readonly targetKey: string;
  readonly edition: 'A' | 'B';
  readonly selectedPosition: number;
  readonly device: DeviceId;
  readonly inverted: boolean;
  /** 回读设备来源位置 */
  readonly sourcePosition: number;
  readonly positionMatch: boolean;
  readonly diff: DiffResult;
  /** 门禁总判定：位置相符且对齐后零差异 */
  readonly pass: boolean;
  /** 与基线界面约定保持一致的短结论 */
  readonly report: '等待核对' | '回读位置不符' | '存在差异' | '可以签认';
  /** 面向馆员的完整说明 */
  readonly detail: string;
}

export function buildCheckResult(input: {
  identity: string;
  edition: 'A' | 'B';
  selectedPosition: number;
  device: DeviceId;
  deviceLabel: string;
  sourcePosition: number;
  sourceLabel: string;
  inverted: boolean;
  diff: DiffResult;
}): CheckResult {
  const { diff } = input;
  const positionMatch = input.sourcePosition === input.selectedPosition;

  let report: CheckResult['report'];
  let detail: string;
  if (!positionMatch) {
    report = '回读位置不符';
    detail =
      `目标校样为 ${input.edition} 版·${input.selectedPosition === 0 ? '东厅' : input.selectedPosition === 1 ? '弧廊' : '北门'}` +
      `（位置 ${input.selectedPosition}），但回读来自「${input.deviceLabel}」` +
      `（${input.sourceLabel}，位置 ${input.sourcePosition}）。` +
      `位置门禁不通过；对齐后仍有 ${diff.total} 个差异像素` +
      `（红墨 ${diff.red} / 黑墨 ${diff.black}），禁止签认。`;
  } else if (!diff.identical) {
    report = '存在差异';
    detail =
      `回读来源位置相符（位置 ${input.selectedPosition}），` +
      `${input.inverted ? '倒装回读已按 180° 对齐到目标坐标，' : ''}` +
      `但色槽不一致：共 ${diff.total} 个差异像素（红墨 ${diff.red} / 黑墨 ${diff.black}）。` +
      `画面尚未刷成当前校样，禁止签认。`;
  } else {
    report = '可以签认';
    detail =
      `回读来自所选位置（${input.sourceLabel}，位置 ${input.sourcePosition}），` +
      `${input.inverted ? '倒装画面已保留实际装向显示，并按 180° 对齐到目标校样原生坐标；' : ''}` +
      `对齐后 192×96 色槽逐像素一致（差异 0），满足签认门禁。`;
  }

  return {
    identity: input.identity,
    targetKey: `${input.edition}-${input.selectedPosition}`,
    edition: input.edition,
    selectedPosition: input.selectedPosition,
    device: input.device,
    inverted: input.inverted,
    sourcePosition: input.sourcePosition,
    positionMatch,
    diff,
    pass: positionMatch && diff.identical,
    report,
    detail,
  };
}
