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
   key = cv-novel-translate:<comicId>  →  { <chapterId>: 译文正文 }          */
function novelKey(comicId: string) { return `cv-novel-translate:${comicId}`; }
export function readNovelTranslation(comicId: string, chapterId: string): string | null {
  try {
    const map = JSON.parse(localStorage.getItem(novelKey(comicId)) || '{}') as Record<string, string>;
    return map[chapterId] || null;
  } catch { return null; }
}
export function writeNovelTranslation(comicId: string, chapterId: string, text: string) {
  try {
    const key = novelKey(comicId);
    const map = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, string>;
    map[chapterId] = text;
    localStorage.setItem(key, JSON.stringify(map));
  } catch { /* 配额忽略：译文仍在本页显示 */ }
  emit(comicKeyOf(comicId));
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
