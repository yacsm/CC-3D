import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const r = (p) => fileURLToPath(new URL(p, import.meta.url));

// 相对路径，便于部署到任意子路径或静态托管；两个入口：普通版 + 大屏版
export default defineConfig({
  base: './',
  build: { rollupOptions: { input: { main: r('./index.html'), big: r('./big.html') } } },
});
