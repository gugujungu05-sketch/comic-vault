/**
 * VNDB 视觉小说源 + ACGN 多源资料库接入
 *
 * 职责：
 *  1) VNDB Kana API 真实抓取（视觉小说，独立品类，不混普通 AniList 条目）
 *  2) 读取持久化资料库 data/acgn-library.json，供检索补入与资料库查询端点使用
 *
 * 设计约束：
 *  - 只做真实数据；上游超时/失败优雅降级，返回空，不瞎编
 *  - VNDB 条目统一 category='novel' / subCategory='visual-novel'，前端归入「小说」
 *  - 标题精确校验：VNDB search 对短词会误匹配，必须归一化后精确/强相等才接受
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.js';

const VNDB_API = 'https://api.vndb.org/kana';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const LIB_FILE = path.join(DATA_DIR, 'acgn-library.json');

let vndbCache = new Map();       // vid -> detail
let libCache = null;

function norm(s) {
  return String(s || '').toLowerCase().replace(/[\s:：·・!！?？~〜\-—_'''"’”]/g, '').trim();
}

async function apiPost(endpoint, payload, timeout = 12000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(VNDB_API + endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify(payload),
      signal: ac.signal,
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 按标题搜索 VNDB；返回归一化结果数组。短词/弱相关不接受的交给调用方校验。 */
export async function vndbSearch(q, results = 5) {
  if (!q || !String(q).trim()) return [];
  // 中文查询：先用资料库的中文→VNDB标题映射换成原始英文/罗马音，否则 VNDB 搜不到中文
  let term = String(q).trim();
  const catalog = loadVndbCatalog();
  const nq = norm(term);
  const rawEn = catalog.vnTitleRaw?.[nq];
  if (rawEn) term = rawEn;
  const data = await apiPost('/vn', {
    filters: ['search', '=', term],
    fields: 'id,title,alttitle,released,rating,description',
    results,
  });
  if (!data || !Array.isArray(data.results)) return [];
  return data.results.map((r) => ({
    id: `vndb:${r.id}`,
    source: 'VNDB',
    title: r.alttitle || r.title,
    chineseTitle: '',
    titles: { native: r.title, romaji: '', english: r.alttitle || '', chinese: '' },
    subtitleZh: '视觉小说 · VNDB',
    description: cleanDesc(r.description),
    cover: '',
    kind: 'novel', category: 'novel', subCategory: 'visual-novel',
    format: 'VISUAL_NOVEL', formatZh: '视觉小说',
    statusZh: r.released ? '已发行' : '',
    yearTextZh: r.released ? String(r.released).slice(0, 4) : '',
    score: r.rating != null ? Math.round(Number(r.rating) * 10) / 10 : null,
    links: [],
    tags: [],
    vndb: true,
    _dedupeKey: `vndb:${r.id}`,   // 视觉小说与同名动画/书籍是不同媒介，独立去重键避免被吞
  }));
}

/** 标题精确校验：查询与 VNDB 标题归一化后相等，或查询是完整标题的子串且足够长。 */
export function vndbTitleMatch(q, item) {
  const nq = norm(q), nt = norm(item.title), nn = norm(item.titles?.native);
  if (!nq) return false;
  if (nq === nt || nq === nn) return true;
  // 中文查询走本地别名表（资料库里的中文标题映射）
  const lib = loadVndbCatalog();
  const zh = lib.vnTitleMap?.[nn] || lib.vnTitleMap?.[nt];
  if (zh && (norm(zh) === nq || nq.includes(norm(zh)) || norm(zh).includes(nq))) return true;
  // 英文/罗马音标题：至少 4 字符且严格互含，避免 "Air" 撞 "Tsukihime"
  if (nq.length >= 5 && (nt.includes(nq) || nn.includes(nq))) return true;
  return false;
}

function cleanDesc(s) {
  return String(s || '').replace(/\[b\]|\[\/b\]|\[i\]|\[\/i\]|\[url[^\]]*\]|\[\/url\]/g, '').replace(/\r/g, '').trim();
}

/** VNDB 详情：角色 + 声优（va.character.name + va.staff.name 配对）。 */
export async function vndbDetail(id) {
  const vid = String(id || '').replace(/^vndb:/, '');
  if (!/^v\d+$/.test(vid)) return null;
  if (vndbCache.has(vid)) return JSON.parse(JSON.stringify(vndbCache.get(vid)));
  const data = await apiPost('/vn', {
    filters: ['id', '=', vid],
    fields: 'id,title,alttitle,released,rating,description,va.character.name,va.character.original,va.staff.name',
    results: 1,
  });
  if (!data || !Array.isArray(data.results) || !data.results[0]) return null;
  const r = data.results[0];
  const characters = [];
  for (const va of (r.va || []).slice(0, 30)) {
    const c = va.character || {}, st = va.staff || {};
    const name = c.name || c.original;
    if (!name) continue;
    characters.push({
      name,
      nameOriginal: c.original || '',
      role: '角色',
      description: '',
      image: '',
      voiceActors: st.name ? [{ name: st.name }] : [],
      source: 'VNDB',
    });
  }
  const detail = {
    id: `vndb:${vid}`,
    source: 'VNDB',
    sourceUrl: `https://vndb.org/${vid}`,
    title: r.alttitle || r.title,
    chineseTitle: '',
    titles: { native: r.title, romaji: '', english: r.alttitle || '', chinese: '' },
    subtitleZh: '视觉小说 · VNDB',
    description: cleanDesc(r.description),
    cover: '', banner: '', color: '',
    kind: 'novel', category: 'novel', subCategory: 'visual-novel',
    format: 'VISUAL_NOVEL',
    formatZh: '视觉小说',
    statusZh: r.released ? '已发行' : '',
    yearTextZh: r.released ? String(r.released).slice(0, 4) : '',
    score: r.rating != null ? Math.round(Number(r.rating) * 10) / 10 : null,
    meanScore: null, popularity: 0, favourites: 0,
    authorZh: '', artistZh: '', publisherZh: '',
    tags: [], tagsOriginal: [],
    links: [], streamingEpisodes: [], relations: [],
    characters,
    simplifiedStatus: { key: 'none', label: '⚠️暂未查到任何正版链路（VNDB 为资料库，不含正版入口）', sites: [] },
    vndb: true,
  };
  vndbCache.set(vid, detail);
  return JSON.parse(JSON.stringify(detail));
}

/** 读取持久化资料库（含中文→VNDB 标题映射），缓存。 */
export function loadVndbCatalog() {
  if (libCache) return libCache;
  try {
    const raw = fs.readFileSync(LIB_FILE, 'utf-8');
    const lib = JSON.parse(raw);
    libCache = {
      archives: lib.档案 || [],
      stats: lib.统计 || {},
      generatedAt: lib.生成时间 || '',
      vnTitleMap: buildVnTitleMap(lib.档案 || []),      // norm(英文) -> 中文
      vnTitleRaw: buildVnTitleRaw(lib.档案 || []),      // norm(中文) -> 原始英文标题
      _lib: lib,
    };
  } catch {
    libCache = { archives: [], stats: {}, generatedAt: '', vnTitleMap: {}, _lib: null };
  }
  return libCache;
}

function buildVnTitleMap(archives) {
  const map = {};
  for (const r of archives) {
    if (r.品类 !== '视觉小说') continue;
    const zh = r.主标题 || '';
    const alias = r.别名库 || {};
    const en = alias.英文标题 || '';
    if (zh && en) { map[norm(en)] = zh; map[norm(en.replace(/^the\s+/i, ''))] = zh; }
    const native = alias.日文原名 || '';
    if (zh && native) map[norm(native)] = zh;
  }
  return map;
}

function buildVnTitleRaw(archives) {
  const map = {};
  for (const r of archives) {
    if (r.品类 !== '视觉小说') continue;
    const zh = r.主标题 || '';
    const alias = r.别名库 || {};
    // 优先用日文原名（VNDB title 字段）作搜索词，其次英文标题
    const en = alias.日文原名 || alias.英文标题 || '';
    if (zh && en) map[norm(zh)] = en;
  }
  return map;
}

/** 资料库查询端点用：按品类/关键词过滤档案。 */
export function queryLibrary({ category = '', q = '' } = {}) {
  const lib = loadVndbCatalog();
  let rows = lib.archives;
  if (category) rows = rows.filter((r) => r.品类 === category);
  if (q) {
    const nq = norm(q);
    rows = rows.filter((r) => {
      const hay = [r.主标题, r.检索词, ...Object.values(r.别名库 || {}), (r.角色子档案 || []).map((c) => c.name).join(' ')].join(' ');
      return norm(hay).includes(nq);
    });
  }
  return rows;
}
