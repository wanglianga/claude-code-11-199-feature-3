import { AREA, WIDTH, HEIGHT, decodeRgbaToSlots } from './imaging';

/**
 * 画布读回预算计量。
 *
 * 题目约束：六次核对中，为比较而从「实际画布」累计读回的原生像素最多 130000 个，
 * 覆盖与重复读取都计入。外部验收通过截图读取画面不计入本预算。
 *
 * 因此本应用只在点击「核对回读」时，对实际的 #device-view 画布执行一次
 * getImageData（192×96 = 18432 原生像素）；目标侧使用所选位置加载并绘制的
 * 权威色槽，不在核对路径上重复读画布。六次核对合计 6 × 18432 = 110592，
 * 低于上限并保留余量。切换装向/设备本身不触发任何画布读回。
 */
export const READBACK_BUDGET_PIXELS = 130_000;
export const READBACK_READ_PIXELS = AREA; // 单次整画布读回

export interface ReadbackContext {
  /** 完整核对标识，如 B-0/east-old/0 */
  readonly identity?: string;
  readonly targetKey?: string;
  readonly device?: string;
  readonly inverted?: string;
  readonly sourcePosition?: string;
  readonly selectedPosition?: string;
}

export interface ReadbackEntry {
  readonly seq: number;
  readonly purpose: 'inspect-compare';
  readonly canvasId: string;
  readonly width: number;
  readonly height: number;
  /** 本次读回的原生像素数（= width*height，覆盖/重复也按此累计） */
  readonly pixels: number;
  /** 计入本次后的累计像素 */
  readonly cumulative: number;
  readonly context: ReadbackContext;
  readonly at: string;
}

export interface ReadbackSnapshot {
  readonly budget: number;
  readonly totalPixels: number;
  readonly remaining: number;
  readonly reads: ReadbackEntry[];
}

export class ReadbackBudgetExceededError extends Error {
  constructor(readonly attempted: number, readonly limit: number) {
    super(`画布读回预算超限：本次后累计 ${attempted} > ${limit}`);
    this.name = 'ReadbackBudgetExceededError';
  }
}

class ReadbackMeter {
  private total = 0;
  private entries: ReadbackEntry[] = [];
  private seq = 0;

  /**
   * 从真实画布读回原生像素并解码为色槽。所有核对比较用的回读都必须经过这里，
   * 以便预算与读回轨迹可审计。
   */
  readCanvasSlots(
    canvas: HTMLCanvasElement,
    options: { canvasId: string; context?: ReadbackContext; purpose?: ReadbackEntry['purpose'] },
  ): { slots: Uint8Array; rgba: Uint8ClampedArray; entry: ReadbackEntry } {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error(`无法读取画布 #${options.canvasId} 的 2D 上下文`);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = canvas.width * canvas.height;
    const cumulative = this.total + pixels;
    if (cumulative > READBACK_BUDGET_PIXELS) {
      throw new ReadbackBudgetExceededError(cumulative, READBACK_BUDGET_PIXELS);
    }
    this.total = cumulative;
    this.seq += 1;
    const entry: ReadbackEntry = {
      seq: this.seq,
      purpose: options.purpose ?? 'inspect-compare',
      canvasId: options.canvasId,
      width: canvas.width,
      height: canvas.height,
      pixels,
      cumulative,
      context: options.context ?? {},
      at: new Date().toISOString(),
    };
    this.entries.push(entry);
    return { slots: decodeRgbaToSlots(image.data), rgba: image.data, entry };
  }

  snapshot(): ReadbackSnapshot {
    return {
      budget: READBACK_BUDGET_PIXELS,
      totalPixels: this.total,
      remaining: READBACK_BUDGET_PIXELS - this.total,
      reads: this.entries.map((e) => ({ ...e, context: { ...e.context } })),
    };
  }

  /** 仅用于测试/重开场景重置计量（页面刷新本来就会重建）。 */
  reset(): void {
    this.total = 0;
    this.entries = [];
    this.seq = 0;
  }

  get totalPixels(): number {
    return this.total;
  }

  get readCount(): number {
    return this.entries.length;
  }
}

/** 应用级单例：整个页面会话共享同一份读回预算账。 */
export const readbackMeter = new ReadbackMeter();

/** 挂到 window 上，供 800×640 Chromium 验收脚本与外部检查读取。 */
export interface ProofReadbackHook {
  readonly budget: number;
  readonly snapshot: () => ReadbackSnapshot;
  readonly reset: () => void;
}

export function installReadbackHook(): ProofReadbackHook {
  const hook: ProofReadbackHook = {
    budget: READBACK_BUDGET_PIXELS,
    snapshot: () => readbackMeter.snapshot(),
    reset: () => readbackMeter.reset(),
  };
  (window as unknown as { __proofReadback?: ProofReadbackHook }).__proofReadback = hook;
  return hook;
}

export const CANVAS_NATIVE_DIMENSIONS = { width: WIDTH, height: HEIGHT, area: AREA } as const;
