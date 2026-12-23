import './env.js';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import sharp from 'sharp';
import * as cheerio from 'cheerio';
import { loadDb, STORE_DIR } from './store.js';
import { allJsSources, getJsSource, jsSearch } from './js-sources.js';
import { localOcrPage } from './translation-local-engine.js';
import { normKey, zhPackLookup, zhPackEntries, zhAliasMap } from './universal-search.js';

const DATA_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data');
const HEALTH_FILE = path.join(DATA_DIR, 'source-health.json');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
});

const withTimeout = (p, ms, label) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时`)), ms)),
]);

/* ---------------- 图片标准化与书架指纹 ---------------- */
async function normalizeImage(buf) {
  let img = sharp(buf).rotate();
  const meta = await img.metadata();
  if ((meta.width || 0) > 1600 || (meta.height || 0) > 1600) {
    img = img.resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true });
  }
  return img.flatten({ background: '#ffffff' }).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
}

const FP_N = 32;
async function fingerprint(buf) {
  const { data, info } = await sharp(buf).resize(FP_N, FP_N, { fit: 'fill' })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  const gray = new Float32Array(FP_N * FP_N);
  const color = new Float32Array(4 * 4 * 3);
  const block = new Float32Array(8 * 8);
  for (let y = 0; y < FP_N; y++) {
    for (let x = 0; x < FP_N; x++) {
      const i = (y * FP_N + x) * ch;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      gray[y * FP_N + x] = r * 0.299 + g * 0.587 + b * 0.114;
      const cy = Math.min(3, y >> 3), cx = Math.min(3, x >> 3), ci = (cy * 4 + cx) * 3;
      color[ci] += r; color[ci + 1] += g; color[ci + 2] += b;
      block[Math.min(7, y >> 2) * 8 + Math.min(7, x >> 2)] += gray[y * FP_N + x];
    }
  }
  for (let i = 0; i < color.length; i++) color[i] /= 64;
  for (let i = 0; i < block.length; i++) block[i] /= 16;
  // 水平 + 垂直双向结构差分（1984 位），区分力远高于单向 dHash
  const bits = Buffer.alloc(248);
  let idx = 0;
  for (let y = 0; y < FP_N; y++) {
    for (let x = 0; x < FP_N - 1; x++) {
      if (gray[y * FP_N + x] > gray[y * FP_N + x + 1]) bits[idx >> 3] |= (1 << (idx & 7));
      idx++;
    }
  }
  for (let x = 0; x < FP_N; x++) {
    for (let y = 0; y < FP_N - 1; y++) {
      if (gray[y * FP_N + x] > gray[(y + 1) * FP_N + x]) bits[idx >> 3] |= (1 << (idx & 7));
      idx++;
    }
  }
  return { bits, color, block };
}

function compareFp(a, b) {
  let diff = 0;
  for (let i = 0; i < a.bits.length; i++) {
    let x = a.bits[i] ^ b.bits[i];
    while (x) { diff += x & 1; x >>= 1; }
  }
  const structural = 1 - diff / (FP_N * (FP_N - 1) * 2);
  let bDist = 0, cDist = 0;
  for (let i = 0; i < 64; i++) bDist += Math.abs(a.block[i] - b.block[i]);
  for (let i = 0; i < 48; i += 3) {
    cDist += Math.abs(a.color[i] - b.color[i]) + Math.abs(a.color[i + 1] - b.color[i + 1]) + Math.abs(a.color[i + 2] - b.color[i + 2]);
  }
  const blockSim = 1 - bDist / (64 * 255);
  const colorSim = 1 - cDist / (48 * 255);
  return Math.max(0, Math.min(1, structural * 0.55 + blockSim * 0.25 + colorSim * 0.20));
}

let shelfCache = { at: 0, items: [] };
function shelfFingerprints() {
  if (Date.now() - shelfCache.at < 5 * 60 * 1000) return shelfCache.items;
  const db = loadDb();
  const items = [];
  for (const c of (db.comics || [])) {
    const cov = c.cover;
    if (!cov || cov.type !== 'file' || !cov.file) continue;
    const file = path.join(STORE_DIR, c.id, '_cover', cov.file);
    try {
      if (!fs.existsSync(file)) continue;
      items.push({ comicId: c.id, title: c.title, author: c.author || '', cover: cov.file, buf: fs.readFileSync(file) });
    } catch { /* 忽略单本损坏封面 */ }
  }
  shelfCache = { at: Date.now(), items };
  return items;
}

async function engineShelf(normBuf) {
  const t0 = Date.now();
  const fp = await fingerprint(normBuf);
  const list = shelfFingerprints();
  const scores = await Promise.all(list.map(async (it) => {
    try {
      const f = await fingerprint(it.buf);
      return { comicId: it.comicId, title: it.title, author: it.author, cover: it.cover, buf: it.buf, similarity: compareFp(fp, f) };
    } catch { return null; }
  }));
  const hits = await Promise.all(scores.filter(Boolean).filter((x) => x.similarity >= 0.84)
    .sort((a, b) => b.similarity - a.similarity).slice(0, 8).map(async (x) => {
      let coverDataUrl = '';
      try {
        const thumb = await sharp(x.buf).resize(64, 90, { fit: 'cover' }).jpeg({ quality: 72 }).toBuffer();
        coverDataUrl = `data:image/jpeg;base64,${thumb.toString('base64')}`;
      } catch { /* 缩略图失败不影响识别 */ }
      return { comicId: x.comicId, title: x.title, author: x.author, cover: x.cover, similarity: x.similarity, coverDataUrl };
    }));
  return { ok: true, ms: Date.now() - t0, hits, count: hits.length };
}

/* ---------------- 引擎 1：本地 PP-OCRv5 文字识别 ---------------- */
const NOISE_TITLE = /^(第.{0,6}话|下一话|上一话|目录|封面|广告|免费|最新|更新|完结|连载|扫图|汉化|校对|修图|转载| FULL ?COLOR|RAW|Vol\.?\s*\d+|Chapter\s*\d+|\d+)$/i;
function cleanOcrTitle(s) {
  let t = String(s || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[「『\[\(【]+|[」』\]\)】]+$/g, '').trim();
  if (t.length < 2 || t.length > 60) return '';
  if (NOISE_TITLE.test(t)) return '';
  if (!/[\u3040-\u30ff\u3400-\u9fffA-Za-z]/.test(t)) return '';
  return t;
}
/** OCR 文本噪音评分：证件号、日期、符号串、纯碎片降权，避免把内页公告当作品名 */
function ocrNoisePenalty(t) {
  let p = 0;
  if ((t.match(/\d/g) || []).length >= 3) p += 0.28;
  if ((t.match(/[^\u3040-\u30ff\u3400-\u9fffA-Za-z\s]/g) || []).length >= 2) p += 0.22;
  if (/免許|証|证|番号|住所|氏名|東京都|生|委員|等级|等級/.test(t)) p += 0.24;
  if ([...t].length < 3) p += 0.14;
  return p;
}
async function engineLocalOcr(normBuf) {
  const t0 = Date.now();
  const regions = await localOcrPage(normBuf, 'ja') || [];
  const texts = regions.map((r) => r.text).filter(Boolean);
  const scored = [];
  for (const r of regions) {
    const t = cleanOcrTitle(r.text);
    if (!t) continue;
    const area = (r.x2 - r.x1) * (r.y2 - r.y1);
    const fontScore = Math.min(1, area / 26000);
    const lenScore = t.length >= 3 && t.length <= 24 ? 0.16 : 0.02;
    const weight = Math.max(0.25, 0.52 + fontScore * 0.20 + lenScore - ocrNoisePenalty(t));
    scored.push({ query: t, weight, source: '本地 OCR', engine: 'localOcr', vertical: !!r.vertical });
  }
  // 相邻大字的组合（日文标题常拆成多个框）
  const big = regions.filter((r) => (r.x2 - r.x1) * (r.y2 - r.y1) > 12000)
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1).slice(0, 6);
  if (big.length > 1) {
    const joined = cleanOcrTitle(big.map((r) => r.text).join(' '));
    if (joined) scored.unshift({ query: joined, weight: 0.92, source: '本地 OCR', engine: 'localOcr' });
  }
  return { ok: true, ms: Date.now() - t0, hits: scored, text: texts.join(' '), count: scored.length };
}

/* ---------------- 引擎 2：SauceNAO 网页以图搜图 ---------------- */
async function engineSauceNao(normBuf) {
  const t0 = Date.now();
  try {
    const fd = new FormData();
    fd.append('file', new Blob([normBuf], { type: 'image/jpeg' }), 'search.jpg');
    const r = await withTimeout(fetch('https://saucenao.com/search.php', {
      method: 'POST', body: fd, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36' },
    }), 14000, 'SauceNAO');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const html = await r.text();
    if (/The anonymous account type does not permit API usage/.test(html)) throw new Error('匿名 API 受限');
    const $ = cheerio.load(html);
    const hits = [];
    $('.result').each((_, el) => {
      const box = $(el);
      const sim = parseFloat(String(box.find('.resultsimilarityinfo').first().text()).replace('%', '')) || 0;
      const title = box.find('.resulttitle').first().text().replace(/\s+/g, ' ').trim();
      if (!title || sim < 25) return;
      let link = '';
      box.find('.resultcontent a.linkify').each((__, a) => {
        const h = $(a).attr('href') || '';
        if (/^https?:\/\//.test(h) && !/saucenao\.com/.test(h) && !link) link = h;
      });
      hits.push({ query: title, link, similarity: sim, weight: sim >= 70 ? 0.55 + (sim / 100) * 0.42 : 0.28 + (sim / 100) * 0.36, source: 'SauceNAO', engine: 'saucenao' });
    });
    hits.sort((a, b) => b.similarity - a.similarity);
    return { ok: true, ms: Date.now() - t0, hits: hits.slice(0, 8), count: hits.length };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e.message, hits: [], count: 0 };
  }
}

/* ---------------- 引擎 3：trace.moe 动画截图识别 ---------------- */
async function engineTraceMoe(normBuf) {
  const t0 = Date.now();
  try {
    const fd = new FormData();
    fd.append('image', new Blob([normBuf], { type: 'image/jpeg' }), 'search.jpg');
    const r = await withTimeout(fetch('https://api.trace.moe/search?cutBorders', { method: 'POST', body: fd }), 14000, 'trace.moe');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const top = (j.result || []).filter((x) => (x.similarity || 0) >= 0.62).slice(0, 3);
    const ids = [...new Set(top.map((x) => x.anilist).filter(Boolean))];
    if (!ids.length) return { ok: true, ms: Date.now() - t0, hits: [], count: 0 };
    const gq = await withTimeout(fetch('https://graphql.anilist.co', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'query($ids:[Int]){Page(page:1,perPage:20){media(id_in:$ids){id title{romaji native english} coverImage{large}}} }',
        variables: { ids },
      }),
    }), 8000, 'AniList');
    const gj = await gq.json();
    const byId = new Map(((gj.data?.Page?.media) || []).map((m) => [m.id, m]));
    const hits = top.map((x) => {
      const m = byId.get(x.anilist);
      if (!m) return null;
      const title = [m.title?.english, m.title?.romaji, m.title?.native].filter(Boolean)[0];
      if (!title) return null;
      return {
        query: title, translated: m.title?.native || '', similarity: Math.round((x.similarity || 0) * 100),
        weight: 0.5 + x.similarity * 0.48, source: 'trace.moe', engine: 'tracemoe',
        link: x.video || '', episode: x.episode || null,
      };
    }).filter(Boolean);
    return { ok: true, ms: Date.now() - t0, hits, count: hits.length };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e.message, hits: [], count: 0 };
  }
}

/* ---------------- 引擎 4：视觉模型理解封面 / 截图 ---------------- */
async function engineVision(normBuf) {
  const t0 = Date.now();
  try {
    const db = loadDb();
    const t = db.settings?.translate;
    if (!t?.baseUrl || !t?.apiKey) throw new Error('未配置视觉模型');
    const prompt = `你是漫画/动画/小说封面识别专家。仔细看这张图，识别其中出现的作品标题、系列名、作者名、角色名。\n` +
      `只输出 JSON：{"titles":["作品标题（按画面原文，可多个）"],"author":"作者","characters":["角色名"],"kind":"manga|novel|anime|other"}\n` +
      `注意：不要把出版社标语、宣传语、价格、话数当成标题。只输出 JSON。`;
    const r = await withTimeout(fetch(String(t.baseUrl).replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t.apiKey },
      body: JSON.stringify({
        model: 'glm-4.6v-flash',
        messages: [{ role: 'user', content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${normBuf.toString('base64')}` } },
        ] }],
        max_tokens: 512, thinking: { type: 'disabled' },
      }),
    }), 18000, '视觉模型');
    if (!r.ok) {
      const txt = await r.text();
      throw new Error(`HTTP ${r.status} ${txt.slice(0, 80)}`);
    }
    const j = await r.json();
    let s = String(j?.choices?.[0]?.message?.content || '').trim();
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('视觉模型未返回 JSON');
    const obj = JSON.parse(s.slice(a, b + 1));
    const hits = [];
    for (const title of (Array.isArray(obj.titles) ? obj.titles : [])) {
      const q = cleanOcrTitle(title);
      if (q) hits.push({ query: q, weight: 1.0, source: '视觉识别', engine: 'vision', kind: obj.kind || '' });
    }
    for (const ch of (Array.isArray(obj.characters) ? obj.characters : []).slice(0, 3)) {
      const q = cleanOcrTitle(ch);
      if (q) hits.push({ query: q, weight: 0.55, source: '角色识别', engine: 'vision', isCharacter: true });
    }
    return { ok: true, ms: Date.now() - t0, hits, author: obj.author || '', kind: obj.kind || '', count: hits.length };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e.message, hits: [], count: 0 };
  }
}

/* ---------------- 候选融合：中文译名映射 + 打分去重 ---------------- */
function mergeCandidates(engineResults) {
  const raw = [];
  for (const [name, res] of Object.entries(engineResults)) {
    for (const h of (res.hits || [])) {
      if (h?.query) raw.push({ ...h, engine: h.engine || name });
    }
  }
  const pack = zhPackEntries();
  const alias = zhAliasMap();
  const out = new Map();
  const add = (query, weight, source, extra = {}) => {
    const q = String(query || '').trim();
    if (!q || q.length > 60) return;
    const k = normKey(q);
    if (!k || k.length < 2) return;
    const prev = out.get(k);
    if (prev) {
      prev.score = Math.max(prev.score, weight) + (prev.engine === extra.engine ? 0 : 0.14);
      prev.sources = [...new Set([...prev.sources, source])];
      if (extra.link && !prev.link) prev.link = extra.link;
      if (extra.cover && !prev.cover) prev.cover = extra.cover;
      return;
    }
    out.set(k, {
      query: q, score: weight, sources: [source], engine: extra.engine || '',
      link: extra.link || '', cover: extra.cover || '', category: extra.category || '',
      similarity: extra.similarity || 0, isCharacter: !!extra.isCharacter,
    });
  };
  for (const h of raw) {
    const w = h.weight || 0.7;
    add(h.query, w, h.source, h);
    // 中文别名 / 内置中文包映射：把 OCR 出的日文/罗马音/英文名转成中文检索词
    const nk = normKey(h.query);
    if (alias[h.query]) add(alias[h.query], w + 0.18, '中文译名映射', { engine: 'alias', category: 'manga' });
    for (const [zh, en] of Object.entries(alias)) {
      if (normKey(en) === nk && zh !== h.query) { add(zh, w + 0.16, '中文译名映射', { engine: 'alias' }); break; }
    }
    let matched = zhPackLookup(h.query);
    if (!matched) {
      for (const e of pack) {
        if ((e.keys || []).some((k) => { const n = normKey(k); return n.length >= 3 && (nk.includes(n) || n.includes(nk)); })) {
          matched = e; break;
        }
      }
    }
    if (matched?.titleZh) add(matched.titleZh, w + 0.2, '中文译名映射', { engine: 'zhpack', category: matched.category || '' });
  }
  const list = [...out.values()].sort((a, b) => {
    // 中文名略优先（用户检索习惯），其次得分
    const ac = /[\u4e00-\u9fff]/.test(a.query) ? 0.06 : 0;
    const bc = /[\u4e00-\u9fff]/.test(b.query) ? 0.06 : 0;
    return (b.score + bc) - (a.score + ac);
  }).slice(0, 18);
  return list.map((x) => ({
    query: x.query,
    label: x.sources.join(' · '),
    source: x.engine,
    confidence: Math.min(0.99, Math.round(x.score * 100) / 100),
    category: x.category,
    link: x.link,
    cover: x.cover,
    isCharacter: x.isCharacter,
  }));
}

const recognizeCache = new Map();
export function registerImageSearch(app) {
  const router = express.Router();

  /** 以图搜图：多引擎并行识别（本地 OCR + 书架相似封面 + SauceNAO + trace.moe + 视觉模型） */
  router.post('/recognize', upload.single('file'), async (req, res) => {
    try {
      const fileBuf = req.file?.buffer || (() => {
        const s = String(req.body?.imageDataUrl || '');
        const m = s.match(/^data:image\/[a-z0-9+.-]+;base64,(.+)$/i);
        return m ? Buffer.from(m[1], 'base64') : null;
      })();
      if (!fileBuf || !fileBuf.length) return res.status(400).json({ error: '请上传图片' });
      const sha = crypto.createHash('sha256').update(fileBuf).digest('hex');
      const hit = recognizeCache.get(sha);
      if (hit && Date.now() - hit.at < 10 * 60 * 1000) return res.json({ ...hit.data, cached: true });

      const t0 = Date.now();
      const normBuf = await normalizeImage(fileBuf);
      const [localOcr, shelf, saucenao, tracemoe, vision] = await Promise.allSettled([
        engineLocalOcr(normBuf), engineShelf(normBuf), engineSauceNao(normBuf),
        engineTraceMoe(normBuf), engineVision(normBuf),
      ]);
      const engines = {
        localOcr: localOcr.status === 'fulfilled' ? localOcr.value : { ok: false, error: String(localOcr.reason?.message || localOcr.reason), hits: [] },
        shelf: shelf.status === 'fulfilled' ? shelf.value : { ok: false, error: String(shelf.reason?.message || shelf.reason), hits: [] },
        saucenao: saucenao.status === 'fulfilled' ? saucenao.value : { ok: false, error: String(saucenao.reason?.message || saucenao.reason), hits: [] },
        tracemoe: tracemoe.status === 'fulfilled' ? tracemoe.value : { ok: false, error: String(tracemoe.reason?.message || tracemoe.reason), hits: [] },
        vision: vision.status === 'fulfilled' ? vision.value : { ok: false, error: String(vision.reason?.message || vision.reason), hits: [] },
      };
      const candidates = mergeCandidates(engines);
      // 书架相似命中直接转成可点击候选（排最前，用户自己书里的图最快定位）
      for (const h of (engines.shelf.hits || []).slice(0, 3).reverse()) {
        if (!candidates.some((c) => normKey(c.query) === normKey(h.title))) {
          candidates.unshift({ query: h.title, label: `书架相似 ${Math.round(h.similarity * 100)}%`, source: 'shelf', confidence: h.similarity, category: '', link: '', cover: h.cover });
        }
      }
      const data = {
        candidates: candidates.slice(0, 18),
        hits: engines.shelf.hits || [],
        ocrText: engines.localOcr.text || '',
        engines: Object.fromEntries(Object.entries(engines).map(([k, v]) => [k, {
          ok: v.ok, ms: v.ms, count: v.count ?? (v.hits || []).length, error: v.error || null,
        }])),
        elapsedMs: Date.now() - t0,
        cached: false,
      };
      recognizeCache.set(sha, { at: Date.now(), data });
      if (recognizeCache.size > 60) recognizeCache.delete(recognizeCache.keys().next().value);
      res.json(data);
    } catch (e) {
      res.status(500).json({ error: e?.message || '图片识别失败' });
    }
  });

  /* 检索页「直达在线来源」可用性探测：
     仅当检索结果中的作品确实能在在线来源搜到可读页面时，检索卡片才显示直达按钮。
     注意：这个按钮只出现在检索页，在线来源结果卡片上不加外链直达。 */
  const availCache = new Map();
  router.post('/direct-availability', async (req, res) => {
    try {
      const titles = [...new Set((Array.isArray(req.body?.titles) ? req.body.titles : [])
        .map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 24);
      if (!titles.length) return res.json({ availability: {} });
      const cacheKey = titles.join('|');
      const cached = availCache.get(cacheKey);
      if (cached && Date.now() - cached.at < 5 * 60 * 1000) {
        return res.json({ availability: cached.data, cached: true });
      }
      let health = {};
      try { health = JSON.parse(fs.readFileSync(HEALTH_FILE, 'utf8')); } catch { /* 首次无健康文件 */ }
      const sources = allJsSources()
        .map((s) => ({ ...s, key: String(s.id || '').replace(/^js:/, ''), raw: getJsSource(s.id) }))
        .filter((s) => s.raw && health[s.key]?.ok !== false)
        .sort((a, b) => (health[a.key]?.ms || 99999) - (health[b.key]?.ms || 99999))
        .slice(0, 5);
      if (!sources.length) return res.json({ availability: {} });
      const nameOf = (s) => s.name || s.key;
      const keyOf = (s) => String(s.key || s.id).replace(/^js:/, '');
      const availability = {};
      await Promise.all(titles.map(async (title) => {
        const tk = normKey(title);
        const found = [];
        await Promise.all(sources.map(async (s) => {
          try {
            const items = await withTimeout(jsSearch(s.raw, title, 1), 5500, nameOf(s));
            for (const it of (items || []).slice(0, 12)) {
              const itk = normKey(it.title || '');
              // 命中判定：标题互相包含，或共有 ≥2 个汉字 / ≥4 个拉丁字符
              let hit = false;
              if (tk.length >= 2 && itk.length >= 2 && (itk.includes(tk) || tk.includes(itk))) hit = true;
              if (!hit) {
                const zhA = (title.match(/[\u4e00-\u9fff]/g) || []);
                const zhB = (it.title || '').match(/[\u4e00-\u9fff]/g) || [];
                const setB = new Set(zhB);
                const common = zhA.filter((c) => setB.has(c)).length;
                if (common >= 3 && common / Math.max(1, zhA.length, zhB.length) >= 0.6) hit = true;
              }
              if (hit) {
                found.push({ sourceId: keyOf(s), sourceName: nameOf(s), title: it.title, link: it.link || '' });
                break;
              }
            }
          } catch { /* 单源失败不影响其它 */ }
        }));
        availability[title] = { count: found.length, sources: found.slice(0, 5) };
      }));
      availCache.set(cacheKey, { at: Date.now(), data: availability });
      if (availCache.size > 40) availCache.delete(availCache.keys().next().value);
      res.json({ availability, cached: false });
    } catch (e) {
      res.status(500).json({ error: e?.message || '可用性检测失败' });
    }
  });

  app.use('/api/image-search', router);
}
