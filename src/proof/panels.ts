import { AREA, type Edition, type PositionIndex } from './imaging';

/**
 * 设备来源目录。
 *
 * 回读位置通过设备来源知道：每台设备对应一块固定展位的成品色槽。
 * 随题合成数据中：
 *   panels/A.raw = 旧版（未更新）三份切片：东厅(0) / 弧廊(1) / 北门(2)
 *   panels/B.raw = B 版（已更新）三份切片
 * 切片顺序与 {@link PositionIndex} 一致。
 */
export type DeviceId = 'east-old' | 'east-new' | 'north-old' | 'north-new';

export interface DeviceMeta {
  readonly id: DeviceId;
  /** 界面下拉文案 */
  readonly label: string;
  /** 设备内成品所属版次文件 */
  readonly edition: Edition;
  /** 设备实际对应展位（回读来源位置） */
  readonly position: PositionIndex;
  /** 是否为已刷新的新版画面 */
  readonly refreshed: boolean;
}

export const DEVICES: Readonly<Record<DeviceId, DeviceMeta>> = {
  'east-old': {
    id: 'east-old',
    label: '东厅未更新',
    edition: 'A',
    position: 0,
    refreshed: false,
  },
  'east-new': {
    id: 'east-new',
    label: '东厅已更新',
    edition: 'B',
    position: 0,
    refreshed: true,
  },
  'north-old': {
    id: 'north-old',
    label: '北门未更新',
    edition: 'A',
    position: 2,
    refreshed: false,
  },
  'north-new': {
    id: 'north-new',
    label: '北门已更新',
    edition: 'B',
    position: 2,
    refreshed: true,
  },
};

export const DEVICE_IDS = Object.keys(DEVICES) as DeviceId[];

/** 静态资源前缀：跟随 Vite base（构建为 './'，开发为 '/'）。 */
const PANEL_BASE = `${import.meta.env.BASE_URL}panels/`;

const bundleCache = new Map<Edition, Promise<Uint8Array>>();

/** 读取整份 <edition>.raw（3 × 192×96），带缓存，避免重复网络读回。 */
export function loadEditionBundle(edition: Edition): Promise<Uint8Array> {
  const cached = bundleCache.get(edition);
  if (cached) return cached;
  const promise = fetch(`${PANEL_BASE}${edition}.raw`)
    .then((response) => {
      if (!response.ok) throw new Error(`展牌资料不可用：${edition}.raw (${response.status})`);
      return response.arrayBuffer();
    })
    .then((buffer) => new Uint8Array(buffer));
  bundleCache.set(edition, promise);
  return promise;
}

/** 取某版次某展位的原生色槽切片（拷贝，调用方可自由变换）。 */
export async function loadPanelSlice(
  edition: Edition,
  position: PositionIndex | number,
): Promise<Uint8Array> {
  const bundle = await loadEditionBundle(edition);
  const start = position * AREA;
  if (start + AREA > bundle.length) {
    throw new Error(`展位切片越界：${edition}.raw#${position}`);
  }
  return bundle.slice(start, start + AREA);
}
