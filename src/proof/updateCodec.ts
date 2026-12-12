import { HEIGHT, WIDTH } from './imaging';
import type { Rect } from './rectPlan';

/**
 * 局部更新文件（模拟屏既有更新格式）编解码。
 *
 * 文件布局（与随题基线约定一致）：
 *   byte 0      编码：0 = 每像素一个色号字节；1 = 每字节打包四个两位色号，先写低位
 *   byte 1      矩形数（模拟屏一次只接收 1..2 个矩形）
 *   每个矩形：
 *     x、y、宽、高 —— 四项均为 16 位小端无符号整数（共 8 字节）
 *     矩形内逐行色槽数据（编码 1 时按 2 bit 打包，末字节未用的高位不参与显示）
 *
 * 矩形只覆盖发生变化的局部区域；矩形之外的色槽由模拟屏在原图上保持原值。
 */

export const UPDATE_ENCODING_RAW = 0;
export const UPDATE_ENCODING_PACKED = 1;
export const MAX_RECTANGLES = 2;
/** 题目硬性预算：每份实送模拟屏的更新文件最多 3 KiB。 */
export const UPDATE_FILE_BUDGET_BYTES = 3 * 1024;

export class UpdateFormatError extends Error {}

/** 两位色号打包：每字节 4 个色槽，低位先写。 */
export function packSlots(slots: Uint8Array): Uint8Array {
  const packed = new Uint8Array(Math.ceil(slots.length / 4));
  for (let i = 0; i < slots.length; i += 1) {
    packed[Math.floor(i / 4)] |= (slots[i] & 0b11) << (2 * (i % 4));
  }
  return packed;
}

/** 两位色号解包；末字节未使用的高位按 count 截断，不参与显示。 */
export function unpackSlots(packed: Uint8Array, count: number): Uint8Array {
  const slots = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    slots[i] = (packed[Math.floor(i / 4)] >> (2 * (i % 4))) & 0b11;
  }
  return slots;
}

function validateRect(rect: Rect): void {
  if (!Number.isInteger(rect.x) || !Number.isInteger(rect.y) || !Number.isInteger(rect.w) || !Number.isInteger(rect.h)) {
    throw new UpdateFormatError('矩形坐标与尺寸必须为整数');
  }
  if (rect.w < 1 || rect.h < 1) {
    throw new UpdateFormatError('矩形宽高必须为正数');
  }
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > WIDTH || rect.y + rect.h > HEIGHT) {
    throw new UpdateFormatError(`更新范围超界：${JSON.stringify(rect)}`);
  }
}

/**
 * 生成局部更新文件字节。
 * @param target 目标版次（B）的整块 192×96 色槽，矩形数据从其中按行截取
 * @param rects  1..2 个局部矩形
 * @param encoding 默认 1（2 bit 打包），保留 0 以便与基线编码互通
 */
export function makeUpdateFile(
  target: Uint8Array,
  rects: readonly Rect[],
  encoding: 0 | 1 = UPDATE_ENCODING_PACKED,
): Uint8Array {
  if (target.length !== WIDTH * HEIGHT) throw new UpdateFormatError('目标色槽长度必须为 192×96');
  if (rects.length < 1 || rects.length > MAX_RECTANGLES) {
    throw new UpdateFormatError(`模拟屏一次只接收 1..${MAX_RECTANGLES} 个矩形，实际 ${rects.length} 个`);
  }
  rects.forEach(validateRect);

  const chunks = rects.map((rect) => {
    const pixels = new Uint8Array(rect.w * rect.h);
    for (let y = 0; y < rect.h; y += 1) {
      const start = (rect.y + y) * WIDTH + rect.x;
      pixels.set(target.subarray(start, start + rect.w), y * rect.w);
    }
    return { rect, data: encoding === UPDATE_ENCODING_PACKED ? packSlots(pixels) : pixels };
  });

  const total = 2 + chunks.reduce((n, chunk) => n + 8 + chunk.data.length, 0);
  if (total > UPDATE_FILE_BUDGET_BYTES) {
    throw new UpdateFormatError(
      `更新文件 ${total} 字节超过 ${UPDATE_FILE_BUDGET_BYTES} 字节（3 KiB）预算，需进一步缩小矩形覆盖`,
    );
  }

  const packet = new Uint8Array(total);
  const header = new DataView(packet.buffer);
  packet[0] = encoding;
  packet[1] = chunks.length;
  let offset = 2;
  for (const chunk of chunks) {
    [chunk.rect.x, chunk.rect.y, chunk.rect.w, chunk.rect.h].forEach((value, i) => {
      header.setUint16(offset + 2 * i, value, true);
    });
    offset += 8;
    packet.set(chunk.data, offset);
    offset += chunk.data.length;
  }
  return packet;
}

export interface ParsedUpdate {
  readonly encoding: 0 | 1;
  readonly rects: readonly Rect[];
}

/** 只解析头部与矩形目录（用于验收与界面展示），不复制像素数据。 */
export function parseUpdateFile(bytes: Uint8Array): ParsedUpdate {
  if (bytes.length < 2) throw new UpdateFormatError('更新文件缺少 2 字节头');
  const encoding = bytes[0];
  const count = bytes[1];
  if (encoding !== UPDATE_ENCODING_RAW && encoding !== UPDATE_ENCODING_PACKED) {
    throw new UpdateFormatError(`不支持的更新编码：${encoding}`);
  }
  if (count < 1 || count > MAX_RECTANGLES) {
    throw new UpdateFormatError(`矩形数必须为 1..${MAX_RECTANGLES}，实际 ${count}`);
  }
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rects: Rect[] = [];
  let offset = 2;
  for (let i = 0; i < count; i += 1) {
    if (offset + 8 > bytes.length) throw new UpdateFormatError('矩形头数据不足');
    const rect: Rect = {
      x: header.getUint16(offset, true),
      y: header.getUint16(offset + 2, true),
      w: header.getUint16(offset + 4, true),
      h: header.getUint16(offset + 6, true),
    };
    validateRect(rect);
    rects.push(rect);
    offset += 8;
    const dataLength = encoding === UPDATE_ENCODING_PACKED ? Math.ceil(rect.w * rect.h / 4) : rect.w * rect.h;
    if (offset + dataLength > bytes.length) throw new UpdateFormatError('更新像素数据不足');
    offset += dataLength;
  }
  if (offset !== bytes.length) throw new UpdateFormatError('更新数据含有额外字节');
  return { encoding: encoding as 0 | 1, rects };
}

/**
 * 在底图（A 版原色槽）上套用局部更新，返回新的整块色槽。
 * 矩形之外的色槽逐槽保留底图原值；文件格式非法时抛错，不产生半成品。
 */
export function applyUpdateFile(base: Uint8Array, bytes: Uint8Array): Uint8Array {
  if (base.length !== WIDTH * HEIGHT) throw new UpdateFormatError('底图色槽长度必须为 192×96');
  const parsed = parseUpdateFile(bytes);
  const result = new Uint8Array(base);
  let offset = 2;
  for (const rect of parsed.rects) {
    offset += 8;
    const slotCount = rect.w * rect.h;
    const dataLength = parsed.encoding === UPDATE_ENCODING_PACKED ? Math.ceil(slotCount / 4) : slotCount;
    const part = bytes.subarray(offset, offset + dataLength);
    const pixels = parsed.encoding === UPDATE_ENCODING_PACKED ? unpackSlots(part, slotCount) : part.slice();
    for (let row = 0; row < rect.h; row += 1) {
      result.set(pixels.subarray(row * rect.w, (row + 1) * rect.w), (rect.y + row) * WIDTH + rect.x);
    }
    offset += dataLength;
  }
  return result;
}
