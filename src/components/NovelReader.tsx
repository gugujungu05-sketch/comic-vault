import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, absoluteUrl, mediaUrl, translation, online } from '../lib/api';
import { readNovelTranslation, writeNovelTranslation, initNovelTranslationCache, rewriteNovelTranslations } from '../lib/translateStore';
import { loadChapterSnapshot, saveChapterSnapshot } from '../lib/offlineStore';
import type { Comic, GlossaryTerm } from '../types';

/**
 * 小说阅读器：上下滑动连续阅读，像主流小说 App 一样
 * - 章节正文按需加载（只拉当前章，秒开）
 * - 连续阅读：把相邻章节拼起来滚动、滚动到底自动续下一章，章节间只用小标题分隔（不再每话一个大标题/封面）
 * - 自动分好的目录可随时跳转
 * - 进度条可拖动定位，滚动进度自动记忆
 * - 字号 / 行距 / 阅读背景可调并记住
 */
const PREFS_KEY = 'cv-novel-prefs';
type Theme = 'dark' | 'sepia' | 'green' | 'light';
interface Prefs { fontSize: number; lineHeight: number; theme: Theme; continuous: boolean }
interface Segment { idx: number; text: string; html?: string }
/** 把正文拆成「文字段 / 插图」：后端把 EPUB <img> 落成 [[IMG:url]] 占位符 */
type Block = { t: 'p'; v: string } | { t: 'img'; v: string };
function textBlocks(text: string): Block[] {
  const out: Block[] = [];
  const re = /\[\[IMG:([^\]]+)\]\]/g;
  let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const before = text.slice(last, m.index).split(/\n+/).map((s) => s.trim()).filter(Boolean);
    for (const p of before) out.push({ t: 'p', v: p });
    out.push({ t: 'img', v: m[1] });
    last = m.index + m[0].length;
  }
  const tail = text.slice(last).split(/\n+/).map((s) => s.trim()).filter(Boolean);
  for (const p of tail) out.push({ t: 'p', v: p });
  return out;
}

/** 正文插图：加载失败时用可见占位代替直接消失（源站防盗链 / 图片损坏时不再「插画不见了」）。
 *  绝不加 crossOrigin：同源 /api/files 图片无需 CORS，加了反而触发浏览器 CORS 校验导致加载失败。 */
function NovelIllustration({ src, title }: { src: string; title: string }) {
  const [failed, setFailed] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => { setFailed(false); setZoomed(false); }, [src]);
  if (failed || !src) {
    return (
      <div className="novel-illus-fallback" title={`${title} · 插图`}>
        <span>插画加载失败</span>
        <a href={mediaUrl(src)} target="_blank" rel="noopener">点此打开原图</a>
      </div>
    );
  }
  return (
    <img
      className="novel-illus"
      src={mediaUrl(src)}
      alt={`${title} · 插图`}
      loading="lazy"
      style={zoomed ? { cursor: 'zoom-out', maxWidth: '100%' } : undefined}
      onError={() => setFailed(true)}
      onClick={(e) => { e.stopPropagation(); setZoomed((v) => !v); }}
    />
  );
}


/** 富文本 EPUB 章节：用 Shadow DOM 隔开原书 CSS（body/p/h1 等规则不会污染全站界面），
 *  里面直接渲染服务端保留的原书 HTML/CSS/字体——自定义混淆字体书与带复杂排版的 EPUB 都能原样显示。
 *  注意：Chromium 不会加载 Shadow DOM 内部 @font-face 定义的字体（浏览器限制），
 *  必须把 @font-face 提升到 document.head 全局注册，自定义混淆字体（乱文 EPUB）才会真正生效。 */
let epubFontStyleEl: HTMLStyleElement | null = null;
const epubFontFaces = new Set<string>();
function registerEpubFontFaces(html: string) {
  if (typeof document === 'undefined') return;
  const faces = html.match(/@font-face\s*\{[^}]*\}/gi) || [];
  if (!faces.length) return;
  if (!epubFontStyleEl) {
    epubFontStyleEl = document.createElement('style');
    epubFontStyleEl.id = 'cv-epub-fonts';
    document.head.appendChild(epubFontStyleEl);
  }
  for (const face of faces) {
    const key = face.replace(/\s+/g, ' ').trim();
    if (epubFontFaces.has(key)) continue;
    epubFontFaces.add(key);
    epubFontStyleEl.appendChild(document.createTextNode(`${face}\n`));
  }
}
/** 富文本 EPUB 里的资源地址跨域补全：
 *  服务端返回的 HTML 里字体/图片是相对地址（/api/files/...），在 GitHub Pages 上
 *  会被解析到 Pages 静态站域名导致 404（字体 unloaded、插图裂图）。
 *  与 ReaderView 译文图同一套修复：渲染前统一用 absoluteUrl() 补上后端域名。
 *  absoluteUrl 对绝对地址幂等，同源部署（apiBase 为空）原样返回，行为不变。 */
function absolutizeEpubHtml(html: string): string {
  return html.replace(
    /(url\(\s*['"]?|(?<=["']))(\/api\/[^"')\s]+)/g,
    (_, prefix, u) => `${prefix}${absoluteUrl(u)}`,
  );
}

function RichHtml({ html, fontSize, lineHeight, fg, chapterTitles, onChapterLink }: {
  html: string; fontSize: number; lineHeight: number; fg?: string;
  chapterTitles?: string[]; onChapterLink?: (title: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  // 回调放 ref，避免 effect 因函数引用变化而重复重建 shadow DOM
  const onChapterLinkRef = useRef(onChapterLink);
  onChapterLinkRef.current = onChapterLink;
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let resolved = absolutizeEpubHtml(html);
    // 白底根因：EPUB 原书 CSS 常带 `body/p{background:#fff}`、`background-image:linear-gradient(...)` 或
    // 内联 style="background:white"，在 shadow DOM 里优先级高于我们的 .epub-body 规则 → 文字底下透出白色填充块。
    // 这里把原书 styles / 内联样式里的所有背景声明（含 background-image 渐变）强制剥掉，再补 !important 兜底。
    const stripBg = (s: string) => s.replace(/background(-color|-image)?\s*:\s*[^;}"']+/gi, 'background:transparent');
    resolved = resolved
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (s) => stripBg(s))
      .replace(/\sstyle\s*=\s*"([^"]*)"/gi, (_m, v: string) => ` style="${v.replace(/background(-color|-image)?\s*:\s*[^;]+;?/gi, '')}"`);
    // 原书 HTML 目录页的 <a href="#">章节名</a> 是空锚点，点了没反应。
    // 若链接文本精确匹配本书某章节标题，转成可点击链接，点击回调按标题跳章。
    if (onChapterLinkRef.current && chapterTitles?.length) {
      const titleSet = new Set(chapterTitles);
      resolved = resolved.replace(/<a\b[^>]*\bhref\s*=\s*["']#["'][^>]*>([\s\S]*?)<\/a>/gi, (full, inner: string) => {
        const label = inner.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
        if (!titleSet.has(label)) return full;
        return `<a href="#" data-cv-chapter="${label.replace(/"/g, '&quot;')}" style="cursor:pointer;text-decoration:underline;color:inherit">${inner}</a>`;
      });
    }
    registerEpubFontFaces(resolved);
    if (!host.shadowRoot) host.attachShadow({ mode: 'open' });
    const root = host.shadowRoot!;
    const color = fg || '#262626';
    root.innerHTML =
      `<style>` +
      `:host{display:block;color:${color};font-size:${fontSize}px;line-height:${lineHeight};}` +
      `.epub-root,.epub-body,.epub-body *{background:transparent !important;color:inherit !important;}` +
      `.epub-body{color:${color};}` +
      `img,video{max-width:100%;height:auto;}` +
      `</style><div class="epub-root"><div class="epub-body">${resolved}</div></div>`;
    // 绑定空锚点目录的点击跳转（shadow DOM 内事件需手动挂）
    root.querySelectorAll('a[data-cv-chapter]').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const t = (a as HTMLElement).getAttribute('data-cv-chapter');
        if (t && onChapterLinkRef.current) onChapterLinkRef.current(t);
      });
    });
  }, [html, fontSize, lineHeight, fg, chapterTitles]);
  return <div ref={hostRef} className="novel-rich-html" />;
}

/**
 * 正文块（模块级稳定组件）。
 * 关键：不能把它定义在 NovelReader 内部——否则 onScroll 里 setRatio 触发重渲染时，
 * React 会把它当成「新组件类型」而卸载重建整棵正文 DOM（含 RichHtml 的 shadowRoot），
 * 高度瞬变导致 .novel-stage 的 scrollTop 被 clamp 到顶部 → 用户「一滑就跳回顶部」。
 * 提到模块级后，滚动重渲染只更新 props，不重建 DOM，滚动位置保持稳定。
 */
function BodyBlocks({ html: rich, shown, useRich, fontSize, lineHeight, fg, themeBg, comicTitle,
  chapterTitles, onChapterLink }: {
  html?: string; shown: string; useRich: boolean; fontSize: number; lineHeight: number;
  fg: string; themeBg: string; comicTitle: string;
  chapterTitles?: string[]; onChapterLink?: (title: string) => void;
}) {
  // 原文模式且有富文本：按原书 CSS/字体/插图渲染；译文模式或无富文本：纯文本显示
  if (!rich || !useRich) {
    return <>{textBlocks(shown).map((b, i) => b.t === 'img'
      ? <NovelIllustration key={i} src={b.v} title={comicTitle} />
      : <p key={i}>{b.v}</p>)}</>;
  }
  return (
    // 纸张容器跟随阅读器主题，不再硬编码米白（原书深色背景块剥离后透出白边 = 「EPUB 白底」）
    <div className="novel-rich-paper" style={{ background: themeBg, boxShadow: '0 8px 28px rgba(0,0,0,.22)' }}>
      <RichHtml html={rich} fontSize={fontSize} lineHeight={lineHeight} fg={fg}
        chapterTitles={chapterTitles} onChapterLink={onChapterLink} />
    </div>
  );
}

const DEFAULT_PREFS: Prefs = { fontSize: 19, lineHeight: 1.9, theme: 'dark', continuous: false };

/** 解析 EPUB 富文本里的目录锚点：h1-h6[id] 与 a[name]，供章内点击跳转 */
function parseAnchors(html: string): { id: string; text: string }[] {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const list: { id: string; text: string }[] = [];
    doc.querySelectorAll('[id]').forEach((el) => {
      const tag = el.tagName.toLowerCase();
      const isHeading = /^h[1-6]$/.test(tag);
      const isNamed = tag === 'a' && (el.getAttribute('name') || el.getAttribute('id'));
      const t = (el.textContent || '').trim();
      const id = el.getAttribute('id') || el.getAttribute('name') || '';
      if (!id) return;
      if ((isHeading || isNamed) && t && t.length <= 80) list.push({ id, text: t });
      else if (isHeading && !t) {
        const sib = el.nextElementSibling?.textContent?.trim().slice(0, 40);
        if (sib) list.push({ id, text: sib });
      }
    });
    return list.slice(0, 300);
  } catch { return []; }
}
const THEMES: Record<Theme, { bg: string; fg: string; sub: string; bar: string; label: string }> = {
  dark: { bg: '#15181e', fg: '#d9dee8', sub: '#8b93a5', bar: '#1c212a', label: '夜间' },
  sepia: { bg: '#f5ecd9', fg: '#4a3b28', sub: '#8a7a60', bar: '#eee1c7', label: '羊皮纸' },
  green: { bg: '#dbe9d6', fg: '#2f4532', sub: '#6b8a70', bar: '#cfe0c8', label: '护眼' },
  light: { bg: '#ffffff', fg: '#23272f', sub: '#7a8290', bar: '#f2f4f7', label: '明亮' },
};
const THEME_ORDER: Theme[] = ['dark', 'sepia', 'green', 'light'];

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Prefs>) } : DEFAULT_PREFS;
  } catch { return DEFAULT_PREFS; }
}

export function NovelReader({
  comic, initialChapterId, initialRatio = 0, onProgress, onExit,
}: {
  comic: Comic;
  initialChapterId?: string;
  /** 0~1，从服务端保存的进度还原 */
  initialRatio?: number;
  onProgress?: (chapterId: string, pageIndex: number) => void;
  onExit: () => void;
}) {
  const chapters = comic.chapters;
  const [chapterIndex, setChapterIndex] = useState(() => {
    const i = chapters.findIndex((c) => c.id === initialChapterId);
    return i >= 0 ? i : 0;
  });
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [text, setText] = useState('');
  const [segments, setSegments] = useState<Segment[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  // 分卷目录折叠：默认展开当前章所在卷；无卷的书退回平铺
  const hasVolumes = chapters.some((c) => !!c.volume);
  const [collapsedVols, setCollapsedVols] = useState<Set<string>>(() => new Set());
  // 从书源重新导入以刷新分卷（在线小说）
  const [refreshingVol, setRefreshingVol] = useState(false);
  async function refreshVolumes() {
    const src = comic.onlineSource;
    if (!src || refreshingVol) return;
    if (!window.confirm('将从此书的在线来源重新抓取章节与分卷（保留阅读进度和收藏），继续吗？')) return;
    setRefreshingVol(true);
    try {
      await online.importBook(src.sourceKey, src.bookId, comic.id);
      window.location.reload();
    } catch (e) {
      window.alert('更新失败：' + (e instanceof Error ? e.message : String(e)));
      setRefreshingVol(false);
    }
  }
  const [chromeVisible, setChromeVisible] = useState(true); // 顶部/底部工具栏显隐（沉浸阅读）
  const [ratio, setRatio] = useState(initialRatio);
  const [html, setHtml] = useState('');
  // 每本书专属术语库（翻译时由服务端自动并入提示词）
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [glossary, setGlossary] = useState<GlossaryTerm[]>(() => Array.isArray(comic.glossary) ? comic.glossary : []);
  const [glossaryMsg, setGlossaryMsg] = useState('');
  // AI 翻译：译文按章节缓存；translateOn 控制显示译文还是原文
  const [translateOn, setTranslateOn] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [transMsg, setTransMsg] = useState('');
  const [transVersion, setTransVersion] = useState(0); // 译文写入后强制刷新显示
  // EPUB 章内目录锚点（toc.ncx 级）：同一 spine 文档里往往含多话，没有锚点就只能整篇滚动
  const [anchors, setAnchors] = useState<{ id: string; text: string }[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<number | null>(null);
  const pendingRatio = useRef(initialRatio);
  const segRefs = useRef<Record<number, HTMLElement | null>>({});
  const segmentsRef = useRef<Segment[]>([]);
  const continuousRef = useRef(prefs.continuous);
  const loadingMoreLock = useRef(false);
  const loadingPrevLock = useRef(false);
  // 定位 effect 只在这一章号真正变化时才把滚动条归零；连续模式追加章节不改它，避免"划着划着跳回第一页"
  const positionedChapter = useRef<number>(-1);

  const chapter = chapters[chapterIndex];
  const th = THEMES[prefs.theme] || THEMES.dark;
  const continuous = prefs.continuous;

  continuousRef.current = continuous;
  segmentsRef.current = segments;

  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* 忽略 */ }
  }, [prefs]);

  // v130：启动时把 IndexedDB 里的整本译文缓存加载进内存（根治"译文没保存要重译"）
  useEffect(() => {
    initNovelTranslationCache().then(() => setTransVersion((v) => v + 1)).catch(() => {});
  }, []);

  // 拉取本书术语库（以服务端为准；没网时沿用 comic 上带下来的）
  useEffect(() => {
    let alive = true;
    translation.getGlossary(comic.id)
      .then((r) => { if (alive && Array.isArray(r.glossary)) setGlossary(r.glossary); })
      .catch(() => { /* 离线时保留本地数据 */ });
    return () => { alive = false; };
  }, [comic.id]);

  // 只拉当前章节正文，换章时才请求，避免整本小说一次性传输
  useEffect(() => {
    if (!chapter) return;
    let alive = true;
    setLoading(true);
    setText('');
    setHtml('');
    api.novelChapter(comic.id, chapter.id)
      .then((r) => {
        if (!alive) return;
        setText(r.text || '');
        setHtml(r.html || '');
        void saveChapterSnapshot(comic.id, chapter.id, { text: r.text || '', html: r.html || '' });
        if (continuousRef.current) {
          // 连续模式首次进入：先把当前章挂上，再预取下一章，保证「第一章就能连着读」
          setSegments([{ idx: chapterIndex, text: r.text || '', html: r.html }]);
        }
        // 解析本章富文本里的标题锚点（<h1-6 id> 与 <a name>），供「本章目录」点击跳转
        setAnchors(parseAnchors(r.html || ''));
      })
      .catch(async () => {
        const snap = await loadChapterSnapshot(comic.id, chapter.id);
        if (!alive) return;
        if (snap) {
          setText(snap.text || '');
          setHtml(snap.html || '');
          if (continuousRef.current) setSegments([{ idx: chapterIndex, text: snap.text || '', html: snap.html }]);
          setAnchors(parseAnchors(snap.html || ''));
        } else {
          setText('（正文加载失败，请返回重试）');
        }
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [comic.id, chapter?.id]);

  // 连续模式下首章渲染后主动预取下一章：短章节滚不到 98% 也能续读，不必手动切到第二章
  useEffect(() => {
    if (!continuous || !text || segments.length) return;
    const t = window.setTimeout(() => { loadMore(chapterIndex + 1); }, 120);
    return () => window.clearTimeout(t);
  }, [text, continuous]);

  // 首章内容不足一屏（scrollHeight==clientHeight）时 onScroll 永不触发、又没有换章按钮，
  // 用户会"卡在第一页划不动"：内容挂载后检测不可滚动就自动续下一章，直到能滚动为止。
  useEffect(() => {
    if (!continuous || loading || loadingMore) return;
    const el = stageRef.current;
    if (!el) return;
    const t = window.setTimeout(() => {
      if (el.scrollHeight <= el.clientHeight + 80) loadMore();
    }, 150);
    return () => window.clearTimeout(t);
  }, [text, html, segments, loading, loadingMore, continuous]);

  // 正文渲染完成后定位到记忆的进度（或回到顶部）。
  // 关键修复：只有 chapterIndex 真的换了才重置滚动条。连续模式下 loadMore 追加章节会
  // 反复触发 text/segments 变化，若每次都归零就会出现"划着划着跳回第一页"。
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !text) return;
    if (positionedChapter.current === chapterIndex) return; // 同一章的正文/译文变化不动滚动位置
    positionedChapter.current = chapterIndex;
    const r = pendingRatio.current;
    requestAnimationFrame(() => {
      el.scrollTop = r > 0 ? r * Math.max(1, el.scrollHeight - el.clientHeight) : 0;
      pendingRatio.current = 0;
    });
  }, [text, chapterIndex]);

  function report(idx: number, r: number) {
    const ch = chapters[idx];
    if (ch) onProgress?.(ch.id, Math.round(r * 1000));
  }

  /** 连续阅读：加载 nextIdx 那一章正文并追加到拼接列表（去重、加锁） */
  async function loadMore(nextIdxArg?: number) {
    if (!continuousRef.current || loadingMoreLock.current) return;
    const cur = segmentsRef.current;
    const base = cur.length ? cur[cur.length - 1].idx : chapterIndex;
    const nextIdx = typeof nextIdxArg === 'number' ? nextIdxArg : base + 1;
    if (nextIdx < 0 || nextIdx >= chapters.length) return;
    if (cur.some((s) => s.idx === nextIdx)) return;
    loadingMoreLock.current = true;
    setLoadingMore(true);
    try {
      const r = await api.novelChapter(comic.id, chapters[nextIdx].id);
      setSegments((c) => c.some((s) => s.idx === nextIdx) ? c : [...c, { idx: nextIdx, text: r.text || '', html: r.html }]);
      // 连续模式：把续章的锚点也并入章内目录
      if (r.html) setAnchors((prev) => {
        const more = parseAnchors(r.html!);
        const seen = new Set(prev.map((a) => a.id));
        return [...prev, ...more.filter((a) => a.id && !seen.has(a.id))].slice(0, 600);
      });
    } catch {
      /* 加载失败不中断阅读 */
    } finally {
      loadingMoreLock.current = false;
      setLoadingMore(false);
    }
  }

  /** 连续阅读：往上滑到顶部时加载上一章并插到最前面，保持当前阅读位置不跳变 */
  async function loadPrev() {
    if (!continuousRef.current || loadingPrevLock.current) return;
    const cur = segmentsRef.current;
    const firstIdx = cur.length ? cur[0].idx : chapterIndex;
    const prevIdx = firstIdx - 1;
    if (prevIdx < 0 || cur.some((s) => s.idx === prevIdx)) return;
    loadingPrevLock.current = true;
    const el = stageRef.current;
    const oldHeight = el?.scrollHeight || 0;
    const oldTop = el?.scrollTop || 0;
    try {
      const r = await api.novelChapter(comic.id, chapters[prevIdx].id);
      setSegments((c) => c.some((s) => s.idx === prevIdx) ? c : [{ idx: prevIdx, text: r.text || '', html: r.html }, ...c]);
      if (r.html) setAnchors((prev) => {
        const more = parseAnchors(r.html!);
        const seen = new Set(prev.map((a) => a.id));
        return [...more.filter((a) => a.id && !seen.has(a.id)), ...prev].slice(0, 600);
      });
      // 在顶部插入内容后，把滚动条下移新增的高度，视觉上保持原位（不跳到新章开头）
      requestAnimationFrame(() => {
        const e = stageRef.current;
        if (e) e.scrollTop = oldTop + (e.scrollHeight - oldHeight);
      });
    } catch { /* 加载失败不中断阅读 */ }
    finally {
      loadingPrevLock.current = false;
    }
  }

  /** 取某章要显示的正文：译文开关打开且有缓存则用译文，否则原文 */
  function displayText(idx: number, raw: string) {
    if (!translateOn) return raw;
    const ch = chapters[idx];
    const t = ch ? readNovelTranslation(comic.id, ch.id) : null;
    return t || raw;
  }

  /** 翻译当前章（连续模式翻译所有已挂载章节）；译文按章缓存，开关切换即显隐。
   *  force=true 为「重新翻译」：忽略本地与服务端缓存，强制重译当前章。 */
  async function translateCurrent(force = false) {
    if (!force && translateOn) { setTranslateOn(false); return; }
    const idxs = continuous && segments.length ? segments.map((s) => s.idx) : [chapterIndex];
    const targets = idxs.filter((i) => {
      const ch = chapters[i];
      const raw = continuous ? (segments.find((s) => s.idx === i)?.text || '') : text;
      if (!ch || !raw.trim()) return false;
      return force || !readNovelTranslation(comic.id, ch.id);
    });
    if (!targets.length) {
      if (force) { setTransMsg('本章还没加载出正文'); window.setTimeout(() => setTransMsg(''), 2500); }
      else setTranslateOn(true);
      return;
    }
    setTranslating(true);
    setTransMsg(`正在${force ? '重新' : ''}翻译 ${targets.length} 章…`);
    let ok = 0;
    for (const i of targets) {
      const ch = chapters[i];
      const raw = continuous ? (segments.find((s) => s.idx === i)?.text || '') : text;
      setTransMsg(`正在${force ? '重新' : ''}翻译：${ch?.title || '正文'}（${ok + 1}/${targets.length}）`);
      try {
        const r = await translation.novel(comic.id, ch.id, raw, force);
        if (r.text && r.text.trim()) {
          writeNovelTranslation(comic.id, ch.id, r.text);
          ok++;
        }
      } catch (e) {
        // 单章失败不影响其它章节
      }
    }
    setTranslating(false);
    setTransMsg('');
    setTransVersion((v) => v + 1);
    setTranslateOn(true);
  }

  async function saveGlossary() {
    const clean = glossary
      .map((g) => ({ from: String(g.from || '').trim(), to: String(g.to || '').trim() }))
      .filter((g) => g.from && g.to);
    setGlossary(clean);
    setGlossaryMsg('保存中…');
    try {
      // 术语改了译名的条目：自动把已缓存译文里的旧译名全量替换成新译名（用户要求"改动之前翻译的词也要自动改动"）
      const old = (Array.isArray(comic.glossary) ? comic.glossary : []) as GlossaryTerm[];
      const replacements: [string, string][] = clean
        .map((g) => {
          const prev = old.find((o) => o.from === g.from);
          return prev && prev.to && prev.to !== g.to ? [prev.to, g.to] as [string, string] : null;
        })
        .filter((x): x is [string, string] => !!x);
      let rewritten = 0;
      if (replacements.length) rewritten = rewriteNovelTranslations(comic.id, replacements);
      const r = await translation.saveGlossary(comic.id, clean);
      setGlossary(Array.isArray(r.glossary) ? r.glossary : clean);
      // 术语变了：清空本书 localStorage 旧缓存；服务端缓存 key 含术语自动失效，下次翻译按新术语重译
      try { localStorage.removeItem(`cv-novel-translate:${comic.id}`); } catch { /* 忽略 */ }
      setTranslateOn(false);
      setTransVersion((v) => v + 1);
      setGlossaryMsg(rewritten
        ? `已保存 ${clean.length} 条 · 已自动改写 ${rewritten} 处旧译文，下次翻译自动生效`
        : `已保存 ${clean.length} 条 · 翻译时自动生效`);
    } catch (e) {
      setGlossaryMsg(`保存失败：${(e as Error)?.message || e}`);
    }
  }

  function onScroll() {
    const el = stageRef.current;
    if (!el) return;
    const max = Math.max(1, el.scrollHeight - el.clientHeight);
    const r = Math.min(1, Math.max(0, el.scrollTop / max));
    setRatio(r);

    let activeIdx = chapterIndex;
    let segRatio = r;
    if (continuousRef.current && segmentsRef.current.length) {
      // 用相对视口的 rect 计算，避免 offsetTop 相对 offsetParent 导致坐标系不一致、activeIdx 卡在第一章。
      // 视口上方 1/4 处落在哪一段，就认为正在读哪一章。
      const stageTop = el.getBoundingClientRect().top;
      const anchorY = stageTop + el.clientHeight * 0.25;
      for (const s of segmentsRef.current) {
        const node = segRefs.current[s.idx];
        if (node && node.getBoundingClientRect().top <= anchorY) activeIdx = s.idx;
      }
      const node = segRefs.current[activeIdx];
      if (node) {
        const rect = node.getBoundingClientRect();
        segRatio = Math.min(1, Math.max(0,
          (anchorY - rect.top) / Math.max(1, rect.height),
        ));
      }
      if (r > 0.98) loadMore();
      // 往上滑到顶：加载上一章（连续模式），并保持视觉位置
      if (r < 0.02 && segmentsRef.current.length && segmentsRef.current[0].idx > 0) loadPrev();
    }

    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => report(activeIdx, segRatio), 800);
  }

  function goChapter(next: number) {
    if (next < 0 || next >= chapters.length) return;
    pendingRatio.current = 0;
    positionedChapter.current = -1; // 允许换章后重新定位到顶部
    setRatio(0);
    setSegments([]);
    setAnchors([]);
    setChapterIndex(next);
    setTocOpen(false);
    requestAnimationFrame(() => stageRef.current?.scrollTo?.(0, 0));
  }

  /** 章节标题列表（供原书 HTML 目录里的空锚点精确匹配跳章） */
  const chapterTitles = useMemo(() => chapters.map((c) => (c.title || '').trim()), [chapters]);
  /** 原书目录页空锚点点击：按标题精确定位章节，找不到则退回去空白（忽略） */
  const jumpToChapterByTitle = useCallback((title: string) => {
    const i = chapterTitles.findIndex((t) => t === title);
    if (i >= 0) goChapter(i);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterTitles]);

  /** 章内目录跳转：EPUB 锚点在 RichHtml 的 shadowRoot 里，逐个 host 查找并滚动定位 */
  function jumpAnchor(id: string) {
    setTocOpen(false);
    requestAnimationFrame(() => {
      const hosts = stageRef.current?.querySelectorAll('.novel-rich-html') || [];
      for (const h of Array.from(hosts)) {
        const el = (h as HTMLElement).shadowRoot?.getElementById(id);
        if (el) {
          el.scrollIntoView({ block: 'start' });
          return;
        }
      }
    });
  }

  function toggleContinuous() {
    const next = !prefs.continuous;
    setPrefs((p) => ({ ...p, continuous: next }));
    if (next) {
      // 用当前已加载正文立即初始化，切换无需重新请求
      setSegments(text ? [{ idx: chapterIndex, text, html }] : []);
    } else {
      setSegments([]);
    }
    requestAnimationFrame(() => stageRef.current?.scrollTo?.(0, 0));
  }

  function seek(v: number) {
    const el = stageRef.current;
    if (!el) return;
    el.scrollTop = v * Math.max(1, el.scrollHeight - el.clientHeight);
    setRatio(v);
    report(continuousRef.current ? (segmentsRef.current[segmentsRef.current.length - 1]?.idx ?? chapterIndex) : chapterIndex, v);
  }

  // 键盘翻页 / 上下章
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = stageRef.current;
      if (!el) return;
      if (e.key === 'PageDown' || e.key === 'ArrowDown') { e.preventDefault(); el.scrollBy({ top: el.clientHeight * 0.85, behavior: 'smooth' }); }
      else if (e.key === 'PageUp' || e.key === 'ArrowUp') { e.preventDefault(); el.scrollBy({ top: -el.clientHeight * 0.85, behavior: 'smooth' }); }
      else if (e.key === '[') goChapter(chapterIndex - 1);
      else if (e.key === ']') goChapter(chapterIndex + 1);
      else if (e.key === 'Escape') { if (tocOpen) setTocOpen(false); else onExit(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const paragraphs = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const shownSegments = segments.length ? segments : (text ? [{ idx: chapterIndex, text }] : []);
  void transVersion; // 译文写入后触发重算：下方 displayText 每次渲染读取最新缓存

  // 正文块通用 props（模块级 BodyBlocks 用，避免滚动重渲染时重建 DOM）
  const bodyCommon = {
    useRich: !translateOn, fontSize: prefs.fontSize, lineHeight: prefs.lineHeight,
    fg: th.fg, themeBg: th.bg, comicTitle: comic.title,
    chapterTitles, onChapterLink: jumpToChapterByTitle,
  };

  return (
    <div className="novel-reader" style={{ background: th.bg, color: th.fg }}>
      <header className="novel-bar" style={{ background: th.bar, display: chromeVisible ? undefined : 'none' }}>
        <button className="nv-btn" onClick={onExit} title="返回书架">← 返回</button>
        <div className="nv-title" title={comic.title}>{comic.title}</div>
        <button className={`nv-btn ${continuous ? 'on' : ''}`} onClick={toggleContinuous}
          title="把相邻章节连起来读，章节间不再每话一个大标题">
          {continuous ? '连续阅读 ✓' : '单章阅读'}
        </button>
        <button className={`nv-btn ${translateOn ? 'on' : ''}`} onClick={() => translateCurrent(false)} disabled={translating}
          title={translateOn ? '点此切回原文' : 'AI 把本章（生肉）翻译成通顺中文，译文逐章缓存'}>
          {translating ? '翻译中…' : translateOn ? '译文 ✓' : '🌐 AI 翻译'}
        </button>
        <button className="nv-btn" onClick={() => translateCurrent(true)} disabled={translating}
          title="忽略缓存，强制重新翻译当前章（对译文不满意时用）">🔄 重译</button>
        <button className={`nv-btn ${glossaryOpen ? 'on' : ''}`}
          onClick={() => { setGlossaryOpen((v) => !v); setTocOpen(false); }}
          title="本书专属术语库：翻译时自动带入，可编辑人名/专名译法">术语库 {glossary.length}</button>
        <button className="nv-btn" onClick={() => setTocOpen((v) => !v)}>目录 {chapters.length}</button>
        <button className="nv-btn" onClick={() => setPrefs((p) => ({ ...p, fontSize: Math.max(14, p.fontSize - 1) }))}>A−</button>
        <button className="nv-btn" onClick={() => setPrefs((p) => ({ ...p, fontSize: Math.min(30, p.fontSize + 1) }))}>A＋</button>
        <button className="nv-btn" onClick={() => setPrefs((p) => ({ ...p, lineHeight: p.lineHeight >= 2.4 ? 1.6 : Math.round((p.lineHeight + 0.2) * 10) / 10 }))}>行距</button>
        <button className="nv-btn" onClick={() => setPrefs((p) => ({
          ...p, theme: THEME_ORDER[(THEME_ORDER.indexOf(p.theme) + 1) % THEME_ORDER.length],
        }))}>{th.label}</button>
      </header>

      {tocOpen && (
        <div className="novel-toc" style={{ background: th.bar }}>
          <div className="nv-toc-head" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1 }}>目录 · 共 {chapters.length} 章{hasVolumes ? ' · 按卷分组' : ''}</span>
            {comic.onlineSource && (
              <button className="nv-toc-refresh" disabled={refreshingVol} onClick={refreshVolumes}
                title="从在线书源重新抓取章节与分卷（保留进度）">
                {refreshingVol ? '更新中…' : '⟳ 更新分卷'}
              </button>
            )}
          </div>
          {hasVolumes ? (
            <div className="nv-toc-volumes">
              {(() => {
                // 按卷连续分组，保留原始 index 用于跳转
                const groups: { vol: string; items: { c: typeof chapters[number]; i: number }[] }[] = [];
                chapters.forEach((c, i) => {
                  const vol = c.volume || '正文';
                  const last = groups[groups.length - 1];
                  if (last && last.vol === vol) last.items.push({ c, i });
                  else groups.push({ vol, items: [{ c, i }] });
                });
                return groups.map((g, gi) => {
                  const collapsed = collapsedVols.has(g.vol);
                  return (
                    <div key={`${g.vol}-${gi}`} className="nv-toc-vol">
                      <button className="nv-toc-vol-head" onClick={() => setCollapsedVols((prev) => {
                        const next = new Set(prev);
                        if (next.has(g.vol)) next.delete(g.vol); else next.add(g.vol);
                        return next;
                      })}>
                        <span className="nv-toc-vol-arrow">{collapsed ? '▸' : '▾'}</span>
                        <span className="nv-toc-vol-name">{g.vol}</span>
                        <span className="nv-toc-vol-count">{g.items.length}</span>
                      </button>
                      {!collapsed && (
                        <div className="nv-toc-list">
                          {g.items.map(({ c, i }) => (
                            <button key={c.id} className={`nv-toc-item ${i === chapterIndex ? 'on' : ''}`}
                              onClick={() => goChapter(i)}>
                              <span>{i + 1}.</span> {c.title}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                });
              })()}
            </div>
          ) : (
            <div className="nv-toc-list">
              {chapters.map((c, i) => (
                <button key={c.id} className={`nv-toc-item ${i === chapterIndex ? 'on' : ''}`}
                  onClick={() => goChapter(i)}>
                  <span>{i + 1}.</span> {c.title}
                </button>
              ))}
            </div>
          )}
          {anchors.length > 0 && (
            <>
              <div className="nv-toc-head" style={{ marginTop: 10 }}>本章目录（原书索引） · {anchors.length}</div>
              <div className="nv-toc-list">
                {anchors.map((a, i) => (
                  <button key={`${a.id}-${i}`} className="nv-toc-item" onClick={() => jumpAnchor(a.id)}>
                    <span>·</span> {a.text}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {glossaryOpen && (
        <div className="novel-glossary-panel" style={{ background: th.bar, color: th.fg }}
          onClick={(e) => e.stopPropagation()}>
          <div className="nv-toc-head">
            本书术语库 · {glossary.length} 条
            <span className="novel-glossary-hint">翻译时自动加入；人名/专名严格按译名输出</span>
          </div>
          <div className="novel-glossary-list">
            {glossary.map((g, i) => (
              <div className="novel-glossary-row" key={i}>
                <input
                  className="novel-glossary-input"
                  value={g.from}
                  placeholder="原文（如 Lee Hyun）"
                  onChange={(e) => {
                    const v = e.target.value;
                    setGlossary((arr) => arr.map((x, j) => (j === i ? { ...x, from: v } : x)));
                    setGlossaryMsg('');
                  }}
                />
                <span className="novel-glossary-arrow">→</span>
                <input
                  className="novel-glossary-input"
                  value={g.to}
                  placeholder="指定译名（如 李玄）"
                  onChange={(e) => {
                    const v = e.target.value;
                    setGlossary((arr) => arr.map((x, j) => (j === i ? { ...x, to: v } : x)));
                    setGlossaryMsg('');
                  }}
                />
                <button className="nv-btn" title="删除这条术语"
                  onClick={() => { setGlossary((arr) => arr.filter((_, j) => j !== i)); setGlossaryMsg(''); }}>删</button>
              </div>
            ))}
            {!glossary.length && (
              <div className="novel-glossary-empty">还没有术语。添加后，翻译这本书时会自动按指定译名统一人名/专名。</div>
            )}
          </div>
          <div className="novel-glossary-actions">
            <button className="nv-btn"
              onClick={() => { setGlossary((arr) => [...arr, { from: '', to: '' }]); setGlossaryMsg(''); }}>＋ 添加术语</button>
            <button className="nv-btn primary" onClick={saveGlossary}>保存术语库</button>
            {glossaryMsg && <span className="novel-glossary-msg">{glossaryMsg}</span>}
          </div>
        </div>
      )}

      <div ref={stageRef} className="novel-stage" onScroll={onScroll}
        onClick={() => setChromeVisible((v) => !v)} title="点击正文可隐藏/显示工具栏">
        {(translating || translateOn) && (
          <div className="novel-trans-tip" style={{ color: th.sub }}>
            {translating ? `🌐 ${transMsg}` : '🌐 当前显示 AI 译文（点顶部「译文 ✓」切回原文）'}
          </div>
        )}
        <article className="novel-body" style={{ fontSize: prefs.fontSize, lineHeight: prefs.lineHeight }}>
          {continuous ? (
            <>
              {shownSegments.map((seg, si) => {
                const c = chapters[seg.idx];
                return (
                  <section key={seg.idx} className="novel-seg"
                    ref={(el) => { segRefs.current[seg.idx] = el; }}>
                    {(!seg.html || translateOn) && (si === 0
                      ? <h1 className="novel-h1">{c?.title || '正文'}</h1>
                      : <h2 className="novel-seg-title">{c?.title || '继续'}</h2>)}
                    <BodyBlocks html={seg.html} shown={displayText(seg.idx, seg.text)} {...bodyCommon} />
                  </section>
                );
              })}
              {loading && shownSegments.length === 0 && (
                <div style={{ color: th.sub, padding: '40px 0' }}>正在加载本章…</div>
              )}
              {loadingMore && <div className="novel-end" style={{ color: th.sub }}>正在加载下一章…</div>}
              {!loadingMore && shownSegments.length > 0 && shownSegments[shownSegments.length - 1].idx >= chapters.length - 1 && (
                <div className="novel-end" style={{ color: th.sub }}>— 全文完 —</div>
              )}
            </>
          ) : (
            <>
              {(!html || translateOn) && <h1 className="novel-h1">{chapter?.title || '正文'}</h1>}
              {loading && <div style={{ color: th.sub, padding: '40px 0' }}>正在加载本章…</div>}
              {!loading && <BodyBlocks html={html} shown={displayText(chapterIndex, text)} {...bodyCommon} />}
              {!loading && paragraphs.length > 0 && (
                <>
                  <div className="novel-end" style={{ color: th.sub }}>— 本章完 —</div>
                  <div className="novel-chapter-nav" onClick={(e) => e.stopPropagation()}>
                    <button onClick={() => goChapter(chapterIndex - 1)} disabled={chapterIndex === 0}>← 上一章</button>
                    <button onClick={() => goChapter(chapterIndex + 1)} disabled={chapterIndex === chapters.length - 1}>下一章 →</button>
                  </div>
                </>
              )}
            </>
          )}
        </article>
      </div>

      <footer className="novel-foot" style={{ background: th.bar, color: th.sub, display: chromeVisible ? undefined : 'none' }}>
        {!continuous && (
          <button className="nv-btn" onClick={() => goChapter(chapterIndex - 1)} disabled={chapterIndex === 0}>上一章</button>
        )}
        <span className="nv-chapter">{chapterIndex + 1} / {chapters.length}</span>
        <input
          className="nv-range" type="range" min={0} max={1000}
          value={Math.round(ratio * 1000)}
          onChange={(e) => seek(Number(e.target.value) / 1000)}
          title="拖动定位阅读进度"
        />
        <span className="nv-percent">{Math.round(ratio * 100)}%</span>
        {!continuous && (
          <button className="nv-btn" onClick={() => goChapter(chapterIndex + 1)} disabled={chapterIndex === chapters.length - 1}>下一章</button>
        )}
      </footer>
    </div>
  );
}
