import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 相对基础路径，便于静态托管到任意子路径 / 容器 nginx 根路径。
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  build: {
    target: 'esnext',
    sourcemap: false,
  },
});
