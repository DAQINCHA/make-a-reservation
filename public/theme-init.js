/* 首帧前同步定色：在样式表与应用脚本之前执行，避免 iOS PWA 冷启动状态栏断层。 */
try {
  var mode = localStorage.getItem('jingjian-theme') || 'system';
  var skin = localStorage.getItem('jingjian-skin') === 'solid' ? 'solid' : 'glass';
  var dark = mode === 'dark' || (mode === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  var glass = skin === 'glass';
  var cls = document.documentElement.classList;
  cls.toggle('dark', !!dark);
  cls.toggle('glass', glass);
  var color = glass ? (dark ? '#0c0e18' : '#edf0fa') : (dark ? '#131419' : '#ffffff');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = color;
} catch (e) {}
