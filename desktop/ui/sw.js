/**
 * ComicVault Service Worker
 *
 * 1) 托管环境（*.app.workbuddy.host）要求每个请求都带 ?sharecode= 凭据，
 *    这里统一拦截同源请求并补上凭据，避免 <img>、动态 chunk 等 403 白屏。
 * 2) 缓存策略（v138 提速 + 离线书架）：
 *    - hash 化的应用外壳（/assets/、/icons/）：cache-first，二次打开秒开
 *    - 图片资源（/api/files/、/api/thumbs/）：cache-first + 离线回退，
 *      已加载过的封面与章节页断网也能看
 *    - 导航 HTML：network-first（3s 超时回退缓存），保证离线能打开应用外壳
 *    - 其它 /api/ 数据：纯代理不缓存，保证多端实时同步；
 *      书架/详情/章节文本由前端 IndexedDB 快照提供离线能力
 */
const CACHE = 'cv-shell-v139';
const IMAGE_CACHE = 'cv-images-v138';
const VERSION = '2.7.0.139.0';
const MAX_IMAGE_ENTRIES = 400;
let CODE = null;

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.type === 'cv-sharecode' && typeof data.code === 'string') {
    CODE = data.code;
  }
  // 页面主动询问当前 SW 版本：用于识别「页面代码已落后」并提示刷新。
  if (data && data.type === 'cv-version-query') {
    const port = event.ports && event.ports[0];
    if (port) port.postMessage({ type: 'cv-version', version: VERSION });
    else event.source?.postMessage({ type: 'cv-version', version: VERSION });
  }
});

self.addEventListener('install', (event) => {
  // 注册时自身 URL 上带有 sharecode，取下来作为初始凭据
  try {
    const fromUrl = new URL(self.location.href).searchParams.get('sharecode');
    if (fromUrl) CODE = fromUrl;
  } catch { /* 忽略 */ }

  // 首次打开时 SW 尚未接管页面，导航/JS/CSS 不会经过 fetch 事件，
  // 必须在 install 阶段主动预缓存应用外壳，否则第一次断网就没有外壳可用。
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE);
      const scopeUrl = new URL(self.registration.scope);
      const htmlUrl = new URL(scopeUrl.pathname, self.location.origin);
      if (CODE) htmlUrl.searchParams.set('sharecode', CODE);
      const htmlRes = await fetch(htmlUrl.toString());
      if (htmlRes.ok) {
        const text = await htmlRes.clone().text();
        await cache.put(canonicalKey(htmlUrl), htmlRes.clone());
        // index.html 里 CSS/JS 由内联脚本动态注入：CSS=["..."],JS=["..."]
        const refs = new Set();
        for (const m of text.matchAll(/["'](\/[^"']+\.(?:js|css))["']/g)) refs.add(m[1]);
        for (const m of text.matchAll(/(?:href|src)="([^"]+\.(?:js|css))"/g)) refs.add(m[1]);
        for (const ref of refs) {
          const u = new URL(ref, htmlUrl);
          if (u.origin !== self.location.origin) continue;
          if (CODE && !u.searchParams.has('sharecode')) u.searchParams.set('sharecode', CODE);
          try {
            const r = await fetch(u.toString());
            if (r.ok) await cache.put(canonicalKey(u), r);
          } catch { /* 单个资源失败不影响外壳 */ }
        }
      }
    } catch { /* 安装预缓存失败不阻塞 SW 安装 */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  let hadOldCache = false;
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        const keep = new Set([CACHE, IMAGE_CACHE]);
        const old = keys.filter((k) => !keep.has(k));
        hadOldCache = old.length > 0;
        return Promise.all(old.map((k) => caches.delete(k)));
      })
      .then(() => self.clients.claim())
      .then(async () => {
        // 激活后始终向所有页面广播当前版本：即使升级发生在用户离开页面期间，
        // 下次打开旧页面也能通过版本对比得知需要刷新（见 util.ts 的 cv-version 处理）。
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const c of clients) {
          c.postMessage({ type: 'cv-version', version: VERSION });
          if (hadOldCache) c.postMessage({ type: 'cv-new-version' });
        }
      })
      .catch(() => self.clients.claim()),
  );
});

function isShellAsset(pathname) {
  return (
    /^\/(?:comic-vault\/)?assets\//.test(pathname) ||
    /^\/(?:comic-vault\/)?icons\//.test(pathname) ||
    /\.(?:js|css|woff2?|png|svg|ico|webp)$/i.test(pathname)
  );
}

function isImageData(pathname) {
  return /^\/(?:comic-vault\/)?api\/(?:files|thumbs)\//.test(pathname);
}

/** 归一化缓存 key：去掉临时凭据参数，避免同一张图因 sharecode/cvtoken 不同重复缓存 */
function canonicalKey(url) {
  const u = new URL(url.toString());
  u.searchParams.delete('sharecode');
  u.searchParams.delete('cvtoken');
  return u.toString();
}

async function putBounded(cache, key, res) {
  await cache.put(key, res.clone()).catch(() => {});
  try {
    const keys = await cache.keys();
    if (keys.length > MAX_IMAGE_ENTRIES) {
      await Promise.all(
        keys.slice(0, keys.length - MAX_IMAGE_ENTRIES).map((k) => cache.delete(k).catch(() => {})),
      );
    }
  } catch { /* 忽略配额异常 */ }
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('sw-timeout')), ms)),
  ]);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' && request.method !== 'HEAD') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;

  const needsCode = !!CODE && !url.searchParams.has('sharecode');
  if (needsCode) url.searchParams.set('sharecode', CODE);

  // 导航请求补码时用重定向，保留浏览器地址栏行为（原有逻辑，不可改）
  if (request.mode === 'navigate' && needsCode) {
    event.respondWith(Response.redirect(url.toString(), 302));
    return;
  }

  // 其它 /api/ 数据请求保持纯代理，绝不缓存（数据实时互通的关键）
  if (url.pathname.startsWith('/api/') && !isImageData(url.pathname)) {
    if (!needsCode) return;
    event.respondWith(fetch(new Request(url.toString(), request)));
    return;
  }

  const target = needsCode ? new Request(url.toString(), request) : request;
  const key = canonicalKey(url);
  const isNav = request.mode === 'navigate';
  const cacheFirst = isImageData(url.pathname) || (isShellAsset(url.pathname) && !isNav);

  event.respondWith(
    (async () => {
      let cache = null;
      try {
        cache = await caches.open(isImageData(url.pathname) ? IMAGE_CACHE : CACHE);
      } catch {
        /* 隐私模式下缓存不可用 */
      }

      // cache-first：hash 资源与图片命中即返回，无需等待网络
      if (cacheFirst && cache) {
        const hit = (await cache.match(key)) || (await cache.match(request));
        if (hit) return hit;
      }

      try {
        // 明确断网时直接走缓存，不必等 network-first 的 3 秒超时
        if (self.navigator.onLine === false) throw new Error('sw-offline');
        const res = await (isNav ? withTimeout(fetch(target), 3000) : fetch(target));
        if (res && res.ok && cache && (cacheFirst || isNav)) {
          await putBounded(cache, key, res).catch(() => {});
        }
        return res;
      } catch {
        if (cache) {
          const hit = (await cache.match(key)) || (await cache.match(request)) || (await cache.match(target));
          if (hit) return hit;
        }
        if (isNav) {
          const html =
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>暂时无法连接 · 漫画库</title>' +
            '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;' +
            'background:#0f1115;color:#e9edf6;font:15px/1.8 -apple-system,"Microsoft YaHei",sans-serif;padding:30px}' +
            '.c{max-width:520px}h1{font-size:22px}p{color:#97a1b6}' +
            'button{margin-top:18px;padding:10px 18px;border:0;border-radius:9px;background:#7c6cff;color:#fff;font-size:14px;cursor:pointer}' +
            '</style></head><body><div class="c"><h1>暂时连不上 ComicVault 服务器</h1>' +
            '<p>请检查网络后重试。书架已保存在本机，恢复连接后重新加载即可同步，不会丢失。</p>' +
            '<button onclick="location.reload()">重新连接</button></div></body></html>';
          return new Response(html, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('暂时无法连接 ComicVault 服务器', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })(),
  );
});
