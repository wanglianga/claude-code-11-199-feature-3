import { createRoot } from 'react-dom/client';
import App from './App';
import { installReadbackHook } from './proof/readbackMeter';

// 暴露读回预算快照，供 800×640 Chromium 验收脚本逐次核对。
installReadbackHook();

const container = document.getElementById('root');
if (!container) throw new Error('找不到 #root 挂载点');

createRoot(container).render(<App />);
