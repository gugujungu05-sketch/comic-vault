import { useEffect, useRef, useState } from 'react';
import { api, absoluteUrl, mediaUrl, translation } from '../lib/api';
import { readNovelTranslation, writeNovelTranslation } from '../lib/translateStore';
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

function RichHtml({ html, fontSize, lineHeight }: { html: string; fontSize: number; lineHeight: number }) {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const resolved = absolutizeEpubHtml(html);
    registerEpubFontFaces(resolved);
    if (!host.shadowRoot) host.attachShadow({ mode: 'open' });
    const root = host.shadowRoot!;
    root.innerHTML =
      `<style>` +
      `:host{display:block;color:#262626;font-size:${fontSize}px;line-height:${lineHeight};}` +
      `.epub-body{color:#262626;background:transparent;}` +
      `img,video{max-width:100%;height:auto;}` +
      `</style><div class="epub-root"><div class="epub-body">${resolved}</div></div>`;
  }, [html, fontSize, lineHeight]);
  return <div ref={hostRef} className="novel-rich-html" />;
}

const DEFAULT_PREFS: Prefs = { fontSize: 19, lineHeight: 1.9, theme: 'dark', continuous: false };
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
  const stageRef = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<number | null>(null);
  const pendingRatio = useRef(initialRatio);
  const segRefs = useRef<Record<number, HTMLElement | null>>({});
  const segmentsRef = useRef<Segment[]>([]);
  const continuousRef = useRef(prefs.continuous);
  const loadingMoreLock = useRef(false);

  const chapter = chapters[chapterIndex];
  const th = THEMES[prefs.theme] || THEMES.dark;
  const continuous = prefs.continuous;

  continuousRef.current = continuous;
  segmentsRef.current = segments;

  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* 忽略 */ }
  }, [prefs]);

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
        if (continuousRef.current) {
          // 连续模式首次进入：先把当前章挂上，再预取下一章，保证「第一章就能连着读」
          setSegments([{ idx: chapterIndex, text: r.text || '', html: r.html }]);
        }
      })
      .catch(() => { if (alive) setText('（正文加载失败，请返回重试）'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [comic.id, chapter?.id]);

  // 连续模式下首章渲染后主动预取下一章：短章节滚不到 98% 也能续读，不必手动切到第二章
  useEffect(() => {
    if (!continuous || !text || segments.length) return;
    const t = window.setTimeout(() => { loadMore(chapterIndex + 1); }, 120);
    return () => window.clearTimeout(t);
  }, [text, continuous]);

  // 正文渲染完成后定位到记忆的进度（或回到顶部）。连续模式每次只挂载首章，按顶部定位即可。
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !text) return;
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
    } catch {
      /* 加载失败不中断阅读 */
    } finally {
      loadingMoreLock.current = false;
      setLoadingMore(false);
    }
  }

  /** 取某章要显示的正文：译文开关打开且有缓存则用译文，否则原文 */
  function displayText(idx: number, raw: string) {
    if (!translateOn) return raw;
    const ch = chapters[idx];
    const t = ch ? readNovelTranslation(comic.id, ch.id) : null;
    return t || raw;
  }

  /** 翻译当前章（连续模式翻译所有已挂载章节）；译文按章缓存，开关切换即显隐 */
  async function translateCurrent() {
    if (translateOn) { setTranslateOn(false); return; }
    const idxs = continuous && segments.length ? segments.map((s) => s.idx) : [chapterIndex];
    const targets = idxs.filter((i) => {
      const ch = chapters[i];
      const raw = continuous ? (segments.find((s) => s.idx === i)?.text || '') : text;
      return ch && raw.trim() && !readNovelTranslation(comic.id, ch.id);
    });
    if (!targets.length) { setTranslateOn(true); return; }
    setTranslating(true);
    setTransMsg(`正在翻译 ${targets.length} 章…`);
    let ok = 0;
    for (const i of targets) {
      const ch = chapters[i];
      const raw = continuous ? (segments.find((s) => s.idx === i)?.text || '') : text;
      setTransMsg(`正在翻译：${ch?.title || '正文'}（${ok + 1}/${targets.length}）`);
      try {
        const r = await translation.novel(comic.id, ch.id, raw);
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
      const r = await translation.saveGlossary(comic.id, clean);
      setGlossary(Array.isArray(r.glossary) ? r.glossary : clean);
      // 术语变了，旧译文不再符合新术语：清空本书本地译文缓存，下次翻译自动按新术语表重译
      try { localStorage.removeItem(`cv-novel-translate:${comic.id}`); } catch { /* 忽略 */ }
      setTranslateOn(false);
      setTransVersion((v) => v + 1);
      setGlossaryMsg(`已保存 ${clean.length} 条 · 翻译时自动生效`);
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
    }

    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => report(activeIdx, segRatio), 800);
  }

  function goChapter(next: number) {
    if (next < 0 || next >= chapters.length) return;
    pendingRatio.current = 0;
    setRatio(0);
    setSegments([]);
    setChapterIndex(next);
    setTocOpen(false);
    requestAnimationFrame(() => stageRef.current?.scrollTo?.(0, 0));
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

  function BodyBlocks({ text: raw, html: rich, idx }: { text: string; html?: string; idx: number }) {
    const shown = displayText(idx, raw);
    // 富文本 EPUB（原文模式）：按原书 CSS/字体/插图渲染；译文模式仍以纯文本显示译文
    if (!translateOn && rich) {
      return (
        <div className="novel-rich-paper">
          <RichHtml html={rich} fontSize={prefs.fontSize} lineHeight={prefs.lineHeight} />
        </div>
      );
    }
    return <>{textBlocks(shown).map((b, i) => b.t === 'img'
      ? <NovelIllustration key={i} src={b.v} title={comic.title} />
      : <p key={i}>{b.v}</p>)}</>;
  }

  return (
    <div className="novel-reader" style={{ background: th.bg, color: th.fg }}>
      <header className="novel-bar" style={{ background: th.bar, display: chromeVisible ? undefined : 'none' }}>
        <button className="nv-btn" onClick={onExit} title="返回书架">← 返回</button>
        <div className="nv-title" title={comic.title}>{comic.title}</div>
        <button className={`nv-btn ${continuous ? 'on' : ''}`} onClick={toggleContinuous}
          title="把相邻章节连起来读，章节间不再每话一个大标题">
          {continuous ? '连续阅读 ✓' : '单章阅读'}
        </button>
        <button className={`nv-btn ${translateOn ? 'on' : ''}`} onClick={translateCurrent} disabled={translating}
          title={translateOn ? '点此切回原文' : 'AI 把本章（生肉）翻译成通顺中文，译文逐章缓存'}>
          {translating ? '翻译中…' : translateOn ? '译文 ✓' : '🌐 AI 翻译'}
        </button>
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
          <div className="nv-toc-head">目录 · 共 {chapters.length} 章</div>
          <div className="nv-toc-list">
            {chapters.map((c, i) => (
              <button key={c.id} className={`nv-toc-item ${i === chapterIndex ? 'on' : ''}`}
                onClick={() => goChapter(i)}>
                <span>{i + 1}.</span> {c.title}
              </button>
            ))}
          </div>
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
                    <BodyBlocks text={seg.text} html={seg.html} idx={seg.idx} />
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
              {!loading && <BodyBlocks text={text} html={html} idx={chapterIndex} />}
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
