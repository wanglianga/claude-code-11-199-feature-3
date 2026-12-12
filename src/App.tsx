import { useState } from 'react';
import { ProofDesk } from './components/ProofDesk';
import { UpdateStudio } from './components/UpdateStudio';
import './styles.css';
import './studio.css';

/**
 * 应用外壳：两个工作台共用同一套 192×96 色槽数据。
 *   - update：局部更新预演（本题修订入口，默认打开）
 *   - proof ：现场回读校样台（保留 0-1 交付的全部核对 / 签认 / 读回预算契约）
 */
type WorkMode = 'update' | 'proof';

const MODE_LABEL: Record<WorkMode, string> = {
  update: '局部更新预演',
  proof: '现场回读校样台',
};

export default function App() {
  const [mode, setMode] = useState<WorkMode>('update');

  return (
    <div className="app-shell">
      <nav className="mode-tabs" aria-label="工作台切换">
        {(Object.keys(MODE_LABEL) as WorkMode[]).map((value) => (
          <button
            key={value}
            id={`mode-${value}`}
            type="button"
            className={`mode-tab ${mode === value ? 'active' : ''}`}
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
          >
            {MODE_LABEL[value]}
          </button>
        ))}
      </nav>
      {mode === 'proof' ? <ProofDesk /> : <UpdateStudio />}
    </div>
  );
}
