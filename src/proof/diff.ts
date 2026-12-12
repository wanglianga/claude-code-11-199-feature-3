import { AREA, RED } from './imaging';

export interface DiffResult {
  /**
   * 差异图色槽，坐标与目标校样原生坐标一致：
   * 0 = 未变（纸白）；1 = 其余差异（黑墨）；2 = 涉及红墨的差异（红墨）。
   */
  readonly slots: Uint8Array;
  /** 差异像素总数（准确值） */
  readonly total: number;
  /** 差异位置中按红墨绘制的像素数 */
  readonly red: number;
  /** 差异位置中按黑墨绘制的像素数 */
  readonly black: number;
  /** 对齐后色槽是否逐像素一致 */
  readonly identical: boolean;
}

/**
 * 逐色槽比较目标校样与「已对齐到目标坐标」的回读。
 *
 * 差异着色规则（题目硬性要求）：
 *   - 两槽相同 -> 差异图为纸白(0)；
 *   - 不同且任一侧色槽为红墨(2) -> 差异图用红墨(2)；
 *   - 其余不同（黑墨↔纸白、黑墨↔黑墨等）-> 差异图用黑墨(1)。
 */
export function computeDiff(target: Uint8Array, alignedReadback: Uint8Array): DiffResult {
  if (target.length !== AREA || alignedReadback.length !== AREA) {
    throw new Error('computeDiff: 输入色槽长度必须均为 192×96');
  }
  const slots = new Uint8Array(AREA);
  let total = 0;
  let red = 0;
  let black = 0;
  for (let i = 0; i < AREA; i += 1) {
    const t = target[i];
    const r = alignedReadback[i];
    if (t === r) continue;
    const painted = t === RED || r === RED ? RED : 1;
    slots[i] = painted;
    total += 1;
    if (painted === RED) red += 1;
    else black += 1;
  }
  return { slots, total, red, black, identical: total === 0 };
}
