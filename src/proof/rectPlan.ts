import { HEIGHT, WIDTH } from './imaging';

/**
 * 局部更新矩形规划。
 *
 * 模拟屏一次只接收一到两个矩形，因此不能把整块 192×96 色槽塞进更新文件。
 * 本模块在 A→B 的差异掩码上做轴对齐切分：
 *   - 单个矩形 = 全部差异像素的外接框；
 *   - 两个矩形 = 在外接框内沿「整行无差异」横切或沿「整列无差异」竖切，
 *     两组各自取外接框，枚举所有切点后选覆盖像素最小的方案；
 *   - 单矩形若更省则保留单矩形（矩形数始终满足 1..2）。
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RectPlan {
  /** 1 或 2 个矩形（两版完全一致时为空数组，表示无需更新） */
  readonly rects: readonly Rect[];
  /** base 与 target 实际不同的色槽数 */
  readonly changedPixels: number;
  /** 所有矩形 w*h 之和（含矩形内未变色的色槽） */
  readonly coveredPixels: number;
  /** 差异掩码：1 = 该色槽 A/B 不同 */
  readonly mask: Uint8Array;
}

interface Candidate {
  readonly rects: readonly Rect[];
  readonly covered: number;
}

export function rectArea(rect: Rect): number {
  return rect.w * rect.h;
}

export function rectContains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
}

/** 逐色槽比较，得到差异掩码（1 = 两版不同）。 */
export function diffMask(base: Uint8Array, target: Uint8Array): Uint8Array {
  if (base.length !== WIDTH * HEIGHT || target.length !== WIDTH * HEIGHT) {
    throw new Error('diffMask: 输入色槽长度必须均为 192×96');
  }
  const mask = new Uint8Array(base.length);
  for (let i = 0; i < base.length; i += 1) {
    if (base[i] !== target[i]) mask[i] = 1;
  }
  return mask;
}

function rowHasChange(mask: Uint8Array, y: number): boolean {
  const start = y * WIDTH;
  for (let x = 0; x < WIDTH; x += 1) {
    if (mask[start + x]) return true;
  }
  return false;
}

function colHasChange(mask: Uint8Array, x: number): boolean {
  for (let y = 0; y < HEIGHT; y += 1) {
    if (mask[y * WIDTH + x]) return true;
  }
  return false;
}

/** 在给定行/列范围内求差异像素外接框；范围内无差异时返回 null。 */
function bboxIn(mask: Uint8Array, x0: number, y0: number, x1: number, y1: number): Rect | null {
  let minX = WIDTH;
  let minY = HEIGHT;
  let maxX = -1;
  let maxY = -1;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (!mask[y * WIDTH + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * 规划 1..2 个覆盖全部差异像素的矩形，取覆盖像素最小的确定性方案。
 * 切分只沿无差异的整行 / 整列进行，因此两个矩形互不重叠。
 */
export function planRectangles(base: Uint8Array, target: Uint8Array): RectPlan {
  const mask = diffMask(base, target);
  let changedPixels = 0;
  for (let i = 0; i < mask.length; i += 1) changedPixels += mask[i];

  if (changedPixels === 0) {
    return { rects: [], changedPixels: 0, coveredPixels: 0, mask };
  }

  const full = bboxIn(mask, 0, 0, WIDTH - 1, HEIGHT - 1);
  if (!full) throw new Error('planRectangles: 差异掩码与计数不一致');
  const candidates: Candidate[] = [{ rects: [full], covered: rectArea(full) }];

  const right = full.x + full.w - 1;
  const bottom = full.y + full.h - 1;

  // 横切：在无差异的整行之后切开，上下两组各取外接框。
  for (let r = full.y; r <= bottom; r += 1) {
    if (rowHasChange(mask, r)) continue;
    const top = bboxIn(mask, full.x, full.y, right, r);
    const lower = bboxIn(mask, full.x, r + 1, right, bottom);
    if (top && lower) {
      candidates.push({ rects: [top, lower], covered: rectArea(top) + rectArea(lower) });
    }
  }

  // 竖切：在无差异的整列之后切开，左右两组各取外接框。
  for (let c = full.x; c <= right; c += 1) {
    if (colHasChange(mask, c)) continue;
    const left = bboxIn(mask, full.x, full.y, c, bottom);
    const rightPart = bboxIn(mask, c + 1, full.y, right, bottom);
    if (left && rightPart) {
      candidates.push({ rects: [left, rightPart], covered: rectArea(left) + rectArea(rightPart) });
    }
  }

  // 候选按枚举顺序入列，仅在严格更小时替换 -> 同覆盖面积优先矩形更少、出现更早的确定性方案。
  let best = candidates[0];
  for (let i = 1; i < candidates.length; i += 1) {
    if (candidates[i].covered < best.covered) best = candidates[i];
  }
  if (best.rects.length < 1 || best.rects.length > 2) {
    throw new Error('planRectangles: 矩形数量必须为 1..2');
  }

  // 构造兜底校验：每个差异像素都必须落在某个矩形内。
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      if (!mask[y * WIDTH + x]) continue;
      if (!best.rects.some((rect) => rectContains(rect, x, y))) {
        throw new Error('planRectangles: 存在未被矩形覆盖的差异像素');
      }
    }
  }

  return {
    rects: best.rects,
    changedPixels,
    coveredPixels: best.covered,
    mask,
  };
}
