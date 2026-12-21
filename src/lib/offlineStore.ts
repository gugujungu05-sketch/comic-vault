/**
 * 书架 / 详情 / 章节正文的本地离线快照（IndexedDB）。
 *
 * 背景：服务端为了多端实时互通，/api/ 数据一律不缓存；但用户明确要求
 * 「书架本地不需要联网也能看」。这里的策略是读写分离：
 *  - 联网时：每次成功加载书架/详情/章节后自动落盘一份快照；
 *  - 断网时：请求失败自动回退本地快照，书架、详情、已读章节照常可用。
 *  - 图片/封面由 Service Worker 的 Cache Storage 持久化，配合这里的文本快照。
 */
import type { Comic, ComicSummary, Stats } from '../types';

const DB_NAME = 'cv-offline-v1';
const STORE = 'kv';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB 不可用'));
  if (dbPromise) return dbPromise;
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开离线库失败'));
  });
  dbPromise = p.catch((err: unknown) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

export async function offlineGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function offlineSet(key: string, value: unknown): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* 配额满 / 隐私模式：静默降级，不影响在线功能 */
  }
}

export async function offlineDel(key: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* 忽略 */ }
}

export interface ShelfSnapshot {
  comics: ComicSummary[];
  stats?: Stats | null;
  savedAt: number;
  userId: string;
}

const shelfKey = (userId: string) => `shelf:${userId || 'anon'}`;
const comicKey = (comicId: string) => `comic:${comicId}`;
const chapterKey = (comicId: string, chapterId: string) => `chap:${comicId}:${chapterId}`;
const INDEX_KEY = 'offline:chapter-index';

export function saveShelfSnapshot(userId: string, comics: ComicSummary[], stats?: Stats | null): void {
  void offlineSet(shelfKey(userId), { comics, stats: stats ?? null, savedAt: Date.now(), userId } satisfies ShelfSnapshot);
}

export async function loadShelfSnapshot(userId: string): Promise<ShelfSnapshot | null> {
  const snap = await offlineGet<ShelfSnapshot>(shelfKey(userId));
  if (snap?.comics) return snap;
  return loadLatestShelfSnapshot();
}

/** 不依赖登录态：取本机最近保存的一份书架快照 */
export async function loadLatestShelfSnapshot(): Promise<ShelfSnapshot | null> {
  try {
    const db = await openDb();
    const all = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).openCursor();
      const out: Record<string, unknown> = {};
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) { out[String(cur.key)] = cur.value; cur.continue(); }
        else resolve(out);
      };
      req.onerror = () => reject(req.error);
    });
    let best: ShelfSnapshot | null = null;
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith('shelf:')) continue;
      const s = v as ShelfSnapshot;
      if (s?.comics?.length && (!best || (s.savedAt || 0) > (best.savedAt || 0))) best = s;
    }
    return best;
  } catch {
    return null;
  }
}

const STATS_KEY = 'offline:stats';

export function saveStatsSnapshot(stats: Stats): void {
  void offlineSet(STATS_KEY, stats);
}

export function loadStatsSnapshot(): Promise<Stats | null> {
  return offlineGet<Stats>(STATS_KEY);
}

export function saveComicSnapshot(comic: Comic): void {
  if (comic?.id) void offlineSet(comicKey(comic.id), comic);
}

export function loadComicSnapshot(comicId: string): Promise<Comic | null> {
  return offlineGet<Comic>(comicKey(comicId));
}

export interface ChapterSnapshot {
  text: string;
  html?: string;
  savedAt: number;
}

export async function loadChapterSnapshot(comicId: string, chapterId: string): Promise<ChapterSnapshot | null> {
  return offlineGet<ChapterSnapshot>(chapterKey(comicId, chapterId));
}

export async function saveChapterSnapshot(
  comicId: string,
  chapterId: string,
  data: { text?: string; html?: string },
): Promise<void> {
  const key = chapterKey(comicId, chapterId);
  await offlineSet(key, { text: data.text || '', html: data.html || '', savedAt: Date.now() } satisfies ChapterSnapshot);
  // 限制缓存章节数，防止长期使用撑爆磁盘配额
  const idx = (await offlineGet<string[]>(INDEX_KEY)) || [];
  const next = [key, ...idx.filter((k) => k !== key)].slice(0, 200);
  await offlineSet(INDEX_KEY, next);
  for (const old of idx.slice(200)) await offlineDel(old);
}

export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}
