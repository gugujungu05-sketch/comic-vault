'use strict';
/**
 * 多源元数据接入（Kototoro 式内容源）
 * ------------------------------------------------------------------
 * 用户指出 Kototoro 能把 Shikimori / AniList / Bangumi / MyAnimeList /
 * Kitsu / MangaUpdates 等站点做成「可切换内容源」直接拉真实数据。
 * 本模块把可用源统一接入 ComicVault 的检索/详情管线：
 *   - shikimori : Shikimori API（俄系 ACG 库，日文原名/俄文/英文/同义词极全）
 *   - kitsu     : Kitsu API（JSON:API，含角色关系）
 *   - myanimelist: MAL 网页（角色+日配声优，服务端渲染可解析）
 * AniList 由 universal-search.js 原生处理；Bangumi 网络不可达、MangaUpdates 已关站，见 AGENTS.md。
 *
 * 设计原则：每个源独立、失败优雅降级、带 sourceId 标识、中文优先。
 * 只做元数据（标题/简介/角色/封面/别名），绝不碰盗版章节内容。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
// Shikimori 要求 UA 带联系方式，且 roles 接口偶发慢（实测 19s），单独 UA + 更长超时
const SHIKI_UA = 'Mozilla/5.0 (compatible; ComicVault/2.7; +https://example.com/contact)';

/** 源注册表：前端「内容源」管理页可读取此清单 */
const SOURCES = [
  { id: 'anilist',     name: 'AniList',      nameZh: 'AniList',        color: '#02a9ff', site: 'https://anilist.co',   builtin: true,  status: 'ok' },
  { id: 'shikimori',   name: 'Shikimori',    nameZh: 'Shikimori',      color: '#6abf4b', site: 'https://shikimori.one', builtin: false, status: 'ok' },
  { id: 'kitsu',       name: 'Kitsu',        nameZh: 'Kitsu',          color: '#f6646b', site: 'https://kitsu.io',     builtin: false, status: 'ok' },
  { id: 'myanimelist', name: 'MyAnimeList',  nameZh: 'MyAnimeList',    color: '#2e51a2', site: 'https://myanimelist.net',builtin: false, status: 'ok' },
  { id: 'bangumi',     name: 'Bangumi',      nameZh: '番组计划',       color: '#f8b62c', site: 'https://bgm.tv',       builtin: false, status: 'unreachable' },
  { id: 'mangaupdates',name: 'MangaUpdates', nameZh: 'MangaUpdates',   color: '#2b6cb0', site: 'https://www.mangaupdates.com', builtin: false, status: 'gone' },
];

async function fetchJson(url, opts = {}) {
  const tries = opts.tries || 1;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.timeout || 14000);
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept': 'application/json', ...(opts.headers || {}) },
        signal: ac.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { lastErr = e; }
    finally { clearTimeout(timer); }
  }
  throw lastErr;
}
function fetchText(url, opts = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeout || 14000);
  return fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en;q=0.9,ja;q=0.8', ...(opts.headers || {}) },
    signal: ac.signal,
  }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
    .finally(() => clearTimeout(timer));
}
function stripHtml(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\[[^\]]*\]/g, '').trim();
}
function isCjk(s) { return /[\u4e00-\u9fff]/.test(String(s || '')); }
/** 汉字名（日/中通用汉字）视为中文可直接显示；片假名/俄文/罗马音不当中文 */
function chineseFrom(names) {
  for (const n of names) {
    if (!n) continue;
    const s = String(n).trim();
    if (isCjk(s) && !/[\u3040-\u30ff\u0400-\u04ff]/.test(s)) return s;
  }
  return '';
}
function catFromKind(kind, kindLong) {
  const k = String(kindLong || kind || '').toLowerCase();
  if (k.includes('manga') || k.includes('manhwa') || k.includes('manhua') || k.includes('one_shot') || k.includes('doujinshi')) return 'manga';
  if (k.includes('novel') || k.includes('light_novel')) return 'novel';
  if (k.includes('anime')) return 'anime';
  if (k.includes('movie')) return 'movie';
  return 'anime';
}
function toInt(v) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; }

/* ------------------------------------------------------------------ *
 * Shikimori  —  https://shikimori.one/api/animes?search=...
 * 详情 /api/animes/{id}；角色 /api/animes/{id}/roles
 * ------------------------------------------------------------------ */
async function shikimoriSearch(q, cat = 'all', limit = 8) {
  if (!q) return [];
  const kind = cat === 'manga' || cat === 'novel' ? 'mangas' : 'animes';
  const url = `https://shikimori.one/api/${kind}?search=${encodeURIComponent(q)}&limit=${limit}`;
  const rows = await fetchJson(url);
  if (!Array.isArray(rows)) return [];
  return rows.map((m) => normShikimori(m, kind)).filter(Boolean);
}
function normShikimori(m, kind) {
  if (!m || !m.id) return null;
  const names = [m.russian, ...(m.japanese || []), m.english, m.name, ...(m.synonyms || [])];
  const zh = chineseFrom([...(m.japanese || []), m.name]);
  const imgs = m.image || {};
  return {
    id: `shikimori:${kind === 'mangas' ? 'manga' : 'anime'}:${m.id}`,
    source: 'Shikimori', sourceId: 'shikimori',
    sourceUrl: `https://shikimori.one/${kind}/${m.id}`,
    title: zh || m.russian || m.name || '',
    titles: { native: (m.japanese || [])[0] || '', romaji: m.name || '', english: m.english || '', russian: m.russian || '', chinese: zh },
    nativeTitle: (m.japanese || [])[0] || '', englishTitle: m.english || '', chineseTitle: zh,
    synonyms: [m.russian, m.english, ...(m.synonyms || []), ...(m.japanese || [])].filter(Boolean),
    cover: imgs.original || imgs.large || imgs.medium || '',
    description: stripHtml(m.description || ''),
    kind: kind === 'mangas' ? 'manga' : 'anime',
    category: kind === 'mangas' ? 'manga' : 'anime',
    score: m.score != null ? Number(m.score) : null,
    year: toInt((m.aired_on || m.released_on || '').slice(0, 4)),
    episodes: m.episodes || null,
    status: m.status || '',
    _meta: true,
  };
}
async function shikimoriDetail(id) {
  const parts = String(id).split(':'); // shikimori:anime:52991
  const kind = parts[1] === 'manga' ? 'mangas' : 'animes';
  const sid = parts[2];
  const [m, roles] = await Promise.allSettled([
    fetchJson(`https://shikimori.one/api/${kind}/${sid}`, { headers: { 'User-Agent': SHIKI_UA }, timeout: 22000, tries: 2 }),
    fetchJson(`https://shikimori.one/api/${kind}/${sid}/roles`, { headers: { 'User-Agent': SHIKI_UA }, timeout: 30000, tries: 2 }),
  ]);
  const base = m.status === 'fulfilled' ? normShikimori(m.value, kind) : null;
  if (!base) return null;
  const characters = [];
  if (roles.status === 'fulfilled' && Array.isArray(roles.value)) {
    for (const r of roles.value) {
      const c = r.character;
      if (!c) continue;
      const cn = chineseFrom([c.japanese, c.name]);
      characters.push({
        name: cn || c.russian || c.name || '',
        nameOriginal: c.japanese || c.name || '',
        nameRussian: c.russian || '',
        role: (r.roles || []).includes('Main') ? 'MAIN' : 'SUPPORTING',
        image: (c.image || {}).original || (c.image || {}).medium || '',
        description: stripHtml(c.description || ''),
        voiceActors: [],
      });
    }
  }
  base.characters = characters;
  base.links = [];
  base.relations = [];
  return base;
}

/* ------------------------------------------------------------------ *
 * Kitsu — https://kitsu.io/api/edge/anime?filter[text]=...
 * 角色 /api/edge/anime/{id}/characters?include=character
 * ------------------------------------------------------------------ */
async function kitsuSearch(q, cat = 'all', limit = 8) {
  if (!q) return [];
  const ep = cat === 'manga' || cat === 'novel' ? 'manga' : 'anime';
  const url = `https://kitsu.io/api/edge/${ep}?filter[text]=${encodeURIComponent(q)}&page[limit]=${limit}`;
  // Kitsu 是 JSON:API，要求专用 Accept 头，否则 406
  const j = await fetchJson(url, { headers: { 'Accept': 'application/vnd.api+json' } });
  if (!j || !Array.isArray(j.data)) return [];
  const inc = {};
  for (const x of (j.included || [])) if (x.id) inc[x.id] = x.attributes || {};
  return j.data.map((x) => normKitsu(x, inc, ep)).filter(Boolean);
}
function normKitsu(x, inc, ep) {
  const a = x.attributes || {};
  const ja = (a.titles && a.titles.ja_jp) || a.titleJp || '';
  const en = (a.titles && (a.titles.en || a.titles.en_jp)) || a.canonicalTitle || a.title || '';
  // 日文原名里的汉字（如「葬送のフリーレン」）直接可作中文显示
  const zh = chineseFrom([ja, a.canonicalTitle, a.title]) || (ja && /[\u4e00-\u9fff]/.test(ja) ? ja : '');
  const cover = (a.posterImage && (a.posterImage.original || a.posterImage.large || a.posterImage.medium)) || '';
  return {
    id: `kitsu:${ep}:${x.id}`,
    source: 'Kitsu', sourceId: 'kitsu',
    sourceUrl: `https://kitsu.io/${ep}/${a.slug || x.id}`,
    title: zh || en || '',
    titles: { native: ja, romaji: en, english: (a.titles && a.titles.en) || '', chinese: zh },
    nativeTitle: ja, englishTitle: en, chineseTitle: zh,
    synonyms: Object.values(a.titles || {}).filter(Boolean),
    cover,
    description: stripHtml(a.synopsis || ''),
    kind: ep === 'manga' ? 'manga' : 'anime',
    category: ep === 'manga' ? 'manga' : 'anime',
    score: a.averageRating != null ? Number(a.averageRating) / 10 : null,
    year: toInt((a.startDate || '').slice(0, 4)),
    episodes: a.episodeCount || null,
    status: a.status || '',
    _meta: true,
  };
}
async function kitsuDetail(id) {
  const parts = String(id).split(':'); // kitsu:anime:1
  const ep = parts[1] === 'manga' ? 'manga' : 'anime';
  const sid = parts[2];
  const kHeaders = { headers: { 'Accept': 'application/vnd.api+json' } };
  const [m, chars] = await Promise.allSettled([
    fetchJson(`https://kitsu.io/api/edge/${ep}/${sid}?include=categories`, kHeaders),
    fetchJson(`https://kitsu.io/api/edge/${ep}/${sid}/characters?include=character&page[limit]=20`, { ...kHeaders, timeout: 20000 }),
  ]);
  const inc0 = {};
  if (m.status === 'fulfilled') for (const x of (m.value.included || [])) if (x.id) inc0[x.id] = x.attributes || {};
  const base = m.status === 'fulfilled' && m.value.data ? normKitsu(m.value.data, inc0, ep) : null;
  if (!base) return null;
  const characters = [];
  if (chars.status === 'fulfilled' && chars.value && Array.isArray(chars.value.data)) {
    const inc = {};
    for (const x of (chars.value.included || [])) if (x.id) inc[x.id] = x.attributes || {};
    for (const c of chars.value.data) {
      const cid = c.relationships && c.relationships.character && c.relationships.character.data && c.relationships.character.data.id;
      const a = inc[cid] || {};
      if (!a.name) continue;
      characters.push({
        name: a.name, nameOriginal: a.name, nameJapanese: a.nameJp || '',
        role: c.attributes && c.attributes.role === 'main' ? 'MAIN' : 'SUPPORTING',
        image: (a.image && (a.image.original || a.image.medium)) || '',
        description: stripHtml(a.description || ''), voiceActors: [],
      });
    }
  }
  base.characters = characters;
  base.links = []; base.relations = [];
  return base;
}

/* ------------------------------------------------------------------ *
 * MyAnimeList — 网页角色区（服务端渲染），补动画角色 + 日配声优
 * ------------------------------------------------------------------ */
async function malSearch(q, cat = 'all', limit = 8) {
  if (!q) return [];
  const ep = cat === 'manga' || cat === 'novel' ? 'manga' : 'anime';
  const url = `https://myanimelist.net/${ep}.php?q=${encodeURIComponent(q)}`;
  const html = await fetchText(url);
  // MAL 搜索列表：标题在 <a ... href=".../anime/52991/Slug"><img alt="标题"...></a> 的 img alt 里，
  // 链接自身文本常是 "read more."，不能用。按 <tr> 行提取 id + img alt。
  const out = []; const seen = new Set();
  const rowRe = new RegExp(`myanimelist\\.net/${ep}/(\\d+)/[^"']*`, 'g');
  let mm;
  while ((mm = rowRe.exec(html)) && out.length < limit * 2) {
    const id = mm[1];
    if (seen.has(id)) continue;
    // 从该链接往后 500 字符内找 img alt
    const seg = html.slice(mm.index, mm.index + 600);
    const alt = seg.match(/<img[^>]*\balt="([^"]+)"/i);
    const title = alt ? alt[1].trim() : '';
    if (!title || /^(read more|add to|view)/i.test(title)) continue;
    seen.add(id);
    out.push({
      id: `mal:${ep}:${id}`, source: 'MyAnimeList', sourceId: 'myanimelist',
      sourceUrl: `https://myanimelist.net/${ep}/${id}`,
      title, titles: { romaji: title, chinese: '' }, nativeTitle: '', chineseTitle: '',
      synonyms: [], cover: '', description: '', kind: ep === 'manga' ? 'manga' : 'anime',
      category: ep === 'manga' ? 'manga' : 'anime', score: null, year: null, _meta: true,
    });
    if (out.length >= limit) break;
  }
  return out;
}
async function malDetail(id) {
  const parts = String(id).split(':'); // mal:anime:52991
  const ep = parts[1] === 'manga' ? 'manga' : 'anime';
  const sid = parts[2];
  const html = await fetchText(`https://myanimelist.net/${ep}/${sid}/x`);
  const og = html.match(/<meta property="og:title" content="([^"]+)/);
  const title = og ? og[1] : '';
  const ogImg = html.match(/<meta property="og:image" content="([^"]+)/);
  const characters = [];
  const idx = html.indexOf('Characters &amp; Voice Actors');
  const seg = idx > 0 ? html.slice(idx, idx + 60000) : html;
  const blocks = seg.split(/h3_characters_voice_actors|h3[^>]*characters/i).slice(1);
  for (const b of blocks.slice(0, 40)) {
    const cm = b.match(/\/character\/\d+\/[^"']*"[^>]*>([^<]+)</);
    if (!cm) continue;
    const name = cm[1].trim();
    const vas = [...b.matchAll(/\/people\/\d+\/[^"']*"[^>]*>([^<]+)</g)].slice(0, 3).map((v) => v[1].trim());
    const role = /Main/i.test(b.slice(0, 300)) ? 'MAIN' : 'SUPPORTING';
    characters.push({ name, nameOriginal: name, role, voiceActors: vas.map((n) => ({ name: n, language: 'Japanese' })) });
  }
  return {
    id, source: 'MyAnimeList', sourceId: 'myanimelist',
    sourceUrl: `https://myanimelist.net/${ep}/${sid}`,
    title, chineseTitle: '', titles: { romaji: title, chinese: '' },
    nativeTitle: '', cover: ogImg ? ogImg[1] : '', description: '',
    kind: ep === 'manga' ? 'manga' : 'anime', category: ep === 'manga' ? 'manga' : 'anime',
    score: null, characters, links: [], relations: [],
  };
}

/** 统一入口：按源 id 搜索 */
async function search(sourceId, q, cat, limit) {
  switch (sourceId) {
    case 'shikimori': return shikimoriSearch(q, cat, limit);
    case 'kitsu': return kitsuSearch(q, cat, limit);
    case 'myanimelist': return malSearch(q, cat, limit);
    default: return [];
  }
}
/** 统一入口：按源 id 取详情 */
async function detail(id) {
  if (id.startsWith('shikimori:')) return shikimoriDetail(id);
  if (id.startsWith('kitsu:')) return kitsuDetail(id);
  if (id.startsWith('mal:')) return malDetail(id);
  return null;
}
/** 并行搜索所有可用源（供「全部源」聚合） */
async function searchAll(q, cat, limit = 6) {
  const ids = ['shikimori', 'kitsu', 'myanimelist'];
  const rs = await Promise.allSettled(ids.map((s) => search(s, q, cat, limit)));
  const out = [];
  for (const r of rs) if (r.status === 'fulfilled' && Array.isArray(r.value)) out.push(...r.value);
  return out;
}

export { SOURCES, search, detail, searchAll, shikimoriSearch, kitsuSearch, malSearch };

// 直接运行自测：node server/meta-sources.js "关键词"
if (import.meta.url === `file://${process.argv[1]}`) {
  (async () => {
    const q = process.argv[2] || 'Frieren';
    console.log('SOURCES:', SOURCES.map((s) => `${s.id}=${s.status}`).join(', '));
    for (const s of ['shikimori', 'kitsu', 'myanimelist']) {
      try {
        const r = await search(s, q, 'all', 3);
        console.log(`\n[${s}] ${r.length} 条`);
        for (const x of r.slice(0, 3)) console.log('  ', x.id, '|', x.title, '|', x.titles && x.titles.native);
      } catch (e) { console.log(`[${s}] ERR`, String(e).slice(0, 100)); }
    }
  })();
}
