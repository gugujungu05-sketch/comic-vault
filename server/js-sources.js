/**
 * 在线书源 · JS 脚本引擎（书源脚本从 Ciallo-Reader 项目直接搬移，MIT 许可）。
 *
 * Ciallo 的书源是面向 JS 宿主编写的脚本：脚本里 `class X extends ComicSource`，
 * 依赖宿主提供的全局 API：
 *   - Network.get(url, headers) / Network.post(url, headers, body) → { status, body }
 *   - Network.getCookies(url) / Network.setCookies(url, cookies)（按源隔离的 cookie 罐）
 *   - HtmlDocument(html)：querySelector / querySelectorAll / dispose，节点有 .text 与 .attributes
 *   - Comic / ComicDetails / ImageLoadingConfig：轻量数据构造器
 *   - 源实例上的 saveData(key, value) / loadData(key)：按源持久化的小键值存储
 *
 * 宿主实现原则：脚本在受限 VM 里运行，没有 require / process / fs，
 * 网络只经 Network shim（自动带源站 cookie、超时保护）。
 */
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as cheerio from 'cheerio';
import crypto from 'node:crypto';
import iconv from 'iconv-lite';
import { DATA_DIR } from './store.js';
import { remoteDir, installedMap, setCacheClearer } from './remote-sources.js';

/* MangaFire 源需要动态 VRF token（站点 VM 混淆算法 + Cloudflare），
   由独立桥接模块按需启动无头浏览器生成并磁盘缓存。此处仅在沙箱里暴露一个
   async 方法，源脚本不接触进程/文件系统。 */
const __require = createRequire(import.meta.url);
let _mangaFireVrf = null;
function mangaFireVrf() {
  if (!_mangaFireVrf) {
    try { _mangaFireVrf = __require('./mangafire-vrf.cjs'); }
    catch (e) { console.error('[mangafire] VRF 桥接加载失败:', e.message); _mangaFireVrf = { generate: async () => { throw new Error('VRF 服务不可用'); } }; }
  }
  return _mangaFireVrf;
}

const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'js-sources');
const COOKIE_FILE = path.join(DATA_DIR, 'js-source-cookies.json');
const DATA_FILE = path.join(DATA_DIR, 'js-source-data.json');
/* 书名→标签索引：标签整合时顺带记录，发现/搜索结果缺 tags 时据此回填，
   让「带该标签的书不出现」对不返回 tags 的列表也生效。按源隔离，持久化。 */
const TAG_INDEX_FILE = path.join(DATA_DIR, 'js-source-tag-index.json');
/* 书名→书籍入口（link/cover/author）：与标签索引配套，供「按标签搜同类」本地反查，
   不依赖源站搜索接口（很多源搜索只认书名，用题材词搜不到同类）。 */
const TAG_BOOK_FILE = path.join(DATA_DIR, 'js-source-tag-books.json');
const UA_DEFAULT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36';
const FETCH_TIMEOUT = 30000;

/* ------------------------------ 持久化：cookie 罐 + 源数据 ------------------------------ */

function readJsonMap(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}
function writeJsonMap(file, map) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(map, null, 2));
}
let cookieMap = readJsonMap(COOKIE_FILE);
let dataMap = readJsonMap(DATA_FILE);
let tagIndexMap = readJsonMap(TAG_INDEX_FILE); // { [sourceKey]: { [normalizedTitle]: tags[] } }
let tagBookMap = readJsonMap(TAG_BOOK_FILE);    // { [sourceKey]: { [normalizedTitle]: { link, cover, author } } }
const saveSoon = (file, map) => writeJsonMap(file, map); // 写入量小，直接同步落盘

/** 启动时把 cookie 罐里的 token 同步到对应源的 dataMap：
 *  历史版本所有源共用 dataMap['undefined']，迁移到按源隔离后需要补一次，
 *  避免「Cookie 已登录但源脚本 loadData('token') 为空 → 401」。 */
(function syncCookieTokensOnBoot() {
  let changed = false;
  for (const [ck, cookies] of Object.entries(cookieMap)) {
    if (!ck.startsWith('js:') || !Array.isArray(cookies)) continue;
    const tok = cookies.find((c) => /^(?:token|access_token|user_token)$/i.test(c.name || '') && String(c.value || '').trim());
    if (!tok) continue;
    const key = ck.slice(3);
    const dd = dataMap[key] || (dataMap[key] = {});
    if (dd.token !== String(tok.value).trim()) { dd.token = String(tok.value).trim(); changed = true; }
  }
  if (changed) saveSoon(DATA_FILE, dataMap);
})();

/** 简单书名归一化：去空白/标点、小写（与前端/后端屏蔽归一化一致） */
function normBookKey(t) {
  return String(t || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/** 给某个源记录「书名→标签」及「书名→书籍入口」，供列表回填与本地按标签搜同类 */
function recordTagIndex(sourceKey, items) {
  const bucket = tagIndexMap[sourceKey] || (tagIndexMap[sourceKey] = {});
  const books = tagBookMap[sourceKey] || (tagBookMap[sourceKey] = {});
  let changed = false;
  let bookChanged = false;
  for (const it of items) {
    const k = normBookKey(it.title);
    if (!k) continue;
    const tags = flattenTagsSafe(it.tags);
    if (tags.length && JSON.stringify(bucket[k]) !== JSON.stringify(tags)) {
      bucket[k] = tags;
      changed = true;
    }
    // 记录书籍入口（发现/分类/搜索结果自带 link），供按标签反查同类
    const link = String(it.link || it.url || '').trim();
    if (link) {
      const rec = { link, cover: String(it.cover || ''), author: String(it.author || ''), title: String(it.title || '') };
      if (JSON.stringify(books[k]) !== JSON.stringify(rec)) { books[k] = rec; bookChanged = true; }
    }
  }
  if (changed) saveSoon(TAG_INDEX_FILE, tagIndexMap);
  if (bookChanged) saveSoon(TAG_BOOK_FILE, tagBookMap);
}

/**
 * 本地按标签反查同类：从该源标签索引里找「带指定标签之一」的书，返回其入口 link/cover。
 * 不依赖源站搜索（题材词搜索多数源搜不到），纯本地、无需跳外链。
 * tags 为原始标签文本；命中规则：归一化后完全相等（避免子串误伤）。
 */
export function jsBooksByTags(sourceKey, tags, opts = {}) {
  const wanted = new Set((tags || []).map(normalizeTag).filter(Boolean));
  if (!wanted.size) return [];
  const idx = tagIndexMap[sourceKey] || {};
  const books = tagBookMap[sourceKey] || {};
  const blocked = opts.blocked instanceof Set ? opts.blocked : new Set((opts.blocked || []).map(normalizeTag).filter(Boolean));
  const limit = Math.max(1, Math.min(120, Number(opts.limit) || 60));
  const out = [];
  const seenLink = new Set();
  for (const [titleKey, bookTags] of Object.entries(idx)) {
    const tagSet = new Set((bookTags || []).map(normalizeTag));
    let hit = false;
    for (const w of wanted) if (tagSet.has(w)) { hit = true; break; }
    if (!hit) continue;
    // 屏蔽过滤：任一标签命中屏蔽则跳过
    let isBlocked = false;
    for (const b of blocked) if (b && tagSet.has(b)) { isBlocked = true; break; }
    if (isBlocked) continue;
    const rec = books[titleKey];
    if (!rec || !rec.link || seenLink.has(rec.link)) continue;
    seenLink.add(rec.link);
    out.push({
      title: rec.title || titleKey,
      link: rec.link,
      cover: rec.cover || '',
      author: rec.author || '',
      tags: (bookTags || []).slice(0, 12),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** 标签安全摊平：只保留题材标签，剔除作者/时间/状态等元数据（genreTags 为函数声明，提升可用） */
function flattenTagsSafe(tags) {
  return genreTags(tags);
}

/** 用已记录的索引给列表项回填 tags（仅当该项自身没有 tags 时） */
export function jsTagsIndexApply(sourceKey, items) {
  const bucket = tagIndexMap[sourceKey];
  if (!bucket) return items;
  return items.map((it) => {
    if (it.tags && it.tags.length) return it;
    const indexed = bucket[normBookKey(it.title)];
    return indexed && indexed.length ? { ...it, tags: indexed } : it;
  });
}

function domainOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}
function cookiesFor(key, url) {
  const host = domainOf(url);
  const list = cookieMap[key] || [];
  return list.filter((c) => !c.domain || host.endsWith(String(c.domain).replace(/^\./, '')));
}

/* ------------------------------ HtmlDocument：cheerio 适配 ------------------------------ */

/* CSS id 选择器里的特殊字符转义（#id 中含 . : 等时避免报 invalid selector） */
function cssId(id) {
  return String(id).replace(/([^\w-])/g, '\\$1');
}

class HtmlElement {
  constructor($, el) {
    this.$ = $;
    this.raw = el;
    const node = el ? (el.type === 'root' ? null : el) : null;
    this.attributes = node && node.attribs ? { ...node.attribs } : {};
    this.text = el ? $(el).text() : '';
    this.innerHTML = el ? $(el).html() : '';
    this.id = node && node.attribs ? (node.attribs.id || '') : '';
    this.className = node && node.attribs ? (node.attribs.class || '') : '';
  }
  // Venera 源常用 element.children[0] / firstChild / parentElement
  get children() {
    if (!this.raw) return [];
    return this.$(this.raw).children().toArray().map((e) => new HtmlElement(this.$, e));
  }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { const c = this.children; return c[c.length - 1] || null; }
  get parentElement() {
    if (!this.raw) return null;
    const p = this.$(this.raw).parent().get(0);
    return p && p.type !== 'root' ? new HtmlElement(this.$, p) : null;
  }
  querySelector(sel) {
    const found = this.$(this.raw || ':root').find(sel).first();
    return found.length ? new HtmlElement(this.$, found.get(0)) : null;
  }
  querySelectorAll(sel) {
    return this.$(this.raw || ':root')
      .find(sel)
      .toArray()
      .map((e) => new HtmlElement(this.$, e));
  }
  getElementById(id) {
    const found = this.$(this.raw || ':root').find(`#${cssId(id)}`).first();
    return found.length ? new HtmlElement(this.$, found.get(0)) : null;
  }
  getElementsByClassName(cn) {
    return this.$(this.raw || ':root').find(`.${cssId(cn)}`).toArray().map((e) => new HtmlElement(this.$, e));
  }
  getAttribute(name) {
    const n = this.raw && this.raw.attribs ? this.raw.attribs[String(name)] : undefined;
    return n === undefined ? null : n;
  }
  dispose() { /* cheerio 无需释放 */ }
}

class HtmlDocument {
  constructor(html) {
    this.$ = cheerio.load(String(html || ''));
    this.rootEl = this.$.root().get(0);
  }
  querySelector(sel) {
    const found = this.$(sel).first();
    return found.length ? new HtmlElement(this.$, found.get(0)) : null;
  }
  querySelectorAll(sel) {
    return this.$(sel)
      .toArray()
      .map((e) => new HtmlElement(this.$, e));
  }
  getElementById(id) {
    const found = this.$(`#${cssId(id)}`).first();
    return found.length ? new HtmlElement(this.$, found.get(0)) : null;
  }
  getElementsByClassName(cn) {
    return this.$(`.${cssId(cn)}`).toArray().map((e) => new HtmlElement(this.$, e));
  }
  dispose() { /* noop */ }
}

/* ------------------------------ Network shim ------------------------------ */

/* 书源 HTTP 响应缓存：发现页/详情/章节等 GET 请求重复率高，短时缓存可显著降低卡顿与站点压力。
   只对无请求体的 GET 生效；带 Cookie 的响应分开缓存，避免串号。 */
const HTTP_CACHE = new Map();
// 源站（尤其 woimh 首页可达 11s）重复抓取代价高，延长 GET 缓存到 5 分钟，
// 发现页/搜索/详情二次打开直接命中，显著改善「在线来源加载太慢」。
const HTTP_CACHE_TTL = 5 * 60 * 1000;
function httpCacheKey(url, headers, sourceKey) {
  const ck = Object.entries(headers || {})
    .filter(([k]) => /cookie/i.test(k))
    .map(([k, v]) => `${k}=${v}`).join(';');
  return `${sourceKey}|${url}|${ck}`;
}
/** 清除某源的全部 GET 响应缓存。登录/退出后必须调用，
 *  否则登录前缓存的登录页/未登录内容会在登录态变更后继续命中。 */
function clearHttpCacheForSource(sourceKey) {
  const key = 'js:' + String(sourceKey || '').replace(/^js:/, '');
  for (const k of HTTP_CACHE.keys()) if (k.startsWith(key + '|')) HTTP_CACHE.delete(k);
}

/* ==================== v114 通用镜像网 + 自动选最优线路 ====================
 * 背景：漫画/小说站域名频繁被封迁移（漫蛙 manwaua.cc→manwa.xin 等），书源写死单域名
 * 一旦被封就整体失效，而旧的"健康自愈"只是重试同一死域名，无法真正修复。
 * 方案：每个源可声明多个候选镜像（MIRRORS）。pickBaseFromCandidates 并发探测所有候选，
 * 按响应速度选最快可用者；结果写入 dataMap（每源独立）+ 进程内运行时，TTL 内直接复用，
 * 探测失败的域名自动降权；缓存域名失效时下次调用自动重新探测切换 = "自动使用最优线路/自动修复"。
 * 带粘性：历史最优若仍可用且不是明显更慢（>2倍），保留它，避免线路频繁抖动。 */
const BASE_CACHE_TTL = 30 * 60 * 1000;
const BASE_PROBE_TIMEOUT = 9000;
const baseRuntime = new Map();
async function probeOneBase(base, probePath, headers, rejectPattern) {
  const url = base.replace(/\/+$/, '') + (probePath || '/');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('probe timeout')), BASE_PROBE_TIMEOUT);
  const t0 = Date.now();
  // 探测时用目标域名自己的 Referer，避免防盗链把"用旧域名 Referer 请求新域名"判为非法
  const probeHeaders = { 'User-Agent': UA_DEFAULT, ...(headers || {}) };
  probeHeaders['Referer'] = base.replace(/\/+$/, '') + '/';
  try {
    const r = await fetch(url, {
      method: 'GET', headers: probeHeaders,
      redirect: 'follow', signal: ctrl.signal,
    });
    const ok = r.status > 0 && r.status < 500;
    const body = ok ? await r.text().catch(() => '') : '';
    // rejectPattern：命中说明该域名是防走失页/跳板页/占位页，不是真站点 → 判为不可用
    const rejected = rejectPattern && rejectPattern.test(body.slice(0, 6000));
    return { base, ok: ok && body.length > 40 && !rejected, ms: Date.now() - t0 };
  } catch {
    return { base, ok: false, ms: Date.now() - t0 };
  } finally { clearTimeout(timer); }
}
/** 并发探测候选域名，返回最快可用者（字符串）。全挂时按首次缓存/首候选兜底。 */
async function pickBaseFromCandidates(sourceKey, candidates, opts = {}) {
  const list = [...new Set((candidates || []).map((c) => String(c || '').replace(/\/+$/, '')).filter((c) => /^https?:\/\//i.test(c)))];
  if (!list.length) return '';
  const state = baseRuntime.get(sourceKey) || { best: '', at: 0, failAt: {} };
  if (state.best && Date.now() - state.at < BASE_CACHE_TTL && !state.failAt[state.best]) return state.best;
  const probePath = opts.probePath || '/';
  const headers = opts.headers || {};
  let rejectPattern = null;
  if (opts.rejectPattern) {
    try { rejectPattern = opts.rejectPattern instanceof RegExp ? opts.rejectPattern : new RegExp(opts.rejectPattern, 'i'); }
    catch { rejectPattern = null; }
  }
  const results = await Promise.all(list.map((b) => probeOneBase(b, probePath, headers, rejectPattern)));
  const usable = results.filter((r) => r.ok).sort((a, b) => a.ms - b.ms);
  if (!usable.length) {
    state.best = ''; state.at = 0;
    baseRuntime.set(sourceKey, state);
    return list[0];
  }
  let best = usable[0].base;
  if (state.best) {
    const cur = usable.find((r) => r.base === state.best);
    if (cur && cur.ms <= usable[0].ms * 2) best = state.best;
  }
  state.best = best; state.at = Date.now(); state.failAt = {};
  for (const r of results) if (!r.ok) state.failAt[r.base] = Date.now();
  baseRuntime.set(sourceKey, state);
  try {
    const m = dataMap[sourceKey] || (dataMap[sourceKey] = {});
    m._bestBase = best; m._bestBaseAt = Date.now();
    saveSoon(DATA_FILE, dataMap);
  } catch { /* 忽略落盘失败 */ }
  return best;
}
/** 让源脚本强制把某域名标记为失效，下次 pickBase 立即重探切换。 */
function markBaseFailed(sourceKey, base) {
  const state = baseRuntime.get(sourceKey) || { best: '', at: 0, failAt: {} };
  if (base) state.failAt[base] = Date.now();
  if (state.best === base) { state.best = ''; state.at = 0; }
  baseRuntime.set(sourceKey, state);
  // 关键：清掉持久化的 _base 缓存，让惰性 resolveBase 下次强制重探（否则会一直用失效域名）
  try {
    const bare = String(sourceKey).replace(/^js:/, '');
    const m = dataMap[bare];
    if (m) { delete m._base; m._needProbe = Date.now(); saveSoon(DATA_FILE, dataMap); }
  } catch { /* 忽略 */ }
}

async function httpRequest(method, url, headers = {}, body = undefined, sourceKey = '') {
  /* Venera 的 Network.get/post 允许相对 URL（宿主会按源 baseUrl 解析），
     之前直接 fetch 相对路径会报 "Failed to parse URL from xxx"（如 manhuaren 的 loadEp）。 */
  if (url && !/^https?:\/\//i.test(String(url))) {
    try {
      const src = getJsSource(sourceKey);
      if (src?.baseUrl) url = new URL(String(url), src.baseUrl).toString();
    } catch { /* 解析失败则保留原值由 fetch 报错 */ }
  }
  /* 请求头提前准备：尤其 Cookie 必须在算缓存 key 之前注入。
     历史 bug：缓存 key 用原始 headers（无 Cookie）计算，导致未登录时缓存的登录页
     在登录后 5 分钟内仍被命中 → 漫蛙等源「同步书架 0 本」。现在 head 带真实 Cookie 后再算 key。 */
  const cookie = cookiesFor(sourceKey, url)
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
  const head = { 'User-Agent': UA_DEFAULT, ...headers };
  if (cookie && !Object.keys(head).some((k) => k.toLowerCase() === 'cookie')) head.Cookie = cookie;
  /* GET 命中缓存直接返回（复制对象，避免调用方改写污染缓存） */
  const cacheable = (!method || method.toUpperCase() === 'GET') && body == null;
  const ckey = cacheable ? httpCacheKey(url, head, sourceKey) : '';
  if (cacheable) {
    const hit = HTTP_CACHE.get(ckey);
    if (hit && Date.now() - hit.t < HTTP_CACHE_TTL) return { ...hit.v };
  }
  let payload;
  if (body !== undefined && body !== null) {
    if (typeof body === 'string') payload = body;
    else if (Buffer.isBuffer(body)) payload = body;
    /* Venera 源常用 Convert.encodeUtf8(json) 传 Uint8Array/ArrayBuffer：
       之前落入 new URLSearchParams(body) 会报 ERR_INVALID_TUPLE，
       导致 comic_walker / rehanman_manhuajia / rumanhua_multi 等源全部搜索失败。 */
    else if (ArrayBuffer.isView(body)) payload = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    else if (body instanceof ArrayBuffer) payload = Buffer.from(body);
    else {
      const ct = Object.keys(head).find((k) => k.toLowerCase() === 'content-type') || '';
      payload = /json/i.test(ct) ? JSON.stringify(body) : new URLSearchParams(body).toString();
      if (!ct) head['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  }
  /* 自愈：瞬时网络错误（连接重置/DNS抖动/连接中断）自动重试一次；
     请求超时不重试，避免等待翻倍。站点偶发抖动占失效场景的大头。 */
  const attempts = 2;
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('请求超时')), FETCH_TIMEOUT);
    try {
      const res = await fetch(url, { method, headers: head, body: payload, redirect: 'follow', signal: ctrl.signal });
      const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      for (const raw of setCookies) {
        const [pair] = raw.split(';');
        const eq = pair.indexOf('=');
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        const dmatch = raw.match(/domain=([^;]+)/i);
        const list = cookieMap[sourceKey] || (cookieMap[sourceKey] = []);
        const item = { name, value, domain: dmatch ? dmatch[1].trim() : domainOf(url) };
        const i = list.findIndex((c) => c.name === name && (c.domain || domainOf(url)).replace(/^\./, '') === item.domain.replace(/^\./, ''));
        if (i >= 0) list[i] = item; else list.push(item);
      }
      if (setCookies.length) saveSoon(COOKIE_FILE, cookieMap);
      const buf = await res.arrayBuffer();
      const bytes = Buffer.from(buf);
      // bytes 供需要按指定编码解码的源使用（如拷贝轻小说 GBK 正文 txt）；
      // body 仍是 utf8 字符串，保持对所有现有源的行为不变。
      const out = {
        status: res.status,
        body: bytes.toString('utf8'),
        bytes: new Uint8Array(bytes),
        url: res.url || url,
        contentType: res.headers.get('content-type') || '',
      };
      if (cacheable && res.status >= 200 && res.status < 400) {
        HTTP_CACHE.set(ckey, { t: Date.now(), v: { ...out } });
        if (HTTP_CACHE.size > 300) {
          const t = Date.now();
          for (const [k, x] of HTTP_CACHE) if (t - x.t > HTTP_CACHE_TTL) HTTP_CACHE.delete(k);
        }
      }
      return out;
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      // 只对真正的网络层错误重试；超时（我们主动 abort）不重试。
      const transient = /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket hang|terminated|network/i.test(msg);
      if (attempt + 1 < attempts && transient) {
        await new Promise((r) => setTimeout(r, 400 + Math.random() * 400));
        continue;
      }
      break;
    } finally {
      clearTimeout(timer);
    }
  }
  /* 网络失败时若有过期缓存，降级返回旧内容，避免因单点抖动导致整页卡死 */
  if (cacheable) {
    const stale = HTTP_CACHE.get(ckey);
    if (stale) return { ...stale.v };
  }
  throw lastErr;
}

/* ------------------------------ Convert：Ciallo 宿主提供的同步编解码工具 ------------------------------ */
/** 把脚本传入的字节兼容形态统一成 Buffer */
function cvBytes(v) {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (Array.isArray(v)) return Buffer.from(v);
  if (v instanceof ArrayBuffer) return Buffer.from(new Uint8Array(v));
  if (typeof v === 'string') return Buffer.from(v, 'binary');
  return Buffer.alloc(0);
}
const Convert = {
  encodeUtf8: (s) => new Uint8Array(Buffer.from(String(s ?? ''), 'utf8')),
  decodeUtf8: (v) => cvBytes(v).toString('utf8'),
  /* Venera 源用的 hexEncode：把字节/字符串编码为小写十六进制字符串。 */
  hexEncode: (v) => cvBytes(v).toString('hex'),
  hexDecode: (s) => new Uint8Array(Buffer.from(String(s ?? ''), 'hex')),
  encodeGbk: (s) => new Uint8Array(iconv.encode(String(s ?? ''), 'gbk')),
  decodeGbk: (v) => iconv.decode(cvBytes(v), 'gbk'),
  encodeBase64: (v) => cvBytes(v).toString('base64'),
  decodeBase64: (v) => new Uint8Array(Buffer.from(String(v ?? ''), 'base64')),
  md5: (v) => crypto.createHash('md5').update(cvBytes(v)).digest('hex'),
  sha1: (v) => crypto.createHash('sha1').update(cvBytes(v)).digest('hex'),
  sha256: (v) => crypto.createHash('sha256').update(cvBytes(v)).digest('hex'),
  /* HMAC 摘要（拷贝/热辣等国内源的请求签名依赖；algo 默认 sha256）。
     key/message 都走 cvBytes，兼容 Uint8Array / Buffer / 字符串。 */
  hmacString: (key, msg, algo) => {
    try {
      const alg = String(algo || 'sha256').toLowerCase();
      return crypto.createHmac(alg, cvBytes(key)).update(cvBytes(msg)).digest('hex');
    } catch { return ''; }
  },
  decryptAesCbc: (value, key, iv) => {
    try {
      const decipher = crypto.createDecipheriv('aes-128-cbc', cvBytes(key), cvBytes(iv));
      const out = Buffer.concat([decipher.update(cvBytes(value)), decipher.final()]);
      return new Uint8Array(out);
    } catch {
      return new Uint8Array(0);
    }
  },
  decryptAesEcb: (value, key) => {
    try {
      const decipher = crypto.createDecipheriv('aes-128-ecb', cvBytes(key), null);
      return new Uint8Array(Buffer.concat([decipher.update(cvBytes(value)), decipher.final()]));
    } catch { return new Uint8Array(0); }
  },
};

/* ------------------------------ 源加载 ------------------------------ */

function buildSandbox(sourceKey) {
  const jarApi = {
    async get(url) { return cookiesFor(sourceKey, url); },
    setCookies(url, cookies) {
      const list = cookieMap[sourceKey] || (cookieMap[sourceKey] = []);
      for (const c of cookies || []) {
        const i = list.findIndex((x) => x.name === c.name);
        if (i >= 0) list[i] = { name: c.name, value: c.value, domain: c.domain || domainOf(url) };
        else list.push({ name: c.name, value: c.value, domain: c.domain || domainOf(url) });
      }
      saveSoon(COOKIE_FILE, cookieMap);
    },
  };
  /* Venera 源用 fetchBytes(method,url,headers) 拿二进制（hitomi 等），返回 {status, body:Uint8Array}。
     与 Ciallo 源用的 Network.get 分开，避免 body 解码方式冲突。 */
  const fetchBytes = async (method, url, headers) => {
    const r = await httpRequest(String(method || 'GET').toUpperCase(), String(url || ''), headers || {}, undefined, sourceKey);
    return { status: r.status, url: r.url, body: r.bytes, bytes: r.bytes };
  };
  /* Web Fetch 兼容层：部分 Venera 源（manga_dex/jm 等）直接调用全局 fetch 并 .json()/.text()。
     基于 httpRequest，保证与源站 cookie 罐 / 缓存 / 自愈重试一致。 */
  const webFetch = async (url, opts = {}) => {
    const o = opts || {};
    const method = String(o.method || 'GET').toUpperCase();
    const r = await httpRequest(method, String(url || ''), o.headers || {}, o.body, sourceKey);
    const mk = () => ({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      url: r.url,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? (r.contentType || '') : null) },
      text: async () => r.body,
      json: async () => JSON.parse(r.body),
      arrayBuffer: async () => r.bytes ? r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) : new ArrayBuffer(0),
    });
    return mk();
  };
  /* Venera 源的简易 KV：loadData/saveData 由 ComicSource 提供，但部分源独立用 localStorage。 */
  const storage = {
    getItem: (k) => { const m = dataMap['__localStorage__'] || (dataMap['__localStorage__'] = {}); return Object.prototype.hasOwnProperty.call(m, k) ? String(m[k]) : null; },
    setItem: (k, v) => { const m = dataMap['__localStorage__'] || (dataMap['__localStorage__'] = {}); m[k] = String(v); saveSoon(DATA_FILE, dataMap); },
    removeItem: (k) => { const m = dataMap['__localStorage__'] || (dataMap['__localStorage__'] = {}); delete m[k]; saveSoon(DATA_FILE, dataMap); },
    clear: () => { dataMap['__localStorage__'] = {}; saveSoon(DATA_FILE, dataMap); },
  };

  const sandbox = {
    fetch: webFetch,
    localStorage: storage,
    atob: (s) => Buffer.from(String(s || ''), 'base64').toString('binary'),
    btoa: (s) => Buffer.from(String(s || ''), 'binary').toString('base64'),
    XMLHttpRequest: undefined,
    Network: {
      get: (url, headers) => httpRequest('GET', url, headers, undefined, sourceKey),
      post: (url, headers, body) => httpRequest('POST', url, headers, body, sourceKey),
      fetchBytes,
      /* Venera 系源（漫蛙等）用的通用请求：method/url/headers/payload。 */
      sendRequest: (method, url, headers, payload) => {
        const m = String(method || 'GET').toUpperCase();
        const body = (payload === undefined || payload === null) ? undefined : payload;
        return httpRequest(m, String(url || ''), headers || {}, body, sourceKey);
      },
      getCookies: jarApi.get,
      setCookies: jarApi.setCookies,
      /* v114 通用镜像选路：并发探测候选域名，选最快可用者，自动缓存/失效切换。 */
      pickBase: (candidates, opts) => pickBaseFromCandidates(sourceKey, candidates, opts),
      markBaseFailed: (base) => markBaseFailed(sourceKey, base),
    },
    HtmlDocument,
    Convert,
    /** Ciallo 宿主的通用同步消息桥：脚本用它发 HTTP（pufei 等源依赖）。
     *  仅支持这里用到的 http GET，返回宿主结构化结果 {status,body,url,ok}。 */
    sendMessage: async (msg) => {
      if (msg && msg.method === 'http') {
        const r = await httpRequest(String(msg.http_method || 'GET').toUpperCase(), String(msg.url || ''), msg.headers || {});
        return { status: r.status, body: r.body, url: r.url, ok: r.status >= 200 && r.status < 300 };
      }
      return { error: 'unsupported sendMessage method' };
    },
    Comic: function Comic(o) { return o || {}; },
    ComicDetails: function ComicDetails(o) { return o || {}; },
    ImageLoadingConfig: function ImageLoadingConfig(o) { return o || {}; },
    /** MangaFire 专用：生成带 vrf 的 API 路径。返回形如 /api/titles?...&vrf=... */
    MangaFireVrf: {
      generate: (action, value, page) => mangaFireVrf().generate(action, value, page),
    },
    setTimeout, clearTimeout, setInterval: undefined, clearInterval: undefined,
    /* Venera 系源用来生成设备指纹/盐值：randomInt(min,max) 闭区间整数。 */
    randomInt: (min, max) => {
      const lo = Math.ceil(Number(min) || 0), hi = Math.floor(Number(max) || 0);
      return lo + Math.floor(Math.random() * (hi - lo + 1));
    },
    /* Venera 系源（哔咔 picacg 等）用的 UUID v4 生成器。 */
    createUuid: () => {
      const hex = '0123456789abcdef';
      let s = '';
      for (let i = 0; i < 32; i++) s += hex[Math.floor(Math.random() * 16)];
      return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
    },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    /* Venera 源兼容层：UI 提示 / 日志 / 全局 log()。服务端无界面，showMessage 只记日志；
       showInputDialog 返回 null（需要交互登录的源在服务端会走现有 cookies 注入路径）。 */
    UI: {
      showMessage: (msg) => { console.log('[源提示]', sourceKey, String(msg)); },
      showInputDialog: async () => null,
      showConfirmDialog: async () => false,
      toast: (msg) => { console.log('[源提示]', sourceKey, String(msg)); },
    },
    log: (level, ...args) => { console.log(`[源:${sourceKey}:${level}]`, ...args); },
    /* Venera 全局 APP：部分源（如 manga_dex）用它决定标题语言/平台 */
    APP: { locale: 'zh_CN', language: 'zh_CN', platform: 'android', version: '1.4.0', isAndroid: true },
    JSON, Math, Date, URL, URLSearchParams, Number, String, Array, Object, Map, Set, RegExp,
    Error, TypeError, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
    Uint8Array, Promise, Symbol, Boolean,
  };
  return sandbox;
}

/** 版本号安全读取与比较（源角本版本可能是 "1.6.7" / "1.0.6.fix" / "2.33.36" 等）。 */
function safeVer(v) { return String(v == null ? '' : v); }
function cmpVersion(a, b) {
  const pa = String(a).split(/[.\-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.\-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/** 每个脚本一个 VM 上下文（脚本间完全隔离），实例化其中 extends ComicSource 的类 */
const loaded = new Map(); // key -> { source, script, version }

export function loadJsSources() {
  loaded.clear();
  // v115：先加载本地内置源，再加载远程来源库订阅的源（同 key 时远程覆盖——用户装新版就是为替换旧源）
  const files = [];
  if (fs.existsSync(SRC_DIR)) {
    for (const name of fs.readdirSync(SRC_DIR).filter((f) => f.endsWith('.js'))) {
      files.push({ file: path.join(SRC_DIR, name), name, remote: false });
    }
  }
  try {
    const rdir = remoteDir();
    if (fs.existsSync(rdir)) {
      for (const name of fs.readdirSync(rdir).filter((f) => f.endsWith('.js'))) {
        files.push({ file: path.join(rdir, name), name, remote: true });
      }
    }
  } catch { /* 远程目录不可用忽略 */ }
  for (const { file, name, remote } of files) {
    const code = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const classNameMatch = code.match(/class\s+([A-Za-z_$][\w$]*)\s+extends\s+ComicSource/);
    if (!classNameMatch) continue;
    const className = classNameMatch[1];
    const probe = new vm.Script('class ComicSource {}\n' + code + `\n;${className};`);
    let ctor;
    try {
      const sandbox = buildSandbox('__probe__');
      vm.createContext(sandbox);
      ctor = probe.runInContext(sandbox);
    } catch (err) {
      console.error('[js-sources] 脚本加载失败:', name, err.message);
      continue;
    }
    try {
      const sandbox = buildSandbox(`js:${ctor.key || name.replace(/\.js$/, '')}`);
      sandbox.ComicSource = class ComicSource {
        /** v114：从候选镜像里并发探测选最快可用域名；缓存+失效自动切换。源脚本用 this.pickBase(this.MIRRORS)。 */
        pickBase(candidates, opts) {
          const key = 'js:' + (this.key || '__probe__');
          return pickBaseFromCandidates(key, candidates, opts);
        }
        markBaseFailed(base) { markBaseFailed('js:' + (this.key || '__probe__'), base); }
        /* 关键修复：key 是源脚本的实例字段（如 key = "copy_manga"），ctor.key 为 undefined。
           旧实现用 ctor.key 导致所有源的 saveData/loadData 共用 dataMap['undefined']，
           登录 Token / 设备指纹跨源串台，重启后互相覆盖、同步书架 401。 */
        _dataKey() { return String(this?.key || ctor.key || name.replace(/\.js$/, '')); }
        saveData(k, v) {
          const dk = this._dataKey();
          const m = dataMap[dk] || (dataMap[dk] = {});
          m[k] = v;
          saveSoon(DATA_FILE, dataMap);
        }
        loadData(k) {
          const m = dataMap[this._dataKey()] || {};
          return m[k] === undefined ? null : m[k];
        }
        deleteData(k) {
          const dk = this._dataKey();
          const m = dataMap[dk] || (dataMap[dk] = {});
          delete m[k];
          saveSoon(DATA_FILE, dataMap);
        }
        /* Venera 源的设置读取：本项目无逐源设置 UI，回退到 loadData，
           若用户手工存过同名 data 也会生效；没有则读源 settings 声明的默认值
           （否则 base_url 这类关键设置读到 null，源直接挂掉——哔咔修复项）。 */
        loadSetting(k) {
          const m = dataMap[this._dataKey()] || {};
          if (m[k] !== undefined && m[k] !== null) return m[k];
          // settings 是实例字段：优先取 default；select 类型无 default 时取第一项 value
          // （如 jm 的 apiDomain：之前返回 null 导致 baseUrl 变成 undefined，整源搜索挂掉）
          const st = this?.settings?.[k] ?? ctor.settings?.[k];
          if (st && st.default !== undefined && st.default !== null) return st.default;
          if (st && Array.isArray(st.options) && st.options.length) return st.options[0].value;
          return null;
        }
      };
      vm.createContext(sandbox);
      const script = new vm.Script(code + `\n;new ${className}();`);
      const source = script.runInContext(sandbox);
      // v118：Venera 系源在 init() 里初始化 headers / fetchJson / 登录态等。
      // Ciallo 宿主原本不调用 init，导致 manwaba/zaimanhua/copy_manga 等一半远程源直接报错。
      // 采用「懒初始化」：不在加载时执行（部分源 init 内部有 fire-and-forget 的异步抛错，
      // 会崩掉整个服务），而在首次操作时经 Promise.resolve().then 调用，任何同步/异步异常
      // 都转成 rejected 并被 catch，绝不外泄。用 __inited 保证只执行一次。
      try {
        source.__inited = false;
        source.__initPromise = Promise.resolve().then(async () => {
          if (source.__inited || typeof source.init !== 'function') return;
          source.__inited = true;
          try { await source.init(); }
          catch (e) { console.error('[js-sources] init 失败:', source.key, e?.message || e); }
        }).catch((e) => { console.error('[js-sources] init 外层失败:', source.key, e?.message || e); });
      } catch { /* 忽略 */ }
      // v115：标记远程来源库来源，便于前端显示"来自哪个库"及一键更新
      try { source.__remote = remote ? (installedMap()[name.replace(/\.js$/, '')]?.repoId || 'remote') : null; } catch { /* 忽略 */ }
      /* v125：同 key 时「版本高者优先」，而非简单远程覆盖内置。
         旧逻辑按文件名顺序加载（内置先、远程后），远程旧版会覆盖内置已修复的新版，
         导致用户装了新版内置源却仍跑旧代码。现比较版本：新源版本更高才覆盖；
         版本相同则保留先加载的（内置优先，保证 data/ 运行时目录丢失时仍用内置新版）。 */
      const prev = loaded.get(source.key);
      if (prev) {
        const pv = cmpVersion(safeVer(prev.source.version), safeVer(source.version));
        if (pv >= 0) continue; // 已有版本 >= 新源版本，保留已有（同版本内置优先）
      }
      loaded.set(source.key, { source, sandbox, name, remote });
    } catch (err) {
      console.error('[js-sources] 实例化失败:', name, err.message);
    }
  }
  return allJsSources();
}

export function allJsSources() {
  const out = [];
  for (const { source, remote } of loaded.values()) {
    // Venera 源的某些字段是 getter，可能依赖沙箱缺失的对象（如 baseUrl→undefined.NaN）。
    // 逐个安全读取，避免单个源拖垮整个列表。
    const safe = (fn, fallback = '') => { try { return fn(); } catch { return fallback; } };
    out.push({
      id: `js:${safe(() => source.key)}`,
      name: safe(() => source.name) || '未命名源',
      baseUrl: safe(() => source.baseUrl),
      version: safe(() => source.version),
      mediaType: safe(() => source.mediaType) === 'novel' ? 'novel' : 'comic',
      kind: 'js',
      builtin: !remote,
      remote: !!remote,
    });
  }
  return out;
}

/** v115：更新远程源后重新加载（清 loaded，重建）。返回最新源数量。 */
export function reloadJsSources() {
  clearHttpCacheAll();
  loadJsSources();
  return allJsSources().length;
}
function clearHttpCacheAll() { try { HTTP_CACHE.clear(); } catch { /* 忽略 */ } }

export function getJsSource(idOrKey) {
  const key = String(idOrKey || '').replace(/^js:/, '');
  return loaded.get(key)?.source || null;
}

/** v118：等待源的 init() 完成（Venera 系源在 init 里初始化 headers/fetchJson/登录态）。
 *  加载时已启动 init，这里只 await 缓存的 Promise，重复调用无副作用。 */
async function ensureInit(source) {
  if (!source) return;
  try { if (source.__initPromise && typeof source.__initPromise.then === 'function') await source.__initPromise; } catch { /* init 失败不阻断，让操作自行报错 */ }
}

/* ------------------------------ 面向路由的高层操作 ------------------------------ */

function headersOf(config) {
  // onImageLoad/onThumbnailLoad 返回 ImageLoadingConfig({url, headers}) 或 {headers}
  return (config && config.headers) || {};
}

/** 搜索：返回统一结构 { title, link, cover, author?, latestChapter? } */
export async function jsSearch(source, keyword, page = 1) {
  await ensureInit(source);
  let out;
  if (typeof source.search?.load === 'function') {
    out = await source.search.load(keyword, [], page);
  } else if (typeof source.search?.loadNext === 'function') {
    // Venera 允许源只实现 loadNext（如 ehentai）：用 optionList 的默认值构造 options
    const opts = (source.search.optionList || []).map((o) => {
      if (o.default !== undefined) return typeof o.default === 'string' ? o.default : JSON.stringify(o.default);
      if (o.type === 'multi-select') return '[]';
      return null;
    });
    out = await source.search.loadNext(keyword, opts, page > 1 ? String(page) : null);
  } else {
    throw new Error('该源未实现搜索接口');
  }
  const comics = Array.isArray(out) ? out : out?.comics || [];
  return comics.map((c) => ({
    title: c.title || '',
    link: String(c.id || ''),
    cover: c.cover || '',
    author: c.author || '',
    latestChapter: c.latestChapter || null,
    tags: Array.isArray(c.tags) ? c.tags.map(String)
      : (c.tags && typeof c.tags === 'object' ? Object.values(c.tags).flat().map(String) : []),
  }));
}

/** 章节按标题话数升序排列。
 *  部分源详情页把第 1 话置顶、其余倒序（如 rawkuma 的 Odaroku：1,8,7,6…），
 *  框架层按 HTML 出现顺序输出就会乱序。
 *  为安全起见，仅当「所有标题都能解析出唯一数字」且「当前确实非升序」时才排序：
 *  分卷、番外、无数字标题等保持源站原顺序。 */
function sortChaptersByNumber(chapters) {
  if (!Array.isArray(chapters) || chapters.length < 2) return chapters;
  const keys = chapters.map((c) => {
    const m = String(c && c.title || "").match(/\d+(?:\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  });
  if (keys.some((k) => k === null)) return chapters;          // 有标题无数字 → 保持源站顺序
  if (new Set(keys).size !== keys.length) return chapters;    // 数字重复（分卷/重话） → 保持源站顺序
  let needSort = false;
  for (let i = 1; i < keys.length; i++) {
    if (keys[i] < keys[i - 1]) { needSort = true; break; }
  }
  if (!needSort) return chapters;                             // 已升序 → 不改动
  return chapters
    .map((c, i) => ({ c, k: keys[i], i }))
    .sort((a, b) => a.k - b.k || a.i - b.i)                   // 稳定排序
    .map((x) => x.c);
}

/** 详情：ComicDetails → {title, cover, url, chapters:[{title,url}], author, description, tags} */
export async function jsComicDetail(source, bookId) {
  await ensureInit(source);
  const info = await source.comic.loadInfo(bookId);
  const chaptersMap = info.chapters && typeof info.chapters === 'object' ? info.chapters : null;
  const tagsObj = info.tags && !Array.isArray(info.tags) ? info.tags : null;
  const author = info.author || (tagsObj && Array.isArray(tagsObj['作者']) ? tagsObj['作者'][0] : '') || '';
  const title = info.title || '';
  // 只保留真正的题材标签：作者/状态/更新时间/书名等元数据不算标签（用户反馈"标签里怎么有时间作者书名"）
  let tags = genreTags(info.tags);
  // 详情页兜底：多数源的 loadInfo 不给 tags，但发现/搜索页已把该书的真实标签
  // 记进 tag-index（书名归一化→标签）。这里回填，保证点开书能显示原网站全部标签。
  if (!tags.length && source && source.key) {
    const indexed = (tagIndexMap[source.key] || {})[normBookKey(title)];
    if (indexed && indexed.length) tags = genreTags(indexed.map(String));
  }
  // 二次剔除：部分源（爱漫画等）把「作者名 / 状态 / 日期 / 书名」直接平铺进 tags 数组，
  // 其中作者名/书名无元数据前缀，只能靠与详情里的 author/title 精确比对来排除。
  // 仅做归一化后「完全相等」的排除，避免误伤恰好同名的真实题材。
  const authorKey = normalizeTag(author);
  const titleKey = normalizeTag(title);
  if (authorKey || titleKey) {
    tags = tags.filter((t) => {
      const k = normalizeTag(t);
      if (authorKey && k === authorKey) return false;
      if (titleKey && k === titleKey) return false;
      return true;
    });
  }
  // Venera 源的 chapters 有两种形态：
  //   1) 单层 Map/对象：chapterUrl -> chapterTitle（如 baihehui）
  //   2) 两层 Map/对象：groupName -> Map<chapterUrl, chapterTitle>（如 manga_dex / manhuaren）
  // 之前 Object.entries(Map) 恒为空；只展一层又会把内层 Map 当标题、分组名当 URL（[object Map] / 404）。
  const entriesOf = (v) => {
    if (!v || typeof v !== 'object') return null;
    if (v instanceof Map || typeof v.entries === 'function') return [...v.entries()];
    return Object.entries(v);
  };
  let chapterPairs = null;
  if (chaptersMap) {
    chapterPairs = [];
    for (const [key, val] of (entriesOf(chaptersMap) || [])) {
      const nested = val && typeof val === 'object' ? entriesOf(val) : null;
      if (nested && nested.length) {
        for (const [p, t] of nested) chapterPairs.push([String(p), String(t ?? '')]);
      } else {
        chapterPairs.push([String(key), String(val ?? '')]);
      }
    }
  }
  return {
    title,
    cover: info.cover || '',
    url: info.url || '',
    author,
    description: info.description || '',
    tags,
    kind: info.mediaType === 'novel' || source.mediaType === 'novel' ? 'novel' : 'comic',
    chapters: chapterPairs
      ? sortChaptersByNumber(chapterPairs.map(([p, t], i) => ({ title: String(t || `第 ${i + 1} 话`), url: String(p) })))
      : null, // null = 小说整本（EPUB）下载
  };
}

/** 某一话的图片地址列表（在线阅读 / 导入共用） */
export async function jsChapterImages(source, bookId, chapterPath) {
  await ensureInit(source);
  const r = await source.comic.loadEp(bookId, chapterPath);
  const images = Array.isArray(r) ? r : r?.images || [];
  if (!images.length) throw new Error('这一话没有解析到图片');
  const cfg = source.comic.onImageLoad ? headersOf(source.comic.onImageLoad(images[0])) : {};
  return { images: images.map(String), headers: cfg, decode: jsImageDecode(source) };
}

/** 图片下载所需的请求头（防盗链 Referer 等） */
export function jsImageHeaders(source, url) {
  try {
    if (source.comic?.onImageLoad) return headersOf(source.comic.onImageLoad(url));
  } catch { /* 源脚本异常时不拦截 */ }
  return {};
}

/** 书源声明的图片字节解码方案（如爱漫画 sub=47 xor=171），供后端还原混淆图片 */
export function jsImageDecode(source) {
  try {
    const d = source?.imageDecode;
    if (!d) return null;
    // AES-CBC 方案（漫蛙等）：{ aes: { key, iv } }
    if (d.aes && d.aes.key) return { aes: { key: String(d.aes.key), iv: d.aes.iv ? String(d.aes.iv) : String(d.aes.key) } };
    if (Number.isFinite(Number(d.sub)) && Number.isFinite(Number(d.xor))) {
      return { sub: Number(d.sub), xor: Number(d.xor) };
    }
  } catch { /* 源脚本异常时不拦截 */ }
  return null;
}

/** 小说整本 EPUB 下载信息 */
export async function jsNovelDownload(source, bookId) {
  if (!source.comic.downloadBook) return null;
  const d = await source.comic.downloadBook(bookId);
  return d && (d.url || d.textNovel) ? d : null;
}

/** 发现页：返回书源的 explore 分类列表；load(tabIndex, page) 取某一分类的漫画列表。
 *  同时把源声明的 category（原站题材分类，本供抽奖机使用）并入 tabs，让发现页也支持原站筛选。 */
export function jsDiscoverTabs(source) {
  const ex = source.explore || source.discover || [];
  const tabs = Array.isArray(ex) ? ex.map((e, i) => ({ index: i, title: e.title || `分类 ${i + 1}`, type: e.type || '' })) : [];
  const cat = source.category;
  // 部分源的 category 分类接口已失效（如再漫画 update_list errno=1），接入只会得到空 tab，
  // 用 categoryDiscoverDisabled 标记跳过，保持发现页只有能正常加载的分类。
  if (!source.categoryDiscoverDisabled && cat && Array.isArray(cat.parts) && source.categoryComics) {
    for (const part of cat.parts) {
      if (!part) continue;
      if (Array.isArray(part.categories)) {
        part.categories.forEach((name, i) => {
          if (!name) return;
          const params = Array.isArray(part.categoryParams) ? part.categoryParams : [];
          tabs.push({ index: tabs.length, title: String(name), type: 'category', part: part.name, param: String(params[i] ?? name) });
        });
      }
    }
  }
  return tabs;
}
export async function jsDiscoverLoad(source, tabIndex, page = 1) {
  await ensureInit(source);
  const ex = source.explore || source.discover || [];
  // category tab（index >= explore 长度）：走原站题材分类加载
  if (tabIndex >= ex.length && source.categoryComics && typeof source.categoryComics.load === 'function') {
    const tabs = jsDiscoverTabs(source);
    const tab = tabs[tabIndex];
    if (tab && tab.type === 'category') {
      const out = await source.categoryComics.load(tab.part, tab.param, [], Math.max(1, Number(page) || 1));
      const comics = Array.isArray(out) ? out : (out && Array.isArray(out.comics) ? out.comics : []);
      return { items: toComicItems(comics), maxPage: Math.max(1, Number(out?.maxPage) || page) };
    }
  }
  const tab = ex[tabIndex];
  if (!tab || typeof tab.load !== 'function') throw new Error('这个来源没有可浏览的分类');
  const out = await tab.load(Math.max(1, Number(page) || 1));
  let comics;
  // multiPartPage：load() 返回 [{ title, comics, viewMore }, ...] 分区结构。
  // 绝不能把分区数组直接当漫画列表 —— 否则每个分区标题（首页推荐/周一/人气榜…）
  // 会被 toComicItems 当成一本没有封面的漫画，前端渲染成「首」「周」「人」大字块。
  // 这里把所有分区的 comics 展平，并把分区名打到标签上保留语义。
  const isParts = (arr) => Array.isArray(arr) && arr.length > 0
    && arr.some((x) => x && typeof x === 'object' && Array.isArray(x.comics));
  if ((tab.type === 'multiPartPage' || isParts(out)) && isParts(out)) {
    comics = [];
    for (const part of out) {
      const group = Array.isArray(part.comics) ? part.comics : [];
      for (const c of group) {
        if (!c || !c.title) continue;
        comics.push({ ...c, tags: [...(Array.isArray(c.tags) ? c.tags : []), part.title].slice(0, 6) });
      }
    }
  } else if (Array.isArray(out)) comics = out;
  else if (out?.comics) comics = out.comics;
  else {
    // singlePageWithMultiPart：{ "分组名": [cards], ... } —— 把所有分组的卡片合并
    // 兼容 vomic 等源的「账号 / 注册引导」多分区结构，避免发现页 tab 空白。
    comics = [];
    if (out && typeof out === 'object') {
      for (const key of Object.keys(out)) {
        const v = out[key];
        if (Array.isArray(v)) comics.push(...v);
      }
    }
  }
  return {
    items: toComicItems(comics),
    maxPage: Math.max(1, Number(out?.maxPage) || page),
  };
}

/** Comic[] → 统一的书籍列表项（搜索 / 发现 / 抽奖共用） */
function toComicItems(comics) {
  return (Array.isArray(comics) ? comics : []).map((c) => ({
    title: c.title || '',
    link: String(c.id || ''),
    cover: c.cover || '',
    author: c.author || '',
    latestChapter: c.latestChapter || null,
    tags: Array.isArray(c.tags) ? c.tags.map(String).slice(0, 6)
      : (c.tags && typeof c.tags === 'object' ? Object.values(c.tags).flat().map(String).slice(0, 6) : []),
  }));
}

/** 抽奖机：枚举某个源支持的分类/题材入口。
 *  fixed 分类直接取 categories/categoryParams；dynamic 分类调用 loader() 展开。
 *  返回 [{ part, name, param }]，供后端按题材别名匹配。 */
export async function jsLotteryGenreEntries(source) {
  const cat = source.category;
  const out = [];
  if (cat && Array.isArray(cat.parts)) {
    for (const part of cat.parts) {
      if (!part) continue;
      if (Array.isArray(part.categories)) {
        const params = Array.isArray(part.categoryParams) ? part.categoryParams : [];
        part.categories.forEach((name, i) => {
          if (name) out.push({ part: part.name, name: String(name), param: String(params[i] ?? name) });
        });
      } else if (typeof part.loader === 'function') {
        try {
          const rows = await part.loader();
          for (const r of (Array.isArray(rows) ? rows : [])) {
            const label = r && (r.label || r.name || r.title);
            const attrs = r && r.target && r.target.attributes;
            const param = attrs && (attrs.param || attrs.category);
            if (label) out.push({ part: part.name, name: String(label), param: String(param || label) });
          }
        } catch { /* 单个动态分类失败不影响该源其它题材 */ }
      }
    }
  }
  // 兜底：无论是否有官网分类，都从该源标签索引聚合「热门题材」作为筛选维度。
  // 标签是该源真实书籍搬来的题材（爱情/职场/Action/Fantasy…），点击走搜索查同类。
  // 这让所有有标签索引的源都能显示真实可用的筛选，而不是只有 2-3 个源有。
  try {
    const bucket = tagIndexMap[source.key] || {};
    const freq = new Map();
    for (const tags of Object.values(bucket)) {
      for (const raw of (Array.isArray(tags) ? tags : [])) {
        const t = String(raw || '').trim();
        if (!t || t.length > 12 || /\d/.test(t)) continue;   // 过滤书名型/带数字伪标签
        freq.set(t, (freq.get(t) || 0) + 1);
      }
    }
    const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([t]) => t);
    const already = new Set(out.map((e) => e.name));
    for (const t of top) {
      if (already.has(t)) continue;
      out.push({ part: '热门题材', name: t, param: `tag:${t}` });
    }
  } catch { /* 标签索引不可用不影响官网分类 */ }
  return out;
}

/** 抽奖机：按某个分类入口加载一页书（categoryComics.load(category, param, options, page)） */
export async function jsLotteryLoad(source, entry, page = 1) {
  const cc = source.categoryComics;
  if (!cc || typeof cc.load !== 'function') throw new Error('该源不支持分类加载');
  const out = await cc.load(entry.part, entry.param, [], Math.max(1, Number(page) || 1));
  const comics = Array.isArray(out) ? out : (out && Array.isArray(out.comics) ? out.comics : []);
  return toComicItems(comics);
}

/** 标签归一化：去掉空白/标点/符号并转小写，用于跨源合并与屏蔽匹配 */
export function normalizeTag(t) {
  return String(t || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/**
 * 从 tags 对象中抽出真正的「题材标签」，剔除作者/状态/更新时间/书名等元数据字段。
 * 各源 loadInfo 常把这些信息塞进 tags 对象，例如 aimanhua 的
 *   { 作者:[...], 状态:[...], 更新:[...], 题材:[...] }
 * 若直接摊平，用户会在标签区看到「时间/作者/书名」——这些不是题材，不能当标签。
 * 策略：
 *  1) 用「题材白名单分组键」识别题材分组；命中则整组收下。
 *  2) 用「元数据黑名单分组键」识别作者/状态/更新等；命中则整组丢弃。
 *  3) 未知分组：逐条用元数据值特征（日期、数字ID、URL、含"作者/更新/状态"字样）过滤。
 * 返回摊平后的题材标签数组（已去重、去空）。
 */
const GENRE_GROUP_KEYS = ['题材', '主题', '标签', '分类', '分類', '类型', '類型', 'genre', 'genres', 'tags', 'tag', 'category', 'categories', 'subject', '题材标签'];
const META_GROUP_KEYS = ['作者', '作者名', '原作者', '画师', '插画', '出版社', '状态', '连载状态', '更新', '更新时间', '更新时间', '时间', '日期', '书名', '书名原文', '标题', '阅读线路', '译者', '人气', '点击', '字数', '章节', '年份', '出版', 'author', 'artist', 'status', 'update', 'updatetime', 'time', 'date', 'title', 'publisher', 'translator'];
/** 元数据「值」特征：命中即判定不是题材标签 */
function isMetaTagValue(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return true;
  // 纯日期 / 时间 / 时间戳（如 2024-05-01、2024/5/1、20240501、12:30）
  if (/^[\d]{1,4}[-/.][\d]{1,2}([-/.][\d]{1,4})?([\sT]\d{1,2}:\d{2}(:\d{2})?)?$/.test(s)) return true;
  if (/^\d{8,13}$/.test(s)) return true;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) return true;
  // URL（书名链接误入标签）
  if (/^https?:\/\//i.test(s) || /^www\./i.test(s)) return true;
  // 含明显元数据前缀（如「作者:xxx」「更新:2024」「书名:xxx」）——前缀无空格，连"题材:"等也可能
  if (/^\s*(作者|作者名|原作者|画师|作画|插画|出版社|状态|连载状态|更新|更新时间|时间|日期|书名|标题|阅读线路|译者|人气|点击|字数|章节|年份|出版|author|artist|status|update|time|date|title)\s*[:：]/i.test(s)) return true;
  // 连载状态类精确词（独立成标签时是元数据，非题材）
  if (/^(连载中|连载|完结|已完结|连载中·|完结·|ongoing|completed|連載中|完結)$/i.test(s)) return true;
  return false;
}
/** 去掉「xxx:yyy」分组前缀；仅当前缀属于元数据键时整条丢弃，否则保留冒号后的值 */
function stripTagPrefix(s) {
  const m = String(s).match(/^\s*([^:：]{1,8})[:：](.+)$/);
  if (!m) return s;
  const key = m[1].trim().toLowerCase();
  if (META_GROUP_KEYS.includes(key) || /^(作者|画师|作画|状态|更新|时间|日期|书名|标题|译者|人气|点击|字数|章节|年份)/.test(m[1].trim())) return ''; // 元数据分组整条丢弃
  return m[2].trim(); // 题材/分类等分组：保留纯标签值
}
/** 把所有标签摊平并过滤掉元数据，得到纯题材标签 */
export function genreTags(raw) {
  const out = [];
  const push = (v) => {
    let s = stripTagPrefix(String(v == null ? '' : v).trim());
    if (!s || isMetaTagValue(s) || out.includes(s)) return;
    out.push(s);
  };
  if (Array.isArray(raw)) { for (const t of raw) push(t); return out; }
  if (!raw || typeof raw !== 'object') return [];
  // Venera 源常用 Map 返回分组标签（如 baihehui 的 {"标签": [...]}）；Object.entries(Map) 为空
  const entries = (raw instanceof Map || typeof raw.entries === 'function')
    ? [...raw.entries()]
    : Object.entries(raw);
  for (const [g, arr] of entries) {
    const gk = String(g).trim().toLowerCase();
    if (META_GROUP_KEYS.includes(gk) || META_GROUP_KEYS.includes(String(g).trim())) continue;
    if (!Array.isArray(arr)) continue;
    for (const t of arr) push(t);
  }
  return out;
}

/** 把书上的 tags（数组或 {分组:[...]} 对象 / Map）摊平成字符串数组（含元数据，用于屏蔽匹配等兼容场景） */
export function flattenTags(tags) {
  if (Array.isArray(tags)) return tags.map(String);
  if (tags instanceof Map || (tags && typeof tags.entries === 'function')) return [...tags.values()].flat().map(String);
  if (tags && typeof tags === 'object') return Object.values(tags).flat().map(String);
  return [];
}

/** 一本书是否命中屏蔽标签：任一标签归一化后等于/包含屏蔽项即视为命中。
 *  blocked 为 normalizeTag 后的集合。 */
export function isTagBlocked(tags, blocked) {
  if (!blocked || !blocked.size) return false;
  return flattenTags(tags).some((t) => {
    const n = normalizeTag(t);
    if (!n) return false;
    for (const b of blocked) if (b && (n === b || n.includes(b))) return true;
    return false;
  });
}

/** 只取一本书详情的 tags（不解析章节，避免慢/失败影响题材聚合）。
 *  兼容数组与 { 分组: [标签] } 两种结构。 */
async function jsDetailTagsOnly(source, bookId, timeoutMs = 6000) {
  // 单本详情加短超时：题材聚合要抽样几十本，若某本 loadInfo 卡住（VRF/反爬/慢站），
  // 不能拖垮整源标签整合。超时返回空，继续下一本。
  const withTimeout = (p) => Promise.race([
    Promise.resolve(p),
    new Promise((r) => setTimeout(() => r(null), timeoutMs)),
  ]);
  // 轻量钩子：某些源（如 MangaFire）loadInfo 会连带抓全部章节（慢/依赖 VRF），
  // 提供 tagHints 只取详情题材，避免为了题材去抓章节。
  if (typeof source.tagHints === 'function') {
    try {
      const fast = await withTimeout(source.tagHints(bookId));
      if (Array.isArray(fast)) return fast.map(String).filter(Boolean);
    } catch { /* 落到 loadInfo 兜底 */ }
  }
  if (!source.comic || typeof source.comic.loadInfo !== 'function') return [];
  try {
    const info = await withTimeout(source.comic.loadInfo(bookId));
    const raw = info && info.tags;
    // 标签整合同样只要题材标签，剔除作者/时间/状态等元数据
    if (raw) return genreTags(raw);
  } catch { /* 单本详情失败不影响题材聚合 */ }
  return [];
}

/** 聚合某个源「所有书」的标签题材：分类题材名 + 各分类入口/发现页第一页的书籍 tags。
 *  题材主要来自分类入口与列表；但不少源（拷贝系/轻小说/MangaFire/漫蛙等）列表卡片
 *  不带题材、题材只在详情页，此时抽样若干本书的详情补全，并写入书名→标签索引供列表回填。
 *  返回 [{ tag, count }]（tag 保留原文用于展示），按词频降序。慢，由调用方做缓存与超时。 */
export async function jsCollectTags(source, budgetMs = 15000) {
  // 内部时间预算：调用方（sources.js）用 25s 超时 Promise.race 保护，若这里跑满会被
  // 整体掐断返回空数组。用略小的预算让详情抽样阶段能提前收尾，返回已收集到的标签，
  // 避免慢源（如拷贝漫画需 60s+）永远整合不到任何标签。
  const deadline = Date.now() + budgetMs;
  const expired = () => Date.now() >= deadline;
  const counter = new Map();
  const add = (t) => {
    const s = String(t || '').trim();
    if (!s || s.length > 24) return;
    if (!normalizeTag(s)) return;
    // 剔除作者/更新时间/状态/书名等元数据字段，只统计题材标签
    if (isMetaTagValue(s)) return;
    counter.set(s, (counter.get(s) || 0) + 1);
  };
  const sourceKey = source.key;

  // 0) 先从历史累积的「书名→标签」索引汇总基础标签（纯本地、瞬时、无网络依赖）。
  //    这是过去详情抽样真实抓到的题材，慢源实时下钻超时也能立刻返回这批真实标签。
  const idxBucket = tagIndexMap[sourceKey] || {};
  for (const tags of Object.values(idxBucket)) {
    for (const t of (tags || [])) add(t);
  }

  // 通用阶段超时：任何一段卡住都不拖垮整体，到点返回已收集到的标签。
  const raceDeadline = (p, ms) => Promise.race([
    Promise.resolve(p), new Promise((r) => setTimeout(() => r(undefined), ms)),
  ]);

  // 1) 分类题材入口名（最稳定的题材标签来源，成本低）
  let entries = [];
  try { entries = (await raceDeadline(jsLotteryGenreEntries(source), 4000)) || []; } catch { /* 单个源失败不影响其它 */ }
  for (const e of entries) if (e.name && e.name !== '全部') add(e.name);

  // 2) 各分类入口第一页书籍 tags（限量并发，避免站点压力过大）；同时记录书名→标签
  //    整体限 8s：慢源的分类页抓取常在源站卡住，不能因此拿不到任何标签。
  const picked = entries.filter((e) => e.name !== '全部' && e.param).slice(0, 12);
  await raceDeadline(Promise.all(picked.map(async (e) => {
    try {
      const items = await jsLotteryLoad(source, e, 1);
      recordTagIndex(sourceKey, items);
      for (const it of items) for (const t of (it.tags || [])) add(t);
    } catch { /* 忽略单个分类失败 */ }
  })), 8000);

  // 3) 发现页各 tab 第一页书籍 tags；同时记录书名→标签与候选书籍（供详情补标签）
  //    整体限 8s：发现页是标签主力来源，必须保证有时间完成。
  let tabs = [];
  try { tabs = jsDiscoverTabs(source); } catch { /* 忽略 */ }
  const candidates = []; // { title, link, hasTags }，去重后用于详情抽样
  const seenBook = new Set();
  await raceDeadline(Promise.all(tabs.slice(0, 8).map(async (tab) => {
    try {
      const r = await jsDiscoverLoad(source, tab.index, 1);
      if (!r) return;
      recordTagIndex(sourceKey, r.items || []);
      for (const it of (r.items || [])) {
        for (const t of (it.tags || [])) add(t);
        const link = String(it.link || '');
        if (link && !seenBook.has(link)) {
          seenBook.add(link);
          candidates.push({ title: it.title, link, hasTags: (it.tags || []).length > 0 });
        }
      }
    } catch { /* 忽略单个 tab 失败 */ }
  })), 12000);

  // 4) 详情抽样补标签：很多源（拷贝系/轻小说/漫蛙等）列表卡片不带题材、题材只在详情页。
  //    用「候选书自带标签覆盖率」判断：若大部分书列表里没有标签，说明题材藏在详情，
  //    需下钻抓全（覆盖尽量多的书，让全站标签词表完整、列表回填生效）。
  //    - 提供 tagHints 轻量钩子的源抓得多且快（如 MangaFire）；
  //    - 覆盖率已高的源只少量补漏，避免对站点压力过大。
  //    单源整体仍受调用方 TAG_FETCH_TIMEOUT 保护，慢源不会拖垮全局。
  if (candidates.length) {
    const withTags = candidates.filter((b) => b.hasTags).length;
    const coverage = withTags / candidates.length;
    const fastHints = typeof source.tagHints === 'function';
    const needDeep = coverage < 0.5; // 多数书列表无标签 → 题材在详情
    const sampleLimit = fastHints ? 80 : (needDeep ? 48 : 12);
    const concurrency = fastHints ? 8 : 6;
    const sample = candidates.slice(0, sampleLimit);
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, sample.length) }, async () => {
      while (idx < sample.length && !expired()) {
        const b = sample[idx++];
        const tags = await jsDetailTagsOnly(source, b.link);
        if (!tags.length) continue;
        // 记录书名→标签，供发现/搜索/抽奖列表回填
        recordTagIndex(sourceKey, [{ title: b.title, tags }]);
        for (const t of tags) add(t);
      }
    });
    await Promise.all(workers);
  }

  return [...counter.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** 为某个 JS 源设置站点登录 Cookie（书源账号登录入口用）。
 *  cookieString 形如 "a=1; b=2"，按源域名存入该源的 cookie 罐，之后该源所有请求自动带上。 */
export function jsSetSourceCookies(sourceKey, cookieString, domain) {
  const key = String(sourceKey || '').replace(/^js:/, '');
  if (!key) return { ok: false, error: '缺少来源标识' };
  // 关键：cookieMap 的 key 必须带 js: 前缀——沙箱 buildSandbox('js:xxx') 的 Network
  // 就是用完整 key 读写 cookie 罐的。历史 bug：这里用裸 key 存，导致粘贴 Cookie 后
  // 真实请求（带 js: 前缀查罐）根本带不上，状态查询（裸 key）也看不到沙箱存的会话 Cookie。
  const cookieKey = 'js:' + key;
  const raw = String(cookieString || '').trim();
  if (!raw) {
    delete cookieMap[cookieKey];
    clearHttpCacheForSource(key); // 退出后清缓存，避免残留登录态内容
    // 同步清除登录标记，确保「留空=清除」后状态真的变成未登录
    const dd = dataMap[key] || (dataMap[key] = {});
    delete dd.accountLoginAt;
    saveSoon(COOKIE_FILE, cookieMap);
    saveSoon(DATA_FILE, dataMap);
    return { ok: true, cleared: true };
  }
  // 兜底域名：优先用传入值，否则用源对象的 baseUrl。
  // v114 关键修复：对声明了 MIRRORS 的动态域名源（漫蛙/再漫画等），Cookie 是从真实站点域名
  // 复制的，而运行时 pickBase 会在多个镜像间切换、请求域名不固定。若把 Cookie 锁死在 baseUrl
  // 域名下，真实请求（发往另一个镜像）就带不上 → 未登录 → 同步书架 0 本。
  // 因此这类源改用「通配 domain」（空串），cookiesFor 会无条件带上，确保任意线路都携带登录态。
  let dm = String(domain || '').trim();
  if (!dm) {
    try {
      const s = getJsSource('js:' + key);
      const dynamic = s && Array.isArray(s.MIRRORS) && s.MIRRORS.length > 0;
      if (!dynamic && s && s.baseUrl) dm = new URL(s.baseUrl).hostname;
      // 动态源：当前选中的最优线路也一并记录，便于排查；但 cookie 的 domain 保持通配
      if (dynamic) {
        const dd = dataMap[key] || (dataMap[key] = {});
        dd._cookieForDynamicBase = s.baseUrl || '';
      }
    } catch { /* 忽略 */ }
  }
  const cookies = raw.split(';').map((p) => {
    const i = p.indexOf('=');
    const name = (i >= 0 ? p.slice(0, i) : p).trim();
    const value = i >= 0 ? p.slice(i + 1).trim() : '';
    if (!name) return null;
    return { name, value, domain: dm ? (dm.startsWith('.') ? dm : '.' + dm) : '', path: '/' };
  }).filter(Boolean);
  cookieMap[cookieKey] = cookies;
  clearHttpCacheForSource(key); // 登录后清缓存，避免命中登录前缓存的登录页
  // 写明确登录标记：粘贴 Cookie 等同于已登录，供状态接口据此判定（cookieCount 在验证码预热时也可能 >0）
  const dd = dataMap[key] || (dataMap[key] = {});
  dd.accountLoginAt = Date.now();
  // 关键：拷贝等源的脚本通过 this.loadData("token") 读鉴权 Token，而用户粘贴 Cookie 时
  // Token 只在 cookie 罐里。同步一份到 dataMap，避免授权头变成空的 "Token" → 401/404。
  const tok = cookies.find((c) => /^(?:token|access_token|user_token)$/i.test(c.name || '') && String(c.value || '').trim());
  if (tok) dd.token = String(tok.value).trim();
  saveSoon(COOKIE_FILE, cookieMap);
  saveSoon(DATA_FILE, dataMap);
  return { ok: true, count: cookies.length, domain: dm };
}

/** 查询某源的登录态：cookie 罐条数 + dataMap 里的 token/凭据键。
 *  只返回布尔/计数，绝不返回 Cookie 或 token 的值，供前端「站点账号」显示是否已生效。 */
export function jsSourceLoginStatus(sourceKey) {
  const key = String(sourceKey || '').replace(/^js:/, '');
  if (!key) return { loggedIn: false, cookieCount: 0, credentialCount: 0 };
  // cookieMap 用带 js: 前缀的 key（与沙箱 Network 一致），dataMap 用裸 key（与 saveData 一致）。
  // 历史 bug：两处都用裸 key 查 cookieMap，导致沙箱存的会话 Cookie 永远查不到 → 显示未登录。
  const cookieCount = (cookieMap['js:' + key] || []).length;
  const data = dataMap[key] || {};
  // 明确的登录凭据键：token / username / accountLoginAt 等。
  // 排除下划线开头的内部缓存键（_base/_device/_pseudoid/_deviceinfo 等），
  // 但保留 access_token、user_token 这类以 token/username 结尾的凭据。
  const CRED_KEY = /(token|cookie|phpsessid|authorization|username|accountLoginAt|password|passwd)/i;
  const credentialKeys = Object.keys(data).filter((k) => !k.startsWith('_') && CRED_KEY.test(k) && data[k]);
  // loggedIn 以明确凭据为准：验证码预热会往 cookie 罐塞 PHPSESSID，但那不是登录态，
  // 仅 username/token/accountLoginAt 等凭据才代表真正登录。粘贴 Cookie 时 jsSetSourceCookies 会写 accountLoginAt。
  const hasExplicitLogin = credentialKeys.length > 0;
  return {
    loggedIn: hasExplicitLogin,
    cookieCount,
    credentialCount: credentialKeys.length,
  };
}

/** 清除某源的全部登录态：cookie 罐 + dataMap 里的凭据键。
 *  与「保存空 Cookie」兼容：旧逻辑只清 cookie，这里连 token 一起清，做到真正的一键退出。 */
export function jsClearSourceLogin(sourceKey) {
  const key = String(sourceKey || '').replace(/^js:/, '');
  if (!key) return { ok: false, error: '缺少来源标识' };
  // 与写入端一致：cookieMap 用 js: 前缀 key，dataMap 用裸 key
  const cookieKey = 'js:' + key;
  const hadCookie = !!(cookieMap[cookieKey] && cookieMap[cookieKey].length);
  delete cookieMap[cookieKey];
  clearHttpCacheForSource(key); // 退出后清缓存
  const data = dataMap[key] || {};
  let cleared = 0;
  for (const k of Object.keys(data)) {
    if (!k.startsWith('_') && /(token|cookie|phpsessid|authorization|username|accountLoginAt|password|passwd)/i.test(k)) { delete data[k]; cleared += 1; }
  }
  saveSoon(COOKIE_FILE, cookieMap);
  saveSoon(DATA_FILE, dataMap);
  return { ok: true, clearedCredentials: cleared, hadCookie };
}

/** 源账号密码登录：调用源脚本 account.login（如拷贝/热辣/vomic），凭据由源自行 saveData 持久化。
 *  返回 { ok, message }。用户可选用，非强制——登录只为同步书架/解锁受限内容。 */
export async function jsAccountLogin(sourceKey, account, password, extra = {}) {
  const key = String(sourceKey || '').replace(/^js:/, '');
  const s = getJsSource('js:' + key);
  if (!s) return { ok: false, error: '来源不存在' };
  if (!s.account || typeof s.account.login !== 'function') {
    return { ok: false, error: '这个来源不支持账号密码登录，请用「打开官网登录」后粘贴 Cookie' };
  }
  try {
    const msg = await s.account.login(String(account || '').trim(), String(password || ''), extra || {});
    clearHttpCacheForSource(key); // 账密登录后清缓存，避免命中登录前缓存的登录页
    // 统一写登录标记（裸 key，与 saveData 一致）：无论源把凭据存成 token/username 还是只靠会话 Cookie，
    // 状态接口都能据此确认「已真正登录」，且不会被验证码预热的 PHPSESSID 误报。
    const dd = dataMap[key] || (dataMap[key] = {});
    dd.accountLoginAt = Date.now();
    // 账密登录拿到新 Token 后同步回 cookie 罐，避免旧 Cookie 在后续覆盖鉴权时把状态打回未登录
    if (dd.token) {
      const jar = cookieMap['js:' + key] || (cookieMap['js:' + key] = []);
      const hit = jar.find((c) => /^(?:token|access_token|user_token)$/i.test(c.name || ''));
      if (hit) hit.value = String(dd.token);
      else jar.push({ name: 'token', value: String(dd.token), domain: '', path: '/' });
      saveSoon(COOKIE_FILE, cookieMap);
    }
    saveSoon(DATA_FILE, dataMap);
    return { ok: true, message: msg || '登录成功，登录态已保存' };
  } catch (e) {
    return { ok: false, error: String(e?.message || e || '登录失败') };
  }
}

/** 源登录页图形验证码：后端代理图片，避免前端跳站导致登录态丢失。
 *  仅当源实现 account.captcha() 时可用；返回 bytes/contentType，绝不返回 Cookie。 */
export async function jsSourceCaptcha(sourceKey) {
  const key = String(sourceKey || '').replace(/^js:/, '');
  const s = getJsSource('js:' + key);
  if (!s) return { ok: false, error: '来源不存在' };
  if (!s.account || typeof s.account.captcha !== 'function') {
    return { ok: false, supported: false, error: '该来源登录无需验证码' };
  }
  try {
    const r = await s.account.captcha.call(s);
    if (!r || !r.bytes) return { ok: false, supported: true, error: '验证码获取失败' };
    return { ok: true, supported: true, bytes: r.bytes, contentType: r.contentType || 'image/jpeg' };
  } catch (e) {
    return { ok: false, supported: true, error: String(e?.message || e || '验证码获取失败') };
  }
}

/** 源的官网登录地址（供前端「打开官网登录」用） */
export function jsRegisterWebsite(sourceKey) {
  const key = String(sourceKey || '').replace(/^js:/, '');
  const s = getJsSource('js:' + key);
  if (!s) return '';
  try { return s.account?.registerWebsite || s.url || s.baseUrl || ''; } catch { return ''; }
}

/** 列出所有「已登录且支持站点书架同步」的源，供一键同步使用。 */
export function jsSyncableLoggedInSources() {
  const out = [];
  for (const { source } of loaded.values()) {
    try {
      const key = String(source.key || '').replace(/^js:/, '');
      if (!key || !source.account || typeof source.account.shelf !== 'function') continue;
      if (!jsSourceLoginStatus(key).loggedIn) continue;
      if (key === 'copymanga' && jsSourceLoginStatus('copy_manga').loggedIn) continue;
      out.push({ key, name: source.name || key });
    } catch { /* 忽略异常源 */ }
  }
  return out;
}

/** 同步某源的「站点书架 / 收藏 / 阅读记录」。
 *  源脚本可选实现 account.shelf()，返回 [{ id, title, cover, url, category, progress?, updatedAt? }]。
 *  复用该源 cookie 罐的登录态（Network 请求自动带 Cookie），不额外传凭据。
 *  没有实现 shelf 钩子的源返回 supported:false，前端据此提示「该源暂不支持书架同步」。 */
export async function jsSyncShelf(sourceKey) {
  const key = String(sourceKey || '').replace(/^js:/, '');
  const s = getJsSource('js:' + key);
  if (!s) return { ok: false, supported: false, error: '来源不存在' };
  const login = jsSourceLoginStatus(key);
  if (!login.loggedIn) return { ok: false, supported: true, needLogin: true, error: '请先登录该站点账号' };
  if (!s.account || typeof s.account.shelf !== 'function') {
    return { ok: false, supported: false, error: '该来源暂未开放书架同步，可先用 Cookie 登录本站内收藏' };
  }
  try {
    // 以源实例为 this 调用，让 shelf() 内部能用 this.api()/this.get() 等复用已有请求逻辑
    const items = await s.account.shelf.call(s);
    if (!Array.isArray(items)) return { ok: false, supported: true, error: '书架数据格式异常' };
    const normalized = items.filter(Boolean).map((it) => ({
      id: String(it.id || it.url || it.title || ''),
      title: String(it.title || ''),
      cover: String(it.cover || ''),
      url: String(it.url || ''),
      category: String(it.category || 'comic'),
      progress: it.progress != null ? String(it.progress) : '',
      lastChapter: it.lastChapter != null ? String(it.lastChapter) : '',
      hasUpdate: !!it.hasUpdate,
      updatedAt: Number(it.updatedAt || 0) || Date.now(),
    })).filter((it) => it.title);
    return { ok: true, supported: true, items: normalized, source: s.name, syncedAt: Date.now() };
  } catch (e) {
    return { ok: false, supported: true, error: `同步失败：${String(e?.message || e || '未知错误')}` };
  }
}
