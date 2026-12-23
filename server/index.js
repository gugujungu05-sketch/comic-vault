import './env.js';
/* v130：DNS64/NAT64 或纯 IPv6 环境下，Node fetch 会优先尝试假 IPv6 地址（如 2001::…）
   并 10 秒超时，表现为"在线书源 fetch failed / 连接超时"，而 curl 走 IPv4 正常。
   全局强制 IPv4 优先，根治所有书源的偶发连接失败。 */
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
/* v118：在线书源在 VM 里运行，部分源（jm/manga_dex 等）内部有 fire-and-forget 的异步
   请求，偶发抛错会触发 unhandledRejection 直接杀死整个 Node 进程（表现为"服务突然挂了、
   在线来源全不能用"）。这里全局兜底：只记录日志，绝不因单个源的异常中断服务。 */
process.on('unhandledRejection', (reason) => {
  console.error('[兜底] unhandledRejection:', String(reason?.message || reason).slice(0, 200));
});
process.on('uncaughtException', (err) => {
  console.error('[兜底] uncaughtException:', String(err?.stack || err).slice(0, 400));
});
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { nanoid } from 'nanoid';
import {
  loadDb,
  saveDb,
  saveDbSoon,
  newId,
  getComic,
  getComicByShareToken,
  getChapter,
  coverOf,
  chapterDir,
  comicDir,
  STORE_DIR,
  TMP_DIR,
  DATA_DIR,
  ROOT,
  removeComicFiles,
  removeChapterFiles,
  dirStats,
} from './store.js';
import { exportArchive, exportPdf, exportEpub, safeName, extOf } from './exporters.js';
import { metadata, thumbnail, hasSharp, transformImage, splitSpread, mergeSpread, isSpread, normalizeSourceImage, looksLikeImage } from './media.js';
import { extractWith7z, warmup, engineStatus, SEVENZ_RE } from './archive.js';
const EPUB_OK = /\.epub$/i;
const PDF_OK = /\.pdf$/i;
import { parseComicInfo, comicFieldsFromInfo } from './comicinfo.js';
import { attachUser, requireUser, comicGuard, assetGuard, registerSocial } from './social.js';
import { registerSources, warmupDiscover } from './sources.js';
import { registerOnline } from './online.js';
import { registerTranslation } from './translate.js';
// v139：本地内置 OCR/检测模型仓库（参考 VeneraX，一键下载，无需填地址）
import { registerTranslationModels } from './translation-models.js';
import { registerUniversalSearch } from './universal-search.js';
import { registerImageSearch } from './image-search.js';
import { registerUpdates } from './updates.js';
import { registerDrive } from './drive.js';
import { storePage } from './page-store.js';
import { snapshotChapter, undoChapter, undoStatus, clearUndo, snapshotChapterMerge, undoChapterMerge, mergeUndoStatus } from './page-undo.js';
import { recordActivity, recordUpload } from './activity.js';
import { registerDiscovery, ensureSamples, APP_VERSION } from './discovery.js';
import { gzipResponses } from './compress.js';

const app = express();
// 识别反向代理（Cloudflare Tunnel 等）转发的 https 协议，让会话 cookie 正确置 secure
app.set('trust proxy', true);
app.use(gzipResponses);
const PORT = Number(process.env.PORT || 8787);
const ALLOW_FS_IMPORT = process.env.CV_ALLOW_FS_IMPORT !== '0';

app.use(express.json({ limit: '20mb' }));
/**
 * CORS（域名直达）：网站前端可以部署在任意域名（GitHub Pages / 自有域名），
 * 通过「设置 → 服务器地址」或自动探测指向本服务，跨域请求必须放行；
 * 同时响应 Chrome 的 Private Network Access 预检（公网页面 → 本机服务）。
 */
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'Content-Type,Authorization,X-Share-Password');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  if (req.headers['access-control-request-private-network']) {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  // 所有接口数据必须实时：禁止浏览器/中间层缓存，避免修复后的内容仍被旧 etag 命中
  // （曾导致《怪谈上班》详情串台海贼王的旧缓存一直无法刷新）。静态资源缓存不受影响。
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.removeHeader('ETag');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
app.use(attachUser);

/**
 * 托管环境（如 *.app.workbuddy.host）要求每个请求都带 ?sharecode= 凭据，
 * 而浏览器加载 <img src="/api/files/..."> 时不会自动带上地址栏里的凭据。
 * 这里统一把凭据注入到响应体里所有 /api/ 开头的资源地址上，
 * 使图片、缩略图、导出链接等在托管环境下也始终携带凭据。
 * 本地运行（无 sharecode）时完全不生效。
 */
function injectShareCode(value, code, token, depth = 0) {
  if (depth > 12 || value == null) return value;
  if (typeof value === 'string') {
    if (!value.startsWith('/api/')) return value;
    let out = value;
    // 网关凭据：<img> 等资源请求必须带 sharecode 才能穿过托管网关
    if (code && !out.includes('sharecode=')) {
      out += `${out.includes('?') ? '&' : '?'}sharecode=${encodeURIComponent(code)}`;
    }
    // 用户凭据：图片/音频等资源用 <img src> 加载，无法带 x-cv-token 头；
    // 跨域托管网关又会吞掉 cookie，导致 assetGuard 判 403 破图。
    // 把当前会话 token 作为 cvtoken 注入资源地址，attachUser 会解析它。
    // 仅注入「当前请求用户自己的」资源地址（coverUrl/pageUrl 等 /api/files），
    // 不注入普通业务 API，避免把 token 泄露进无关链接。
    if (token && /^\/api\/(files|export)\//.test(out) && !out.includes('cvtoken=')) {
      out += `${out.includes('?') ? '&' : '?'}cvtoken=${encodeURIComponent(token)}`;
    }
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => injectShareCode(v, code, token, depth + 1));
  if (typeof value === 'object') {
    for (const k of Object.keys(value)) value[k] = injectShareCode(value[k], code, token, depth + 1);
    return value;
  }
  return value;
}

app.use((req, res, next) => {
  const code = req.query?.sharecode;
  // 本地运行没有 sharecode，但桌面/移动端 WebView 仍可能因跨域丢失 cookie，
  // 因此本地模式也要注入 cvtoken（只要请求带了有效登录态）。
  const token = req.sessionToken || null;
  if ((typeof code !== 'string' || !code) && !token) return next();
  const origin = res.json.bind(res);
  res.json = (body) => origin(injectShareCode(body, typeof code === 'string' ? code : '', token));
  next();
});

const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 300 * 1024 * 1024, files: 300 },
});

/** 广场附件 / 表情包：单文件 60MB，单条动态最多 12 个文件 */
const plazaUpload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 60 * 1024 * 1024, files: 12 },
});

/** 网盘文件：单文件 500MB，单次最多 20 个（v120 云盘式分享） */
const driveUpload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 500 * 1024 * 1024, files: 20 },
});

const IMAGE_RE = /\.(jpe?g|png|webp|gif|bmp|avif|tiff?)$/i;
const MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/tiff': 'tiff',
};

/* ------------------------------ 工具 ------------------------------ */

const now = () => Date.now();

/** 新建漫画的归属与社区字段（导入 / 创建共用） */
function ownershipFields(req, body = {}) {
  return {
    ownerId: req.user?.id || null,
    createdBy: req.user?.id || null,
    scope: body.scope === 'community' ? 'community' : 'personal',
    visibility: body.visibility === 'public' ? 'public' : 'private',
    allowDownload: body.allowDownload !== false,
    aliases: [],
    tagEntries: [],
    covers: [],
    activeCoverId: null,
    activeAliasId: null,
  };
}

function isSafeSegment(s) {
  return typeof s === 'string' && /^[A-Za-z0-9._-]+$/.test(s) && !s.includes('..');
}

function hashPassword(pwd) {
  return crypto.createHash('sha256').update(String(pwd)).digest('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/** 当前显示名：优先用户选中的别名，否则原始标题 */
function displayName(comic) {
  const a = (comic.aliases || []).find((x) => x.id === comic.activeAliasId);
  return a ? a.value : comic.title;
}

function summarize(comic) {
  const cover = coverOf(comic);
  const pageCount = (comic.chapters || []).reduce((n, c) => n + (c.pages?.length || 0), 0);
  const db = loadDb();
  return {
    id: comic.id,
    /** novel = 文字小说（章节正文按需读取），comic = 图片漫画 */
    kind: comic.kind || 'comic',
    ...(Array.isArray(comic.importedFormats) && comic.importedFormats.length ? { importedFormats: comic.importedFormats } : {}),
    title: displayName(comic),
    baseTitle: comic.title,
    author: comic.author || '',
    artist: comic.artist || '',
    description: comic.description || '',
    tags: comic.tags || [],
    status: comic.status || 'ongoing',
    direction: comic.direction || 'ltr',
    language: comic.language || 'zh',
    favorite: !!comic.favorite,
    chapterCount: (comic.chapters || []).length,
    pageCount,
    coverUrl: cover?.url || null,
    coverChapterId: cover?.chapter?.id || null,
    coverPageId: cover?.page?.id || null,
    publisher: comic.publisher || '',
    year: comic.year || null,
    glossary: Array.isArray(comic.glossary) ? comic.glossary : [],
    rating: comic.rating || null,
    ageRating: comic.ageRating || '',
    comicInfo: comic.comicInfo || null,
    progress: comic.progress || null,
    scope: comic.scope || 'personal',
    visibility: comic.visibility || 'private',
    allowDownload: comic.allowDownload !== false,
    ownerId: comic.ownerId || null,
    ownerName: db.users.find((u) => u.id === comic.ownerId)?.name || '',
    createdBy: comic.createdBy || null,
    aliases: comic.aliases || [],
    tagEntries: comic.tagEntries || [],
    covers: comic.covers || [],
    activeCoverId: comic.activeCoverId || null,
    activeAliasId: comic.activeAliasId || null,
    share: comic.share
      ? {
          enabled: !!comic.share.enabled,
          token: comic.share.token,
          allowDownload: !!comic.share.allowDownload,
          expiresAt: comic.share.expiresAt || null,
          hasPassword: !!comic.share.passwordHash,
          shareTranslations: !!comic.share.shareTranslations,
          views: comic.share.views || 0,
          chapterIds: comic.share.chapterIds || [],
          logCount: (comic.share.logs || []).length,
        }
      : {
          enabled: false,
          token: null,
          allowDownload: true,
          expiresAt: null,
          hasPassword: false,
          shareTranslations: false,
          views: 0,
          chapterIds: [],
          logCount: 0,
        },
    createdAt: comic.createdAt,
    updatedAt: comic.updatedAt,
  };
}

/** 分享范围内可见的章节（按话分享时只返回被选中的话） */
function sharedChapters(comic) {
  const ids = comic.share?.chapterIds;
  if (!ids || !ids.length) return comic.chapters || [];
  const set = new Set(ids);
  return (comic.chapters || []).filter((c) => set.has(c.id));
}

/** 记录一次分享访问（打开 / 阅读 / 下载），最多保留 200 条。
 *  带 visitorId 时「同一访客合并成一条访问记录」：重复打开只累加次数、刷新时间，
 *  并持续更新这条记录上的阅读位置，分享者在访问记录里就能看到每个人读到哪。 */
function logVisit(comic, req, event = 'view', extra = {}) {
  const share = comic.share;
  if (!share) return;
  share.logs = share.logs || [];
  const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket?.remoteAddress || '')
    .split(',')[0]
    .trim();
  const ua = String(req.headers['user-agent'] || '').slice(0, 180);
  const vid = extra.visitorId ? String(extra.visitorId).slice(0, 64) : '';
  if (vid) {
    const i = share.logs.findIndex((l) => l.visitorId === vid);
    const prev = i >= 0 ? share.logs[i] : null;
    if (prev) share.logs.splice(i, 1);
    share.logs.unshift({
      ts: now(),
      event,
      ip,
      ua,
      visitorId: vid,
      visits: (Number(prev?.visits) || 0) + 1,
      position: extra.position || prev?.position || '',
      chapterTitle: extra.chapterTitle || prev?.chapterTitle || '',
    });
  } else {
    share.logs.unshift({ ts: now(), event, ip, ua });
  }
  if (share.logs.length > 200) share.logs.length = 200;
}

function publicComic(comic, visitorId) {
  const cover = coverOf(comic);
  const chapters = sharedChapters(comic);
  const token = comic.share?.token;
  /* 同一访客的上次阅读位置：按匿名 visitorId 续读。章节若已被分享者移出范围则忽略 */
  const saved = String(visitorId || '') ? (comic.share?.progress || {})[String(visitorId)] : null;
  let resume = null;
  if (saved) {
    const ch = chapters.find((c) => c.id === saved.chapterId);
    if (ch) {
      resume = {
        chapterId: ch.id,
        chapterTitle: ch.title || '',
        pageIndex: Math.max(0, Math.min((ch.pages?.length || 1) - 1, Number(saved.pageIndex) || 0)),
        chapterIndex: chapters.indexOf(ch),
        ts: saved.ts || 0,
      };
    }
  }
  const withShare = (u) => (token ? `${u}${u.includes('?') ? '&' : '?'}share=${encodeURIComponent(token)}` : u);
  return {
    id: comic.id,
    title: displayName(comic),
    author: comic.author || '',
    artist: comic.artist || '',
    description: comic.description || '',
    tags: [...(comic.tags || []), ...(comic.tagEntries || []).map((t) => t.value)],
    status: comic.status,
    direction: comic.direction || 'ltr',
    language: comic.language || 'zh',
    coverUrl: cover?.url ? withShare(cover.url) : null,
    pageCount: chapters.reduce((n, c) => n + (c.pages?.length || 0), 0),
    chapters: chapters.map((c) => ({
      id: c.id,
      title: c.title,
      number: c.number ?? null,
      pageCount: c.pages?.length || 0,
      uploadedByName: c.uploadedBy
        ? loadDb().users.find((u) => u.id === c.uploadedBy)?.name || ''
        : '',
      pages: (c.pages || []).map((p) => ({
        id: p.id,
        file: p.file,
        width: p.width,
        height: p.height,
        url: withShare(`/api/files/${comic.id}/${c.id}/${p.file}`),
        thumbUrl: p.hasThumb ? withShare(`/api/thumbs/${comic.id}/${c.id}/${p.id}.webp`) : null,
      })),
    })),
    share: {
      allowDownload: !!comic.share?.allowDownload && comic.allowDownload !== false,
      expiresAt: comic.share?.expiresAt || null,
      hasPassword: !!comic.share?.passwordHash,
      shareTranslations: !!comic.share?.shareTranslations,
      chapterIds: comic.share?.chapterIds || [],
      partial: (comic.share?.chapterIds || []).length > 0,
      resume,
    },
    // AI 译文映射：仅当分享者显式开启时才下发给访客。
    // 键为「章节ID::页序号」，值为译文图 URL。译文图接口本身无需鉴权，
    // 这里再补 share token 以兼容未来可能加鉴权的部署。
    translations: comic.share?.shareTranslations
      ? Object.fromEntries(
          Object.entries(comic.translationMap || {}).map(([k, u]) => [k, withShare(String(u))]),
        )
      : null,
  };
}

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

/* 页面落盘统一复用 server/page-store.js：上传与合规批量导入共用一套命名 / 缩略图逻辑 */

/**
 * 用新图像数据替换页面文件。文件名变化以便浏览器缓存自动失效，
 * 同时刷新尺寸、缩略图与跨页标记。
 */
async function rewritePage(comic, chapter, page, buffer, ext) {
  const dir = chapterDir(comic.id, chapter.id);
  const oldFile = path.join(dir, page.file);
  const newName = `${page.id}_${Date.now().toString(36)}.${ext || extOf(page.file)}`;
  const newPath = path.join(dir, newName);
  await ensureDir(dir);
  await fsp.writeFile(newPath, buffer);

  const meta = await metadata(buffer);
  if (meta) {
    page.width = meta.width;
    page.height = meta.height;
  }
  page.wide = isSpread(page.width, page.height);
  const st = await fsp.stat(newPath).catch(() => null);
  page.size = st?.size || 0;
  page.file = newName;

  const thumb = await thumbnail(buffer);
  if (thumb) {
    const tdir = path.join(comicDir(comic.id), '_thumbs', chapter.id);
    await ensureDir(tdir);
    await fsp.writeFile(path.join(tdir, `${page.id}.webp`), thumb);
    page.hasThumb = true;
  }
  if (oldFile !== newPath) await fsp.rm(oldFile, { force: true });
  return page;
}

/** 收集页面编辑的作用范围 */
function editTargets(comic, chapter, page, scope) {
  if (scope === 'chapter') return chapter.pages.map((p) => ({ chapter, page: p }));
  if (scope === 'comic') {
    return comic.chapters.flatMap((c) => c.pages.map((p) => ({ chapter: c, page: p })));
  }
  return [{ chapter, page }];
}

function withPageUrls(comic, chapter) {
  return {
    ...chapter,
    pages: (chapter.pages || []).map((p) => ({
      ...p,
      url: `/api/files/${comic.id}/${chapter.id}/${p.file}`,
      thumbUrl: p.hasThumb ? `/api/thumbs/${comic.id}/${chapter.id}/${p.id}.webp` : null,
    })),
  };
}

/** 归档导入会话目录 */
function sessionDir(sessionId) {
  return path.join(TMP_DIR, sessionId);
}

/**
 * EPUB 按阅读顺序重排：
 * 解析 META-INF/container.xml → OPF（manifest+spine），把 spine 引用的页面
 * 里出现的图片按顺序整理到 out/epub_pages/ 下并命名 0001.jpg、0002.jpg…，
 * 这样随后的自然排序 / 按目录分话逻辑无需感知 EPUB。
 * 解析失败时保持原样（兜底仍按文件名排序导入）。
 */
async function reorderEpubBySpine(outDir) {
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, 'i'));
    return m ? m[1] : '';
  };
  const resolveHref = (baseDir, href) => {
    let h = href.split('#')[0];
    try { h = decodeURIComponent(h); } catch { /* 保留原样 */ }
    const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
    for (const seg of h.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') stack.pop();
      else stack.push(seg);
    }
    return stack.join('/');
  };
  const readText = async (rel) => {
    try { return await fsp.readFile(path.join(outDir, rel), 'utf8'); } catch { return ''; }
  };
  try {
    const containerXml = await readText('META-INF/container.xml');
    let opfRel = (containerXml.match(/full-path\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    if (!opfRel) {
      const findOpf = async (d, depth = 0) => {
        if (depth > 4) return '';
        for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) {
            const r = await findOpf(p, depth + 1);
            if (r) return r;
          } else if (/\.opf$/i.test(e.name)) return p;
        }
        return '';
      };
      const found = await findOpf(outDir);
      if (found) opfRel = path.relative(outDir, found).split(path.sep).join('/');
    }
    if (!opfRel) return;
    const opf = await readText(opfRel);
    if (!opf) return;
    const opfDir = opfRel.includes('/') ? opfRel.slice(0, opfRel.lastIndexOf('/')) : '';

    const manifest = new Map();
    for (const m of opf.matchAll(/<item\b[^>]*>/gi)) {
      const id = attr(m[0], 'id');
      const href = attr(m[0], 'href');
      if (id && href) manifest.set(id, { href, type: attr(m[0], 'media-type').toLowerCase() });
    }

    // spine 顺序 → 图片相对路径列表（xhtml 页内 <img src> / <image xlink:href>）
    const ordered = [];
    const seen = new Set();
    const pushImg = async (zipPath) => {
      const baseName = zipPath.split('/').pop() || zipPath;
      if (!IMAGE_RE.test(baseName) || /\.svg$/i.test(baseName) || seen.has(zipPath)) return;
      try {
        await fsp.access(path.join(outDir, zipPath));
      } catch { return; }
      seen.add(zipPath);
      ordered.push(zipPath);
    };
    for (const m of opf.matchAll(/<itemref\b[^>]*>/gi)) {
      const id = attr(m[0], 'idref');
      const it = id ? manifest.get(id) : undefined;
      if (!it) continue;
      const docPath = resolveHref(opfDir, it.href);
      if (/image\//i.test(it.type) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(docPath)) {
        await pushImg(docPath);
        continue;
      }
      const docDir = docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/')) : '';
      const html = /\.(x?html?)$/i.test(docPath) ? await readText(docPath) : '';
      if (!html) continue;
      for (const im of html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) await pushImg(resolveHref(docDir, im[1]));
      for (const im of html.matchAll(/<image\b[^>]*?\b(?:xlink:)?href\s*=\s*["']([^"']+)["']/gi)) {
        if (!/^data:/i.test(im[1])) await pushImg(resolveHref(docDir, im[1]));
      }
    }
    if (!ordered.length) return;

    const destDir = path.join(outDir, 'epub_pages');
    await ensureDir(destDir);
    let i = 0;
    for (const rel of ordered) {
      i += 1;
      const src = path.join(outDir, rel);
      const extName = path.extname(rel).slice(1).toLowerCase() || 'jpg';
      await fsp.copyFile(src, path.join(destDir, `${String(i).padStart(4, '0')}.${extName}`)).catch(() => {});
    }
    // 只保留排好序的页面，其余散落文件清掉，避免混进导入清单
    const rawDir = `${outDir}_raw`;
    await fsp.rename(destDir, path.join(rawDir, 'epub_pages')).catch(async () => {
      await fsp.mkdir(rawDir, { recursive: true });
      await fsp.rename(destDir, path.join(rawDir, 'epub_pages')).catch(() => {});
    });
    await fsp.rm(outDir, { recursive: true, force: true });
    await fsp.mkdir(outDir, { recursive: true });
    await fsp.rename(path.join(rawDir, 'epub_pages'), path.join(outDir, 'epub_pages')).catch(() => {});
    await fsp.rm(rawDir, { recursive: true, force: true }).catch(() => {});
  } catch (err) {
    console.warn('[import] EPUB 顺序解析失败，按文件名排序导入:', err?.message);
  }
}

/** 读 EPUB 包内 OPF 的 Dublin Core 元数据 → ComicInfo 风格字段 */
async function epubMetaFrom(srcPath) {
  const AdmZip = await (async () => {
    try { return (await import('7z-wasm')).default; } catch { return null; }
  })();
  // 不引入新依赖：直接用 7z 把 OPF 解到内存目录再读
  const tmp = path.join(TMP_DIR, `epubmeta_${Date.now()}`);
  await ensureDir(tmp);
  try {
    await extractWith7z(srcPath, tmp);
    const find = async (d, name, depth = 0) => {
      if (depth > 4) return null;
      for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) {
          const r = await find(p, name, depth + 1);
          if (r) return r;
        } else if (name.test(e.name)) return p;
      }
      return null;
    };
    const opfPath = await find(tmp, /\.opf$/i);
    if (!opfPath) return null;
    const opf = await fsp.readFile(opfPath, 'utf8');
    const dc = (tag) => {
      const m = opf.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
      return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
    };
    const yearM = dc('dc:date').match(/\d{4}/);
    const info = {
      Title: dc('dc:title'),
      Writer: dc('dc:creator'),
      Publisher: dc('dc:publisher'),
      Summary: dc('dc:description'),
      Year: yearM ? yearM[0] : '',
    };
    Object.keys(info).forEach((k) => { if (!info[k]) delete info[k]; });
    return Object.keys(info).length ? info : null;
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * PDF 导入：服务端用 pdf.js + canvas 把每一页渲染成 PNG，落到 outDir。
 * 与网站端浏览器里 pdf.js 渲染的效果一致，桌面端因此也能导入 PDF。
 * 文件名为 0001.png / 0002.png…，保证 scanImages 自然排序 = 页序。
 */
let pdfjsPromise = null;
async function getPdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

/**
 * PDF 渲染必须用与 pdf.js 内部同一份 @napi-rs/canvas：
 * pdf.js 在 Node 下会自带一份（版本可能与项目根不同），两份副本的 Path2D 类不一致时，
 * ctx.fill(字形路径) 会报「not a valid enum value of type CanvasFillRule」——
 * 表现为带文字的 PDF 导入失败、提示「解压失败」。这里从 pdf.mjs 同目录解析模块。
 */
let pdfCanvasPromise = null;
async function getPdfCanvas() {
  if (!pdfCanvasPromise) {
    pdfCanvasPromise = (async () => {
      const { createRequire } = await import('node:module');
      try {
        const pdfMjs = createRequire(import.meta.url).resolve('pdfjs-dist/legacy/build/pdf.mjs');
        return createRequire(pdfMjs)('@napi-rs/canvas');
      } catch {
        return import('@napi-rs/canvas');
      }
    })();
  }
  return pdfCanvasPromise;
}

/** pdf.js 标准字体目录（14 种基础字体，缺了它 PDF 里的文字会渲染成空白） */
let pdfFontsPromise = null;
async function getPdfStandardFonts() {
  if (!pdfFontsPromise) {
    pdfFontsPromise = (async () => {
      const { createRequire } = await import('node:module');
      try {
        const pkg = createRequire(import.meta.url).resolve('pdfjs-dist/package.json');
        const dir = path.join(path.dirname(pkg), 'standard_fonts');
        return fs.existsSync(dir) ? `${dir}${path.sep}` : undefined;
      } catch {
        return undefined;
      }
    })();
  }
  return pdfFontsPromise;
}

/** pdf.js CID 字体的 cMap 目录（中文/日文 PDF 的文字层必须靠它映射，否则提取/渲染丢字） */
let pdfCmapsPromise = null;
async function getPdfCmaps() {
  if (!pdfCmapsPromise) {
    pdfCmapsPromise = (async () => {
      try {
        const { createRequire } = await import('node:module');
        const pkg = createRequire(import.meta.url).resolve('pdfjs-dist/package.json');
        const dir = path.join(path.dirname(pkg), 'cmaps');
        return fs.existsSync(dir) ? `${dir}${path.sep}` : undefined;
      } catch {
        return undefined;
      }
    })();
  }
  return pdfCmapsPromise;
}

async function renderPdfToImages(srcPath, outDir, targetWidth = 1440) {
  let pdfjs, canvasMod;
  try {
    [pdfjs, canvasMod] = await Promise.all([getPdfjs(), getPdfCanvas()]);
  } catch {
    // 桌面端内置服务未打包原生 PDF 渲染组件：给明确指引，而不是抛英文模块错误
    throw new Error('当前环境未启用 PDF 渲染，请改用网站导入 PDF，或先把 PDF 转成图片 / ZIP 压缩包');
  }
  // useSystemFonts 必须关：Node 下系统字体解析会导致字形对象「isn't resolved yet」，
  // 文字全部丢字渲染成空白；改用 pdf.js 自带的标准字体目录。
  const standardFontDataUrl = await getPdfStandardFonts();
  const cMapUrl = await getPdfCmaps();
  const data = new Uint8Array(await fsp.readFile(srcPath));
  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
    ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
  }).promise;
  await ensureDir(outDir);
  const pad = Math.max(4, String(doc.numPages).length);
  // 8 路 worker 流式渲染 + canvas 按 worker 复用 + JPEG（质量 82）：
  // 不再「每批等最慢页」，大页数 PDF 速度提升约 2 倍、内存占用稳定。
  const CONCURRENCY = 8;
  let next = 1, okCount = 0, done = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    let canvas = null, ctx = null, cw = 0, ch = 0;
    while (next <= doc.numPages) {
      const i = next++;
      try {
        const page = await doc.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(3, Math.max(0.5, targetWidth / base.width));
        const vp = page.getViewport({ scale });
        const w = Math.max(1, Math.ceil(vp.width)), h = Math.max(1, Math.ceil(vp.height));
        if (!canvas || w !== cw || h !== ch) {
          canvas = canvasMod.createCanvas(w, h);
          ctx = canvas.getContext('2d');
          cw = w; ch = h;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
        const name = `${String(i).padStart(pad, '0')}.jpg`;
        await fsp.writeFile(path.join(outDir, name), canvas.toBuffer('image/jpeg', 82));
        page.cleanup();
        okCount++;
      } catch (err) {
        console.error(`[pdf] 第 ${i} 页渲染失败:`, err?.message || err);
      }
      if (++done % 1000 === 0) console.log(`[pdf] 已渲染 ${done}/${doc.numPages} 页`);
    }
  }));
  await doc.destroy();
  if (!okCount) throw new Error('PDF 所有页面都渲染失败，文件可能损坏或加密');
  // 少数页失败不应让整本导入消失：缺失页用相邻成功页补位，保证页序连续、不产生 0 页章节
  if (okCount < doc.numPages) {
    const got = (await fsp.readdir(outDir)).filter((f) => /^\d+\.jpg$/i.test(f)).sort();
    if (!got.length) throw new Error('PDF 没有可导入的页面');
    for (let i = 1; i <= doc.numPages; i++) {
      const name = `${String(i).padStart(pad, '0')}.jpg`;
      if (await fsp.access(path.join(outDir, name)).then(() => true).catch(() => false)) continue;
      // 找最近的成功页复制过来
      let nearest = got[0], best = Infinity;
      for (const g of got) {
        const d = Math.abs(Number(g.split('.')[0]) - i);
        if (d < best) { best = d; nearest = g; }
      }
      await fsp.copyFile(path.join(outDir, nearest), path.join(outDir, name)).catch(() => {});
    }
  }
}

async function scanImages(dir) {
  const out = [];
  async function walk(d, rel) {
    const entries = await fsp.readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = path.join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name === '__MACOSX') continue;
        await walk(p, r);
      } else if (IMAGE_RE.test(e.name)) {
        const st = await fsp.stat(p).catch(() => null);
        out.push({ path: r, name: e.name, size: st?.size || 0 });
      }
    }
  }
  await walk(dir, '');
  out.sort((a, b) => a.path.localeCompare(b.path, 'zh', { numeric: true }));
  return out;
}

/** 清理超过 6 小时未提交的解压会话 */
async function cleanupSessions() {
  const entries = await fsp.readdir(TMP_DIR).catch(() => []);
  const cutoff = now() - 6 * 3600 * 1000;
  for (const name of entries) {
    if (!name.startsWith('s_')) continue;
    const dir = path.join(TMP_DIR, name);
    const st = await fsp.stat(dir).catch(() => null);
    if (!st || st.mtimeMs < cutoff) await fsp.rm(dir, { recursive: true, force: true });
  }
}

async function cleanupTmp(file) {
  if (file?.path) await fsp.rm(file.path, { force: true });
}

/* ------------------------------ 漫画 CRUD ------------------------------ */

// 统一鉴权与逐条归属校验（对所有 /api/comics/:id* 生效）
app.use('/api/comics/:id', comicGuard);

app.get('/api/comics', (req, res) => {
  const db = loadDb();
  const comics = req.user
    ? db.comics.filter((c) => c.ownerId === req.user.id).map(summarize)
    : [];
  res.json({ comics, settings: db.settings, needLogin: !req.user });
});

app.post('/api/comics', requireUser, (req, res) => {
  const db = loadDb();
  const body = req.body || {};
  const t = now();
  const comic = {
    id: newId('c'),
    title: (body.title || '未命名漫画').trim(),
    author: body.author || '',
    artist: body.artist || '',
    description: body.description || '',
    tags: Array.isArray(body.tags) ? body.tags : [],
    status: body.status || 'ongoing',
    direction: body.direction || db.settings.defaultDirection || 'ltr',
    language: body.language || 'zh',
    favorite: false,
    cover: null,
    chapters: [],
    progress: null,
    share: null,
    publisher: body.publisher || '',
    year: body.year || null,
    rating: body.rating || null,
    ageRating: body.ageRating || '',
    comicInfo: body.comicInfo || null,
    ownerId: req.user.id,
    createdBy: req.user.id,
    scope: body.scope === 'community' ? 'community' : 'personal',
    visibility: body.visibility === 'public' ? 'public' : 'private',
    allowDownload: body.allowDownload !== false,
    aliases: [],
    tagEntries: [],
    covers: [],
    activeCoverId: null,
    activeAliasId: null,
    createdAt: t,
    updatedAt: t,
  };
  comic.category = 'other';
  comic.views = 0;
  comic.downloads = 0;
  comic.likes = [];
  comic.lastActivityAt = t;
  db.comics.unshift(comic);
  if (comic.scope === 'community') {
    recordUpload(db, {
      comicId: comic.id, comicTitle: comic.title, kind: 'comic', count: 0,
      userId: req.user.id, userName: req.user.name,
    });
  }
  saveDbSoon();
  res.json({ ...summarize(comic), chapters: [] });
});

app.get('/api/comics/:id', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  res.json({
    ...summarize(comic),
    chapters: comic.chapters.map((c) => ({
      ...c,
      uploadedBy: c.uploadedBy || comic.createdBy || null,
      uploadedByName: c.uploadedBy
        ? loadDb().users.find((u) => u.id === c.uploadedBy)?.name || ''
        : '',
      pages: (c.pages || []).map((p) => ({
        ...p,
        url: `/api/files/${comic.id}/${c.id}/${p.file}`,
        thumbUrl: p.hasThumb ? `/api/thumbs/${comic.id}/${c.id}/${p.id}.webp` : null,
      })),
    })),
  });
});

const updateComicMeta = (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const body = req.body || {};
  const wasCommunity = comic.scope === 'community';
  const fields = ['title', 'author', 'artist', 'description', 'tags', 'status', 'direction', 'language', 'favorite', 'cover', 'publisher', 'year', 'rating', 'ageRating', 'comicInfo', 'visibility', 'allowDownload', 'scope'];
  for (const f of fields) {
    if (body[f] !== undefined) comic[f] = body[f];
  }
  comic.updatedAt = now();
  comic.lastActivityAt = now();
  if (!wasCommunity && comic.scope === 'community') {
    const db = loadDb();
    recordUpload(db, {
      comicId: comic.id, comicTitle: comic.title, kind: 'comic',
      count: (comic.chapters || []).length,
      userId: req.user?.id || comic.createdBy,
      userName: req.user?.name || '书库贡献者',
    });
  }
  saveDbSoon();
  res.json(summarize(comic));
};
app.patch('/api/comics/:id', updateComicMeta);
/* ------------------------------ 每本书独立术语库 ------------------------------ */
app.get('/api/comics/:id/glossary', requireUser, comicGuard, (req, res) => {
  const comic = req.comic || getComic(req.params.id);
  res.json({ glossary: Array.isArray(comic.glossary) ? comic.glossary : [] });
});
app.put('/api/comics/:id/glossary', requireUser, comicGuard, (req, res) => {
  const comic = req.comic || getComic(req.params.id);
  const raw = Array.isArray(req.body?.glossary) ? req.body.glossary : [];
  const seen = new Set();
  const clean = [];
  for (const it of raw.slice(0, 300)) {
    const from = String(it?.from || '').trim().slice(0, 120);
    const to = String(it?.to || '').trim().slice(0, 120);
    if (!from || !to) continue;
    const k = from.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    clean.push({ from, to });
  }
  comic.glossary = clean;
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, glossary: clean });
});

/* Android 的 HttpURLConnection 对 PATCH 兼容性不稳，提供等价 POST 别名 */
app.post('/api/comics/:id', updateComicMeta);

app.delete('/api/comics/:id', async (req, res) => {
  const db = loadDb();
  const idx = db.comics.findIndex((c) => c.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: '漫画不存在' });
  const [comic] = db.comics.splice(idx, 1);
  await removeComicFiles(comic.id);
  await clearUndo(comic.id);
  saveDbSoon();
  res.json({ ok: true });
});

app.post('/api/comics/:id/duplicate', async (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const db = loadDb();
  const t = now();
  const copy = {
    ...structuredClone(comic),
    id: newId('c'),
    title: `${comic.title}（副本）`,
    share: null,
    progress: null,
    ownerId: req.user.id,
    createdBy: req.user.id,
    scope: 'personal',
    visibility: 'private',
    activeCoverId: null,
    activeAliasId: null,
    createdAt: t,
    updatedAt: t,
    chapters: [],
  };
  for (const ch of comic.chapters) {
    const newChapterId = newId('ch');
    await ensureDir(chapterDir(copy.id, newChapterId));
    const pages = [];
    for (const p of ch.pages) {
      const src = path.join(chapterDir(comic.id, ch.id), p.file);
      const dst = path.join(chapterDir(copy.id, newChapterId), p.file);
      await fsp.copyFile(src, dst).catch(() => {});
      pages.push({ ...p });
    }
    copy.chapters.push({ ...ch, id: newChapterId, uploadedBy: req.user.id, pages });
  }
  db.comics.unshift(copy);
  saveDbSoon();
  res.json(summarize(copy));
});

/* ------------------------------ 章节 ------------------------------ */

app.post('/api/comics/:id/chapters', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const body = req.body || {};
  const chapter = {
    id: newId('ch'),
    title: (body.title || `第 ${comic.chapters.length + 1} 话`).trim(),
    number: body.number ?? comic.chapters.length + 1,
    pages: [],
    uploadedBy: req.user?.id || comic.createdBy || null,
    createdAt: now(),
  };
  if (body.index != null && body.index >= 0 && body.index < comic.chapters.length) {
    comic.chapters.splice(body.index, 0, chapter);
  } else {
    comic.chapters.push(chapter);
  }
  comic.updatedAt = now();
  comic.lastActivityAt = now();
  if (comic.scope === 'community') {
    const db = loadDb();
    recordUpload(db, {
      comicId: comic.id, comicTitle: comic.title,
      chapterId: chapter.id, chapterTitle: chapter.title, kind: 'chapter', count: 0,
      userId: req.user?.id || comic.createdBy,
      userName: req.user?.name || '书库贡献者',
    });
  }
  saveDbSoon();
  res.json(comic.chapters);
});

app.patch('/api/comics/:id/chapters/:chapterId', (req, res) => {
  const comic = getComic(req.params.id);
  const chapter = getChapter(comic, req.params.chapterId);
  if (!chapter) return res.status(404).json({ error: '章节不存在' });
  const body = req.body || {};
  if (body.title !== undefined) chapter.title = body.title;
  if (body.number !== undefined) chapter.number = body.number;
  comic.updatedAt = now();
  saveDbSoon();
  res.json(comic.chapters);
});

app.delete('/api/comics/:id/chapters/:chapterId', async (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const idx = comic.chapters.findIndex((c) => c.id === req.params.chapterId);
  if (idx < 0) return res.status(404).json({ error: '章节不存在' });
  comic.chapters.splice(idx, 1);
  await removeChapterFiles(comic.id, req.params.chapterId);
  await clearUndo(comic.id, req.params.chapterId);
  comic.updatedAt = now();
  saveDbSoon();
  res.json(comic.chapters);
});

app.put('/api/comics/:id/chapters/reorder', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const order = req.body?.order;
  if (!Array.isArray(order)) return res.status(400).json({ error: '缺少 order' });
  comic.chapters.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  comic.updatedAt = now();
  saveDbSoon();
  res.json(comic.chapters);
});

/* ------------------------------ 页面 ------------------------------ */

/** 每章节上传互斥：允许多个请求同时传输，但落盘 + 插入页序严格串行，防止 insertAt 竞态 */
const chapterLocks = new Map();
async function withChapterLock(key, fn) {
  const prev = chapterLocks.get(key) || Promise.resolve();
  const p = prev.catch(() => {}).then(fn);
  chapterLocks.set(key, p);
  try {
    return await p;
  } finally {
    if (chapterLocks.get(key) === p) chapterLocks.delete(key);
  }
}

app.post('/api/comics/:id/chapters/:chapterId/pages', upload.array('files', 300), async (req, res) => {
  const comic = getComic(req.params.id);
  const chapter = getChapter(comic, req.params.chapterId);
  if (!chapter) {
    for (const f of req.files || []) await cleanupTmp(f);
    return res.status(404).json({ error: '章节不存在' });
  }
  try {
    const result = await withChapterLock(`${comic.id}/${chapter.id}`, async () => {
  await snapshotChapter(comic, chapter, 'upload', '追加页面');
  const insertAt = (() => {
    const raw = req.body?.index;
    const n = Number(raw);
    // multipart 下 req.body.index 是字符串，必须显式转数字
    return Number.isInteger(n) ? n : chapter.pages.length;
  })();
  const all = req.files || [];
  const valid = all.filter((f) => f.mimetype?.startsWith('image/') || IMAGE_RE.test(f.originalname || ''));
  for (const f of all) if (!valid.includes(f)) await cleanupTmp(f);
  // 并发限流 4：逐张串行写盘 + 生成缩略图是「上传慢 / 进度不动」的服务端主因。
  // 用索引槽位保证页序与选择顺序一致，不被并发完成顺序打乱。
  const slots = new Array(valid.length).fill(null);
  let cursor = 0;
  const LIMIT = 4;
  await Promise.all(Array.from({ length: Math.min(LIMIT, valid.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= valid.length) break;
      const file = valid[i];
      try {
        slots[i] = await storePage(file.path, file.originalname, file.mimetype, comic.id, chapter.id);
      } catch (err) {
        console.error('[upload] 失败:', err.message);
        await cleanupTmp(file);
      }
    }
  }));
  const added = slots.filter(Boolean);
  chapter.pages.splice(insertAt, 0, ...added);
  comic.updatedAt = now();
  comic.lastActivityAt = now();
  if (comic.scope === 'community' && added.length) {
    const db = loadDb();
    recordUpload(db, {
      comicId: comic.id, comicTitle: comic.title,
      chapterId: chapter.id, chapterTitle: chapter.title, kind: 'pages', count: added.length,
      userId: req.user?.id || comic.createdBy,
      userName: req.user?.name || '书库贡献者',
    });
  }
  saveDbSoon();
  return {
    chapter: {
      ...chapter,
      pages: chapter.pages.map((p) => ({
        ...p,
        url: `/api/files/${comic.id}/${chapter.id}/${p.file}`,
        thumbUrl: p.hasThumb ? `/api/thumbs/${comic.id}/${chapter.id}/${p.id}.webp` : null,
      })),
    },
    added: added.length,
  };
    });
    res.json(result);
  } catch (err) {
    console.error('[upload] 请求失败:', err.message);
    res.status(500).json({ error: err.message || '上传失败' });
  }
});

/** 清理 0 页空章节：导入失败会留下只有标题、没有任何页面的「空话」，目录里显示为 0 页。
 *  仅删除确实没有任何页面的章节（小说章节按正文文件是否有内容判断），有内容的章节绝不动。 */
app.post('/api/comics/:id/clean-empty', async (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const empty = [];
  for (const ch of comic.chapters || []) {
    if ((comic.kind || 'comic') === 'novel') {
      const file = ch.textFile || `${ch.id}.txt`;
      let hasText = isSafeSegment(file) && fs.existsSync(path.join(novelDir(comic.id), file));
      if (!hasText && typeof ch.text === 'string' && ch.text.trim()) hasText = true;
      if (!hasText) empty.push(ch);
    } else if (!(ch.pages || []).length) {
      empty.push(ch);
    }
  }
  for (const ch of empty) {
    await removeChapterFiles(comic.id, ch.id);
    await clearUndo(comic.id, ch.id);
  }
  if (empty.length) {
    const ids = new Set(empty.map((c) => c.id));
    comic.chapters = comic.chapters.filter((c) => !ids.has(c.id));
    comic.chapters.forEach((c, i) => { c.number = i + 1; });
    comic.updatedAt = now();
    saveDbSoon();
  }
  res.json({ ok: true, removed: empty.length, chapters: comic.chapters.length });
});

app.delete('/api/comics/:id/chapters/:chapterId/pages/:pageId', async (req, res) => {
  const comic = getComic(req.params.id);
  const chapter = getChapter(comic, req.params.chapterId);
  if (!chapter) return res.status(404).json({ error: '章节不存在' });
  const idx = chapter.pages.findIndex((p) => p.id === req.params.pageId);
  if (idx < 0) return res.status(404).json({ error: '页面不存在' });
  await snapshotChapter(comic, chapter, 'delete', '删除页面');
  const [page] = chapter.pages.splice(idx, 1);
  await fsp.rm(path.join(chapterDir(comic.id, chapter.id), page.file), { force: true });
  await fsp.rm(path.join(comicDir(comic.id), '_thumbs', chapter.id, `${page.id}.webp`), { force: true });
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, pageCount: chapter.pages.length });
});

app.put('/api/comics/:id/chapters/:chapterId/pages/reorder', async (req, res) => {
  const comic = getComic(req.params.id);
  const chapter = getChapter(comic, req.params.chapterId);
  if (!chapter) return res.status(404).json({ error: '章节不存在' });
  const order = req.body?.order;
  if (!Array.isArray(order)) return res.status(400).json({ error: '缺少 order' });
  await snapshotChapter(comic, chapter, 'reorder', '调整页序');
  chapter.pages.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, pageCount: chapter.pages.length });
});

/* 撤销：查看可撤销步数 / 恢复上一次页面编辑（含被删除、被覆盖的原图） */
/* ---------- 章节合并（小说拼正文 / 漫画拼页面，均可撤销） ---------- */

app.get('/api/comics/:id/chapters/merge/undo/status', async (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  res.json(await mergeUndoStatus(comic.id));
});

app.post('/api/comics/:id/chapters/merge/undo', async (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const result = await undoChapterMerge(comic);
  if (!result.ok) return res.status(400).json(result);
  res.json({ ...result, comic: { ...summarize(comic), chapters: comic.chapters.map((c) => withPageUrls(comic, c)) } });
});

app.post('/api/comics/:id/chapters/merge', async (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const ids = Array.isArray(req.body?.chapterIds) ? req.body.chapterIds.filter(Boolean) : [];
  if (ids.length < 2) return res.status(400).json({ error: '请选择至少 2 个章节' });
  const picked = ids.map((cid) => comic.chapters.find((c) => c.id === cid)).filter(Boolean);
  if (picked.length !== ids.length) return res.status(400).json({ error: '部分章节不存在，请刷新后重试' });
  const target = picked[0];
  const rest = picked.slice(1);

  // 合并前先整本快照，支持一键撤销
  await snapshotChapterMerge(comic, picked, `合并 ${picked.length} 章`);

  try {
    if ((comic.kind || 'comic') === 'novel') {
      // 小说：按顺序把各章正文拼接进第一章，删除其余章节的正文文件。
      // 兼容老数据：早期章节正文内联在 text 字段、或 textFile 缺失时按 <chapterId>.txt 推导。
      const dir = novelDir(comic.id);
      await fsp.mkdir(dir, { recursive: true });
      const texts = [];
      for (const ch of picked) {
        let text = '';
        const file = ch.textFile || `${ch.id}.txt`;
        if (isSafeSegment(file)) {
          try { text = await fsp.readFile(path.join(dir, file), 'utf8'); } catch { /* 缺失按空处理 */ }
        }
        if (!text && typeof ch.text === 'string' && ch.text) text = ch.text;
        texts.push(text.trim());
        if (ch.id !== target.id && isSafeSegment(file)) {
          await fsp.rm(path.join(dir, file), { force: true });
        }
      }
      const mergedText = texts.filter(Boolean).join('\n\n');
      const targetFile = target.textFile || `${target.id}.txt`;
      if (!isSafeSegment(targetFile)) throw new Error('目标章节正文文件名非法');
      target.textFile = targetFile;
      delete target.text; // 内联正文已被合并进文件，避免重复
      await fsp.writeFile(path.join(dir, targetFile), mergedText, 'utf8');
    } else {
      // 漫画：把其余章节的页面文件与缩略图搬进第一章目录，页序拼接
      const dest = chapterDir(comic.id, target.id);
      const destThumb = path.join(comicDir(comic.id), '_thumbs', target.id);
      await fsp.mkdir(dest, { recursive: true });
      await fsp.mkdir(destThumb, { recursive: true });
      for (const ch of rest) {
        const srcDir = chapterDir(comic.id, ch.id);
        const srcThumb = path.join(comicDir(comic.id), '_thumbs', ch.id);
        for (const p of ch.pages || []) {
          if (!p.file) continue;
          try {
            await fsp.rename(path.join(srcDir, p.file), path.join(dest, p.file));
          } catch {
            try { await fsp.copyFile(path.join(srcDir, p.file), path.join(dest, p.file)); await fsp.rm(path.join(srcDir, p.file), { force: true }); } catch { /* 忽略 */ }
          }
          try { await fsp.rename(path.join(srcThumb, `${p.id}.webp`), path.join(destThumb, `${p.id}.webp`)); } catch { /* 无缩略图忽略 */ }
        }
        await removeChapterFiles(comic.id, ch.id);
      }
      target.pages = picked.flatMap((ch) => ch.pages || []);
    }

    const title = String(req.body?.title || '').trim();
    if (title) target.title = title.slice(0, 120);
    // 从目录中移除被合并章节并重新编号
    comic.chapters = comic.chapters.filter((c) => !rest.some((r) => r.id === c.id));
    comic.chapters.forEach((c, i) => { c.number = i + 1; });
    comic.updatedAt = now();
    saveDbSoon();
    res.json({ ok: true, merged: picked.length, comic: { ...summarize(comic), chapters: comic.chapters.map((c) => withPageUrls(comic, c)) } });
  } catch (err) {
    console.error('[merge] 章节合并失败:', err);
    res.status(500).json({ error: `合并失败：${err.message || err}` });
  }
});


app.get('/api/comics/:id/chapters/:chapterId/undo/status', async (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  res.json(await undoStatus(comic.id, req.params.chapterId));
});

app.post('/api/comics/:id/chapters/:chapterId/undo', async (req, res) => {
  const comic = getComic(req.params.id);
  const chapter = getChapter(comic, req.params.chapterId);
  if (!chapter) return res.status(404).json({ error: '章节不存在' });
  const result = await undoChapter(comic, chapter);
  if (!result.ok) return res.status(400).json(result);
  res.json({ ...result, chapter: withPageUrls(comic, chapter) });
});

app.post('/api/comics/:id/chapters/:chapterId/pages/move', async (req, res) => {
  const comic = getComic(req.params.id);
  const from = getChapter(comic, req.params.chapterId);
  const to = getChapter(comic, req.body?.targetChapterId);
  if (!from || !to) return res.status(404).json({ error: '章节不存在' });
  const ids = new Set(req.body?.pageIds || []);
  await snapshotChapter(comic, from, 'move', '移出页面');
  if (from.id !== to.id) await snapshotChapter(comic, to, 'move', '移入页面');
  const moving = from.pages.filter((p) => ids.has(p.id));
  from.pages = from.pages.filter((p) => !ids.has(p.id));
  await ensureDir(chapterDir(comic.id, to.id));
  for (const p of moving) {
    const src = path.join(chapterDir(comic.id, from.id), p.file);
    const dst = path.join(chapterDir(comic.id, to.id), p.file);
    await fsp.rename(src, dst).catch(async () => {
      await fsp.copyFile(src, dst).catch(() => {});
    });
    const ts = path.join(comicDir(comic.id), '_thumbs', from.id, `${p.id}.webp`);
    const td = path.join(comicDir(comic.id), '_thumbs', to.id, `${p.id}.webp`);
    await ensureDir(path.dirname(td));
    await fsp.rename(ts, td).catch(() => {});
    to.pages.push(p);
  }
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, moved: moving.length });
});

/* ------------------------------ 页面编辑：旋转 / 裁剪 / 拆分 / 合并 ------------------------------ */

app.post('/api/comics/:id/chapters/:chapterId/pages/:pageId/edit', async (req, res) => {
  const comic = getComic(req.params.id);
  const chapter = getChapter(comic, req.params.chapterId);
  if (!chapter) return res.status(404).json({ error: '章节不存在' });
  const page = chapter.pages.find((p) => p.id === req.params.pageId);
  if (!page) return res.status(404).json({ error: '页面不存在' });
  const { rotate = 0, crop = null, scope = 'page' } = req.body || {};
  if (!hasSharp) return res.status(400).json({ error: '服务端未启用 sharp，无法编辑页面' });

  // 编辑作用域可能跨页/跨话/整本，逐个受影响章节建快照
  for (const c of editTargets(comic, chapter, page, scope).map((t) => t.chapter).filter((c, i, a) => a.indexOf(c) === i)) {
    await snapshotChapter(comic, c, 'edit', '旋转/裁剪页面');
  }
  const targets = editTargets(comic, chapter, page, scope);
  let updated = 0;
  try {
    for (const t of targets) {
      const src = path.join(chapterDir(comic.id, t.chapter.id), t.page.file);
      const buf = await fsp.readFile(src);
      const out = await transformImage(buf, { rotate: Number(rotate) || 0, crop });
      await rewritePage(comic, t.chapter, t.page, out, extOf(t.page.file));
      updated += 1;
    }
  } catch (err) {
    console.error('[edit-page] 失败:', err);
    return res.status(500).json({ error: '处理失败: ' + err.message });
  }
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, updated, chapter: withPageUrls(comic, chapter) });
});

app.post('/api/comics/:id/chapters/:chapterId/pages/split', async (req, res) => {
  const comic = getComic(req.params.id);
  const chapter = getChapter(comic, req.params.chapterId);
  if (!chapter) return res.status(404).json({ error: '章节不存在' });
  if (!hasSharp) return res.status(400).json({ error: '服务端未启用 sharp，无法拆分跨页' });
  const { pageIds = null, rtl = false, minRatio = 1.15 } = req.body || {};

  const wanted = pageIds && pageIds.length ? new Set(pageIds) : null;
  const targets = chapter.pages.filter((p) => {
    if (wanted) return wanted.has(p.id);
    return p.wide || isSpread(p.width, p.height, Number(minRatio));
  });
  if (!targets.length) return res.status(400).json({ error: '没有检测到跨页（宽 > 高）的页面' });

  await snapshotChapter(comic, chapter, 'split', '拆分跨页');
  let split = 0;
  try {
    for (const page of targets) {
      const src = path.join(chapterDir(comic.id, chapter.id), page.file);
      const buf = await fsp.readFile(src);
      const [firstBuf, secondBuf] = await splitSpread(buf, !!rtl);
      const idx = chapter.pages.findIndex((p) => p.id === page.id);
      const secondId = newId('p');

      // 第一半沿用原页（保留 id 与位置），第二半插入其后
      await rewritePage(comic, chapter, page, firstBuf, 'jpg');
      const secondPage = {
        id: secondId,
        file: `${secondId}.jpg`,
        width: 0,
        height: 0,
        size: 0,
        hasThumb: false,
        wide: false,
        splitFrom: page.id,
      };
      const sMeta = await metadata(secondBuf);
      secondPage.width = sMeta?.width || 0;
      secondPage.height = sMeta?.height || 0;
      secondPage.wide = isSpread(secondPage.width, secondPage.height);
      await fsp.writeFile(path.join(chapterDir(comic.id, chapter.id), secondPage.file), secondBuf);
      const st = await fsp.stat(path.join(chapterDir(comic.id, chapter.id), secondPage.file)).catch(() => null);
      secondPage.size = st?.size || 0;
      const thumb = await thumbnail(secondBuf);
      if (thumb) {
        const tdir = path.join(comicDir(comic.id), '_thumbs', chapter.id);
        await ensureDir(tdir);
        await fsp.writeFile(path.join(tdir, `${secondId}.webp`), thumb);
        secondPage.hasThumb = true;
      }
      chapter.pages.splice(idx + 1, 0, secondPage);
      split += 1;
    }
  } catch (err) {
    console.error('[split] 失败:', err);
    return res.status(500).json({ error: '拆分失败: ' + err.message });
  }
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, split, chapter: withPageUrls(comic, chapter) });
});

app.post('/api/comics/:id/chapters/:chapterId/pages/merge', async (req, res) => {
  const comic = getComic(req.params.id);
  const chapter = getChapter(comic, req.params.chapterId);
  if (!chapter) return res.status(404).json({ error: '章节不存在' });
  if (!hasSharp) return res.status(400).json({ error: '服务端未启用 sharp，无法合并页面' });
  const { pageIds = [], rtl = false } = req.body || {};
  const wanted = new Set(pageIds);
  const picked = chapter.pages.filter((p) => wanted.has(p.id));
  if (picked.length < 2) return res.status(400).json({ error: '请至少选择 2 页进行合并' });

  await snapshotChapter(comic, chapter, 'merge', '合并为跨页');
  let merged = 0;
  try {
    for (let i = 0; i + 1 < picked.length; i += 2) {
      const a = picked[i];
      const b = picked[i + 1];
      const bufA = await fsp.readFile(path.join(chapterDir(comic.id, chapter.id), a.file));
      const bufB = await fsp.readFile(path.join(chapterDir(comic.id, chapter.id), b.file));
      const out = await mergeSpread(bufA, bufB, !!rtl);
      await rewritePage(comic, chapter, a, out, 'jpg');
      // 合并出来的就是跨页大图：强制标记，避免比例不足 1.15 时被当成普通页
      a.wide = true;
      // 删除被吸收的第二页
      const bi = chapter.pages.findIndex((p) => p.id === b.id);
      if (bi >= 0) chapter.pages.splice(bi, 1);
      await fsp.rm(path.join(chapterDir(comic.id, chapter.id), b.file), { force: true });
      await fsp.rm(path.join(comicDir(comic.id), '_thumbs', chapter.id, `${b.id}.webp`), { force: true });
      merged += 1;
    }
  } catch (err) {
    console.error('[merge] 失败:', err);
    return res.status(500).json({ error: '合并失败: ' + err.message });
  }
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, merged, chapter: withPageUrls(comic, chapter) });
});

/* ------------------------------ 封面 ------------------------------ */

app.post('/api/comics/:id/cover', upload.single('file'), async (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) {
    await cleanupTmp(req.file);
    return res.status(404).json({ error: '漫画不存在' });
  }
  const ext = extOf(req.file?.originalname) || 'jpg';
  const name = `cover_${nanoid(6)}.${ext}`;
  const dir = path.join(comicDir(comic.id), '_cover');
  await ensureDir(dir);
  await fsp.rename(req.file.path, path.join(dir, name)).catch(async () => {
    await fsp.copyFile(req.file.path, path.join(dir, name));
    await fsp.rm(req.file.path, { force: true });
  });
  comic.cover = { type: 'file', file: name };
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, coverUrl: `/api/files/${comic.id}/_cover/${name}` });
});

app.post('/api/comics/:id/cover/page', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const { chapterId, pageId } = req.body || {};
  comic.cover = { type: 'page', chapterId, pageId };
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true });
});

/* ------------------------------ 用户头像 ------------------------------ */

app.post('/api/me/avatar', requireUser, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: '请选择一张图片' });
  if (!/^image\//.test(req.file.mimetype)) {
    await cleanupTmp(req.file);
    return res.status(400).json({ error: '头像只能是图片' });
  }
  const ext = extOf(req.file.originalname) || MIME_EXT[req.file.mimetype] || 'jpg';
  const dir = path.join(STORE_DIR, '_users', req.user.id);
  await ensureDir(dir);
  for (const f of await fsp.readdir(dir).catch(() => [])) {
    if (f.startsWith('avatar.')) await fsp.rm(path.join(dir, f), { force: true });
  }
  const name = `avatar.${ext}`;
  await fsp.rename(req.file.path, path.join(dir, name)).catch(async () => {
    await fsp.copyFile(req.file.path, path.join(dir, name));
    await fsp.rm(req.file.path, { force: true });
  });
  // 关键修复：把头像地址写回用户记录并落库，否则前端（尤其桌面端刷新后）
  // 读到的 user.avatar 仍为旧值，表现为「头像改不了 / 显示错误」。
  // 带版本号：URL 每次上传都变化，浏览器不会复用旧头像或之前缓存的 404。
  const url = `/api/u/${req.user.id}/avatar?v=${Date.now()}`;
  req.user.avatar = url;
  saveDbSoon();
  res.json({ ok: true, url });
});

/* 头像公开访问，无需凭据（个人资料图本就该可见） */
app.get('/api/u/:uid/avatar', (req, res) => {
  const { uid } = req.params;
  if (!isSafeSegment(uid)) return res.status(400).json({ error: '非法路径' });
  const dir = path.join(STORE_DIR, '_users', uid);
  if (!fs.existsSync(dir)) return res.status(404).end();
  const files = fs.readdirSync(dir).filter((f) => f.startsWith('avatar.'));
  if (!files.length) return res.status(404).end();
  // 不能长缓存：URL 曾在无头像时返回 404，max-age=86400 会让上传成功后的新头像
  // 在整整一天内依旧读到缓存的 404 / 旧图，表现为「上传后头像不显示」。
  // no-cache 配合 sendFile 自带的 ETag/Last-Modified，命中时仍返回 304 省流量。
  res.setHeader('Cache-Control', 'no-cache, max-age=0, must-revalidate');
  res.sendFile(path.join(dir, files[0]));
});

/* ------------------------------ 小说 / 文字书导入 ------------------------------ */

/** 常见中文/英文小说章节标题（整行、短行才算，避免把正文误判成标题） */
const NOVEL_HEAD_RE = /^(?:第\s*[0-9零〇一二三四五六七八九十百千万两]{1,12}\s*[章节回卷集部篇][^\n]{0,60}|(?:Chapter|Part|Book|CHAPTER|PART|BOOK)\s*[0-9IVXLCivxlc]{1,8}[^\n]{0,60}|卷\s*[0-9零〇一二三四五六七八九十百千万]{1,8}[^\n]{0,60}|(?:序章|楔子|引子|序言|自序|尾声|后记|番外|终章)[^\n]{0,40}|[0-9]{1,4}\s*[、.．]\s*[^\n]{1,50})$/;

function decodeTextFile(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.toString('utf8').slice(1);
  const utf8 = buf.toString('utf8');
  // 出现大量替换字符说明是 GBK/GB18030 编码的中文 TXT
  if ((utf8.match(/\uFFFD/g) || []).length > Math.max(3, Math.floor(buf.length / 2000))) {
    try { return new TextDecoder('gb18030').decode(buf); } catch { /* 回落 utf8 */ }
  }
  return utf8;
}

/** 自动分目录：按章节标题切分纯文本；识别不到足够标题时整本作为一章 */
function splitNovelChapters(raw) {
  const text = String(raw || '');
  const lines = text.split('\n');
  const heads = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    // 快速跳过空行 / 长行：几百 MB 的小说逐行 trim 会明显拖慢解析
    if (rawLine.length === 0 || rawLine.length > 80) continue;
    // 目录清单里的条目通常带前导空格（如 EPUB/TXT 的「  12. Chapter 12」），
    // 不能当成正文章节标题，否则开头会凭空多出几百个空壳章。
    if (/^[ \t\u3000]{2,}/.test(rawLine)) continue;
    const line = rawLine.trim();
    if (!line || line.length > 70) continue;
    if (NOVEL_HEAD_RE.test(line)) heads.push({ i, title: line });
  }
  if (heads.length < 2) return [{ title: '全文', text: text.trim() }];
  const out = [];
  const pre = lines.slice(0, heads[0].i).join('\n').trim();
  if (pre.length > 150) out.push({ title: '开篇', text: pre });
  for (let k = 0; k < heads.length; k++) {
    const start = heads[k].i;
    const end = k + 1 < heads.length ? heads[k + 1].i : lines.length;
    const body = lines.slice(start + 1, end).join('\n').trim();
    out.push({ title: heads[k].title, text: `${heads[k].title}\n\n${body}`.trim() });
  }
  return out.filter((c) => c.text.length > 0);
}

/** 合并过短章节：一话被字体/空行误切成很多碎章时，把正文很短的章并回上一章，
 *  原章标题作为小节标题保留在正文里。避免目录里几百个「每话都有封面」的空壳章。
 *  可通过 opts.mergeShort === false 关闭；阈值默认 400 字。 */
function mergeShortChapters(chapters, opts = {}) {
  if (opts.mergeShort === false) return chapters;
  const min = Math.max(80, Number(opts.minChars) || 400);
  const src = Array.isArray(chapters) ? chapters : [];
  const out = [];
  for (const c of src) {
    const text = String(c?.text || '').trim();
    if (!text) continue;
    const title = String(c?.title || '').trim();
    if (out.length && text.length < min && !c?.html && !out[out.length - 1]?.html) {
      const prev = out[out.length - 1];
      prev.text = `${prev.text}\n\n${title || '（续）'}\n\n${text}`.trim();
      prev.merged = true;
    } else {
      out.push({ ...c, title, text });
    }
  }
  return out.length ? out : src;
}

function novelDir(comicId) {
  return path.join(STORE_DIR, comicId, '_text');
}

/** 正文独立落盘，db.json 只存文件名：整本小说不会拖慢所有接口。
 *  几百话的书逐章同步 writeFileSync 很慢，改为 64 路并发批量写。 */
async function createNovelComic(req, { title, author, description, chapters, mergeShort, minChars, cover, coverHeaders, imageFiles, coverFile, assets, replaceComicId, onlineSource }) {
  const db = loadDb();
  const t = now();
  // 就地更新（在线小说重新导入以刷新分卷）：复用旧书 id/进度/收藏，只换章节与正文
  const old = replaceComicId ? db.comics.find((c) => c.id === replaceComicId && c.ownerId === req.user.id) : null;
  const comic = {
    id: old ? old.id : newId('c'),
    title: String(title || '未命名小说').trim().slice(0, 120) || '未命名小说',
    author: String(author || '').slice(0, 60),
    artist: '', description: String(description || '').slice(0, 2000),
    tags: [], kind: 'novel', status: 'ongoing', direction: 'ltr', language: 'zh',
    favorite: false, cover: null, chapters: [], progress: null, share: null,
    publisher: '', year: null, rating: null, ageRating: '', comicInfo: null,
    ownerId: req.user.id, createdBy: req.user.id,
    scope: 'personal', visibility: 'private', allowDownload: true,
    aliases: [], tagEntries: [], covers: [], activeCoverId: null, activeAliasId: null,
    category: 'other', views: 0, downloads: 0, likes: [],
    createdAt: t, updatedAt: t, lastActivityAt: t,
  };
  if (onlineSource) comic.onlineSource = onlineSource;
  else if (old?.onlineSource) comic.onlineSource = old.onlineSource;
  if (old) {
    comic.favorite = old.favorite;
    comic.progress = old.progress;
    comic.share = old.share;
    comic.createdAt = old.createdAt;
    comic.views = old.views || 0;
    comic.likes = old.likes || [];
    comic.scope = old.scope || 'personal';
    comic.visibility = old.visibility || 'private';
    comic.allowDownload = old.allowDownload !== false;
    comic.glossary = old.glossary;
    comic.aliases = old.aliases || [];
    comic.tagEntries = old.tagEntries || [];
    comic.activeAliasId = old.activeAliasId;
  }
  const dir = novelDir(comic.id);
  if (old) {
    // 清掉旧正文/富文本，避免重新导入后残留旧章节文件
    for (const f of await fsp.readdir(dir).catch(() => [])) {
      if (/\.txt$|\.html$/i.test(f)) await fsp.rm(path.join(dir, f), { force: true }).catch(() => {});
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  // 小说插图落盘：走标准文件路由 /api/files/:comicId/_images/:file，
  // 所以目录必须是 comicDir/_images（与 chapterId='_images' 对应），而非 _text 下。
  const imgDir = path.join(comicDir(comic.id), '_images');
  let imgUrlByName = null;
  if (Array.isArray(imageFiles) && imageFiles.length) {
    fs.mkdirSync(imgDir, { recursive: true });
    imgUrlByName = {};
    for (const { name, buf } of imageFiles) {
      const safe = isSafeSegment(name) ? name : `img_${nanoid(6)}.png`;
      try { fs.writeFileSync(path.join(imgDir, safe), buf); } catch { continue; }
      imgUrlByName[name] = `/api/files/${comic.id}/_images/${safe}`;
    }
  }
  // 富文本 EPUB 资源（原书字体/插图）：落到 comicDir/_epub，供原书 CSS 与正文引用
  if (Array.isArray(assets) && assets.length) {
    const epubDir = path.join(comicDir(comic.id), '_epub');
    fs.mkdirSync(epubDir, { recursive: true });
    for (const a of assets) {
      if (!a || !isSafeSegment(a.name) || !a.buf?.length) continue;
      try { fs.writeFileSync(path.join(epubDir, a.name), a.buf); } catch { /* 忽略单文件 */ }
    }
  }
  const picked = mergeShortChapters(chapters, { mergeShort, minChars }).slice(0, 5000);
  const rewriteImgs = (txt) => imgUrlByName
    ? String(txt).replace(/\[\[IMG:([^\]]+)\]\]/g, (m, name) => imgUrlByName[name] ? `\n[[IMG:${imgUrlByName[name]}]]\n` : '')
    : String(txt).replace(/\[\[IMG:[^\]]+\]\]/g, '');
  comic.chapters = picked.map((c, i) => {
    const id = newId('ch');
    return {
      id, title: String(c.title || `第 ${i + 1} 章`).trim().slice(0, 120),
      number: i + 1, pages: [], textFile: `${id}.txt`,
      ...(c.html ? { htmlFile: `${id}.html` } : {}),
      ...(c.volume ? { volume: String(c.volume).slice(0, 120) } : {}),
      createdAt: t, uploadedBy: req.user.id,
    };
  });
  // 章节正文 64 路并发批量写盘：几百话的书落盘从串行几十秒降到 1~2 秒
  const WRITE_BATCH = 64;
  for (let i = 0; i < comic.chapters.length; i += WRITE_BATCH) {
    await Promise.all(comic.chapters.slice(i, i + WRITE_BATCH).map((ch, j) => {
      const jobs = [fsp.writeFile(path.join(dir, ch.textFile), rewriteImgs(picked[i + j].text || ''), 'utf8').catch(() => {})];
      if (ch.htmlFile && picked[i + j].html) {
        jobs.push(fsp.writeFile(path.join(dir, ch.htmlFile), picked[i + j].html, 'utf8').catch(() => {}));
      }
      return Promise.all(jobs);
    }));
  }
  // EPUB 内嵌封面优先（本地文字书导入）
  if (coverFile?.buf?.length) {
    try {
      const coverDir = path.join(comicDir(comic.id), '_cover');
      await fsp.mkdir(coverDir, { recursive: true });
      await fsp.writeFile(path.join(coverDir, coverFile.name), coverFile.buf);
      comic.cover = { type: 'file', file: coverFile.name };
    } catch { /* 忽略 */ }
  }
  // 在线小说封面：把源站封面抓到本地 _cover 目录，前端用独立书籍封面兜底也用得上。
  // 失败不影响入库（前端对小说有文字书籍样式兜底）。
  if (!comic.cover && cover && /^https?:\/\//i.test(String(cover))) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15000);
      const r = await fetch(String(cover), {
        headers: { 'User-Agent': UA_DEFAULT, ...(coverHeaders || {}) },
        signal: ac.signal,
      });
      clearTimeout(timer);
      if (r.ok) {
        const cbuf = Buffer.from(await r.arrayBuffer());
        if (cbuf.length > 1024) {
          let mime = String(r.headers.get('content-type') || '').toLowerCase();
          let ext = (mime.match(/image\/(\w+)/) || [])[1] || '';
          if (!/^(jpe?g|png|webp|gif|avif|bmp)$/i.test(ext)) {
            ext = (String(cover).match(/\.(jpe?g|png|webp|gif|avif|bmp)(?=\?|$)/i) || [])[1] || 'jpg';
          }
          if (ext === 'jpeg') ext = 'jpg';
          const coverDir = path.join(comicDir(comic.id), '_cover');
          await fsp.mkdir(coverDir, { recursive: true });
          const name = `cover_${nanoid(6)}.${ext}`;
          await fsp.writeFile(path.join(coverDir, name), cbuf);
          comic.cover = { type: 'file', file: name };
        }
      }
    } catch { /* 封面抓取失败不影响小说入库 */ }
  }
  if (old) {
    const idx = db.comics.findIndex((c) => c.id === old.id);
    if (idx >= 0) db.comics[idx] = comic; else db.comics.unshift(comic);
  } else {
    db.comics.unshift(comic);
  }
  saveDbSoon();
  return { ...summarize(comic), chapters: comic.chapters };
}

/** 前端已分好章时走这个（TXT 本地解析、EPUB 本地解析） */
app.post('/api/import/novel', requireUser, async (req, res) => {
  const body = req.body || {};
  const chapters = Array.isArray(body.chapters) ? body.chapters : [];
  if (!chapters.length) return res.status(400).json({ error: '没有识别到章节' });
  try {
    res.json({ kind: 'novel', comic: await createNovelComic(req, {
      title: body.title, author: body.author, description: body.description, chapters,
      mergeShort: body.mergeShort, minChars: body.minChars,
    }) });
  } catch (err) {
    res.status(500).json({ error: `导入失败：${err.message || err}` });
  }
});

/** 相对路径解析（EPUB 内 href 可能带 ../ 与 URL 编码） */
function epubResolve(baseDir, href) {
  let h = String(href || '').split('#')[0];
  try { h = decodeURIComponent(h); } catch { /* 保留原样 */ }
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const seg of h.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }
  return stack.join('/');
}

/** 把 EPUB 的 CSS 作用域限定在阅读器内：html→.epub-root、body→.epub-body，避免污染全站界面。 */
function scopeEpubCss(css) {
  let src = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  // 富文本统一按原书浅色纸张渲染，去掉系统深色模式覆盖（否则暗色系统下正文变浅色看不见）
  {
    let out = '', i = 0;
    while (i < src.length) {
      const idx = src.indexOf('@media', i);
      if (idx < 0) { out += src.slice(i); break; }
      const b = src.indexOf('{', idx);
      if (b < 0) { out += src.slice(i); break; }
      const prelude = src.slice(idx, b);
      let depth = 1, k = b + 1;
      while (k < src.length && depth) {
        if (src[k] === '{') depth++;
        else if (src[k] === '}') depth--;
        k++;
      }
      out += src.slice(i, idx);
      if (!/prefers-color-scheme\s*:\s*dark/i.test(prelude)) out += src.slice(idx, k);
      i = k;
    }
    src = out;
  }
  const scopeSelector = (prelude) => prelude.split(',').map((sel) => {
    let t = sel.trim();
    t = t.replace(/(^|[\s>+~(\[])(?:html|:root)(?=$|[\s>+~.)\]]|$)/gi, '$1.epub-root');
    t = t.replace(/(^|[\s>+~(\[])body(?=$|[\s>+~.)\]]|$)/gi, '$1.epub-body');
    return t;
  }).join(', ');
  const walk = (str) => {
    let out = '', i = 0;
    const n = str.length;
    while (i < n) {
      let j = i;
      while (j < n && /\s/.test(str[j])) { out += str[j++]; }
      i = j;
      if (i >= n) break;
      while (j < n && str[j] !== '{' && str[j] !== ';') j++;
      if (j >= n) { out += str.slice(i); break; }
      if (str[j] === ';') { out += str.slice(i, j + 1); i = j + 1; continue; }
      const prelude = str.slice(i, j);
      let depth = 1, k = j + 1;
      while (k < n && depth) {
        if (str[k] === '{') depth++;
        else if (str[k] === '}') depth--;
        k++;
      }
      const inner = str.slice(j + 1, Math.max(j + 1, k - 1));
      const trimmed = prelude.trim();
      if (trimmed.startsWith('@')) {
        if (/^@(media|supports|layer|document|container)/i.test(trimmed)) out += `${prelude}{${walk(inner)}}`;
        else out += `${prelude}{${inner}}`;
      } else {
        out += `${scopeSelector(prelude)}{${inner}}`;
      }
      i = k;
    }
    return out;
  };
  return walk(src);
}

/**
 * 从已解包的 EPUB 目录按 spine 读取内容，自动判定：
 * - 图片漫画（xhtml 几乎只有 <img>）→ kind:'image'，交回原压缩包导入流程
 * - 文字小说（xhtml 是正文）→ 按 spine 每章提取文字并自动分目录
 *   ★ 同时保留原书 HTML/CSS/字体/插图（富文本），乱文 EPUB（自定义混淆字体）与带 CSS 排版的 EPUB
 *     在阅读器里按原书样式显示，和番茄/静读天下等阅读器一致。
 */
async function epubChaptersFromDir(outDir) {
  /** EPUB 内 XHTML/OPF 编码智能识别：BOM → UTF-8 → GB18030（番茄/部分阅读器导出的 EPUB 是 GBK） */
  const images = new Map(); // 文件名(唯一) → { src, remote }，正文里用 [[IMG:name]] 占位，导入时落盘
  let imgSeq = 0;
  const collectImages = (html, baseRel) => {
    let out = html;
    const dirOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : '');
    const addImg = (src) => {
      // 在线逐章小说（lnovel 等）正文里的插图是远程绝对 URL，需联网下载；
      // 本地 EPUB 里的 <img> 是相对包内路径。两者分开处理。
      const remote = /^https?:\/\//i.test(src);
      const pathForExt = remote ? (src.split('?')[0]) : epubResolve(dirOf(baseRel), src);
      const ext = (pathForExt.match(/\.(jpe?g|png|webp|gif|bmp|svg)(?=\?|$)/i) || [])[1] || 'png';
      if (/\.svg$/i.test(ext)) return ''; // svg 插图跳过（阅读器不渲染，避免占位空白）
      const name = `img_${String(++imgSeq).padStart(4, '0')}.${ext.toLowerCase() === 'jpeg' ? 'jpg' : ext.toLowerCase()}`;
      images.set(name, { src: remote ? src : pathForExt, remote });
      return `\n[[IMG:${name}]]\n`;
    };
    // <img src="..."> 与 <image ... xlink:href="...">
    out = out.replace(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi, (full, src) => addImg(src));
    out = out.replace(/<image\b[^>]*?\b(?:xlink:)?href\s*=\s*["']([^"']+)["'][^>]*\/?>/gi, (full, src) => addImg(src));
    return out;
  };
  const read = async (rel) => {
    try {
      const buf = await fsp.readFile(path.join(outDir, rel));
      if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.toString('utf8').slice(1);
      if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le').slice(1);
      const utf8 = buf.toString('utf8');
      // 乱码特征：大量替换字符；或声明了 GBK/GB2312 编码
      const declared = (utf8.match(/charset\s*=\s*["']?(gb2312|gbk|gb18030)/i) || [])[1];
      const bad = (utf8.match(/\uFFFD/g) || []).length;
      if (declared || bad > Math.max(2, Math.floor(buf.length / 3000))) {
        try { return new TextDecoder('gb18030').decode(buf); } catch { /* 回落 utf8 */ }
      }
      return utf8;
    } catch { return ''; }
  };
  const container = await read('META-INF/container.xml');
  let opfRel = (container.match(/full-path\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
  if (!opfRel) {
    const find = async (d, depth = 0) => {
      if (depth > 4) return '';
      for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { const r = await find(p, depth + 1); if (r) return r; }
        else if (/\.opf$/i.test(e.name)) return p;
      }
      return '';
    };
    const found = await find(outDir);
    if (found) opfRel = path.relative(outDir, found).split(path.sep).join('/');
  }
  const opf = opfRel ? await read(opfRel) : '';
  if (!opf) return { kind: 'image' };
  const opfDir = opfRel.includes('/') ? opfRel.slice(0, opfRel.lastIndexOf('/')) : '';
  const dc = (tag) => {
    const m = opf.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
    return m ? m[1].replace(/<[^>]+>/g, '').trim() : '';
  };
  const manifest = new Map();
  for (const m of opf.matchAll(/<item\b[^>]*>/gi)) {
    const id = (m[0].match(/\bid\s*=\s*["']([^"']+)["']/i) || [])[1];
    const href = (m[0].match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (id && href) manifest.set(id, href);
  }

  /* ---------- 富文本资源（字体 / 插图 / 音频）收集：EPUB 原样搬到 _epub，供原书 CSS 引用 ---------- */
  const RICH_ASSET_RE = /\.(ttf|otf|woff2?|eot|jpe?g|png|webp|gif|bmp|avif|svg|mp3|mp4|m4a|ogg|wav|webm)$/i;
  const assetByRel = new Map();
  const assets = [];
  let assetBytes = 0;
  const walkFiles = async (dir, prefix = '') => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name === 'META-INF' || e.name === '__MACOSX') continue; await walkFiles(full, rel); }
      else if (RICH_ASSET_RE.test(e.name) && !/^\./.test(e.name)) {
        const st = await fsp.stat(full).catch(() => null);
        if (!st || st.size < 1 || st.size > 30 * 1024 * 1024 || assetBytes + st.size > 80 * 1024 * 1024) continue;
        const buf = await fsp.readFile(full).catch(() => null);
        if (!buf) continue;
        const ext = path.extname(e.name).toLowerCase();
        const flat = `epub_${crypto.createHash('sha1').update(rel).digest('hex').slice(0, 12)}${ext}`;
        assetByRel.set(rel, flat);
        assets.push({ name: flat, buf });
        assetBytes += buf.length;
      }
    }
  };
  await walkFiles(outDir);
  const dirOfRel = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
  /** 把 HTML/CSS 里的相对资源路径解析成占位 URL（入库时替换为 /api/files/<id>/_epub/<flat>） */
  const resolveAssetRef = (raw, baseRel) => {
    const v = String(raw || '').trim();
    if (!v || v.startsWith('#') || /^(data:|blob:|mailto:|tel:|javascript:)/i.test(v)) return undefined;
    if (/^(https?:)?\/\//i.test(v)) return v; // 远程资源保持原样
    let clean = v.split('#')[0].split('?')[0];
    try { clean = decodeURIComponent(clean); } catch { /* 保留原样 */ }
    const abs = epubResolve(dirOfRel(baseRel), clean);
    const flat = assetByRel.get(abs);
    return flat ? `__CV_ASSET__/${flat}` : null;
  };
  const rewriteCssUrls = (css, baseRel) => String(css || '').replace(
    /url\(\s*(["']?)([^)"']+)\1\s*\)/gi,
    (m, q, raw) => {
      const r = resolveAssetRef(raw, baseRel);
      if (r === null) return 'none';
      if (r === undefined) return m;
      return `url("${r}")`;
    },
  );
  const rewriteHtmlAttrUrls = (html, baseRel) => String(html || '').replace(
    /(\s(?:src|href|poster|xlink:href)\s*=\s*)(["'])([^"']*)\2/gi,
    (m, pre, q, raw) => {
      const v = String(raw || '').trim();
      if (!v || v.startsWith('#') || /^(data:|blob:|mailto:|tel:)/i.test(v)) return m;
      if (/^https?:\/\//i.test(v)) return m;
      const r = resolveAssetRef(v, baseRel);
      if (r === null) return `${pre}${q}#${q}`;
      if (r === undefined) return m;
      return `${pre}${q}${r}${q}`;
    },
  );
  /** 构造单章富文本：内联原书 <style>/<link> CSS（作用域化 + url 改写）+ 清洗后的正文 HTML */
  const buildRichHtml = async (fullHtml, bodyRaw, rel) => {
    const styles = [];
    for (const m of String(fullHtml || '').matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      const scoped = scopeEpubCss(rewriteCssUrls(m[1], rel));
      if (scoped.trim()) styles.push(scoped);
    }
    for (const m of String(fullHtml || '').matchAll(/<link\b[^>]*>/gi)) {
      const tag = m[0];
      if (!/\bstylesheet\b/i.test(tag) && !/\.css(\?|$|["'])/i.test(tag)) continue;
      const hm = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
      if (!hm) continue;
      const cssRel = epubResolve(dirOfRel(rel), hm[1].split('#')[0].split('?')[0]);
      const css = await read(cssRel);
      if (!css) continue;
      const scoped = scopeEpubCss(rewriteCssUrls(css, cssRel));
      if (scoped.trim()) styles.push(scoped);
    }
    let body = String(bodyRaw || '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<link\b[^>]*>/gi, '')
      .replace(/<(script|iframe|object|embed|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<(script|iframe|object|embed)\b[^>]*\/?>/gi, '');
    body = rewriteHtmlAttrUrls(body, rel)
      .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/javascript:/gi, '');
    if (!body.trim()) return '';
    const prelude = styles.length ? `<style>${styles.join('\n')}</style>` : '';
    return `${prelude}${body.trim()}`;
  };

  const chapters = [];
  let imageCount = 0;
  const spineCount = (opf.match(/<itemref\b/gi) || []).length;
  for (const m of opf.matchAll(/<itemref\b[^>]*>/gi)) {
    const idref = (m[0].match(/\bidref\s*=\s*["']([^"']+)["']/i) || [])[1];
    const href = idref ? manifest.get(idref) : '';
    if (!href) continue;
    const rel = epubResolve(opfDir, href);
    if (/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(rel)) { imageCount += 1; continue; }
    if (!/\.(x?html?|htm)$/i.test(rel)) continue;
    const html = await read(rel);
    if (!html) continue;
    imageCount += (html.match(/<img\b|<image\b/gi) || []).length;
    // 卷信息：优先读我们在生成端写入的 <meta name="cv-volume">；兼容标准 EPUB 的 EPUB3 nav 里 data 属性
    const vm = html.match(/<meta\b[^>]*\bname\s*=\s*["']cv-volume["'][^>]*\bcontent\s*=\s*["']([^"']+)["']/i)
      || html.match(/<meta\b[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']cv-volume["']/i);
    const volume = vm ? vm[1].replace(/&amp;/g, '&').trim().slice(0, 120) : '';
    const hm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || html.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
    const headTitle = hm ? hm[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    const rawBody = (html.match(/<body[^>]*>([\s\S]*?)<\/body>/i) || [, ''])[1];
    // 富文本保留原书排版（字体/CSS/插图）；纯文字另存一份供翻译、搜索与旧客户端兜底
    const richHtml = rawBody.trim().length > 30 ? await buildRichHtml(html, rawBody, rel) : '';
    // 先抽取插图为占位符（在剥离 HTML 标签之前），图片文件随书一起落盘
    let body = collectImages(rawBody, rel);
    body = body
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|blockquote|section)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"').replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&apos;/gi, "'").replace(/&mdash;/gi, '—').replace(/&hellip;/gi, '…')
      .replace(/&amp;/gi, '&')
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (body.length < 30) continue;
    // 正常 EPUB 每个 spine 文档就是一话：直接用文件标题，不再按正文里的数字行二次切章
    //（否则「3. 岖峕钃…」这类正文/乱码行会被误判成章节标题）；只有整本书仅 1~2 个文档时才按标题切。
    const sub = spineCount <= 2 ? splitNovelChapters(body) : [];
    if (sub.length > 1) for (const s of sub) chapters.push({ title: s.title, text: s.text, ...(volume ? { volume } : {}) });
    else {
      const ch = { title: headTitle || `第 ${chapters.length + 1} 章`, text: body, ...(volume ? { volume } : {}) };
      // 只有确实带样式/插图/结构化排版时才启用富文本，纯文字书仍走轻量纯文本
      if (richHtml && (stylesOrLayout(richHtml))) ch.html = richHtml;
      chapters.push(ch);
    }
  }
  const totalText = chapters.reduce((n, c) => n + c.text.length, 0);
  // 图片漫画：正文很少、图片多；或完全没有可提取文字
  if (!chapters.length || (imageCount >= 3 && totalText < 500)) return { kind: 'image' };
  // 把收集到的插图文件读成 Buffer（相对 outDir），交给 createNovelComic 落盘
  const imageFiles = [];
  for (const [name, info] of images) {
    try {
      let buf;
      if (info.remote) {
        // 在线小说插图：联网抓取（带 Referer 防盗链），并发限制由外层控制
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 20000);
        const r = await fetch(info.src, {
          headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': new URL(info.src).origin + '/' },
          signal: ctl.signal,
        });
        clearTimeout(timer);
        if (!r.ok) continue;
        buf = Buffer.from(await r.arrayBuffer());
      } else {
        buf = await fsp.readFile(path.join(outDir, info.src));
      }
      if (buf.length > 32) imageFiles.push({ name, buf });
    } catch { /* 单张缺失不影响正文 */ }
  }
  return {
    kind: 'novel',
    title: dc('dc:title'), author: dc('dc:creator'),
    description: dc('dc:description'), chapters,
    assets,
    // 从 OPF 的 cover（<meta name="cover">）读出封面 buffer 供入库做封面
    coverFile: await pickEpubCover(opf, manifest, opfDir, outDir),
    imageFiles,
  };
}

/** 判断 EPUB 章节是否值得保留富文本（带样式表、字体声明或复杂排版元素） */
function stylesOrLayout(html) {
  return /<style\b/i.test(html) || /<(table|svg|section|figure|blockquote|div\s+class=)/i.test(html) || /__CV_ASSET__\/epub_/i.test(html);
}

/** 从 EPUB 的 OPF 里找 cover 图片并读出 { name, buf }，供入库做封面 */
async function pickEpubCover(opf, manifest, opfDir, outDir) {
  try {
    let coverId = (opf.match(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*\bcontent\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!coverId) coverId = (opf.match(/<meta\b[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']cover["']/i) || [])[1];
    if (!coverId) coverId = (opf.match(/<item\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*\bproperties\s*=\s*["'][^"']*\bcover-image\b/i) || [])[1];
    if (!coverId) coverId = (opf.match(/<item\b[^>]*\bproperties\s*=\s*["'][^"']*\bcover-image\b[^"']*["'][^>]*\bid\s*=\s*["']([^"']+)["']/i) || [])[1];
    const coverRel = coverId && manifest.get(coverId);
    if (!coverRel) return null;
    const rel = epubResolve(opfDir, coverRel);
    const buf = await fsp.readFile(path.join(outDir, rel));
    if (!buf || buf.length < 100) return null;
    const ext = (rel.match(/\.(jpe?g|png|webp|gif|bmp)(?=\?|$)/i) || [])[1] || 'jpg';
    return { name: `cover_${nanoid(6)}.${ext.toLowerCase() === 'jpeg' ? 'jpg' : ext.toLowerCase()}`, buf };
  } catch { return null; }
}

/** 上传 TXT / EPUB → 服务端一次解析分章入库（网站与桌面端共用，速度接近本地阅读器） */
/** 浏览器/curl 以 UTF-8 上传的文件名会被 multer 按 latin1 解码，中文文件名会变成乱码。
 *  特征：整串都落在 latin-1 区间且含高位字符 → 还原一次；已是正确中文（码点 > 0xFF）则原样返回。 */
function utf8Name(name) {
  const s = String(name || '');
  if (!/[\u0080-\u00ff]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s;
  try {
    const t = Buffer.from(s, 'latin1').toString('utf8');
    return /\ufffd/.test(t) ? s : t;
  } catch { return s; }
}

/** 高频汉字集合：用于识别「混淆字体 PDF」——正文视觉正常，但文字层被替换成随机生僻字。
 *  正常中文小说里这些字占比通常 > 35%；混淆字体（如 EPUB 转 PDF 时套 ShuffledFont）
 *  的文字层几乎全是「咮隰魵咷」这类随机字，命中率通常 < 8%。 */
const COMMON_ZH = new Set(Array.from(
  `的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从想实日军者意无力它与长把机十民第公此已工使情明性知全三又关点正业外将两高间由问很最重并物手应战向头文体政美相见被利什二等产或新己制身果加西斯月话合回特代内信表化老给世位次度门任常先海通教儿原东声提立及比员解水名真论处走义各入几口认条平系气题活尔更别打女变四神总何电数安少报才结反受目太量再感建务做接必场件计管期市直德资命山金指克许统区保至队形社便空决治展马科司五基眼书非则听白却界达光放强即像难且权思王象完设式色路记南品住告类求据程北边死张该交规万取拉格望觉术领共确传师观清今切院让识候带导争运笑飞风步改收根干造言联持组每济车亲极林服快办议往元英士证近失转夫令准布始怎呢存未远叫台单影具罗字爱击流备兵连调深商算质团集百需价花党华城石级整府离况亚请技际约示复病息究线似官火断精满支视消越器容照须九增研写称企功包片史委乎查轻易早曾除农找装广显吧阿李标谈吃图念六引历首医局突专费号尽另周较注语仅考落青随选列武红响虽推势参希古众构房半节土投某案黑维革划敌致陈律足态护七兴派孩验责营星够章音跟志底站严巴例防族供效续施留讲型料终答紧黄绝奇察母京段依批群项故按河米围江织害斗双境客纪采举数影
  `.replace(/\s/g, '')));

/** 把 pdf.js 的 textContent.items 按 y 坐标重组为行：ReportLab/排版 PDF 常把标题与正文
 *  放在同一行不同文本块里，直接用 hasEOL 会把「Chapter 02.」和下一章正文粘成一个超长标题。 */
function pdfItemsToLines(items) {
  const rows = [];
  for (const it of items) {
    const str = String(it?.str || '');
    if (!str.trim()) continue;
    const tr = it.transform || [1, 0, 0, 1, 0, 0];
    const y = Math.round((tr[5] || 0) * 2) / 2;
    const x = tr[4] || 0;
    let row = rows.find((r) => Math.abs(r.y - y) <= 2);
    if (!row) { row = { y, items: [] }; rows.push(row); }
    row.items.push({ x, str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.str).join(''));
}

/** 判断抽样文字层是否为混淆字体/乱码：要求有一定中文量，且高频字命中率过低 */
function isLikelyGarbledZh(text) {
  const zh = (String(text || '').match(/[\u4e00-\u9fff]/g) || []);
  if (zh.length < 120) return false;
  let hit = 0;
  for (const ch of zh) if (COMMON_ZH.has(ch)) hit++;
  return hit / zh.length < 0.14;
}

/** 分批并发提取 PDF 若干页的文字层（pdf.js 的 getPage 在 worker 中可安全并发） */
async function pdfExtractPages(doc, pages, concurrency = 8) {
  const out = new Map();
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, pages.length) }, async () => {
    while (cursor < pages.length) {
      const p = pages[cursor++];
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      out.set(p, pdfItemsToLines(tc.items).join('\n'));
      page.cleanup();
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 提取 PDF 文字层：纯 JS 解析（getTextContent），不渲染画布。
 * 优化点：
 *  1. 先抽样 ≈12 页（并发）做乱码检测，混淆字体 PDF 在 1 秒内判定，不再白跑上万页；
 *  2. 正常文字 PDF 8 路并发提取，12448 页从 37s 降到数秒；
 *  3. 按 y 坐标重组行，章节标题不再与正文粘连，分章数量准确。
 * 返回 { pages, chars, text, garbled }；garbled=true 时 text 为空，调用方不得入库。
 */
async function pdfTextFrom(srcPath) {
  const pdfjs = await getPdfjs();
  const standardFontDataUrl = await getPdfStandardFonts();
  const cMapUrl = await getPdfCmaps();
  const data = new Uint8Array(await fsp.readFile(srcPath));
  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
    ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
  }).promise;
  const pageCount = doc.numPages;
  const sampleSet = new Set();
  for (let k = 0; k < 12; k++) sampleSet.add(Math.min(pageCount, 1 + Math.floor(k * (pageCount - 1) / 11)));
  const samplePages = [...sampleSet];
  const sampleMap = await pdfExtractPages(doc, samplePages, 8);
  const sampleText = samplePages.map((p) => sampleMap.get(p) || '').join('\n');
  if (isLikelyGarbledZh(sampleText)) {
    await doc.destroy();
    return { pages: pageCount, chars: 0, text: '', garbled: true, sample: sampleText.slice(0, 800) };
  }
  // 抽样正常：并发提取全部页（复用已提取的样本页）
  const restPages = [];
  for (let p = 1; p <= pageCount; p++) if (!sampleSet.has(p)) restPages.push(p);
  const restMap = await pdfExtractPages(doc, restPages, 8);
  const parts = new Array(pageCount);
  for (const [p, txt] of sampleMap) parts[p - 1] = txt;
  for (const [p, txt] of restMap) parts[p - 1] = txt;
  await doc.destroy();
  const text = parts.filter((s) => s !== undefined).join('\n\n');
  return { pages: pageCount, chars: text.replace(/\s/g, '').length, text, garbled: false };
}

/** 清理上传文件名里的平台时间戳前缀 / 扩展名等噪音，得到书名 */
function cleanImportTitle(original) {
  let s = String(original || '').replace(/\.[^.]+$/, '').trim();
  s = s.replace(/^\d{10,}[-_ ]+/, '').trim();
  return s || '未命名文档';
}

/** 书名归一化：用于识别「同一本书的 PDF 版 vs 已入库 EPUB 版」 */
function normalizeBookTitle(title) {
  return String(title || '')
    .replace(/\.[^.]+$/, '')
    .replace(/^\d{10,}[-_ ]+/, '')
    .replace(/[【\[（(](?:连载|完结|精翻|校订|全本|\d+[-~－]\d+|高清|优化|文字版)[】\]）)]/gi, '')
    .replace(/\[\d+[-~－]\d+\]/g, '')
    .replace(/20\d{2}[.\-年]\d{1,2}(?:[.\-月]\d{1,2}日?)?/g, '')
    .replace(/(?:epub|txt|pdf|精翻|优化|校订|修订|文字版|完整版|全本|连载|完结|汉化)/gi, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
}

/** 混淆字体 PDF（文字层乱码但视觉正常）不能当乱码小说入库：
 *  先找用户书架里同书的可读版本（此前从 EPUB 导入的带字体章节），直接关联并标记 PDF 来源，
 *  秒级完成且用户打开就是正确中文；找不到才回退到逐页渲染的图片版。 */
function findReadableTwin(req, title) {
  const db = loadDb();
  const key = normalizeBookTitle(title);
  if (key.length < 4) return null;
  const candidates = db.comics.filter((c) => c.ownerId === req.user.id && c.kind === 'novel' && (c.chapters?.length || 0) >= 3);
  let best = null, bestScore = 0;
  for (const c of candidates) {
    const ck = normalizeBookTitle(c.title);
    if (!ck) continue;
    let score = 0;
    if (ck === key) score = 100;
    else if (ck.includes(key) || key.includes(ck)) score = Math.min(95, Math.round(60 + 35 * Math.min(ck.length, key.length) / Math.max(ck.length, key.length)));
    else {
      let p = 0;
      while (p < Math.min(ck.length, key.length) && ck[p] === key[p]) p++;
      if (p >= 6 && p / Math.max(ck.length, key.length) >= 0.55) score = 55 + p;
    }
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return bestScore >= 70 ? best : null;
}

/** PDF 统一导入入口：文字版秒级分章；混淆字体文字版关联同书可读版；扫描版返回 null 走逐页渲染 */
async function importPdfNovel(req, srcPath, original) {
  const t = await pdfTextFrom(srcPath);
  if (t.garbled) {
    const twin = findReadableTwin(req, original);
    if (twin) {
      const formats = Array.from(new Set([...(twin.importedFormats || ['epub']), 'pdf']));
      twin.importedFormats = formats;
      twin.updatedAt = now();
      saveDbSoon();
      return { kind: 'novel', comic: { ...summarize(twin), chapters: twin.chapters }, reused: true, reason: 'obfuscated-font' };
    }
    return { kind: 'garbled', pages: t.pages, sample: t.sample };
  }
  const clean = t.text.replace(/\s+/g, '');
  if (clean.length < 500) return null;
  const chapters = splitNovelChapters(t.text);
  const title = cleanImportTitle(original);
  const author = (t.text.slice(0, 2000).match(/(?:作者|著者)\s*[:：]\s*([^\n]{1,30})/) || [])[1] || '';
  const use = chapters.length ? chapters : [{ title, text: t.text }];
  const comic = await createNovelComic(req, { title, author, chapters: use });
  comic.importedFormats = ['pdf'];
  return { kind: 'novel', comic };
}

app.post('/api/import/novel-file', requireUser, upload.single('file'), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: '没有收到文件' });
  const fname = utf8Name(file.originalname || '');
  const ext = extOf(fname).toLowerCase();
  const tmpDir = path.join(TMP_DIR, `novel_${newId('n')}`);
  try {
    if (['txt', 'text', 'md', 'markdown'].includes(ext)) {
      const buf = await fsp.readFile(file.path);
      const text = decodeTextFile(buf);
      const chapters = splitNovelChapters(text);
      const title = path.basename(fname || '未命名小说').replace(/\.[^.]+$/, '');
      const author = (text.slice(0, 2000).match(/(?:作者|著者)\s*[:：]\s*([^\n]{1,30})/) || [])[1] || '';
      await cleanupTmp(file);
      return res.json({ kind: 'novel', comic: await createNovelComic(req, { title, author, chapters }) });
    }
    if (ext === 'pdf') {
      // 文字版 PDF 直接按文字书导入；混淆字体文字版复用书架同书可读版；扫描版返回 kind:'image'
      const got = await importPdfNovel(req, file.path, fname).catch(() => null);
      await cleanupTmp(file);
      if (!got || got.kind === 'garbled') return res.json({ kind: 'image', notice: got?.kind === 'garbled' ? '检测到混淆字体 PDF 且书架无同书可读版本，已按图片版导入以保证可读' : undefined });
      return res.json(got);
    }
    if (ext === 'epub') {
      await ensureDir(tmpDir);
      const outDir = path.join(tmpDir, 'out');
      await extractWith7z(file.path, outDir);
      const parsed = await epubChaptersFromDir(outDir);
      await fsp.rm(tmpDir, { recursive: true, force: true });
      await cleanupTmp(file);
      if (parsed.kind === 'image') return res.json({ kind: 'image' });
      return res.json({ kind: 'novel', comic: await createNovelComic(req, parsed) });
    }
    await cleanupTmp(file);
    return res.status(400).json({ error: '只支持 TXT / EPUB 文字书，图片型 EPUB 请走漫画导入' });
  } catch (err) {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    await cleanupTmp(file).catch(() => {});
    return res.status(400).json({ error: `解析失败：${err.message || err}` });
  }
});

/** 按需读取单章正文：小说阅读器只拉当前章节，秒开且可定位进度 */
app.get('/api/novel/:comicId/:chapterId', (req, res) => {
  const comic = getComic(req.params.comicId);
  const chapter = comic?.chapters?.find((c) => c.id === req.params.chapterId);
  if (!comic || comic.kind !== 'novel' || !chapter?.textFile) {
    return res.status(404).json({ error: '章节不存在' });
  }
  if (!isSafeSegment(chapter.textFile)) return res.status(400).json({ error: '非法路径' });
  const file = path.join(novelDir(comic.id), chapter.textFile);
  if (!fs.existsSync(file)) return res.status(404).json({ error: '正文文件缺失' });
  const out = { title: chapter.title, text: fs.readFileSync(file, 'utf8') };
  // 富文本 EPUB：原书 HTML/CSS/字体（如自定义混淆字体、带 CSS 排版的书）走原样式渲染
  if (chapter.htmlFile && isSafeSegment(chapter.htmlFile)) {
    const hf = path.join(novelDir(comic.id), chapter.htmlFile);
    if (fs.existsSync(hf)) {
      const qs = new URLSearchParams();
      if (req.sessionToken) qs.set('cvtoken', req.sessionToken);
      if (typeof req.query.sharecode === 'string' && req.query.sharecode) qs.set('sharecode', req.query.sharecode);
      if (typeof req.query.share === 'string' && req.query.share) qs.set('share', req.query.share);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      out.html = fs.readFileSync(hf, 'utf8').replace(
        /__CV_ASSET__\/([A-Za-z0-9._-]+)/g,
        (_, f) => `/api/files/${comic.id}/_epub/${f}${suffix}`,
      );
    }
  }
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.json(out);
});

/* ------------------------------ 阅读进度 ------------------------------ */

app.put('/api/comics/:id/progress', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const { chapterId, pageIndex } = req.body || {};
  comic.progress = { chapterId, pageIndex: Number(pageIndex) || 0, updatedAt: now() };
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true });
});

/* ------------------------------ 分享 ------------------------------ */

app.post('/api/comics/:id/share', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const body = req.body || {};
  const share = comic.share || { token: nanoid(14), views: 0, logs: [] };
  share.enabled = body.enabled !== undefined ? !!body.enabled : true;
  share.allowDownload = body.allowDownload !== undefined ? !!body.allowDownload : true;
  // 是否允许访客切换 AI 译文：默认关闭（隐私/版权保守），显式开启才下发译文映射。
  share.shareTranslations = body.shareTranslations !== undefined ? !!body.shareTranslations : false;
  share.token = share.token || nanoid(14);
  if (body.password !== undefined) {
    share.passwordHash = body.password ? hashPassword(body.password) : '';
  }
  if (body.expiresInDays !== undefined) {
    const days = Number(body.expiresInDays);
    share.expiresAt = days > 0 ? now() + days * 86400000 : null;
  }
  // 按话分享：null / 空数组 = 整本，否则只分享指定章节
  if (body.chapterIds !== undefined) {
    const ids = Array.isArray(body.chapterIds) ? body.chapterIds.filter(Boolean) : [];
    const valid = new Set(comic.chapters.map((c) => c.id));
    share.chapterIds = ids.filter((id) => valid.has(id));
  }
  share.updatedAt = now();
  comic.share = share;
  comic.updatedAt = now();
  saveDbSoon();
  res.json(summarize(comic).share);
});

/**
 * 上报/合并 AI 译文映射：前端每翻译一页就把「章节ID::页序号 → 译文图URL」存到服务端，
 * 供分享链接下发给访客（译文图已在服务端持久，缺的只是这份映射）。
 * 仅漫画归属者可写；按 key 合并，不覆盖他人字段。
 */
app.post('/api/comics/:id/translation-map', requireUser, (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  const isOwnerUser = req.user && (comic.ownerId === req.user.id || comic.createdBy === req.user.id);
  if (!isOwnerUser) return res.status(403).json({ error: '只有漫画归属者可以保存译文映射' });
  const map = req.body?.map;
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    return res.status(400).json({ error: 'map 格式错误' });
  }
  const cur = comic.translationMap || (comic.translationMap = {});
  let added = 0;
  for (const [k, v] of Object.entries(map)) {
    if (!/^.+::\d+$/.test(String(k))) continue; // 键形如 章节ID::页序号（用 :: 分隔）
    if (typeof v !== 'string' || !v) continue;
    if (cur[k] !== v) { cur[k] = v; added += 1; }
  }
  comic.updatedAt = now();
  saveDbSoon();
  res.json({ ok: true, added, total: Object.keys(cur).length });
});

/** 吊销：重新生成 token，旧链接立即失效 */
app.post('/api/comics/:id/share/rotate', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic || !comic.share) return res.status(404).json({ error: '还没有分享链接' });
  comic.share.token = nanoid(14);
  comic.share.updatedAt = now();
  if (req.body?.disable) comic.share.enabled = false;
  saveDbSoon();
  res.json(summarize(comic).share);
});

app.get('/api/comics/:id/share/logs', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  res.json({ logs: comic.share?.logs || [] });
});

app.delete('/api/comics/:id/share/logs', (req, res) => {
  const comic = getComic(req.params.id);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  if (comic.share) comic.share.logs = [];
  saveDbSoon();
  res.json({ ok: true });
});

function shareAccess(req, res, next) {
  const comic = getComicByShareToken(req.params.token);
  if (!comic || !comic.share?.enabled) return res.status(404).json({ error: '分享不存在或已关闭' });
  if (comic.share.expiresAt && comic.share.expiresAt < now()) {
    return res.status(410).json({ error: '分享链接已过期' });
  }
  if (comic.share.passwordHash) {
    const provided = req.headers['x-share-password'] || req.query?.password || '';
    if (!provided || !safeEqual(hashPassword(provided), comic.share.passwordHash)) {
      return res.status(401).json({ error: '需要访问密码', needPassword: true });
    }
  }
  req.sharedComic = comic;
  next();
}

app.get('/api/share/:token', shareAccess, (req, res) => {
  const comic = req.sharedComic;
  const vid = String(req.query?.visitorId || '').slice(0, 64);
  comic.share.views = (comic.share.views || 0) + 1;
  logVisit(comic, req, 'view', vid ? { visitorId: vid } : {});
  saveDbSoon();
  res.json(publicComic(comic, vid));
});

/** 访客上报阅读位置：按匿名 visitorId 记在该分享下，重开链接可续读；
 *  同时刷新「同一访问记录」上的阅读位置，供分享者在访问记录里查看。 */
app.post('/api/share/:token/progress', shareAccess, (req, res) => {
  const comic = req.sharedComic;
  const vid = String(req.body?.visitorId || '').slice(0, 64);
  if (!vid) return res.status(400).json({ error: '缺少访客标识' });
  const chapters = sharedChapters(comic);
  const ch = chapters.find((c) => c.id === String(req.body?.chapterId || '')) || chapters[0];
  if (!ch) return res.json({ ok: false });
  const pageIndex = Math.max(0, Math.min(Math.max(0, (ch.pages?.length || 1) - 1),
    Number(req.body?.pageIndex) || 0));
  comic.share.progress = comic.share.progress || {};
  comic.share.progress[vid] = {
    chapterId: ch.id,
    chapterTitle: ch.title || '',
    pageIndex,
    ts: now(),
  };
  logVisit(comic, req, 'read', {
    visitorId: vid,
    position: `第 ${chapters.indexOf(ch) + 1} 话 · 第 ${pageIndex + 1} 页`,
    chapterTitle: ch.title || '',
  });
  saveDbSoon();
  res.json({ ok: true, resume: comic.share.progress[vid] });
});

app.post('/api/share/:token/unlock', (req, res) => {
  const comic = getComicByShareToken(req.params.token);
  if (!comic?.share?.enabled) return res.status(404).json({ error: '分享不存在' });
  if (comic.share.expiresAt && comic.share.expiresAt < now()) {
    return res.status(410).json({ error: '分享链接已过期' });
  }
  const pwd = req.body?.password || '';
  if (!comic.share.passwordHash) return res.json({ ok: true });
  if (!safeEqual(hashPassword(pwd), comic.share.passwordHash)) {
    return res.status(401).json({ error: '密码不正确' });
  }
  res.json({ ok: true });
});

/* ------------------------------ 导出 ------------------------------ */

function pickChapters(comic, ids) {
  if (!ids) return comic.chapters;
  const set = new Set(String(ids).split(',').filter(Boolean));
  return comic.chapters.filter((c) => set.has(c.id));
}

function exportFilename(comic, chapters, all) {
  if (chapters.length === 1 && !all) {
    return `${comic.title} - ${chapters[0].title}`;
  }
  return comic.title;
}

app.get('/api/export/:comicId', assetGuard, async (req, res) => {
  const comic = getComic(req.params.comicId);
  if (!comic) return res.status(404).json({ error: '漫画不存在' });
  if (comic.allowDownload === false && !req.isOwner) {
    return res.status(403).json({ error: '作者已关闭这本漫画的下载' });
  }
  const format = (req.query.format || 'cbz').toLowerCase();
  const chaptersRaw = req.query.chapters ? String(req.query.chapters) : null;
  const chapters = pickChapters(comic, chaptersRaw);
  if (!chapters.length) return res.status(400).json({ error: '没有可导出的章节' });
  comic.downloads = (Number(comic.downloads) || 0) + 1;
  comic.lastActivityAt = now();
  saveDbSoon();
  const filename = exportFilename(comic, chapters, !chaptersRaw);
  try {
    if (format === 'pdf') return await exportPdf(res, { comic, chapters, filename });
    if (format === 'epub') return await exportEpub(res, { comic, chapters, filename });
    // 小说 TXT：按章节顺序拼接纯文本正文（每章标题 + 正文，章间空行）
    if (format === 'txt') {
      const parts = [];
      for (const c of chapters) {
        parts.push(c.title || '正文');
        let body = '';
        if (c.textFile && isSafeSegment(c.textFile)) {
          const tf = path.join(novelDir(comic.id), c.textFile);
          if (fs.existsSync(tf)) body = fs.readFileSync(tf, 'utf8');
        }
        parts.push(body.trim());
        parts.push('');
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}.txt`);
      return res.send('\ufeff' + parts.join('\n\n')); // BOM 兼容 Windows 记事本
    }
    return await exportArchive(res, { comic, chapters, format: format === 'zip' ? 'zip' : 'cbz', filename });
  } catch (err) {
    console.error('[export] 失败:', err);
    if (!res.headersSent) res.status(500).json({ error: '导出失败: ' + err.message });
  }
});

app.get('/api/share/:token/export', shareAccess, async (req, res) => {
  const comic = req.sharedComic;
  if (!comic.share.allowDownload) return res.status(403).json({ error: '该分享未开启下载' });
  const format = (req.query.format || 'cbz').toLowerCase();
  const chaptersRaw = req.query.chapters ? String(req.query.chapters) : null;
  const chapters = pickChapters({ ...comic, chapters: sharedChapters(comic) }, chaptersRaw);
  logVisit(comic, req, `download:${format}`);
  saveDbSoon();
  if (!chapters.length) return res.status(400).json({ error: '没有可导出的章节' });
  comic.downloads = (Number(comic.downloads) || 0) + 1;
  comic.lastActivityAt = now();
  saveDbSoon();
  const filename = exportFilename(comic, chapters, !chaptersRaw);
  try {
    if (format === 'pdf') return await exportPdf(res, { comic, chapters, filename });
    if (format === 'epub') return await exportEpub(res, { comic, chapters, filename });
    return await exportArchive(res, { comic, chapters, format: format === 'zip' ? 'zip' : 'cbz', filename });
  } catch (err) {
    console.error('[export-share] 失败:', err);
    if (!res.headersSent) res.status(500).json({ error: '导出失败: ' + err.message });
  }
});

/* ------------------------------ RAR / 7z 等压缩包导入（服务端解压） ------------------------------ */

async function findFileRecursive(dir, re) {
  async function walk(d) {
    const entries = await fsp.readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        const hit = await walk(p);
        if (hit) return hit;
      } else if (re.test(e.name)) {
        return p;
      }
    }
    return null;
  }
  return walk(dir);
}

/** 把磁盘上的一张图片复制进章节并生成缩略图 */
async function addImageToChapter(comic, chapter, src, originalName) {
  const ext = extOf(src);
  const pageId = newId('p');
  const dir = chapterDir(comic.id, chapter.id);
  await ensureDir(dir);
  const dst = path.join(dir, `${pageId}.${ext}`);
  await fsp.copyFile(src, dst);
  let width = 0;
  let height = 0;
  let hasThumb = false;
  try {
    const buf = await fsp.readFile(dst);
    const m = await metadata(buf);
    if (m) {
      width = m.width;
      height = m.height;
    }
    const thumb = await thumbnail(buf);
    if (thumb) {
      const tdir = path.join(comicDir(comic.id), '_thumbs', chapter.id);
      await ensureDir(tdir);
      await fsp.writeFile(path.join(tdir, `${pageId}.webp`), thumb);
      hasThumb = true;
    }
  } catch {
    /* ignore */
  }
  const st = await fsp.stat(dst).catch(() => null);
  chapter.pages.push({
    id: pageId,
    file: `${pageId}.${ext}`,
    width,
    height,
    size: st?.size || 0,
    hasThumb,
    wide: isSpread(width, height),
    name: originalName || path.basename(src),
  });
}

/** 第一步：上传压缩包 → 服务端解压 → 返回文件清单与元数据，供前端预览分话 */
app.post('/api/import/archive', requireUser, upload.single('file'), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: '没有收到文件' });
  const original = utf8Name(file.originalname || 'archive.bin');
  const ext = extOf(original) || '7z';
  if (!SEVENZ_RE.test(original) && !EPUB_OK.test(original) && !PDF_OK.test(original)) {
    await cleanupTmp(file);
    return res.status(400).json({ error: `暂不支持的格式：.${ext}` });
  }

  const sessionId = newId('s');
  const dir = sessionDir(sessionId);
  const srcPath = path.join(dir, `_src.${ext}`);
  const outDir = path.join(dir, 'out');
  await ensureDir(dir);
  await fsp.rename(file.path, srcPath).catch(async () => {
    await fsp.copyFile(file.path, srcPath);
    await fsp.rm(file.path, { force: true });
  });

  try {
    if (/^pdf$/i.test(ext)) {
      // 先识别文字层：文字版按章节秒级入库；混淆字体版复用同书可读版本；扫描版逐页渲染
      let pdfResult = null;
      try { pdfResult = await importPdfNovel(req, srcPath, original); } catch { /* 识别失败 → 照旧渲染成图片 */ }
      if (pdfResult && pdfResult.kind === 'novel') {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        await cleanupTmp(file).catch(() => {});
        return res.json(pdfResult);
      }
      // PDF 不是压缩包，逐页渲染成图片（与网站端 pdf.js 渲染一致）
      await renderPdfToImages(srcPath, outDir);
      if (pdfResult?.kind === 'garbled') {
        await fsp.rm(srcPath, { force: true }).catch(() => {});
        await cleanupSessions();
        return res.json({
          sessionId, files: await scanImages(outDir), meta: null, fields: {},
          notice: '检测到混淆字体 PDF（文字层乱码、视觉正常），书架中未找到同书可读版本，已按图片版导入以保证可读',
        });
      }
    } else {
      await extractWith7z(srcPath, outDir);
      // EPUB 是 zip 但内部有阅读顺序（OPF spine），7z 直接解出来是乱序文件。
      // 这里按 spine 把图片重命名成 0001- 前缀，让后续自然排序 = 书内阅读顺序。
      if (/^epub$/i.test(ext)) await reorderEpubBySpine(outDir);
    }
  } catch (err) {
    await fsp.rm(dir, { recursive: true, force: true });
    return res.status(400).json({ error: `解压失败：${err.message || err}` });
  }

  const files = await scanImages(outDir);
  if (!files.length) {
    await fsp.rm(dir, { recursive: true, force: true });
    return res.status(400).json({ error: '压缩包里没有找到图片' });
  }

  const xmlPath = await findFileRecursive(outDir, /comicinfo\.xml$/i);
  let info = null;
  if (xmlPath) {
    try {
      info = parseComicInfo(await fsp.readFile(xmlPath, 'utf8'));
    } catch {
      info = null;
    }
  }
  // EPUB：解包后 OPF 已被清理，直接从源文件读元数据
  if (!info && /^epub$/i.test(ext)) {
    info = await epubMetaFrom(srcPath).catch(() => null);
  }
  await fsp.rm(srcPath, { force: true });
  await cleanupSessions();

  res.json({
    sessionId,
    files,
    meta: info,
    fields: comicFieldsFromInfo(info) || {},
  });
});

/** 第二步：按前端确认好的分组落盘成章节 */
app.post('/api/import/archive/:sessionId/commit', requireUser, async (req, res) => {
  const dir = sessionDir(req.params.sessionId);
  if (!isSafeSegment(req.params.sessionId) || !fs.existsSync(dir)) {
    return res.status(404).json({ error: '导入会话已失效，请重新选择文件' });
  }
  const body = req.body || {};
  const groups = Array.isArray(body.groups) ? body.groups : [];
  if (!groups.length) return res.status(400).json({ error: '没有要导入的分组' });

  const db = loadDb();
  const t = now();
  let comic = body.comicId ? getComic(body.comicId) : null;
  if (!comic) {
    comic = {
      id: newId('c'),
      title: (body.title || '未命名漫画').trim(),
      author: body.author || '',
      artist: body.artist || '',
      description: body.description || '',
      tags: Array.isArray(body.tags) ? body.tags : [],
      status: 'ongoing',
      direction: body.direction || db.settings.defaultDirection || 'ltr',
      language: body.language || 'zh',
      favorite: false,
      cover: null,
      chapters: [],
      progress: null,
      share: null,
      publisher: body.publisher || '',
      year: body.year || null,
      rating: body.rating || null,
      ageRating: body.ageRating || '',
      comicInfo: body.comicInfo || null,
      ...ownershipFields(req, body),
      createdAt: t,
      updatedAt: t,
    };
    db.comics.unshift(comic);
  }

  const created = [];
  let index = comic.chapters.length;
  for (const g of groups) {
    const chapter = {
      id: newId('ch'),
      title: (g.title || `第 ${index + 1} 话`).trim(),
      number: index + 1,
      pages: [],
      uploadedBy: req.user?.id || comic.createdBy || null,
      createdAt: now(),
    };
    await ensureDir(chapterDir(comic.id, chapter.id));
    for (const rel of g.paths || []) {
      const src = path.join(dir, 'out', rel);
      if (!src.startsWith(path.join(dir, 'out'))) continue;
      if (!fs.existsSync(src)) continue;
      await addImageToChapter(comic, chapter, src, path.basename(rel));
    }
    // 按文件名自然排序，保证页序正确
    chapter.pages.sort((a, b) =>
      String(a.name || a.file).localeCompare(String(b.name || b.file), 'zh', { numeric: true }),
    );
    comic.chapters.push(chapter);
    created.push({ id: chapter.id, title: chapter.title, pageCount: chapter.pages.length });
    index += 1;
  }

  comic.updatedAt = now();
  comic.lastActivityAt = now();
  if (comic.scope === 'community') {
    recordUpload(db, {
      comicId: comic.id, comicTitle: comic.title,
      chapterId: created[0]?.id || null, chapterTitle: created[0]?.title || '', kind: 'pages',
      count: created.reduce((n, c) => n + c.pageCount, 0),
      userId: req.user.id, userName: req.user.name,
    });
  }
  saveDbSoon();
  await fsp.rm(dir, { recursive: true, force: true });
  res.json({ comic: summarize(comic), chapters: created });
});

/* ------------------------------ 从本地目录导入 ------------------------------ */

app.post('/api/import/folder', requireUser, async (req, res) => {
  if (!ALLOW_FS_IMPORT) return res.status(403).json({ error: '服务端目录导入已禁用' });
  const { dir, mode = 'folder', pagesPerChapter = 30, comicId, title } = req.body || {};
  if (!dir || typeof dir !== 'string') return res.status(400).json({ error: '缺少目录路径' });
  if (!fs.existsSync(dir)) return res.status(400).json({ error: '目录不存在' });

  const db = loadDb();
  const t = now();
  let comic = comicId ? getComic(comicId) : null;
  if (!comic) {
    comic = {
      id: newId('c'),
      title: (title || path.basename(dir) || '导入的漫画').trim(),
      author: '',
      artist: '',
      description: '',
      tags: [],
      status: 'ongoing',
      direction: db.settings.defaultDirection || 'ltr',
      language: 'zh',
      favorite: false,
      cover: null,
      chapters: [],
      progress: null,
      share: null,
      ...ownershipFields(req, req.body || {}),
      createdAt: t,
      updatedAt: t,
    };
    db.comics.unshift(comic);
  }

  const groups = [];
  if (mode === 'folder') {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const files = entries.filter((e) => e.isFile() && IMAGE_RE.test(e.name));
    if (files.length) groups.push({ title: null, files: files.map((f) => path.join(dir, f.name)) });
    for (const e of entries.filter((e) => e.isDirectory())) {
      const sub = path.join(dir, e.name);
      const subEntries = await fsp.readdir(sub, { withFileTypes: true }).catch(() => []);
      const subFiles = subEntries.filter((x) => x.isFile() && IMAGE_RE.test(x.name)).map((x) => path.join(sub, x.name));
      if (subFiles.length) groups.push({ title: e.name, files: subFiles });
    }
  } else {
    const walk = async (d) => {
      const out = [];
      const entries = await fsp.readdir(d, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) out.push(...(await walk(p)));
        else if (IMAGE_RE.test(e.name)) out.push(p);
      }
      return out;
    };
    const all = (await walk(dir)).sort((a, b) => a.localeCompare(b, 'zh', { numeric: true }));
    const per = Math.max(1, Number(pagesPerChapter) || 30);
    for (let i = 0; i < all.length; i += per) {
      groups.push({ title: null, files: all.slice(i, i + per) });
    }
  }

  if (!groups.length) return res.status(400).json({ error: '目录中没有找到图片' });

  const created = [];
  let index = comic.chapters.length;
  for (const g of groups) {
    const chapter = {
      id: newId('ch'),
      title: g.title || `第 ${index + 1} 话`,
      number: index + 1,
      pages: [],
      uploadedBy: req.user?.id || comic.createdBy || null,
      createdAt: now(),
    };
    await ensureDir(chapterDir(comic.id, chapter.id));
    for (const src of g.files) {
      const ext = extOf(src);
      const pageId = newId('p');
      const dst = path.join(chapterDir(comic.id, chapter.id), `${pageId}.${ext}`);
      await fsp.copyFile(src, dst).catch(() => {});
      let width = 0;
      let height = 0;
      let hasThumb = false;
      try {
        const buf = await fsp.readFile(dst);
        const m = await metadata(buf);
        if (m) {
          width = m.width;
          height = m.height;
        }
        const thumb = await thumbnail(buf);
        if (thumb) {
          const tdir = path.join(comicDir(comic.id), '_thumbs', chapter.id);
          await ensureDir(tdir);
          await fsp.writeFile(path.join(tdir, `${pageId}.webp`), thumb);
          hasThumb = true;
        }
      } catch {
        /* ignore */
      }
      const st = await fsp.stat(dst).catch(() => null);
      chapter.pages.push({
        id: pageId,
        file: `${pageId}.${ext}`,
        width,
        height,
        size: st?.size || 0,
        hasThumb,
        wide: isSpread(width, height),
        name: path.basename(src),
      });
    }
    comic.chapters.push(chapter);
    created.push({ id: chapter.id, title: chapter.title, pageCount: chapter.pages.length });
    index += 1;
  }

  comic.updatedAt = now();
  saveDbSoon();
  res.json({ comic: summarize(comic), chapters: created });
});

/* ------------------------------ 文件服务 ------------------------------ */

app.get('/api/files/:comicId/:chapterId/:file', assetGuard, async (req, res) => {
  const { comicId, chapterId, file } = req.params;
  if (!isSafeSegment(comicId) || !isSafeSegment(chapterId) || !isSafeSegment(file)) {
    return res.status(400).json({ error: '非法路径' });
  }
  let full = path.join(STORE_DIR, comicId, chapterId, file);
  // 存量兼容：早期小说导入把插图落在 novelDir/_images（即 <id>/_text/_images），
  // 但正文里的 URL 已改成 /api/files/<id>/_images/...（指向 <id>/_images）。
  // 老书插图因此 404「插画不显示」；这里在主路径缺失时回退到 _text 目录下同源路径。
  if (!fs.existsSync(full) && chapterId === '_images') {
    const legacy = path.join(STORE_DIR, comicId, '_text', '_images', file);
    if (fs.existsSync(legacy)) full = legacy;
  }
  if (!fs.existsSync(full)) {
    // 封面文件丢失（导入中断/清理残留）时返回统一占位封面 SVG，
    // 让 <img src> 显示占位图而非浏览器破图图标。正文页仍保留 404。
    if (chapterId === '_cover') {
      const comic = getComic(comicId);
      const title = String(comic?.title || '书').replace(/[<>&"']/g, '').slice(0, 6) || '书';
      let hash = 0;
      for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) | 0;
      const hue = Math.abs(hash) % 360;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="420" viewBox="0 0 300 420"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},32%,32%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},38%,16%)"/></linearGradient></defs><rect width="300" height="420" fill="url(#g)"/><rect x="0" y="0" width="14" height="420" fill="rgba(0,0,0,.25)"/><text x="160" y="230" font-size="150" font-family="sans-serif" fill="rgba(255,255,255,.9)" text-anchor="middle" dominant-baseline="central">${title.slice(0, 1)}</text></svg>`;
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.type('image/svg+xml').send(svg);
    }
    return res.status(404).json({ error: '文件不存在' });
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  // 存量兼容：在线书源早期把混淆字节原样存成 .avif，浏览器打开是破图。
  // 仅对图片扩展名做归一化；字体(.ttf/.otf/.woff)等富文本 EPUB 资源必须原样输出，
  // 否则会被当图片重编码成 .norm.jpg，@font-face 加载失败 → 混淆字体书继续显示乱文。
  const ext = path.extname(file).toLowerCase();
  const FONT_MIME = { '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.eot': 'application/vnd.ms-fontobject' };
  if (FONT_MIME[ext]) {
    res.setHeader('Content-Type', FONT_MIME[ext]);
    return res.sendFile(full);
  }
  // 按需缩略图：书架封面原图动辄 3MB，首屏 10 张就是 7MB。
  // 前端给书架封面加 ?w=360，这里生成并落盘 WebP 缩略图（sharp 不可用时自动回退原图）。
  const wantW = Number(req.query.w || 0);
  if (wantW > 0 && /\.(jpe?g|png|webp|gif|bmp|avif|heif|heic|tiff?)$/i.test(file)) {
    const w = Math.min(1200, Math.max(120, Math.round(wantW)));
    const smallPath = path.join(STORE_DIR, comicId, '_thumbs', chapterId, `${file}.w${w}.webp`);
    try {
      let data = fs.existsSync(smallPath) ? await fsp.readFile(smallPath) : null;
      if (!data) {
        const out = await thumbnail(await fsp.readFile(full), w);
        if (out) {
          await fsp.mkdir(path.dirname(smallPath), { recursive: true });
          await fsp.writeFile(smallPath, out).catch(() => {});
          data = out;
        }
      }
      if (data) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.type('image/webp').send(data);
      }
    } catch { /* 转码失败则继续走原图逻辑 */ }
  }
  if (/\.(jpe?g|png|webp|gif|bmp|avif|heif|heic|tiff?)$/i.test(file)) {
    try {
      if (ext === '.avif' || ext === '.heif' || ext === '.heic' || !looksLikeImage(await fsp.readFile(full).catch(() => Buffer.alloc(0)))) {
        const normPath = path.join(STORE_DIR, comicId, chapterId, `${file}.norm.jpg`);
        if (fs.existsSync(normPath)) return res.type('image/jpeg').sendFile(normPath);
        const buf = await fsp.readFile(full);
        const norm = await normalizeSourceImage(buf, null, { forceJpeg: true });
        await fsp.writeFile(normPath, norm.buf).catch(() => {});
        res.setHeader('Content-Type', norm.mime);
        return res.send(norm.buf);
      }
    } catch { /* 归一化失败则回退原文件 */ }
  }
  res.sendFile(full);
});

app.get('/api/thumbs/:comicId/:chapterId/:file', assetGuard, (req, res) => {
  const { comicId, chapterId, file } = req.params;
  if (!isSafeSegment(comicId) || !isSafeSegment(chapterId) || !isSafeSegment(file)) {
    return res.status(400).json({ error: '非法路径' });
  }
  const full = path.join(STORE_DIR, comicId, '_thumbs', chapterId, file);
  if (!fs.existsSync(full)) return res.status(404).json({ error: '缩略图不存在' });
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(full);
});

/* ------------------------------ 设置与统计 ------------------------------ */

// dirStats 需要递归 stat 整个存储目录（数万文件、十几 GB），每次请求都要 2 秒，
// 曾把书架首屏的 Promise.all 整个拖慢。缓存 30 秒，统计数字短暂滞后可接受。
let statsCache = null;
const STATS_TTL = 30_000;

app.get('/api/stats', async (req, res) => {
  try {
    if (statsCache && Date.now() - statsCache.at < STATS_TTL) return res.json(statsCache.data);
    if (statsCache?.pending) return res.json(await statsCache.pending);
    const pending = (async () => {
      const db = loadDb();
      const pageCount = db.comics.reduce(
        (n, c) => n + (c.chapters || []).reduce((m, ch) => m + (ch.pages?.length || 0), 0),
        0,
      );
      const stats = await dirStats(STORE_DIR);
      return {
        comicCount: db.comics.length,
        chapterCount: db.comics.reduce((n, c) => n + (c.chapters?.length || 0), 0),
        pageCount,
        storageBytes: stats.size,
        storageFiles: stats.files,
        hasSharp,
        archiveEngine: await engineStatus(),
      };
    })();
    statsCache = { at: 0, pending };
    const data = await pending;
    statsCache = { at: Date.now(), data };
    res.json(data);
  } catch {
    statsCache = null;
    res.status(500).json({ error: '统计失败' });
  }
});

app.put('/api/settings', (req, res) => {
  const db = loadDb();
  db.settings = { ...db.settings, ...(req.body || {}) };
  saveDbSoon();
  res.json(db.settings);
});

/* ------------------------------ 账号 / 社区 / 广场 ------------------------------ */

registerSocial(app, {
  summarize,
  uploadSingle: upload.single('file'),
  uploadPlaza: plazaUpload.array('files', 12),
  extOf,
  nanoid,
});

/* 分类 / 排行 / 动态 / 上传记录 / 公告 / 软件下载 / 自动更新 / 合规导入 */
registerDiscovery(app);

/* 在线书源（通用规则化抓取，导入到个人书库） */
registerSources(app);
registerOnline(app, {
  epubChaptersFromDir,
  createNovelComic,
  extractWith7z,
  ensureDir,
});
registerTranslation(app);
registerTranslationModels(app);
registerUniversalSearch(app);
registerImageSearch(app);
registerUpdates(app);
/* 云盘式文件分享：网盘 / 转存 / 订阅更新提醒（v120） */
registerDrive(app, { uploadDrive: driveUpload.array('files', 20) });

/* ------------------------ 可安装应用清单 & 客户端运行时 ------------------------ */

/**
 * 动态生成 PWA 清单。托管环境要求所有请求都带 sharecode，
 * 启动地址、图标与快捷方式必须按当前凭据拼接，
 * 否则「安装为应用 / 桌面软件」启动后会因 403 白屏。
 */
function sendManifest(res, code) {
  const q = code ? `?sharecode=${encodeURIComponent(code)}` : '';
  const icon = (name) => `/icons/${name}${q}`;
  const page = (p) => `${p}${q}`;
  const small = [{ src: icon('icon-192.png'), sizes: '192x192', type: 'image/png' }];
  res
    .type('application/manifest+json')
    .set('Cache-Control', 'no-cache')
    .json({
      id: '/',
      name: '漫画库 ComicVault',
      short_name: '漫画库',
      description: '漫画存储、分话管理、在线阅读、导出与分享',
      lang: 'zh-CN',
      start_url: page('/'),
      scope: '/',
      display: 'standalone',
      background_color: '#0f1115',
      theme_color: '#0f1115',
      orientation: 'any',
      categories: ['entertainment', 'books', 'productivity'],
      icons: [
        { src: icon('icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: icon('icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: icon('icon-maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      shortcuts: [
        { name: '我的书架', short_name: '书架', url: page('/'), icons: small },
        { name: '公共书库', short_name: '书库', url: page('/community'), icons: small },
        { name: '广场', short_name: '广场', url: page('/plaza'), icons: small },
      ],
    });
}

/**
 * 托管网关会消费掉 ?sharecode=，服务端读不到查询参数。
 * 前端因此把凭据同时放进路径（/pwa/<code>/manifest.webmanifest），
 * 保证安装后的启动地址、图标与快捷方式都带码，避免启动白屏。
 */
app.get(/^\/pwa\/([^/]+)\/manifest\.webmanifest$/, (req, res) => {
  let code = '';
  try {
    code = decodeURIComponent(String(req.params[0] || ''));
  } catch {
    /* 非法编码按无凭据处理 */
  }
  sendManifest(res, code);
});

app.get('/manifest.webmanifest', (req, res) => {
  sendManifest(res, typeof req.query.sharecode === 'string' ? req.query.sharecode : '');
});

/** 客户端（网页 / 安装应用 / 桌面软件）读取当前连接的服务端信息 */
app.get('/api/runtime', (_req, res) => {
  // 不回显服务器内部域名与磁盘路径；客户端以自身地址栏为准
  res.json({
    app: 'ComicVault',
    version: APP_VERSION,
    features: {
      pwa: true, desktop: true, community: true, share: true,
      discovery: true, ranking: true, activity: true, announcements: true, software: true,
      webtoon: true, chapterNav: true, shareLanding: true, multiImport: true,
      maintenance: true,
    },
  });
});

// 自动巡检报告（每日两次由守护/云端任务更新），前端与用户可读取最近一次结果
app.get('/api/maintenance/report', (_req, res) => {
  try {
    const f = path.join(process.cwd(), 'data', 'maintenance-report.json');
    if (!fs.existsSync(f)) return res.json({ at: null, summary: '尚无巡检记录', steps: {} });
    res.json(JSON.parse(fs.readFileSync(f, 'utf8')));
  } catch { res.json({ at: null, summary: '巡检报告读取失败', steps: {} }); }
});

/* ------------------------------ 静态资源 & SPA ------------------------------ */

/**
 * 发版脚本把最新安装包复制到 data/installers/，这里挂到 /files/ 供网站直接下载。
 * 放在 dist 之前：同名文件优先取最新成品；不存在的路径回落到 dist/files（旧 APK）。
 * data/ 不进 Git，所以仓库体积不会被几百 MB 安装包撑大。
 */
const installersDir = path.join(DATA_DIR, 'installers');
app.use('/files', express.static(installersDir, {
  index: false, maxAge: '1h', fallthrough: true,
  setHeaders: (res, filePath) => {
    res.setHeader('Accept-Ranges', 'bytes');
    // 安装包一律以附件下载：跨域直链时 <a download> 会被浏览器忽略，
    // 没有这个响应头就会变成「打开一个页面 / 点了没反应」。
    if (/\.(exe|apk|appimage|zip|dmg|msi)$/i.test(filePath)) {
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
    }
  },
}));

const distDir = path.join(ROOT, 'dist');
if (fs.existsSync(distDir)) {
  const indexHtml = path.join(distDir, 'index.html');
  const spa = (req, res) => {
    // 构建产物 base 是 /comic-vault/。同源托管入口若从根路径 / 或裸 /comic-vault
    // 打开，资源路径与 Router basename 都对不上。托管网关会消费掉 ?sharecode=
    // （服务端读不到该参数），所以绝不能用 302 重定向——会丢凭据并造成循环；
    // 改由浏览器端带地址栏里仍存在的 sharecode 跳转，凭据不丢。
    if (!req.path.startsWith('/comic-vault/')) {
      const html = fs.readFileSync(indexHtml, 'utf8');
      /* /s/:token 深链也要带上令牌再落到 /comic-vault/?s=token，否则跳转后
         地址栏只剩 /comic-vault/，分享落地页会判定「分享不存在」。
         URLSearchParams 会保留地址栏里的 sharecode 网关凭据，不会丢。 */
      const inject = "<script>(function(){var m=/^\\/s\\/([^/]+)\\/?$/.exec(location.pathname);"
        + "if(m){var q=new URLSearchParams(location.search);q.set('s',decodeURIComponent(m[1]));"
        + "location.replace('/comic-vault/?'+q.toString()+location.hash);return;}"
        + "location.replace('/comic-vault/'+location.search+location.hash);})();</script>";
      return res.type('html').send(html.replace('</head>', inject + '</head>'));
    }
    res.sendFile(indexHtml);
  };

  // 与 GitHub Pages 保持相同的 /comic-vault/ 子路径，资源与路由完全一致
  app.use('/comic-vault', express.static(distDir, { index: false, maxAge: '1h' }));
  app.get(/^\/comic-vault\/(?!api\/).*/, spa);
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api\/).*/, spa);
}

app.use((err, req, res, next) => {
  console.error('[error]', err?.message || err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: err?.message || '服务器错误' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[comic-vault] 服务已启动: http://localhost:${PORT}`);
  console.log(`[comic-vault] 数据目录: ${DATA_DIR}`);
  if (!hasSharp) console.warn('[comic-vault] 未启用 sharp，缩略图与 PDF 转码将降级');
  cleanupSessions().catch(() => {});
  warmup().then((ok) => {
    console.log(ok ? '[comic-vault] RAR/7z 解压引擎已就绪' : '[comic-vault] RAR/7z 解压引擎不可用');
  });
  // 后台填充公共书库示例漫画，不阻塞服务启动（只执行一次）
  setImmediate(() => {
    ensureSamples().catch((err) => console.error('[discovery] 示例生成失败:', err.message));
  });
  // 后台预热在线源发现页：让用户首次打开在线来源聚合视图即秒开
  setImmediate(() => warmupDiscover());
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try {
      saveDb();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
}
