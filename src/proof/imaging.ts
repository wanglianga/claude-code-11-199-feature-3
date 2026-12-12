/**
 * 电子纸屏原生几何与色槽定义。
 *
 * 目标校样与设备回读均为 192×96 的三色合成色槽：
 *   0 = 纸白（paper）
 *   1 = 黑墨（black ink）
 *   2 = 红墨（red ink）
 *
 * 画布 backing store 与色槽一一对应（1 个色槽 = 1 个原生像素）。
 */
export const WIDTH = 192;
export const HEIGHT = 96;
export const AREA = WIDTH * HEIGHT;

/** 色槽值 */
export type Slot = 0 | 1 | 2;
export const PAPER: Slot = 0;
export const BLACK: Slot = 1;
export const RED: Slot = 2;

/** 色槽 -> 画布 RGBA 调色板（与随题合成数据的渲染一致） */
export const PALETTE: ReadonlyArray<readonly [number, number, number, number]> = [
  [247, 244, 231, 255], // 纸白
  [23, 29, 26, 255], // 黑墨
  [164, 36, 46, 255], // 红墨
];

/** 版次 */
export type Edition = 'A' | 'B';

/** 展位索引：与 panels/<edition>.raw 中每 18432 字节一切片对应 */
export type PositionIndex = 0 | 1 | 2;

export interface PositionMeta {
  readonly value: PositionIndex;
  readonly label: string;
  readonly short: string;
}

/** 0 东厅 / 1 弧廊（仅查看目标）/ 2 北门 */
export const POSITIONS: readonly PositionMeta[] = [
  { value: 0, label: '东厅', short: '东厅' },
  { value: 1, label: '弧廊', short: '弧廊' },
  { value: 2, label: '北门', short: '北门' },
];

export function positionLabel(index: number): string {
  return POSITIONS.find((p) => p.value === index)?.label ?? `位置${index}`;
}

/**
 * 把色槽数组绘制到 192×96 画布（按原生坐标，不做任何装向变换）。
 * 调用方负责传入该画布应当呈现的方向（设备回读画布可传入实际装向的数据）。
 */
export function drawSlots(canvas: HTMLCanvasElement, slots: Uint8Array): void {
  if (slots.length !== AREA) {
    throw new Error(`色槽长度 ${slots.length} 与画布像素数 ${AREA} 不一致`);
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法获取 2D 画布上下文');
  const image = ctx.createImageData(WIDTH, HEIGHT);
  for (let i = 0; i < AREA; i += 1) {
    const color = PALETTE[slots[i] as Slot] ?? PALETTE[PAPER];
    image.data[i * 4] = color[0];
    image.data[i * 4 + 1] = color[1];
    image.data[i * 4 + 2] = color[2];
    image.data[i * 4 + 3] = color[3];
  }
  ctx.putImageData(image, 0, 0);
}

/** 清空画布为透明（CSS 背景仍呈现纸白观感）。 */
export function clearCanvas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx?.clearRect(0, 0, WIDTH, HEIGHT);
}

/**
 * 把实际画布的 RGBA 读回解码回三色槽。
 * 画布内容全部由 {@link drawSlots} 的不透明调色板写出，因此按精确色值归槽；
 * 任何无法识别的颜色保守归为纸白，避免把抗锯齿/外部内容误判为墨色。
 */
export function decodeRgbaToSlots(rgba: Uint8ClampedArray): Uint8Array {
  const slots = new Uint8Array(AREA);
  for (let i = 0; i < AREA; i += 1) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    let slot: Slot = PAPER;
    for (let s = 0; s < PALETTE.length; s += 1) {
      const [pr, pg, pb] = PALETTE[s];
      if (r === pr && g === pg && b === pb) {
        slot = s as Slot;
        break;
      }
    }
    slots[i] = slot;
  }
  return slots;
}
