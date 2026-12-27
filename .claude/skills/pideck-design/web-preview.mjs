// Run from the repository root. Render the Web entry with local fixture data only.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer, loadConfigFromFile } from 'vite';

const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' }, 'electron.vite.config.ts');
const server = await createServer({
  ...config.renderer,
  configFile: false,
  root: 'src/renderer',
  cacheDir: '../../test-results/design/vite',
  optimizeDeps: { entries: ['web.html'] },
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
const now = Date.now();
const state = {
  projects: [{ id: 'alpha', name: 'Alpha', path: '/demo/alpha' }],
  sessions: [{ id: 'preview', projectId: 'alpha', title: '检查工作台在窄屏下的布局与会话切换', status: 'idle', updatedAt: now }],
  runtimes: [],
};
const messages = [
  { id: 'q', role: 'user', text: '抽屉收起后，怎样返回项目列表？', timestamp: now - 10000 },
  { id: 'a', role: 'assistant', text: '打开左上角的菜单，选择 **Alpha** 即可查看项目会话。', timestamp: now },
];
let browser;
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch();
  const page = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block', hasTouch: true });
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/s/preview') return route.continue({ url: `${origin}/web.html` });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/state') return route.fulfill({ json: state });
    if (url.pathname.endsWith('/messages/page')) return route.fulfill({ json: { messages, hasMore: false } });
    if (url.pathname === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 30000\n\n' });
    return route.fulfill({ json: { models: [], agents: [] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/s/preview`, { waitUntil: 'domcontentloaded' });
  await page.getByText(messages[0].text).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height, colorScheme] of [[320, 640, 'light'], [390, 844, 'dark'], [390, 480, 'light'], [760, 820, 'light'], [761, 820, 'light'], [1280, 820, 'light']]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height });
    await page.locator('#prompt').focus();
    await page.waitForTimeout(350);
    const path = `test-results/design/web-${width}x${height}-${colorScheme}.png`;
    await page.screenshot({ path });
    for (const selector of ['#prompt', '.web-send:visible']) {
      const box = await page.locator(selector).boundingBox();
      assert(box && box.y >= 0 && box.y + box.height <= height && box.x >= 0 && box.x + box.width <= width,
        `${path} ${selector} outside viewport`);
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} horizontal overflow`);
    assert.equal(await page.getAttribute('html', 'data-theme'), colorScheme);
    console.log(path);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
