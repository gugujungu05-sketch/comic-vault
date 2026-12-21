/** 自然排序：ch2 < ch10，001 < 002 */
export function naturalCompare(a: string, b: string): number {
  const ax: (string | number)[] = [];
  const bx: (string | number)[] = [];
  const tokenize = (s: string) => s.match(/\d+|\D+/g) || [s];
  for (const part of tokenize(a)) {
    const n = Number(part);
    ax.push(Number.isNaN(n) ? part.toLowerCase() : n);
  }
  for (const part of tokenize(b)) {
    const n = Number(part);
    bx.push(Number.isNaN(n) ? part.toLowerCase() : n);
  }
  const len = Math.max(ax.length, bx.length);
  for (let i = 0; i < len; i++) {
    if (ax[i] === undefined) return -1;
    if (bx[i] === undefined) return 1;
    if (ax[i] === bx[i]) continue;
    const bothNum = typeof ax[i] === 'number' && typeof bx[i] === 'number';
    if (bothNum) return (ax[i] as number) - (bx[i] as number);
    return String(ax[i]) < String(bx[i]) ? -1 : 1;
  }
  return 0;
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function classNames(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }
}

export function downloadUrl(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/** 保存一张图片到设备（阅读器「保存本页」用）。
 *  网站走浏览器下载；桌面 / 手机壳里 <a download> 对图片 URL 无效，改交给宿主
 *  saveImage(dataUrl) 写进本地磁盘 / 相册，任何结果都有返回值供上层提示。 */
export async function saveImageToDevice(url: string, fileName: string): Promise<boolean> {
  type Host = {
    saveImage?: (d: string, n: string) => Promise<{ ok?: boolean }>;
    imageToDataUrl?: (u: string) => Promise<string>;
  };
  const w = window as unknown as { cvApp?: Host; CVAndroid?: Host };
  const host = w.cvApp || w.CVAndroid;
  const name = fileName.replace(/[\\/:*?"<>|]/g, '_');
  try {
    let dataUrl = '';
    if (host?.imageToDataUrl) dataUrl = await host.imageToDataUrl(url);
    if (!dataUrl) {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      dataUrl = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ''));
        fr.onerror = reject;
        fr.readAsDataURL(blob);
      });
    }
    if (host?.saveImage) {
      const r = await host.saveImage(dataUrl, name);
      return !!r?.ok;
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch {
    // 绝不用 target=_blank 打开原 URL：在线来源图片是 /api/online/img 相对地址，
    // 网页版新标签会打开到站点首页 / 404，表现为「下载图片跳到浏览器首页」。
    // 尽力再取一次 blob（带凭据）本地保存；实在不行只返回 false 让上层提示，不导航。
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) return false;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
      return true;
    } catch {
      return false;
    }
  }
}

/** 从文件名解析话数：'第03话' / 'ch03' / '003' -> 3 */
export function guessChapterNumber(name: string): number | null {
  const m = name.match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

/** 从文件名解析话标题：去掉扩展名与前导序号 */
export function cleanTitle(name: string): string {
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/^[_\-\s]*\d+[_\-\s]*/, '')
    .replace(/[_\-]+/g, ' ')
    .trim();
}

export function debounce<F extends (...args: never[]) => void>(fn: F, wait = 300) {
  let t: ReturnType<typeof setTimeout> | null = null;
  return (...args: Parameters<F>) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

/** 书架封面缩略图地址：原图动辄 3MB，服务端按需生成 WebP 小图（仅对 /api/files 生效） */
export function coverThumbUrl(url: string | null | undefined, width = 360): string {
  if (!url) return '';
  if (/\/api\/files\//.test(url) && !/[?&]w=/.test(url)) {
    return `${url}${url.includes('?') ? '&' : '?'}w=${width}`;
  }
  return url;
}

export const SHARE_CODE_KEY = 'cv-sharecode';

/** 取当前凭据：地址栏 > localStorage > sessionStorage */
export function getShareCode(): string | null {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('sharecode');
    if (fromUrl) return fromUrl;
  } catch {
    /* 忽略 */
  }
  try {
    return localStorage.getItem(SHARE_CODE_KEY) || sessionStorage.getItem(SHARE_CODE_KEY) || null;
  } catch {
    return null;
  }
}

/**
 * 托管环境下（如 workbuddy.host），访问需要 ?sharecode= 凭据。
 * 该函数把凭据附加到要对外打开的链接（分享链接、二维码、下载地址）上，
 * 并在会话内记忆，避免 SPA 内部跳转后刷新丢失。
 */
export function withShareCode(url: string): string {
  if (!url) return url;
  const code = getShareCode();
  if (!code) return url;
  try {
    const u = new URL(url, window.location.origin);
    if (u.origin !== window.location.origin) return url;
    if (!u.searchParams.get('sharecode')) u.searchParams.set('sharecode', code);
    return u.toString();
  } catch {
    return url;
  }
}

/** 记住当前地址里的 sharecode，供后续跳转/刷新时补回 */
export function rememberShareCode(): void {
  try {
    const code = new URLSearchParams(window.location.search).get('sharecode');
    if (!code) return;
    try {
      localStorage.setItem(SHARE_CODE_KEY, code);
    } catch {
      /* 隐私模式忽略 */
    }
    try {
      sessionStorage.setItem(SHARE_CODE_KEY, code);
    } catch {
      /* 忽略 */
    }
  } catch {
    /* 忽略 */
  }
}

/** 给同源 URL 补上凭据；非同源或已带凭据则原样返回 */
export function withCredential(url: string): string {
  const code = getShareCode();
  if (!code || !url) return url;
  try {
    const u = new URL(url, window.location.href);
    if (u.origin !== window.location.origin) return url;
    if (u.searchParams.get('sharecode')) return url;
    u.searchParams.set('sharecode', code);
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * 兜底：即使 Service Worker 不可用（老浏览器 / 非安全上下文），
 * 也让所有 fetch / XHR 请求自动带上凭据，避免 API 被网关拦截返回 403。
 * 同时注册并唤醒 Service Worker，由它接管 <img>、动态 chunk 等其余请求。
 */
export function installNetworkCredential(): void {
  const code = getShareCode();

  const nativeFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    try {
      if (typeof input === 'string') return nativeFetch(withCredential(input), init);
      if (input instanceof Request) {
        const u = new URL(input.url, window.location.href);
        if (u.origin === window.location.origin && !u.searchParams.get('sharecode') && code) {
          u.searchParams.set('sharecode', code);
          return nativeFetch(new Request(u.toString(), input));
        }
      }
    } catch {
      /* 出错则退回原始请求 */
    }
    return nativeFetch(input as RequestInfo, init);
  }) as typeof window.fetch;

  const nativeOpen = XMLHttpRequest.prototype.open;
  function patchedOpen(this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    try {
      (nativeOpen as (...a: unknown[]) => void).call(
        this,
        method,
        withCredential(String(url)),
        ...rest,
      );
    } catch {
      (nativeOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
    }
  }
  XMLHttpRequest.prototype.open = patchedOpen as typeof XMLHttpRequest.prototype.open;

  // 无凭据（本地 / 自托管）时也注册 Service Worker，
  // 这样「安装为应用」与桌面软件在任何部署形态下都可用，并获得离线外壳。
  if (!('serviceWorker' in navigator)) return;
  // 项目站点部署在 /comic-vault/ 子路径下，SW 也必须注册在该路径，
  // 否则 /sw.js 与根 scope 会 404（控制台报错，且无法为 <img> 补凭据）。
  const swBase = import.meta.env.BASE_URL || '/';
  const swUrl = code ? `${swBase}sw.js?sharecode=${encodeURIComponent(code)}` : `${swBase}sw.js`;
  navigator.serviceWorker
    .register(swUrl, { scope: swBase })
    .then((reg) => {
      // 主动检查 SW 更新：注册后立刻查一次，之后页面重新可见时再查。
      // 浏览器默认可能缓存 sw.js 最多 24h，导致发版后旧页面一直看不到新功能；
      // update() 会绕过 HTTP 缓存重新拉取 sw.js，从而尽快触发升级与 cv-new-version 通知。
      const VERSION_KEY = 'cv-sw-version';
      const noteVersion = (version: string) => {
        if (!version) return;
        try {
          const prev = localStorage.getItem(VERSION_KEY);
          // 之前见过别的版本 → 说明当前页面代码已落后，提示刷新；首次记录不打扰。
          if (prev && prev !== version) showUpdateBanner();
          localStorage.setItem(VERSION_KEY, version);
        } catch { /* 忽略隐私模式 */ }
      };
      // 主动向 SW 查询当前版本：仅靠 reg.update() 不足以让「一直开着的旧页面」知道自己落后，
      // 这里用 MessageChannel 拿到权威版本号，与上次记录比对后决定是否提示。
      const queryVersion = () => {
        try {
          const mc = new MessageChannel();
          mc.port1.onmessage = (e) => {
            if (e?.data?.type === 'cv-version') noteVersion(String(e.data.version || ''));
          };
          const target = navigator.serviceWorker.controller || reg.active;
          target?.postMessage({ type: 'cv-version-query' }, [mc.port2]);
        } catch { /* 老浏览器不支持 transfer 则忽略 */ }
      };
      const checkUpdate = () => {
        reg.update().catch(() => {});
        queryVersion();
      };
      checkUpdate();
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkUpdate();
      });
      window.addEventListener('pageshow', queryVersion);

      // 收到 SW 的版本广播 / 升级通知后，比对版本或弹出可点击的更新横幅。
      navigator.serviceWorker.addEventListener('message', (e) => {
        if (e?.data?.type === 'cv-version') noteVersion(String(e.data.version || ''));
        if (e?.data?.type === 'cv-new-version') showUpdateBanner();
      });

      if (!code) return;
      const send = () => {
        reg.active?.postMessage({ type: 'cv-sharecode', code });
        navigator.serviceWorker.controller?.postMessage({ type: 'cv-sharecode', code });
      };
      send();
      // Service Worker 被回收重启后会丢失凭据，页面可见/恢复时重新告知
      window.addEventListener('pageshow', send);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) send();
      });
    })
    .catch(() => {
      /* 不支持则忽略，已有 fetch/XHR 兜底 */
    });
}

/** 发现新版本时的更新横幅：点击后清理所有缓存并强制刷新到最新版。 */
function showUpdateBanner() {
  const KEY = 'cv-update-dismissed';
  // 用户本会话主动忽略过则不再打扰
  try { if (sessionStorage.getItem(KEY) === '1') return; } catch { /* 忽略 */ }
  if (document.getElementById('cv-update-banner')) return;
  const bar = document.createElement('div');
  bar.id = 'cv-update-banner';
  bar.setAttribute('role', 'status');
  bar.innerHTML =
    '<span class="cv-upd-text">发现新版本：网站加载大幅提速（gzip + 封面缩略图 + 缓存优先），书架支持断网离线阅读，更新后生效</span>' +
    '<button type="button" class="cv-upd-btn">立即更新</button>' +
    '<button type="button" class="cv-upd-close" aria-label="稍后">×</button>';
  const apply = async () => {
    try {
      const regs = await navigator.serviceWorker?.getRegistrations?.() ?? [];
      regs.forEach((r) => r.unregister().catch(() => {}));
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch { /* 清理失败也强制刷新 */ }
    location.reload();
  };
  bar.querySelector('.cv-upd-btn')?.addEventListener('click', apply);
  bar.querySelector('.cv-upd-close')?.addEventListener('click', () => {
    bar.remove();
    try { sessionStorage.setItem(KEY, '1'); } catch { /* 忽略 */ }
  });
  (document.body || document.documentElement).appendChild(bar);

  // 关键：新版本已装好但未接管时，旧页面会一直停留在旧界面。
  // 8 秒后自动清缓存强制刷新一次（不依赖用户点横幅），用 localStorage 标记防止死循环。
  const AUTO_KEY = 'cv-auto-updated-at';
  let already = 0;
  try { already = Number(localStorage.getItem(AUTO_KEY) || 0); } catch { /* 忽略 */ }
  const now = Date.now();
  if (now - already > 60_000) {
    try { localStorage.setItem(AUTO_KEY, String(now)); } catch { /* 忽略 */ }
    setTimeout(apply, 8000);
  }
}
