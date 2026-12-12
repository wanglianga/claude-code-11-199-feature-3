import type { DeviceId } from './panels';
import type { Edition } from './imaging';

/**
 * 签认记录。localStorage key 沿用基线契约 `verified-panels`，
 * 数组元素在基线 { key, device } 之上扩展位置与装向等可审计字段。
 */
export const RECORDS_STORAGE_KEY = 'verified-panels';

export interface SignRecord {
  /** 记录唯一 id */
  readonly id: string;
  /** 目标校样键：`<版次>-<展位索引>`，如 B-0（东厅）、B-2（北门） */
  readonly key: string;
  readonly edition: Edition;
  /** 所选目标展位索引（签认对应的位置） */
  readonly position: number;
  readonly positionLabel: string;
  /** 回读设备来源（回读实际来自的位置由该设备决定） */
  readonly device: DeviceId;
  readonly deviceLabel: string;
  /** 签认时设备是否倒装 */
  readonly inverted: boolean;
  readonly orientationLabel: '正装' | '倒装';
  /** 签认时核对的差异像素数（门禁通过时必为 0） */
  readonly affected: number;
  readonly red: number;
  readonly black: number;
  /** ISO 时间戳 */
  readonly signedAt: string;
}

function isSignRecord(value: unknown): value is SignRecord {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.key === 'string' &&
    typeof r.device === 'string' &&
    typeof r.position === 'number' &&
    typeof r.edition === 'string'
  );
}

/** 读取签认记录；兼容基线仅含 { key, device } 的旧数据。 */
export function loadRecords(): SignRecord[] {
  try {
    const raw = window.localStorage.getItem(RECORDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isSignRecord)
      .map((r, index) => ({
        id: typeof r.id === 'string' ? r.id : `${r.key}-${r.device}-${index}`,
        key: r.key,
        edition: r.edition as Edition,
        position: r.position,
        positionLabel: typeof r.positionLabel === 'string' ? r.positionLabel : r.key,
        device: r.device as DeviceId,
        deviceLabel: typeof r.deviceLabel === 'string' ? r.device : r.device,
        inverted: Boolean(r.inverted),
        orientationLabel: r.orientationLabel === '倒装' ? '倒装' : '正装',
        affected: typeof r.affected === 'number' ? r.affected : 0,
        red: typeof r.red === 'number' ? r.red : 0,
        black: typeof r.black === 'number' ? r.black : 0,
        signedAt: typeof r.signedAt === 'string' ? r.signedAt : '',
      }));
  } catch {
    return [];
  }
}

/**
 * 写入签认。同一目标位置（key）以最新一次通过门禁的签认为准（upsert），
 * 与基线按 key 去重的语义一致；不同位置各自保留。
 */
export function upsertRecord(records: readonly SignRecord[], record: SignRecord): SignRecord[] {
  const next = records.filter((r) => r.key !== record.key);
  next.push(record);
  // 保持按签认时间的稳定顺序（旧数据无时间戳时排前）。
  return next.sort((a, b) => (a.signedAt || '').localeCompare(b.signedAt || ''));
}

export function persistRecords(records: readonly SignRecord[]): void {
  window.localStorage.setItem(RECORDS_STORAGE_KEY, JSON.stringify(records));
}
