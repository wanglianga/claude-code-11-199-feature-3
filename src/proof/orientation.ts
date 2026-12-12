import { AREA } from './imaging';

/**
 * 装向对齐。
 *
 * 设备倒装时，收到的回读里行、列均反向——等价于把 192×96 画面旋转 180°。
 * 界面的「设备回读」画布保留这一实际装向；核对时先把从实际画布读回的色槽
 * 变换回目标校样的原生坐标，再逐像素比较。
 *
 * 注意：不能直接用线性 reverse 之外的“仅行翻转/仅列翻转”，倒装是两者同时发生。
 */

/** 180° 旋转：输出 [y,x] = 输入 [H-1-y, W-1-x]（扁平数组即整体逆序）。 */
export function rotate180Slots(source: Uint8Array): Uint8Array {
  if (source.length !== AREA) throw new Error('rotate180Slots: 色槽长度不是 192×96');
  const output = new Uint8Array(AREA);
  for (let i = 0; i < AREA; i += 1) {
    output[i] = source[AREA - 1 - i];
  }
  return output;
}

/**
 * 把设备实际装向下的回读色槽对齐到目标校样原生坐标。
 * @param readback 从设备回读画布实际读回并解码的色槽（保持画布呈现方向）
 * @param inverted 设备是否倒装（行列均反向）
 */
export function alignToProofCoordinates(readback: Uint8Array, inverted: boolean): Uint8Array {
  return inverted ? rotate180Slots(readback) : readback;
}
