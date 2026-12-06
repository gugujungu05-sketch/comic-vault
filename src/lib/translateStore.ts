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
