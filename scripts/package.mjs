// 打包发布：npm run package
// 产出 release/holo-lab-v<版本>.zip，内含：
//   app/        单文件离线版（JS/CSS 全部内联，双击即可在 Chrome / Edge 打开，无需 Node、无需联网）
//   source/     完整源码（不含 node_modules / dist）
//   启动脚本    Windows .bat / macOS·Linux .sh
//   使用说明.md
import { build } from 'vite';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync, chmodSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const name = `holo-lab-v${pkg.version}`;
const tmp = join(root, '.pkg-tmp');
const out = join(root, 'release', name);

rmSync(tmp, { recursive: true, force: true });
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'app'), { recursive: true });

// ---------- 1. 每个页面单独构建成一个 JS + 一个 CSS，再内联进 HTML ----------
const PAGES = [
  { html: 'index.html', target: '普通版.html' },
  { html: 'big.html', target: '大屏版.html' },
];
for (const page of PAGES) {
  const dir = join(tmp, page.html.replace('.html', ''));
  await build({
    root,
    configFile: false,
    base: './',
    logLevel: 'warn',
    build: {
      outDir: dir,
      emptyOutDir: true,
      assetsInlineLimit: 1e9,
      cssCodeSplit: false,
      modulePreload: false,
      chunkSizeWarningLimit: 5000,
      rollupOptions: { input: join(root, page.html), output: { inlineDynamicImports: true } },
    },
  });
  let html = readFileSync(join(dir, page.html), 'utf8');
  const assets = join(dir, 'assets');
  for (const f of readdirSync(assets)) {
    const body = readFileSync(join(assets, f), 'utf8');
    const ref = new RegExp(`<script[^>]*src="\\./assets/${f.replace(/[.]/g, '\\.')}"[^>]*></script>`);
    const css = new RegExp(`<link[^>]*href="\\./assets/${f.replace(/[.]/g, '\\.')}"[^>]*>`);
    if (f.endsWith('.js')) html = html.replace(ref, () => `<script type="module">${body.replace(/<\/script/gi, '<\\/script')}</script>`);
    if (f.endsWith('.css')) html = html.replace(css, () => `<style>${body}</style>`);
  }
  if (/\.\/assets\//.test(html)) throw new Error(`${page.html} 仍引用外部资源，内联失败`);
  writeFileSync(join(out, 'app', page.target), html);
  console.log(`✓ app/${page.target}  ${(html.length / 1024).toFixed(0)} KB`);
}

// ---------- 2. 源码（只取 git 跟踪的文件） ----------
const files = execSync('git ls-files', { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
for (const f of files) {
  if (f.startsWith('release/')) continue;
  const dst = join(out, 'source', f);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(join(root, f), dst);
}
console.log(`✓ source/  ${files.length} 个文件`);

// ---------- 3. 启动脚本与说明 ----------
const bat = (page, query, wall) => `@echo off
chcp 65001 >nul
rem ${wall ? '大屏版：在 7680x2472 的拼接墙上无边框全屏打开' : '普通版：用默认浏览器打开'}
set "APP=%~dp0app\\${page}"
${wall ? `set "URL=file:///%APP:\\=/%${query}"
set "URL=%URL: =%%20%"
set "BROWSER="
for %%B in (
  "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"
  "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"
  "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe"
  "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"
  "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"
) do if not defined BROWSER if exist %%B set "BROWSER=%%~B"
if not defined BROWSER (
  echo 未找到 Chrome 或 Edge，请先安装其中之一。
  pause
  exit /b 1
)
rem 独立的用户目录，确保窗口位置和尺寸参数生效；--app 无地址栏
start "" "%BROWSER%" --user-data-dir="%TEMP%\\holo-lab-wall" --no-first-run --disable-features=Translate --disable-pinch --overscroll-history-navigation=0 --window-position=0,0 --window-size=7680,2472 --app="%URL%"` : `start "" "%APP%"`}
`;
writeFileSync(join(out, '启动-大屏版.bat'), bat('大屏版.html', '?fit=0', true).replace(/\n/g, '\r\n'));
writeFileSync(join(out, '启动-大屏预览.bat'), bat('大屏版.html', '', true).replace('--window-position=0,0 --window-size=7680,2472 ', '--start-maximized ').replace(/\n/g, '\r\n'));
writeFileSync(join(out, '启动-普通版.bat'), bat('普通版.html', '', false).replace(/\n/g, '\r\n'));

const sh = `#!/usr/bin/env bash
# 大屏版（macOS / Linux）：在 7680x2472 的拼接墙上无边框打开；加参数 preview 则按窗口缩放预览
cd "$(dirname "$0")"
APP="$(pwd)/app/大屏版.html"
Q="?fit=0"; SIZE="--window-position=0,0 --window-size=7680,2472"
if [ "$1" = "preview" ]; then Q=""; SIZE="--start-maximized"; fi
URL="file://$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$APP" 2>/dev/null || echo "$APP")$Q"
for B in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" google-chrome google-chrome-stable chromium chromium-browser microsoft-edge; do
  if command -v "$B" >/dev/null 2>&1 || [ -x "$B" ]; then
    exec "$B" --user-data-dir="\${TMPDIR:-/tmp}/holo-lab-wall" --no-first-run --disable-features=Translate $SIZE --app="$URL"
  fi
done
echo "未找到 Chrome / Edge / Chromium，请先安装其中之一。"; exit 1
`;
writeFileSync(join(out, '启动-大屏版.sh'), sh);
chmodSync(join(out, '启动-大屏版.sh'), 0o755);

writeFileSync(join(out, '使用说明.md'), `# 全息交互实验室 v${pkg.version}

受《钢铁侠 3》启发的人机交互 / 可视化融合演示（three.js + WebGL）。包含普通版和 7 屏拼接大屏版。

## 目录

| 路径 | 内容 |
|------|------|
| \`app/普通版.html\` | 单屏版本，5 个场景 + 自动导览 |
| \`app/大屏版.html\` | 拼接墙版本（4×2 网格，每块 1920×1236，总 7680×2472，第 8 块黑屏） |
| \`启动-大屏版.bat\` / \`.sh\` | 上墙：在 (0,0) 打开 7680×2472 的无边框窗口，1:1 像素输出 |
| \`启动-大屏预览.bat\` | 在普通显示器上预览整面墙（等比缩小） |
| \`启动-普通版.bat\` | 用默认浏览器打开普通版 |
| \`source/\` | 完整源码 |

\`app/\` 里的两个 HTML 是**单文件离线版**：所有代码已内联，不需要安装 Node，不需要联网，也不需要 Web 服务器，双击或用启动脚本打开即可。只有「手势控制」需要联网和摄像头。

## 运行要求

- 浏览器：Chrome 或 Edge（较新版本），需开启硬件加速。
- 大屏：一台独立显卡电脑，输出 7680×2472 给拼接控制器；Windows 下拼接墙应表现为一个 7680×2472 的显示器（NVIDIA Mosaic / AMD Eyefinity / 拼接处理器均可）。
- **请解压到不含空格的路径**，例如 \`C:\\holo-lab\\\`。

## 上墙步骤

1. 解压到 \`C:\\holo-lab\\\`。
2. 双击 \`启动-大屏版.bat\`。
3. 第一次上墙时按 **B** 显示拼缝参考线，确认屏号 1–8 与实际屏幕位置一致；再按 B 关闭。
4. 不操作时自动循环导览；触摸 / 点击任意屏幕即接管，90 秒无人操作后自动恢复导览。

开机自启：把 \`启动-大屏版.bat\` 的快捷方式放进 \`shell:startup\` 文件夹。

退出：Alt + F4。

## 键盘

| 键 | 作用 |
|----|------|
| 1–5 | 选择场景 |
| F | 铺满 1-2-3 / 5-6-7 六块屏 / 还原 |
| O | 回到总览 |
| T | 开始 / 停止自动导览 |
| H | 头盔 HUD |
| B | 拼缝参考线 |

## 常用参数

在 \`启动-大屏版.bat\` 里找到 \`?fit=0\`，在后面追加参数，例如 \`?fit=0&pr=0.75\`：

| 参数 | 作用 |
|------|------|
| \`pr=0.75\` | 降低渲染分辨率，显卡吃力时使用 |
| \`kiosk=0\` | 关闭自动导览 |
| \`idle=120\` | 无人操作多少秒后恢复导览（默认 90） |
| \`bezelx=20&bezely=20\` | 拼缝补偿（边框遮挡的像素数） |
| \`guides=1\` | 启动即显示拼缝参考线 |

完整说明见 \`source/docs/bigscreen.md\`。

## 从源码构建

\`\`\`bash
cd source
npm install
npm run dev        # 开发：http://localhost:5173/ 与 /big.html
npm run build      # 构建到 dist/（需要 Web 服务器托管）
npm run package    # 重新生成本发布包
\`\`\`

## 已知限制

- 只在软件渲染的无头浏览器中测试过，尚未在真实拼接墙和显卡上验证帧率；不够流畅时先试 \`pr=0.75\`。
- 触摸屏多点手势未适配（单指等同鼠标）。
- 拼缝补偿开启时，3D 标签和锁定框有几个像素的偏差。
`);
console.log('✓ 启动脚本、使用说明');

// ---------- 4. 压缩 ----------
const zip = join(root, 'release', `${name}.zip`);
rmSync(zip, { force: true });
execSync(`zip -qr -X "${name}.zip" "${name}"`, { cwd: join(root, 'release') });
rmSync(tmp, { recursive: true, force: true });
console.log(`✓ release/${name}.zip  ${(readFileSync(zip).length / 1024 / 1024).toFixed(2)} MB`);
if (!existsSync(zip)) process.exit(1);
