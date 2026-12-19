import type { Chapter, Comic } from '../types';

/**
 * AI 译文统一存储层。
 * 阅读器 / 详情页 / 全局预翻译管理器共用同一份 localStorage 缓存，
 * key 规则必须与旧版阅读器完全一致（`cv-translate:<comicKey>` + `<chapterId>::<pageIdx>`），
 * 否则预翻译好的译文在阅读器里读不到。
 */
export function comicKeyOf(comicId?: string, title?: string) {
  return comicId || `share:${title || ''}`;
}

export function transKey(comicId?: string, title?: string) {
  return `cv-translate:${comicKeyOf(comicId, title)}`;
}

export function pageKey(chapterId: string, idx: number) {
  return `${chapterId}::${idx}`;
}

/* v115：原文/译文视图选择持久化。
   用户手动切到「原文」后，即使后台翻译写入新译文、或组件重挂载，也不应被重置回译文。 */
export type TranslateView = 'original' | 'translated' | 'auto';
function translateViewKey(comicId?: string, title?: string) {
  return `cv-translate-view:${comicKeyOf(comicId, title)}`;
}
export function readTranslateView(comicId?: string, title?: string): TranslateView {
  try {
    const v = localStorage.getItem(translateViewKey(comicId, title));
    return v === 'original' || v === 'translated' || v === 'auto' ? v : 'auto';
  } catch { return 'auto'; }
}
export function writeTranslateView(view: TranslateView, comicId?: string, title?: string) {
  try { localStorage.setItem(translateViewKey(comicId, title), view); } catch { /* 忽略 */ }
}

type TransMap = Record<string, string>;
type Listener = (comicKey: string) => void;
const listeners = new Set<Listener>();

/** 订阅译文变化（key 为 comicKey，便于只刷新当前漫画） */
export function subscribeTranslations(fn: Listener) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function emit(comicKey: string) {
  listeners.forEach((fn) => fn(comicKey));
}

/* 跨标签页同步：另一个标签预翻译完，本标签阅读器也能立刻看到译文 */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key || !e.key.startsWith('cv-translate:')) return;
    emit(e.key.slice('cv-translate:'.length));
  });
}

export function readTranslations(comicId?: string, title?: string): TransMap {
  try {
    return JSON.parse(localStorage.getItem(transKey(comicId, title)) || '{}') as TransMap;
  } catch {
    return {};
  }
}

export function writeTranslation(
  comicId: string | undefined,
  title: string | undefined,
  chapterId: string,
  pageIdx: number,
  url: string,
) {
  const key = transKey(comicId, title);
  const map = readTranslations(comicId, title);
  map[pageKey(chapterId, pageIdx)] = url;
  try { localStorage.setItem(key, JSON.stringify(map)); } catch { /* 配额忽略 */ }
  emit(comicKeyOf(comicId, title));
  return map;
}

/** v13 清空整本漫画的本地译文缓存（配合服务端「重新翻译」使用） */
export function clearTranslations(comicId?: string, title?: string) {
  const key = transKey(comicId, title);
  try { localStorage.removeItem(key); } catch { /* 忽略 */ }
  emit(comicKeyOf(comicId, title));
}

/** 从译文图 URL 提取缓存 key（形如 /api/translate/image/<key>.png），用于范围重翻只删指定页的服务端图 */
export function cacheKeyFromUrl(url?: string): string | null {
  if (!url) return null;
  const m = /\/api\/translate\/image\/([^/?]+)\.png/.exec(url);
  return m ? m[1] : null;
}

/**
 * v115 按页/章删除本地译文缓存（范围重翻用，不影响其他页）。
 * 返回被删除页对应的服务端缓存 key 列表（从 URL 提取），供 clearKeys 精确清除。
 */
export function removeTranslations(
  comicId: string | undefined,
  title: string | undefined,
  filter: { ci?: number; chapterIds?: string[]; chapters?: Chapter[] },
): string[] {
  const map = readTranslations(comicId, title);
  const removedKeys: string[] = [];
  const removeIf = (k: string) => {
    if (map[k]) { const key = cacheKeyFromUrl(map[k]); if (key) removedKeys.push(key); delete map[k]; }
  };
  if (filter.chapterIds && filter.chapters) {
    for (const ch of filter.chapters) {
      if (!filter.chapterIds.includes(ch.id)) continue;
      ch.pages.forEach((_, i) => removeIf(pageKey(ch.id, i)));
    }
  } else if (filter.chapterIds && !filter.chapters) {
    for (const k of Object.keys(map)) {
      const chId = k.split('::')[0];
      if (filter.chapterIds.includes(chId)) removeIf(k);
    }
  }
  try { localStorage.setItem(transKey(comicId, title), JSON.stringify(map)); } catch { /* 忽略 */ }
  emit(comicKeyOf(comicId, title));
  return removedKeys;
}

/**
 * 译文分享：把服务端下发的「章节ID::页序号 → 译文图URL」映射合并进本地缓存。
 * 不覆盖本地已有条目（本地可能是更新的译后编辑版本）；返回合并后的映射。
 */
export function mergeTranslations(
  comicId: string | undefined,
  title: string | undefined,
  incoming: Record<string, string> | null | undefined,
): TransMap {
  const map = readTranslations(comicId, title);
  let changed = false;
  if (incoming && typeof incoming === 'object') {
    for (const [k, v] of Object.entries(incoming)) {
      if (typeof v === 'string' && v && !map[k]) { map[k] = v; changed = true; }
    }
  }
  if (changed) {
    try { localStorage.setItem(transKey(comicId, title), JSON.stringify(map)); } catch { /* 忽略 */ }
    emit(comicKeyOf(comicId, title));
  }
  return map;
}

/** 某章已翻译页数 */
export function chapterTranslatedCount(comicId: string | undefined, title: string | undefined, ch: Chapter) {
  const map = readTranslations(comicId, title);
  let n = 0;
  for (let i = 0; i < ch.pages.length; i++) if (map[pageKey(ch.id, i)]) n++;
  return n;
}

/** 整本已翻译页数 */
export function comicTranslatedCount(comicId: string | undefined, title: string | undefined, chapters: Chapter[]) {
  return chapters.reduce((sum, ch) => sum + chapterTranslatedCount(comicId, title, ch), 0);
}

/* --------------------------- 小说章节译文缓存 ---------------------------
   小说是纯文本，按「作品 / 章节」整章缓存译文，独立于漫画逐页译文。
   v130：localStorage 单 key 存整本书，书大了必超配额且被静默丢弃（用户反馈
   "英文版翻译没保存，还得重译"）。改为 IndexedDB 持久化 + 内存镜像（同步读），
   localStorage 只作首装迁移来源。key = <comicId> → { <chapterId>: 译文正文 } */
function novelKey(comicId: string) { return `cv-novel-translate:${comicId}`; }
const novelMem = new Map<string, Record<string, string>>();
let novelIdbReady: Promise<IDBDatabase | null> | null = null;

function openNovelIdb(): Promise<IDBDatabase | null> {
  if (novelIdbReady) return novelIdbReady;
  novelIdbReady = new Promise((resolve) => {
    try {
      const req = indexedDB.open('cv-novel-translations', 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('books'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return novelIdbReady;
}

/** 启动时把 IndexedDB 里的整本译文加载进内存镜像（含 localStorage 旧数据迁移） */
export async function initNovelTranslationCache(): Promise<void> {
  // 旧版 localStorage 数据迁移：读出非空的 key 逐本写入 IndexedDB
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('cv-novel-translate:')) {
        const comicId = k.slice('cv-novel-translate:'.length);
        const map = JSON.parse(localStorage.getItem(k) || '{}') as Record<string, string>;
        if (Object.keys(map).length && !novelMem.has(comicId)) {
          novelMem.set(comicId, map);
          const db = await openNovelIdb();
          if (db) db.transaction('books', 'readwrite').objectStore('books').put(map, comicId);
        }
      }
    }
  } catch { /* 迁移失败不影响新数据 */ }
  const db = await openNovelIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction('books', 'readonly');
      const store = tx.objectStore('books');
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) {
          const comicId = String(cur.key);
          if (!novelMem.has(comicId)) {
            const map = cur.value as Record<string, string>;
            if (map && typeof map === 'object') novelMem.set(comicId, map);
          }
          cur.continue();
        } else resolve();
      };
      req.onerror = () => resolve();
    } catch { resolve(); }
  });
}

export function readNovelTranslation(comicId: string, chapterId: string): string | null {
  return novelMem.get(comicId)?.[chapterId] || null;
}
export function writeNovelTranslation(comicId: string, chapterId: string, text: string) {
  const map = novelMem.get(comicId) || {};
  map[chapterId] = text;
  novelMem.set(comicId, map);
  openNovelIdb().then((db) => { if (db) db.transaction('books', 'readwrite').objectStore('books').put(map, comicId); });
  try { localStorage.setItem(novelKey(comicId), JSON.stringify(map)); } catch { /* 大书超配额：IndexedDB 已兜底 */ }
  emit(comicKeyOf(comicId));
}

/** 术语库改动后同步改写已缓存译文：把 [(旧译名, 新译名)] 全量替换到每章译文 */
export function rewriteNovelTranslations(comicId: string, replacements: [string, string][]) {
  const useful = replacements.filter(([a, b]) => a && b && a !== b);
  if (!useful.length) return 0;
  const map = novelMem.get(comicId);
  if (!map) return 0;
  let hit = 0;
  for (const [chId, text] of Object.entries(map)) {
    let t = text;
    for (const [a, b] of useful) {
      if (t.includes(a)) { t = t.split(a).join(b); hit++; }
    }
    if (t !== text) map[chId] = t;
  }
  if (hit) {
    openNovelIdb().then((db) => { if (db) db.transaction('books', 'readwrite').objectStore('books').put(map, comicId); });
    try { localStorage.setItem(novelKey(comicId), JSON.stringify(map)); } catch { /* 同上 */ }
    emit(comicKeyOf(comicId));
  }
  return hit;
}

export interface TransJob {
  comicId: string;
  title: string;
  chapterId: string;
  chapterTitle: string;
  pageIdx: number;
  url: string;
}

/** 从漫画构造待翻译页任务（跳过已缓存的页），chapterIds 为空表示全书 */
export function jobsFromComic(comic: Comic, chapterIds?: string[]): TransJob[] {
  const chapters = chapterIds?.length
    ? comic.chapters.filter((c) => chapterIds.includes(c.id))
    : comic.chapters;
  const map = readTranslations(comic.id, comic.title);
  const jobs: TransJob[] = [];
  for (const ch of chapters) {
    ch.pages.forEach((p, idx) => {
      if (p.url && !map[pageKey(ch.id, idx)]) {
        jobs.push({
          comicId: comic.id,
          title: comic.title,
          chapterId: ch.id,
          chapterTitle: ch.title,
          pageIdx: idx,
          url: p.url,
        });
      }
    });
  }
  return jobs;
}
