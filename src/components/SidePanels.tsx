import type { SignRecord } from '../proof/records';
import type { ReadbackSnapshot } from '../proof/readbackMeter';
import type { ActivityEntry } from '../proof/activity';

/** 签认记录面板：紧凑机器可读行沿用基线 #records 契约，下方给出可审计明细。 */
export function RecordsPanel({
  records,
  onClear,
}: {
  records: readonly SignRecord[];
  onClear: () => void;
}) {
  return (
    <section className="card" aria-labelledby="records-title">
      <div className="card-head">
        <h2 id="records-title">签认记录</h2>
        <button id="clear-records" type="button" className="ghost" onClick={onClear} disabled={records.length === 0}>
          清空记录
        </button>
      </div>
      {/* 基线契约：key/device 以 ' · ' 连接，重开后仍可直接读到两条 */}
      <output id="records" className="records-line" aria-label="已签认位置与回读">
        {records.map((r) => `${r.key}/${r.device}`).join(' · ')}
      </output>
      <ul id="sign-records" className="sign-list">
        {records.length === 0 && <li className="empty">尚无签认记录</li>}
        {records.map((r) => (
          <li
            key={r.id}
            className="sign-item"
            data-key={r.key}
            data-position={r.position}
            data-device={r.device}
            data-inverted={r.inverted ? 1 : 0}
            data-orientation={r.orientationLabel}
          >
            <span className="sign-key">{r.key}</span>
            <span className="sign-meta">
              {r.positionLabel} · {r.deviceLabel}（{r.orientationLabel}）· 差异 {r.affected} px
              {r.signedAt ? ` · ${new Date(r.signedAt).toLocaleString('zh-CN', { hour12: false })}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 读回预算与逐次读回轨迹 + 操作轨迹。 */
export function ReadbackPanel({
  snapshot,
  activity,
}: {
  snapshot: ReadbackSnapshot;
  activity: readonly ActivityEntry[];
}) {
  const over = snapshot.totalPixels > snapshot.budget;
  return (
    <section className="card" aria-labelledby="readback-title">
      <h2 id="readback-title">画布读回预算</h2>
      <output
        id="readback-meter"
        className={over ? 'meter over' : 'meter'}
        data-total={snapshot.totalPixels}
        data-budget={snapshot.budget}
        data-remaining={snapshot.remaining}
        data-reads={snapshot.reads.length}
      >
        累计读回 {snapshot.totalPixels} / {snapshot.budget} 原生像素（{snapshot.reads.length} 次
          × 192×96 = {192 * 96}）
      </output>
      <progress
        id="readback-progress"
        max={snapshot.budget}
        value={Math.min(snapshot.totalPixels, snapshot.budget)}
        aria-label="读回预算使用情况"
      />
      <ol id="readback-log" className="log readback-log" aria-label="画布读回明细">
        {snapshot.reads.length === 0 && <li className="empty">尚未从画布读回（点击「核对回读」后记账）</li>}
        {snapshot.reads.map((r) => (
          <li
            key={r.seq}
            data-seq={r.seq}
            data-canvas={r.canvasId}
            data-pixels={r.pixels}
            data-cumulative={r.cumulative}
          >
            <span className="log-seq">#{r.seq}</span>
            <span className="log-body">
              {r.purpose} → <code>#{r.canvasId}</code> {r.width}×{r.height}＝{r.pixels} px，累计 {r.cumulative}
              {r.context.identity ? ` · ${r.context.identity}` : ''}
            </span>
          </li>
        ))}
      </ol>
      <h2 className="activity-title">操作轨迹（装向切换 / 更换设备）</h2>
      <ol id="activity-log" className="log activity-log" aria-label="操作轨迹">
        {activity.map((a) => (
          <li key={a.id} data-kind={a.kind} className={`activity-${a.kind}`}>
            <span className="log-time">{a.at}</span>
            <span className="log-body">{a.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
