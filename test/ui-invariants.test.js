'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');

function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

function cssFiles() {
  return fs
    .readdirSync(publicDir)
    .filter((name) => name.endsWith('.css'))
    .map((name) => ({ name, text: fs.readFileSync(path.join(publicDir, name), 'utf8') }));
}

function mediaBlocks(name, css) {
  const blocks = [];
  const re = /@media\b([^{]*)\{/g;
  let matched;
  while ((matched = re.exec(css))) {
    const open = css.indexOf('{', matched.index);
    let depth = 0;
    let end = open;
    for (; end < css.length; end += 1) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push({ name, header: matched[1].trim(), body: css.slice(open + 1, end) });
    re.lastIndex = open + 1;
  }
  return blocks;
}

test('B9 PWA 与移动端样式静态合约', () => {
  const indexHtml = read('public/index.html');
  const themeInit = read('public/theme-init.js');
  const appSource = read('public/app.js');
  const styles = cssFiles();
  assert.ok(styles.length > 0, '应存在 CSS 文件');

  const viewport = /<meta\s+name=["']viewport["']\s+content=["']([^"']+)["']/i.exec(indexHtml);
  assert.ok(viewport, 'index.html 应包含 viewport meta');
  assert.match(viewport[1], /viewport-fit=cover/);
  assert.ok(
    !/apple-mobile-web-app-status-bar-style[^>]*black-translucent/i.test(indexHtml),
    '不应设置 apple-mobile-web-app-status-bar-style black-translucent',
  );

  const initExprMatch = /var\s+color\s*=\s*([^;]+);/.exec(themeInit);
  const appExprMatch = /const\s+nextColor\s*=\s*([^;]+);/.exec(appSource);
  assert.ok(initExprMatch, 'theme-init.js 未找到 theme-color 表达式');
  assert.ok(appExprMatch, 'app.js 未找到 theme-color 表达式');
  const initColor = new Function('glass', 'dark', `return (${initExprMatch[1]});`);
  const appColor = new Function('glass', 'dark', `return (${appExprMatch[1]});`);
  for (const glass of [false, true]) {
    for (const dark of [false, true]) {
      const a = initColor(glass, dark);
      const b = appColor(glass, dark);
      assert.match(a, /^#[0-9a-f]{6}$/i);
      assert.equal(a, b, `glass=${glass}, dark=${dark} 的 theme-color 不一致`);
    }
  }

  const allBlocks = styles.flatMap(({ name, text }) => mediaBlocks(name, text));
  const narrowBlocks = allBlocks.filter((block) => {
    const matched = /max-width\s*:\s*(\d+(?:\.\d+)?)px/i.exec(block.header);
    return matched && Number(matched[1]) <= 767;
  });
  assert.ok(narrowBlocks.length > 0, '应存在窄屏媒体查询');
  assert.ok(
    narrowBlocks.some((block) => /env\(\s*safe-area-inset-top\b/.test(block.body)),
    '窄屏媒体查询应包含 env(safe-area-inset-top)',
  );

  for (const { name, text } of styles) {
    assert.ok(
      !/(^|[^\w-])-\s*env\(\s*safe-area-inset-bottom\b/i.test(text),
      `${name} 不应包含对 env(safe-area-inset-bottom) 的负值扣减`,
    );
    assert.ok(
      !/env\(\s*safe-area-inset-bottom\b[^)]*\)\s*\*\s*-/i.test(text),
      `${name} 不应通过乘法对 env(safe-area-inset-bottom) 做负值扣减`,
    );
  }

  const standaloneBlocks = allBlocks.filter((block) => /display-mode\s*:\s*standalone/i.test(block.header));
  assert.ok(standaloneBlocks.length > 0, '应存在 display-mode: standalone 规则');
  assert.ok(
    standaloneBlocks.some((block) => /\.pwa-status-cover\s*\{[^}]*\}/.test(block.body)),
    'standalone 下应存在 .pwa-status-cover 规则',
  );
});

test('B10 macOS 启动脚本：lsof 检查包含 -sTCP:LISTEN', () => {
  const script = read('启动镜间.command');
  const lsofLine = script
    .split(/\r?\n/)
    .find((line) => line.includes('lsof') && line.includes('-sTCP:LISTEN'));
  assert.ok(lsofLine, '启动脚本的 lsof 端口检查应包含 -sTCP:LISTEN');
});
