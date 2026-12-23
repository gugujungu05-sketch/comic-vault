import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { unisearch, mediaUrl, getEnabledSources, setEnabledSources, imageSearch, type DirectAvailability, type UniFilters, type UniSource } from '../lib/api';
import { Icon } from '../components/Icon';
import CoverImage from '../components/CoverImage';
import { ImageSearchButton } from '../components/ImageSearchButton';
import { useErrorToast, useToast } from '../components/Toasts';
import type { UniversalMedia, UniTrendSection } from '../types';
import { blockedTags, normalizeTag, UNISEARCH_SCOPE } from '../lib/blockedTags';

type LangPref = 'auto' | 'chinese' | 'native' | 'romaji' | 'english';
const LANG_PREFS: { key: LangPref; label: string; hint: string }[] = [
  { key: 'auto', label: '智能', hint: '中文 → 原名 → 英文' },
  { key: 'chinese', label: '中文', hint: '优先中文译名' },
  { key: 'native', label: '原名', hint: '优先原生语言' },
  { key: 'romaji', label: '罗马音', hint: '优先拉丁转写' },
  { key: 'english', label: '英文', hint: '优先英文名' },
];
const LANG_KEY = 'cv_unisearch_lang';
const HISTORY_KEY = 'cv_unisearch_history';
const HISTORY_MAX = 12;
function loadHistory(): string[] {
  try { const v = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, HISTORY_MAX) : []; }
  catch { return []; }
}
function pushHistory(q: string): string[] {
  const clean = q.trim();
  if (!clean) return loadHistory();
  const next = [clean, ...loadHistory().filter((x) => x !== clean)].slice(0, HISTORY_MAX);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* 忽略配额 */ }
  return next;
}

// 相关作品详情预热去重：同一 id 只后台拉一次，避免重复触发服务端 GLM 翻译。
const warmedRelatedIds = new Set<string>();
/** 相关作品关系类型中文：让用户一眼看懂「电影改编自漫画」而非误以为电影被归到漫画分类 */
function relKindZh(relation?: string): string {
  const map: Record<string, string> = {
    ADAPTATION: '改编自', MANGA_ADAPTATION: '改编自', ORIGIN: '原作',
    PREQUEL: '前传', SEQUEL: '续作', SIDE_STORY: '番外',
    SPIN_OFF: '衍生', ALTERNATIVE: '平行世界', SUMMARY: '总集篇',
    COMPILATION: '合集', CONTAINS: '收录', PART_OF: '属于',
    CHARACTER: '角色关联', OTHER: '关联', PARENT: '前作',
    '原作': '原作', '同作者作品': '同作者', '前传': '前传', '续作': '续作',
  };
  return map[String(relation || '')] || '';
}
/** 相关作品分类中文：kind/format → 漫画 / 动画 / 影视 / 小说 / 游戏 / 音乐 */
function relCatZh(r: { kind?: string; format?: string; relation?: string }): string {
  if (/小说|novel|NOVEL/.test(String(r.relation || ''))) return '小说';
  const k = String(r.kind || '').toLowerCase();
  const f = String(r.format || '').toUpperCase();
  if (k === 'movie' || f === 'MOVIE') return '影视';
  if (k === 'novel' || f === 'NOVEL') return '小说';
  if (k === 'game' || f === 'GAME') return '游戏';
  if (k === 'music' || f === 'MUSIC') return '音乐';
  if (f === 'MANGA' || f === 'ONE_SHOT' || k === 'manga') return '漫画';
  if (f === 'TV' || f === 'OVA' || f === 'ONA' || f === 'SPECIAL' || f === 'TV_SHORT' || k === 'anime') return '动画';
  return k ? (k === 'manga' ? '漫画' : k === 'anime' ? '动画' : '') : '';
}

/** 后台预热相关作品详情译文：点开后直接命中服务端缓存、秒开中文，不再现场翻译。 */
function warmRelatedDetails(relations: NonNullable<UniversalMedia['relations']>) {
  (relations || []).forEach((r, i) => {
    const id = r?.id;
    if (!id || warmedRelatedIds.has(id)) return;
    warmedRelatedIds.add(id);
    // 错峰发起，避免同一时刻十条详情请求把服务端打满；失败不重试，下次打开自然再取。
    window.setTimeout(() => {
      unisearch.detail(id, { title: r.title }).catch(() => { /* 预热失败不影响浏览 */ });
    }, 400 + i * 250);
  });
}

const DEFAULT_CATEGORIES = [
  { key: 'all', label: '全部', hint: '综合所有品类' },
  { key: 'manga', label: '漫画', hint: '日漫 / 港漫 / 条漫' },
  { key: 'novel', label: '小说', hint: '轻小说 / 网络小说 / 实体小说 / 正版电子书' },
  { key: 'anime', label: '动画', hint: 'TV / 网络 / OVA' },
  { key: 'movie', label: '影视', hint: '剧场版 / 电影' },
  { key: 'game', label: '游戏', hint: '改编游戏 / 原作游戏' },
  { key: 'music', label: '音乐', hint: '华语歌曲 / 专辑 / 原声' },
  { key: 'classic', label: '中国古典小说', hint: '四大名著 / 志怪 / 世情 / 讽刺' },
];

/** 常用标签筛选（对应后端 TAG_TO_GENRE 中文键），像爱奇艺/B站那样点选即筛选同类 */
const QUICK_FILTER_TAGS = [
  '热血', '冒险', '奇幻', '恋爱', '搞笑', '剧情', '科幻', '悬疑',
  '恐怖', '日常', '校园', '运动', '历史', '超自然', '偶像', '穿越', '战斗', '魔法',
];

function score(s: number | null | undefined) {
  return s == null ? '—' : Number(s).toFixed(1);
}

/** 详细筛选面板的一行：标签 + 下拉控件 */
function FilterRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="filter-row"><span>{label}</span>{children}</label>;
}

/** 依据语言偏好，从多语言标题里挑出主显示名 */
function displayTitle(m: UniversalMedia, pref: LangPref): string {
  const t = m.titles || {
    native: m.nativeTitle || '', romaji: '', english: m.englishTitle || '', chinese: m.chineseTitle || '',
  };
  const pick = (keys: (keyof typeof t)[]) => {
    for (const k of keys) if (t[k] && t[k]!.trim()) return t[k]!;
    return '';
  };
  switch (pref) {
    case 'chinese': return pick(['chinese', 'native', 'romaji', 'english']) || m.title;
    case 'native': return pick(['native', 'chinese', 'romaji', 'english']) || m.title;
    case 'romaji': return pick(['romaji', 'english', 'native', 'chinese']) || m.title;
    case 'english': return pick(['english', 'romaji', 'native', 'chinese']) || m.title;
    default: return pick(['chinese', 'native', 'romaji', 'english']) || m.title;
  }
}

/** 副标题：与主显示名不同的原名/译名（按偏好排序，优先展示主语言的原名） */
function subTitle(m: UniversalMedia, pref: LangPref, main: string): string {
  const t = m.titles || { native: m.nativeTitle || '', romaji: '', english: m.englishTitle || '', chinese: m.chineseTitle || '' };
  const order: (keyof typeof t)[] = pref === 'english' ? ['native', 'chinese', 'romaji', 'english']
    : pref === 'romaji' ? ['native', 'chinese', 'english', 'romaji']
    : ['native', 'chinese', 'romaji', 'english'];
  const candidates = order.map((k) => t[k]).filter((s) => s && s.trim() && s !== main);
  return [...new Set(candidates)].slice(0, 2).join(' · ');
}

/** 用当前「全站检索」屏蔽清单过滤一批作品（搜索/榜单/切题材统一走这里） */
function applyUnisearchBlocked<T extends { tags?: string[]; tagsOriginal?: string[] }>(list: T[]): T[] {
  const blocked = blockedTags.get(UNISEARCH_SCOPE);
  if (!blocked.length) return list;
  return list.filter((m) => !blockedTags.isBlocked(m.tagsOriginal || m.tags, blocked));
}

/** 小说子品类中文名（轻小说 / 网络小说 / 实体小说 / 正版电子书） */
function novelSubLabel(m: UniversalMedia): string {
  switch (m.subCategory) {
    case 'visual-novel': return '视觉小说';
    case 'lightnovel': return '轻小说';
    case 'chinese': return '中文小说';
    case 'ebook': return '正版电子书';
    case 'book': return '实体 / 网络小说';
    default: return m.format === 'VISUAL_NOVEL' ? '视觉小说' : m.format === 'NOVEL' ? '轻小说' : '小说';
  }
}

function kindLabel(m: UniversalMedia) {
  const map: Record<string, string> = {
    TV: 'TV 动画', MOVIE: '剧场版', ONA: '网络动画', OVA: 'OVA', TV_SHORT: '短篇动画',
    SPECIAL: '特别篇', MANGA: '漫画', NOVEL: '轻小说', ONE_SHOT: '短篇', MUSIC: '音乐', GAME: '游戏',
  };
  if (m.category === 'classic') return '中国古典小说';
  if (m.category === 'movie') return '影视';
  if (m.subCategory === 'song') return '歌曲';
  if (m.subCategory === 'album') return '专辑';
  if (m.category === 'novel') return novelSubLabel(m);
  return map[m.format] || (m.category === 'game' ? '游戏' : m.category === 'music' ? '音乐' : m.kind === 'manga' ? '漫画' : '动画');
}

function formatLabel(m: UniversalMedia) {
  const parts: string[] = [];
  if (m.chapters) parts.push(`${m.chapters} 话`);
  if (m.volumes) parts.push(`${m.volumes} 卷`);
  if (m.episodes) parts.push(`${m.episodes} 集`);
  if (m.duration && !m.episodes) parts.push(`${m.duration} 分钟`);
  return parts.join(' · ');
}

/** 按品类给出最具辨识度的短标签（让漫画/小说/动画/游戏界面有区分） */
/**
 * 争议/敏感作品说明：基于客观事实的提示，帮助用户知情选择，不代表本站立场。
 * 匹配标题或别名，命中即展示警示条。
 */
function controversyNote(m: UniversalMedia): { kind: 'controversy' | 'sensitive'; text: string } | null {
  const titles = [m.title, m.nativeTitle, m.englishTitle, m.chineseTitle, ...(m.synonyms || [])]
    .filter(Boolean).map((s) => String(s).toLowerCase());
  const hit = (needle: string) => titles.some((t) => t.includes(needle.toLowerCase()));
  if (hit('我的英雄学院') || hit('boku no hero') || hit('my hero academia')) {
    return { kind: 'controversy', text: '争议说明：该作品作者曾发表涉及南京大屠杀的不当言论，在中国大陆引发广泛争议，本站如实收录信息但不为其立场背书。' };
  }
  if (hit('进击的巨人') || hit('attack on titan') || hit('shingeki no kyojin')) {
    return { kind: 'controversy', text: '争议说明：该作品因历史隐喻与政治议题在部分地区存在争议，请读者自行判断。' };
  }
  return null;
}

function categoryBadge(m: UniversalMedia): { text: string; cls: string } {
  switch (m.category) {
    case 'manga': return { text: `漫画${m.chapters ? ` · ${m.chapters}话` : ''}`, cls: 'cat-manga' };
    case 'novel': {
      const sub = novelSubLabel(m);
      const extra = m.volumes ? ` · ${m.volumes}卷` : m.author ? ` · ${m.author}` : '';
      return { text: `${sub}${extra}`, cls: m.subCategory === 'lightnovel' ? 'cat-novel' : 'cat-book' };
    }
    case 'classic': return { text: '中国古典小说', cls: 'cat-classic' };
    case 'movie': return { text: '影视', cls: 'cat-movie' };
    case 'game': return { text: '游戏', cls: 'cat-game' };
    case 'music': return { text: m.subCategory === 'song' ? '歌曲' : m.subCategory === 'album' ? '专辑' : '音乐', cls: 'cat-music' };
    default: return { text: m.formatZh || kindLabel(m), cls: 'cat-anime' };
  }
}

/** 单条详情里按品类展示的特色信息行 */
function categoryFacts(m: UniversalMedia): { k: string; v: string }[] {
  const f: { k: string; v: string }[] = [];
  if (m.studios?.length) f.push({ k: m.category === 'manga' || m.category === 'novel' ? '出版 / 作者' : '制作公司', v: m.studios.map((s) => s.name).join('、') });
  if (m.category === 'novel') {
    if (m.author) f.push({ k: '作者', v: m.author });
    if (m.publisher) f.push({ k: '出版社', v: m.publisher });
    if (m.chapters) f.push({ k: '话数', v: `${m.chapters} 话` });
    if (m.volumes) f.push({ k: '卷数', v: `${m.volumes} 卷` });
    if (m.price) f.push({ k: '正版价格', v: m.price });
    if (m.score != null) f.push({ k: '评分', v: `${score(m.score)} / 10` });
  } else if (m.category === 'manga') {
    if (m.chapters) f.push({ k: '话数', v: `${m.chapters} 话` });
    if (m.volumes) f.push({ k: '卷数', v: `${m.volumes} 卷` });
  } else if (m.category === 'movie') {
    if (m.duration) f.push({ k: '片长', v: `${m.duration} 分钟` });
  } else if (m.category === 'anime') {
    if (m.episodes) f.push({ k: '集数', v: `${m.episodes} 集` });
    if (m.duration) f.push({ k: '单集', v: `${m.duration} 分钟` });
  }
  if (m.originZh) f.push({ k: '原作来源', v: m.originZh });
  if (m.countryZh) f.push({ k: '地区', v: m.countryZh });
  if (m.popularity) f.push({ k: '人气', v: m.popularity.toLocaleString() });
  if (m.favourites) f.push({ k: '收藏', v: m.favourites.toLocaleString() });
  return f;
}

export function SearchPage() {
  const errorToast = useErrorToast();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [showHistory, setShowHistory] = useState(false);
  // 搜索联想：输入时按已输入的字实时提示可能的作品/角色（来自内置中文数据包）
  type SuggestItem = { text: string; type: 'work' | 'role'; title: string; category: string; roleName?: string; cover?: string };
  const [suggestions, setSuggestions] = useState<SuggestItem[]>([]);
  const [showSuggest, setShowSuggest] = useState(false);
  const suggestSeq = useRef(0);
  const [category, setCategory] = useState('all');
  const [categories, setCategories] = useState(DEFAULT_CATEGORIES);
  const [genres, setGenres] = useState<{ key: string; label: string }[]>([]);
  const [genre, setGenre] = useState('');   // 当前题材筛选（AniList genre key，空=不限）
  const [selectedTags, setSelectedTags] = useState<string[]>([]); // 标签筛选（多选，像爱奇艺/B站点标签筛选同类）
  const [filters, setFilters] = useState<UniFilters>({}); // 详细筛选：排序/状态/地区/格式/年份/评分
  const [filterOpts, setFilterOpts] = useState<{
    sort: { key: string; label: string }[]; status: { key: string; label: string }[];
    country: { key: string; label: string }[]; format: { key: string; label: string }[]; years: number[];
  } | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [results, setResults] = useState<UniversalMedia[]>([]);
  // 检索结果「直达在线来源」可用性：只有在线来源确实能搜到可读内容的条目才显示直达按钮
  const [directAvail, setDirectAvail] = useState<DirectAvailability>({});
  const directSeq = useRef(0);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [detail, setDetail] = useState<UniversalMedia | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  // 放大阅读：作品详情 / 角色介绍弹窗可一键放大到接近全屏，解决「小框框看不全」
  const [detailZoomed, setDetailZoomed] = useState(false);
  const [charZoomed, setCharZoomed] = useState(false);
  // 角色介绍站内弹窗：点击角色卡片直接在本站看中文介绍，不跳外站
  const [charDetail, setCharDetail] = useState<NonNullable<UniversalMedia['characters']>[number] | null>(null);
  // 图片放大灯箱：点击作品封面/横幅/角色图全屏查看
  const [lightbox, setLightbox] = useState<{ src: string; title: string } | null>(null);
  const [sections, setSections] = useState<UniTrendSection[]>([]);
  const [langPref, setLangPref] = useState<LangPref>(() => {
    const v = localStorage.getItem(LANG_KEY) as LangPref | null;
    return v && LANG_PREFS.some((p) => p.key === v) ? v : 'auto';
  });
  const [showLang, setShowLang] = useState(false);
  // Kototoro 式内容源：用户可启用的外部元数据源（Shikimori/Kitsu/MAL 等）
  const [sources, setSources] = useState<UniSource[]>([]);
  const [enabledSources, setEnabledSourceIds] = useState<string[]>(() => getEnabledSources());
  const [showSources, setShowSources] = useState(false);
  const [translating, setTranslating] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const historyWrapRef = useRef<HTMLDivElement>(null);
  const detailRefreshRef = useRef<number[]>([]);
  const detailPollStep = useRef<number[]>([]);
  // 详情请求序号：防止竞态——快速切换作品时，旧请求的慢响应不能覆盖新打开的详情
  // （否则会出现「标题是 A、banner/分集/角色却是之前打开的 B」的串台）。
  const detailReqSeqRef = useRef(0);
  useEffect(() => () => { detailRefreshRef.current.forEach((t) => window.clearTimeout(t)); }, []);

  // 搜索记录面板默认收起：仅在用户主动点「记录」按钮时展开；点面板外或按 Esc 收起，避免一直挡住下方内容
  useEffect(() => {
    if (!showHistory) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const wrap = historyWrapRef.current;
      if (wrap && e.target instanceof Node && !wrap.contains(e.target)) setShowHistory(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowHistory(false); };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showHistory]);

  // 联想请求：输入 ≥1 字即防抖查询，序号防止旧响应覆盖新输入
  useEffect(() => {
    const q = query.trim();
    if (!q) { setSuggestions([]); setShowSuggest(false); return; }
    const seq = ++suggestSeq.current;
    const timer = window.setTimeout(() => {
      unisearch.suggest(q).then((r) => {
        if (seq !== suggestSeq.current) return;
        setSuggestions(r.suggestions || []);
        setShowSuggest(!!(r.suggestions || []).length);
      }).catch(() => { if (seq === suggestSeq.current) { setSuggestions([]); setShowSuggest(false); } });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  // 详情/角色弹窗打开时锁定底层页面滚动，避免滚轮/触摸穿透到背后的榜单列表
  useEffect(() => {
    if (detail || charDetail || lightbox) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        if (lightbox) setLightbox(null);
        else if (charDetail) setCharDetail(null);
        else if (detail) setDetail(null);
      };
      window.addEventListener('keydown', onKey);
      return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey); };
    }
  }, [detail, charDetail, lightbox]);

  useEffect(() => {
    unisearch.categories().then((r) => { if (r.categories?.length) setCategories(r.categories); }).catch(() => {});
    unisearch.genres().then((r) => { if (r.genres?.length) setGenres(r.genres); }).catch(() => {});
    unisearch.filters().then((r) => setFilterOpts(r)).catch(() => {});
  }, []);

  /* 结果里的英文/日文条目批量补中文翻译（缓存命中秒回，未命中 GLM 翻译后落盘）。
     名单里已带 chineseTitle 的可能是日文原名误判，也交给 GLM 校正；分批送完所有条目。 */
  const localizeList = useCallback((items: UniversalMedia[], apply: (map: Record<string, { title: string; desc: string; tags: string[] }>) => void) => {
    const seen = new Set<string>();
    const pending = items.filter((m) => {
      if (!m.id.startsWith('anilist:') || seen.has(m.id)) return false;
      seen.add(m.id);
      // 已确认翻译过（translated）跳过；有中文标题但简介仍是英文的日文原名，需要校正
      return !m.translated || (!!m.chineseTitle && !/[\u4e00-\u9fff]/.test(m.description || '') && !!(m.description || ''));
    });
    if (!pending.length) return;
    setTranslating(true);
    const payload = pending.map((m) => ({ id: m.id, title: m.title, desc: m.description, tags: m.tagsOriginal || m.tags }));
    const batches: typeof payload[] = [];
    for (let i = 0; i < payload.length; i += 12) batches.push(payload.slice(i, i + 12));
    const merged: Record<string, { title: string; desc: string; tags: string[] }> = {};
    (async () => {
      for (const batch of batches) {
        try {
          const r = await unisearch.localize(batch);
          if (r.localized) Object.assign(merged, r.localized);
        } catch { /* 单批失败不影响其余 */ }
      }
      if (Object.keys(merged).length) apply(merged);
    })().finally(() => setTranslating(false));
  }, []);

  const loadTrending = useCallback((cat: string) => {
    // 各品类榜单用各自的真实数据源（game/music 走 iTunes、movie 走豆瓣电影+剧场版），不再一律请求 anime
    unisearch.trending(cat)
      .then((r) => {
        const secs = r.sections || (r.results?.length ? [{ key: 'trending', label: '热门', results: r.results }] : []);
        const filtered = secs.map((s) => ({ ...s, results: applyUnisearchBlocked(s.results || []) }));
        setSections(filtered);
        const all = filtered.flatMap((s) => s.results || []);
        localizeList(all, (map) => setSections((prev) => prev.map((s) => ({
          ...s, results: (s.results || []).map((m) => {
            const zh = map[m.id];
            if (!zh) return m;
            return { ...m, chineseTitle: zh.title || m.chineseTitle, titles: m.titles ? { ...m.titles, chinese: zh.title || m.titles.chinese } : m.titles, description: zh.desc || m.description, tags: zh.tags?.length ? zh.tags : m.tags, translated: true };
          }),
        }))));
      })
      .catch(() => {});
  }, [localizeList]);
  useEffect(() => { loadTrending('all'); }, [loadTrending]);

  function setLang(v: LangPref) {
    setLangPref(v);
    localStorage.setItem(LANG_KEY, v);
    setShowLang(false);
  }

  // 加载内容源清单（Kototoro 式），失败不影响检索
  useEffect(() => {
    unisearch.sources().then((r) => setSources(r.sources || [])).catch(() => {});
  }, []);
  /** 切换某个内容源：持久化 → 用当前查询重新检索 */
  function toggleSource(id: string) {
    const next = enabledSources.includes(id) ? enabledSources.filter((s) => s !== id) : [...enabledSources, id];
    setEnabledSourceIds(next);
    setEnabledSources(next);
    if (searched && (query || Object.keys(filters).length || genre || selectedTags.length)) {
      doSearchRef.current?.();
    }
  }
  const doSearchRef = useRef<(() => void) | null>(null);

  const doSearch = useCallback(async (q: string, cat: string, p: number, append = false, g: string = genre, f: UniFilters = filters, tags: string[] = selectedTags) => {
    const seq = ++directSeq.current;
    const clean = q.trim();
    const anyFilter = !!(g || tags.length || f.sort || f.status || f.country || f.format || f.year || f.minScore);
    if (!clean && !anyFilter) return;
    setLoading(true);
    setSearched(true);
    try {
      const r = await unisearch.search(clean, cat, p, g, f, tags);
      if (r.error) throw new Error(r.error);
      const list = applyUnisearchBlocked(r.results || []);
      setResults((prev) => append ? [...prev, ...list] : list);
      setHasMore(!!r.hasNextPage);
      setTotal(r.total || 0);
      setPage(p);
      // 后台探测这批检索结果在在线来源里能否真的看到，只给命中的卡片显示「直达」
      if (!append) setDirectAvail({});
      const titles = [...new Set(list.map(directTitle).filter(Boolean))].slice(0, 20);
      if (titles.length) {
        imageSearch.directAvailability(titles).then((r) => {
          if (seq === directSeq.current) setDirectAvail((prev) => ({ ...prev, ...(r.availability || {}) }));
        }).catch(() => { /* 探测失败就不显示直达，不误导用户 */ });
      }
      localizeList(list, (map) => setResults((prev) => prev.map((m) => {
        const zh = map[m.id];
        if (!zh) return m;
        return { ...m, chineseTitle: zh.title || m.chineseTitle, titles: m.titles ? { ...m.titles, chinese: zh.title || m.titles.chinese } : m.titles, description: zh.desc || m.description, tags: zh.tags?.length ? zh.tags : m.tags, translated: true };
      })));
    } catch (err) {
      errorToast(err);
      if (!append) setResults([]);
    } finally {
      setLoading(false);
    }
  }, [errorToast, localizeList, genre, filters, selectedTags]);
  // 供内容源切换后复用当前查询重新检索
  doSearchRef.current = () => { void doSearch(query, category, 1); };

  /** 点标签 → 加入/移出「标签筛选」（可多选叠加，像爱奇艺/B站点标签筛同类） */
  function searchByTag(tag: string) {
    const next = selectedTags.some((t) => normalizeTag(t) === normalizeTag(tag))
      ? selectedTags.filter((t) => normalizeTag(t) !== normalizeTag(tag))
      : [...selectedTags, tag];
    setDetail(null);
    setSelectedTags(next);
    doSearch(query, category, 1, false, genre, filters, next);
  }
  /** 顶部标签筛选区：切换某个标签 */
  function toggleTagFilter(tag: string) {
    const next = selectedTags.some((t) => normalizeTag(t) === normalizeTag(tag))
      ? selectedTags.filter((t) => normalizeTag(t) !== normalizeTag(tag))
      : [...selectedTags, tag];
    setSelectedTags(next);
    doSearch(query, category, 1, false, genre, filters, next);
  }
  function clearTagFilters() {
    setSelectedTags([]);
    doSearch(query, category, 1, false, genre, filters, []);
  }
  /** 屏蔽标签（全站检索维度）：带该标签的作品从结果中过滤 */
  function blockTag(tag: string) {
    const prev = blockedTags.get(UNISEARCH_SCOPE);
    if (prev.some((x) => normalizeTag(x) === normalizeTag(tag))) {
      // 已屏蔽 → 取消屏蔽
      blockedTags.set(UNISEARCH_SCOPE, prev.filter((x) => normalizeTag(x) !== normalizeTag(tag)));
      toast(`已取消屏蔽标签「${tag}」`);
    } else {
      blockedTags.set(UNISEARCH_SCOPE, [...prev, tag]);
      toast(`已屏蔽标签「${tag}」`);
    }
    setDetail(null);
    setResults((list) => applyUnisearchBlocked(list));
  }
  /** 判断某标签在当前检索维度是否已被屏蔽（用于回显状态） */
  function isTagBlocked(tag: string): boolean {
    return blockedTags.get(UNISEARCH_SCOPE).some((x) => normalizeTag(x) === normalizeTag(tag));
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setDetail(null);
    if (query.trim()) setHistory(pushHistory(query));
    setShowHistory(false);
    doSearch(query, category, 1, false, genre);
  }
  /** 点搜索记录：回填关键词并立即搜索 */
  function searchFromHistory(q: string) {
    setQuery(q);
    setDetail(null);
    setShowHistory(false);
    setHistory(pushHistory(q));
    doSearch(q, category, 1, false, genre);
  }
  function clearHistory() {
    try { localStorage.removeItem(HISTORY_KEY); } catch { /* 忽略 */ }
    setHistory([]);
  }
  /** 点联想建议：用「作品名」直接搜索；角色类建议也用作品名搜，落到对应作品 */
  function pickSuggestion(s: SuggestItem) {
    const q = s.title || s.text;
    setQuery(q);
    setShowSuggest(false);
    setSuggestions([]);
    setDetail(null);
    setHistory(pushHistory(q));
    doSearch(q, category, 1, false, genre);
    inputRef.current?.blur();
  }

  function switchCategory(cat: string) {
    setCategory(cat);
    setDetail(null);
    const active = !!(query.trim() || genre || selectedTags.length || filters.sort || filters.status || filters.country || filters.format || filters.year || filters.minScore);
    if (active) doSearch(query, cat, 1, false, genre, filters);
    else loadTrending(cat);
  }

  /** 修改任一详细筛选条件：立即用全部条件重新检索（无需关键词，可纯筛选浏览） */
  function applyFilter(patch: Partial<UniFilters>) {
    const next = { ...filters, ...patch };
    // 空值清理，避免传空参数给后端
    for (const k of Object.keys(next) as (keyof UniFilters)[]) if (next[k] === '' || next[k] == null) delete next[k];
    setFilters(next);
    setDetail(null);
    const active = !!(query.trim() || genre || selectedTags.length || next.sort || next.status || next.country || next.format || next.year || next.minScore);
    if (active) doSearch(query, category, 1, false, genre, next);
    else loadTrending(category);
  }

  function resetFilters() {
    setFilters({});
    setGenre('');
    setSelectedTags([]);
    setDetail(null);
    loadTrending(category);
  }

  /** 点击题材标签：有关键词则叠加筛选，无关键词则按题材浏览全部 */
  function switchGenre(g: string) {
    const next = genre === g ? '' : g;
    setGenre(next);
    setDetail(null);
    setSearched(true);
    const active = !!(query.trim() || next || selectedTags.length || filters.sort || filters.status || filters.country || filters.format || filters.year || filters.minScore);
    if (active) doSearch(query, category, 1, false, next, filters, selectedTags);
    else loadTrending(category);
  }

  async function openDetail(m: UniversalMedia) {
    // 切换详情时取消上一次尚未执行的译文轮询，避免无效请求
    detailRefreshRef.current.forEach((t) => window.clearTimeout(t));
    detailRefreshRef.current = [];
    detailPollStep.current = [];
    const seq = ++detailReqSeqRef.current; // 本次请求序号，仅最新请求可写详情
    setDetailLoading(true);
    setDetail(m);
    // 列表项作兜底：详情接口失败或返回占位符时，至少保留列表已有的正确标题/评分。
    // 注意：封面绝不能塞进 hint——内置中文包的封面是 90KB base64，放进 URL 会触发 HTTP 431（请求头过长），
    // 导致详情请求被拒、角色/相关作品全部丢失。封面已在搜索结果对象 m 中，merge 时会自动保留。
    const hint = { title: m.title, score: m.score, year: m.year };
    try {
      const d = await unisearch.detail(m.id, hint);
      // 竞态保护：若期间又打开了别的作品，丢弃这次过期响应，绝不覆盖当前详情
      if (seq !== detailReqSeqRef.current) return;
      // 详情字段合并到列表项上：接口返回空/占位符字段不覆盖列表已有数据
      const merged: UniversalMedia = {
        ...m, ...d,
        title: d.title && d.title !== '豆瓣电影' && d.title !== '豆瓣图书' ? d.title : m.title,
        cover: d.cover || m.cover,
        score: d.score ?? m.score,
      };
      setDetail(merged);
      // 相关作品「不再现翻译」：主详情落定后，后台逐个预热其相关作品详情译文。
      // 服务端详情接口首次打开会做一次 GLM 中文化并落盘；提前预热后，用户点开相关作品
      // 直接命中缓存、秒开中文，不再出现「先外文、现场翻译」的等待。
      warmRelatedDetails(merged.relations || []);
      // 角色名/制作/榜单等杂项字段首次打开时后台翻译（服务端不阻塞）。
      // GLM 思考模型翻译 20+ 字符串要 30-55 秒，单次 6 秒重取几乎总是扑空，
      // 导致用户一直看到英文。改为多次递增轮询（6/16/30/48/70 秒），
      // 直到 metaPending 消失（译文已落盘）才停止；下次打开直接命中缓存。
      if (d.metaPending) {
        const poll = async () => {
          try {
            const fresh = await unisearch.detail(m.id, hint);
            if (seq !== detailReqSeqRef.current) return; // 过期轮询，丢弃
            setDetail((cur) => (cur && cur.id === m.id ? { ...cur, ...fresh, metaPending: fresh.metaPending } : cur));
            // 拿到译文后停止；仍在翻译则安排下一次重取
            if (fresh.metaPending) {
              const nextDelay = detailPollStep.current[0];
              if (nextDelay) {
                detailPollStep.current.shift();
                const t = window.setTimeout(poll, nextDelay);
                detailRefreshRef.current.push(t);
              }
            }
          } catch { /* 后台刷新失败不影响已显示的详情 */ }
        };
        detailPollStep.current = [10000, 14000, 18000, 22000];
        const first = window.setTimeout(poll, 6000);
        detailRefreshRef.current.push(first);
      }
    } catch (err) {
      if (seq === detailReqSeqRef.current) errorToast(err);
    } finally {
      if (seq === detailReqSeqRef.current) setDetailLoading(false);
    }
  }

  const watchLinks = useMemo(() => (m: UniversalMedia) => (m.links || []).filter((l) => l.type === 'watch'), []);
  const officialLinks = useMemo(() => (m: UniversalMedia) => (m.links || []).filter((l) => l.type === 'official'), []);
  const socialLinks = useMemo(() => (m: UniversalMedia) => (m.links || []).filter((l) => l.type === 'social'), []);
  const zhLinks = useMemo(() => (m: UniversalMedia) => (m.links || []).filter((l) => l.type === 'zh'), []);

  // 站内打开作品详情：相关作品点击后不再跳英文 AniList，而是直接在本站加载详情。
  // 仅当条目 id 可被引擎识别（anilist:/bili:/douban 等）时站内打开，否则退回外链。
  const openRelated = (id: string, title: string, cover?: string) => {
    // zhpack: 为内置中文数据包条目（原作小说/同作者作品），同样站内打开
    if (!id || !/^(anilist|bili|douban|itunes|itunes-ebook|zhpack):/.test(id)) return false;
    // stub 仅作占位：openDetail 会立即用详情接口数据覆盖，故用 unknown 断言跳过必填字段检查
    const stub = { id, title, cover: cover || '', category: 'anime', links: [], source: '' } as unknown as UniversalMedia;
    openDetail(stub);
    return true;
  };

  return (
    <div className="page search-page">
      <div className="page-head">
        <div>
          <h1><Icon name="search" size={20} /> 全品类聚合检索</h1>
          <p className="muted">跨漫画、小说（轻小说 / 网文 / 实体书 / 正版电子书）、动画、影视、游戏、音乐检索 · 多语言译名 · 正版发布与观看信息</p>
        </div>
        <div className="lang-switch">
          <button className="btn sm ghost" onClick={() => setShowLang((v) => !v)}>
            <Icon name="globe" size={13} /> 语言：{LANG_PREFS.find((p) => p.key === langPref)?.label}
          </button>
          {showLang && (
            <div className="lang-menu">
              {LANG_PREFS.map((p) => (
                <button key={p.key} className={langPref === p.key ? 'active' : ''} onClick={() => setLang(p.key)} title={p.hint}>
                  <span>{p.label}</span><small>{p.hint}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="lang-switch sources-switch">
          <button className="btn sm ghost" onClick={() => setShowSources((v) => !v)} title="启用第三方元数据内容源，与内置库合并检索">
            <Icon name="grid" size={13} /> 内容源{enabledSources.length ? ` · ${enabledSources.length}` : ''}
          </button>
          {showSources && (
            <div className="lang-menu sources-menu">
              <div className="sources-menu-head">启用后搜索会合并这些站点的真实资料（不提供在线阅读）</div>
              {sources.map((s) => {
                const unavailable = s.status !== 'ok';
                const on = enabledSources.includes(s.id);
                return (
                  <button key={s.id} className={on ? 'active' : ''} disabled={unavailable}
                    onClick={() => toggleSource(s.id)}
                    title={unavailable ? (s.status === 'gone' ? '该站点已关闭' : '当前网络不可达') : `从 ${s.name} 拉真实数据`}>
                    <span className="src-dot" style={{ background: s.color }} />
                    <span className="src-name">{s.nameZh}{s.builtin ? '（内置）' : ''}</span>
                    <small>{unavailable ? (s.status === 'gone' ? '已关站' : '不可达') : (on ? '已启用' : '点击启用')}</small>
                  </button>
                );
              })}
              {!sources.length && <div className="sources-menu-head">加载中…</div>}
            </div>
          )}
        </div>
      </div>

      <div className="search-bar-wrap" ref={historyWrapRef}>
        <form className="search-bar" onSubmit={onSubmit}>
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setShowHistory(false); }}
            onFocus={() => { if (query.trim() && suggestions.length) setShowSuggest(true); }}
            placeholder="中文名 / 日文名 / 英文名 / 别名 / 角色名 / 罗马音，例如：车唯辰、十八岁的床、葬送的芙莉莲"
          />
          {!!history.length && (
            <button type="button" className={`search-history-toggle ${showHistory ? 'active' : ''}`} onClick={() => setShowHistory((v) => !v)} title={showHistory ? '收起搜索记录' : '展开搜索记录'}>
              <Icon name="clock" size={15} /> 记录
            </button>
          )}
          <ImageSearchButton
            compact
            label="识图搜"
            onPick={(q) => {
              setQuery(q);
              setHistory(pushHistory(q));
              setDetail(null);
              void doSearch(q, category, 1);
            }}
          />
          <button className="btn primary" type="submit" disabled={loading || !query.trim()}>
            {loading ? '搜索中…' : '搜索'}
          </button>
        </form>
        {showSuggest && suggestions.length > 0 && (
          <div className="search-suggest-panel">
            <div className="search-suggest-head"><Icon name="search" size={12} /> 猜你想找</div>
            {suggestions.map((s, i) => (
              <button type="button" key={`${s.text}-${i}`} className="search-suggest-item" onMouseDown={(e) => e.preventDefault()} onClick={() => pickSuggestion(s)}>
                <span className={`suggest-kind ${s.type}`}>{s.type === 'role' ? '角色' : (s.category === 'novel' ? '小说' : s.category === 'movie' ? '影视' : s.category === 'game' ? '游戏' : '作品')}</span>
                <span className="suggest-text">{s.text}</span>
                {s.type === 'role' && <small className="suggest-hint">→ {s.title}</small>}
              </button>
            ))}
          </div>
        )}
        {showHistory && history.length > 0 && (
          <div className="search-history-panel">
            <div className="search-history-head">
              <span><Icon name="clock" size={12} /> 搜索记录</span>
              <button type="button" onClick={clearHistory}>清空</button>
            </div>
            <div className="search-history-list">
              {history.map((h, i) => (
                <button type="button" key={i} className="search-history-item" onClick={() => searchFromHistory(h)}>
                  <Icon name="search" size={11} /> {h}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="search-tabs">
        {categories.map((c) => (
          <button key={c.key} className={`tab ${category === c.key ? 'active' : ''}`} onClick={() => switchCategory(c.key)} title={c.hint}>
            {c.label}
          </button>
        ))}
      </div>

      {genres.length > 0 && (
        <div className="genre-filter">
          <span className="genre-filter-label">题材筛选</span>
          <button className={`genre-chip ${!genre ? 'active' : ''}`} onClick={() => switchGenre('')}>全部题材</button>
          {genres.map((g) => (
            <button key={g.key} className={`genre-chip ${genre === g.key ? 'active' : ''}`} onClick={() => switchGenre(g.key)} title={g.key}>
              {g.label}
            </button>
          ))}
        </div>
      )}

      {/* 标签筛选：像爱奇艺/B站那样点选同类，可多选叠加，再点取消 */}
      <div className="tag-filter-bar">
        <span className="genre-filter-label">标签筛选</span>
        <div className="tag-filter-chips">
          {QUICK_FILTER_TAGS.map((t) => {
            const active = selectedTags.some((x) => normalizeTag(x) === normalizeTag(t));
            return (
              <button key={t} className={`tag-filter-chip${active ? ' active' : ''}`}
                aria-pressed={active} title={active ? `取消标签「${t}」` : `按「${t}」筛选同类`}
                onClick={() => toggleTagFilter(t)}>{t}</button>
            );
          })}
          {selectedTags.filter((t) => !QUICK_FILTER_TAGS.includes(t)).map((t) => (
            <button key={t} className="tag-filter-chip active custom" title={`取消标签「${t}」`}
              onClick={() => toggleTagFilter(t)}>{t} ×</button>
          ))}
        </div>
        {selectedTags.length > 0 && (
          <button className="tag-filter-clear" onClick={clearTagFilters}>清除标签（{selectedTags.length}）</button>
        )}
      </div>

      <div className="detail-filter-bar">
        <button className={`btn sm ${showFilters || Object.keys(filters).length ? 'primary' : 'ghost'}`} onClick={() => setShowFilters((v) => !v)}>
          <Icon name="filter" size={13} /> 详细筛选{Object.keys(filters).length ? ` · ${Object.keys(filters).length}` : ''}
        </button>
        {Object.keys(filters).length > 0 && (
          <button className="btn sm ghost" onClick={resetFilters}>清除筛选</button>
        )}
      </div>
      {showFilters && filterOpts && (
        <div className="detail-filter-panel">
          <FilterRow label="排序">
            <select value={filters.sort || ''} onChange={(e) => applyFilter({ sort: e.target.value })}>
              {filterOpts.sort.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </FilterRow>
          <FilterRow label="格式">
            <select value={filters.format || ''} onChange={(e) => applyFilter({ format: e.target.value })}>
              {filterOpts.format.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </FilterRow>
          <FilterRow label="状态">
            <select value={filters.status || ''} onChange={(e) => applyFilter({ status: e.target.value })}>
              {filterOpts.status.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </FilterRow>
          <FilterRow label="地区">
            <select value={filters.country || ''} onChange={(e) => applyFilter({ country: e.target.value })}>
              {filterOpts.country.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </FilterRow>
          <FilterRow label="年份">
            <select value={filters.year || ''} onChange={(e) => applyFilter({ year: e.target.value ? Number(e.target.value) : '' })}>
              <option value="">全部年份</option>
              {filterOpts.years.map((y) => <option key={y} value={y}>{y} 年</option>)}
            </select>
          </FilterRow>
          <FilterRow label="最低评分">
            <select value={filters.minScore || ''} onChange={(e) => applyFilter({ minScore: e.target.value ? Number(e.target.value) : '' })}>
              <option value="">不限</option>
              {[9, 8.5, 8, 7.5, 7, 6].map((s) => <option key={s} value={s}>{s} 分以上</option>)}
            </select>
          </FilterRow>
        </div>
      )}

      {!searched && sections.length > 0 && (
        <div className="trend-sections">
          {sections.map((s) => (
            <section className="search-section" key={s.key}>
              <h2>{s.label} <span className="muted sm-text">· 聚合公开元数据库</span></h2>
              {s.results.length ? (
                <div className="media-row">
                  {s.results.map((m) => (
                    <MediaCard key={m.id} m={m} pref={langPref} onOpen={() => openDetail(m)} onTagClick={searchByTag} />
                  ))}
                </div>
              ) : <p className="muted">暂无数据</p>}
            </section>
          ))}
        </div>
      )}

      {!searched && !sections.length && <p className="muted">正在加载榜单…</p>}

      {searched && (
        <section className="search-section">
          <div className="search-result-head">
            <h2>搜索结果 <span className="muted sm-text">· {categories.find((c) => c.key === category)?.label}{genre ? ` · ${genres.find((g) => g.key === genre)?.label || genre}` : ''}{selectedTags.length ? ` · 标签：${selectedTags.join('、')}` : ''}</span></h2>
            <span className="muted sm-text">{translating ? <span className="translating-hint"><Icon name="globe" size={11} /> 正在补充中文…</span> : (total > 0 ? `共 ${total} 条 · 显示 ${results.length} 条` : '')}</span>
          </div>
          {results.length ? (
            <>
              <div className="media-grid">
                {results.map((m) => (
                  <MediaCard key={m.id} m={m} pref={langPref} onOpen={() => openDetail(m)} onTagClick={searchByTag}
                    direct={directAvail[directTitle(m)]} />
                ))}
              </div>
              {hasMore && (
                <button className="btn load-more" disabled={loading} onClick={() => doSearch(query, category, page + 1, true)}>
                  {loading ? '加载中…' : '加载更多'}
                </button>
              )}
            </>
          ) : (
            !loading && (
              <div className="empty-hint">
                <Icon name="search" size={28} />
                <p>没有找到匹配结果</p>
                <span className="muted sm-text">支持中文 / 日文 / 英文 / 罗马音 / 别名；也可切换上方品类再试。</span>
              </div>
            )
          )}
        </section>
      )}

      {detail && (
        <div className="backdrop" onClick={() => setDetail(null)}>
          <div className={`modal media-detail ${detailZoomed ? 'is-zoomed' : ''}`} onClick={(e) => e.stopPropagation()}>
            <button className="modal-zoom-btn" onClick={() => setDetailZoomed((z) => !z)} title={detailZoomed ? '还原大小' : '放大阅读'} aria-label={detailZoomed ? '还原大小' : '放大阅读'}>
              <Icon name={detailZoomed ? 'zoom' : 'fullscreen'} size={17} />
            </button>
            <button className="media-detail-close" onClick={() => { setDetail(null); setDetailZoomed(false); }} aria-label="关闭"><Icon name="close" size={18} /></button>
            {detailLoading && <div className="detail-loading">加载完整信息…</div>}
            {detail.banner && <div className="detail-banner zoomable" title="点击放大横幅" onClick={() => setLightbox({ src: detail.banner!, title: displayTitle(detail, langPref) })} style={{ backgroundImage: `url(${detail.banner})` }} />}
            <div className="detail-body">
              <div className="detail-cover-wrap">
                <div className="detail-cover-zoom" title="点击放大封面" onClick={() => mediaUrl(detail.cover) && setLightbox({ src: mediaUrl(detail.cover), title: displayTitle(detail, langPref) })}>
                  <CoverImage src={mediaUrl(detail.cover)} title={detail.title} className="detail-cover-img" />
                </div>
              </div>
              <div className="detail-info">
                <h2>{displayTitle(detail, langPref)}</h2>
                {subTitle(detail, langPref, displayTitle(detail, langPref)) && (
                  <p className="muted sm-text detail-alias">{subTitle(detail, langPref, displayTitle(detail, langPref))}</p>
                )}
                <div className="detail-meta">
                  <span className={`badge accent-badge ${categoryBadge(detail).cls}`}>{categoryBadge(detail).text}</span>
                  {detail.year && <span className="badge">{detail.year}</span>}
                  {detail.statusZh && <span className="badge">{detail.statusZh}</span>}
                  {detail.score != null && <span className="badge score"><Icon name="star" size={12} /> {score(detail.score)}</span>}
                  {formatLabel(detail) && <span className="badge">{formatLabel(detail)}</span>}
                  {detail.countryZh && <span className="badge">{detail.countryZh}</span>}
                  {detail.licensed && <span className="badge licensed"><Icon name="check" size={11} /> 正版授权</span>}
                  {detail.zhPack && <span className="badge zhpack-badge">✓ 内置中文资料</span>}
                </div>

                {controversyNote(detail) && (
                  <div className="detail-controversy">
                    <Icon name="tag" size={14} /> {controversyNote(detail)!.text}
                  </div>
                )}

                {!!categoryFacts(detail).length && (
                  <div className="detail-facts">
                    {categoryFacts(detail).map((f, i) => <div className="fact" key={i}><span className="fact-k">{f.k}</span><span className="fact-v">{f.v}</span></div>)}
                  </div>
                )}

                {((detail.studios?.length || 0) > 0 || !!detail.origin || (detail.rankings?.length || 0) > 0
                  || detail.authorZh || detail.artistZh || detail.publisherZh || detail.yearTextZh || detail.statusTextZh) && (
                  <div className="detail-production">
                    {detail.authorZh && (
                      <div className="prod-line"><span className="prod-k">原作 / 作者</span>
                        <span className="prod-v">{detail.authorZh}</span></div>
                    )}
                    {detail.artistZh && (
                      <div className="prod-line"><span className="prod-k">作画 / 制作</span>
                        <span className="prod-v">{detail.artistZh}</span></div>
                    )}
                    {detail.publisherZh && (
                      <div className="prod-line"><span className="prod-k">出版 / 连载</span>
                        <span className="prod-v">{detail.publisherZh}</span></div>
                    )}
                    {!!detail.studios?.length && (
                      <div className="prod-line"><span className="prod-k">制作 / 出版</span>
                        <span className="prod-v">{detail.studios!.map((s) => s.name).join('、')}</span></div>
                    )}
                    {(detail.yearTextZh || detail.statusTextZh) && (
                      <div className="prod-line"><span className="prod-k">连载信息</span>
                        <span className="prod-v">{[detail.yearTextZh, detail.statusTextZh].filter(Boolean).join(' · ')}</span></div>
                    )}
                    {detail.origin && <div className="prod-line"><span className="prod-k">原作来源</span><span className="prod-v">{originLabel(detail.origin)}</span></div>}
                    {!!detail.rankings?.length && (
                      <div className="prod-line"><span className="prod-k">榜单排名</span>
                        <span className="prod-v">{detail.rankings!.slice(0, 3).map((r) => `第 ${r.rank} 名 · ${r.context}`).join('；')}</span></div>
                    )}
                  </div>
                )}

                {(detail.description || detailLoading) && (
                  <div className="detail-desc-wrap">
                    {detailLoading && <p className="detail-translating"><Icon name="globe" size={12} /> 正在翻译简介 / 标签…</p>}
                    {detail.description && <p className="detail-desc">{detail.description}</p>}
                    {detail.descriptionOriginal && detail.descriptionOriginal !== detail.description && (
                      <details className="desc-original"><summary>查看原文</summary><p>{detail.descriptionOriginal}</p></details>
                    )}
                  </div>
                )}

                {!!detail.contentGuide?.length && (
                  <div className="detail-content-guide">
                    <h3><Icon name="book" size={14} /> 站内内容导览（{detail.contentGuide.length}）</h3>
                    <div className="guide-grid">
                      {detail.contentGuide.map((g, i) => (
                        <div className="guide-item" key={i}>
                          <span className="guide-no">{String(i + 1).padStart(2, '0')}</span>
                          <b>{g.title}</b>
                          <p>{g.text}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!!detail.tags?.length && (() => {
                  const blocked = blockedTags.get(UNISEARCH_SCOPE);
                  return (
                  <div className="detail-tags">
                    <div className="detail-tags-head">本作品标签（{detail.tags.length}）· 点击筛选同类 / ⊘ 屏蔽 · 已屏蔽 {blocked.length} 个</div>
                    {detail.tags.map((t, i) => {
                      const isBlocked = isTagBlocked(t);
                      return (
                      <span key={i} className={`tag tag-clickable${isBlocked ? ' is-blocked' : ''}`} title={`点击按「${t}」筛选同类`} onClick={() => searchByTag(t)}>
                        {t}
                        <button className={`tag-block-x${isBlocked ? ' blocked' : ''}`} title={isBlocked ? '取消屏蔽此标签' : '屏蔽此标签'} onClick={(e) => { e.stopPropagation(); blockTag(t); }}>{isBlocked ? '⊗' : '⊘'}</button>
                      </span>
                      );
                    })}
                    {blocked.length > 0 && <button className="tag-clear-blocked" onClick={() => { blockedTags.set(UNISEARCH_SCOPE, []); setResults((list) => applyUnisearchBlocked(list)); toast('已清除全部屏蔽标签'); }}>清除屏蔽</button>}
                  </div>
                  );
                })()}

                {!!detail.synonyms?.length && (
                  <details className="detail-names">
                    <summary>多语言译名（{detail.synonyms.length}）</summary>
                    <div className="names-list">{detail.synonyms.map((n, i) => <span key={i} className="name-chip">{n}</span>)}</div>
                  </details>
                )}

                {zhLinks(detail).length > 0 && (
                  <div className="detail-links zh-links">
                    <h3><Icon name="globe" size={14} /> 中文网站 · 直接看介绍（{zhLinks(detail).length}）</h3>
                    <div className="link-grid">
                      {zhLinks(detail).map((l, i) => (
                        <a key={i} className="watch-link zh" href={l.url} target="_blank" rel="noreferrer" title={`在${l.site}查看介绍`}>
                          <Icon name="globe" size={12} /> {l.site}
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {watchLinks(detail).length > 0 && (
                  <div className="detail-links">
                    <h3><Icon name="play" size={14} /> 观看 / 收听平台（{watchLinks(detail).length}）</h3>
                    <div className="link-grid">
                      {watchLinks(detail).map((l, i) => (
                        <a key={i} className="watch-link" href={l.url} target="_blank" rel="noreferrer" title={l.language ? `语言：${l.language}` : ''}>
                          <Icon name="link" size={12} /> {l.site}{l.language ? <small> · {l.language}</small> : null}
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {officialLinks(detail).length > 0 && (
                  <div className="detail-links">
                    <h3><Icon name="globe" size={14} /> 正版发布 · 官方网站</h3>
                    <div className="link-grid">
                      {officialLinks(detail).map((l, i) => (
                        <a key={i} className="watch-link official" href={l.url} target="_blank" rel="noreferrer">
                          <Icon name="globe" size={12} /> {l.site}
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {!!detail.streamingEpisodes?.length && (
                  <div className="detail-links">
                    <h3><Icon name="play" size={14} /> 分集观看（{detail.streamingEpisodes.length} 集）</h3>
                    <div className="episode-grid">
                      {detail.streamingEpisodes.slice(0, 30).map((e, i) => (
                        <a key={i} className="episode-link" href={e.url} target="_blank" rel="noreferrer" title={`${e.site} · ${e.title}`}>
                          <span className="ep-idx">{i + 1}</span><span className="ep-text">{e.title}</span>
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {socialLinks(detail).length > 0 && (
                  <div className="detail-links">
                    <h3><Icon name="link" size={14} /> 官方社交</h3>
                    <div className="link-grid">
                      {socialLinks(detail).map((l, i) => (
                        <a key={i} className="watch-link social" href={l.url} target="_blank" rel="noreferrer">
                          <Icon name="link" size={12} /> {l.site}
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {detail.zhPack ? (
                  <span className="btn sm ghost detail-source-btn detail-source-local" title="内容已完整收录在本地中文资料包，无需跳转外部网站">
                    <Icon name="globe" size={13} /> 资料来源：{detail.zhPackSource || '本地中文资料库'}（站内已完整收录）
                  </span>
                ) : (
                  <a className="btn sm ghost detail-source-btn" href={detail.sourceUrl} target="_blank" rel="noreferrer">
                    <Icon name="globe" size={13} /> 在 {detail.source} 查看完整资料
                  </a>
                )}

                {!!detail.relations?.length && (
                  <div className="detail-rel">
                    <h3>相关作品（{detail.relations.length}）</h3>
                    <div className="rel-row">
                      {detail.relations.slice(0, 10).map((r) => (
                        <button key={r.id} type="button" className="rel-item rel-item-btn rel-item-nav"
                          onClick={() => { if (!openRelated(r.id, r.title, r.cover)) doSearch(r.title, category, 1, false); }}
                          title={r.titleOriginal && r.titleOriginal !== r.title ? `${r.title} · ${r.titleOriginal}（点击封面或名称站内查看）` : `${r.title}（点击封面或名称站内查看）`}>
                          {/* 封面与名称同属一个跳转按钮：点封面即站内打开作品详情，不再单独放大 */}
                          <CoverImage src={mediaUrl(r.cover)} title={r.title} className="rel-cover" />
                          <span>{r.title}</span>
                          {(relKindZh(r.relation) || relCatZh(r)) && <em className="rel-kind-tag">{[relKindZh(r.relation), relCatZh(r)].filter(Boolean).join('·')}</em>}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!!detail.characters?.length && (
                  <div className="detail-rel">
                    <h3>主要角色{detail.zhPack ? <span className="rel-local-tag">· 站内中文介绍</span> : null}</h3>
                    <div className="rel-row">
                      {detail.characters.map((c, i) => {
                        const cv = c.cv || c.voiceActors?.[0]?.name;
                        const th = charTheme(c.name, c.role, detail.palette, c.group, c.traits);
                        // 全部角色统一站内弹窗展示中文名/原名/角色定位/介绍，不再用角色名拼百科 URL（必然 404）
                        return (
                          <button key={i} type="button" className={`rel-item rel-item-btn char-card ${motifClass(detail.motif)}`}
                            style={{ ['--ch-hue' as string]: th.hue, ['--ch-primary' as string]: th.primary, ['--ch-glow' as string]: th.glow, ['--ch-i' as string]: i } as React.CSSProperties}
                            onClick={() => setCharDetail(c)}
                            title={c.nameOriginal && c.nameOriginal !== c.name ? `${c.name} · ${c.nameOriginal}${cv ? ` · CV ${cv}` : ''}（点击查看角色介绍）` : `${c.name}${cv ? ` · CV ${cv}` : ''}（点击查看角色介绍）`}>
                            <span className="char-card-ph">
                              <CoverImage src={c.image} title={c.name} className="char-card-img" badge={charRoleTag(c.role) || c.group || ''} hue={th.hue} />
                              <span className="char-card-shine" />
                              {c.role && <em className="char-card-badge">{charRoleTag(c.role)}</em>}
                              {/* 角色卡整卡点击即打开角色介绍，头像不再单独拦截放大，避免误触 */}
                            </span>
                            <span className="char-card-name">{c.name}</span>
                            {c.short && c.short !== c.name && <em className="char-card-short">简称 {c.short}</em>}
                            {c.animal && <em className="char-card-animal">🐾 {c.animal}</em>}
                            {cv && <em className="rel-cv">CV {cv}</em>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 角色介绍站内弹窗：完全本地中文内容，不跳外站；主题色由角色形象生成 */}
      {charDetail && (() => {
        const th = charTheme(charDetail.name, charDetail.role, detail?.palette, charDetail.group, charDetail.traits);
        const cv = charDetail.cv || charDetail.voiceActors?.[0]?.name;
        const paras = (charDetail.description || '暂无角色介绍。').split(/(?<=[。！？!?])/).filter(Boolean);
        const traits = charDetail.traits || [];
        const motif = motifClass(detail?.motif);
        const variant = charSceneVariant(detail?.motif, charDetail).cls;
        const isRecord = motif === 'motif-ghost-office';
        const relations = (detail?.charRelations || []).filter((r) => r.a === charDetail.name || r.b === charDetail.name);
        const switchChar = (name: string) => {
          const target = (detail?.characters || []).find((c) => c.name === name);
          if (target) setCharDetail(target);
        };
        return (
        <div className="backdrop backdrop-char" onClick={() => setCharDetail(null)}>
          <div className={`modal char-detail char-reveal ${motif} ${variant} fx-${detail?.fx || 'default'} ${charZoomed ? 'is-zoomed' : ''}`} onClick={(e) => e.stopPropagation()}
            style={{ ['--ch-hue' as string]: th.hue, ['--ch-primary' as string]: th.primary, ['--ch-deep' as string]: th.deep, ['--ch-glow' as string]: th.glow, ['--ch-soft' as string]: th.soft } as React.CSSProperties}>
            {/* 作品意象层：光环 + 专属粒子场（按 motif/fx 切换纹样与节奏） */}
            <div className="char-aura" aria-hidden="true"><span /><span /><span /></div>
            <div className="char-fx-field" aria-hidden="true">
              {Array.from({ length: 14 }, (_, i) => <i key={i} style={{ ['--p' as string]: i } as React.CSSProperties} />)}
            </div>
            {/* 主题场景层：按作品 + 角色定位切换完全不同的视觉语言 */}
            {renderCharScene(detail?.motif, charDetail, detail?.characters || [])}
            {/* 黑暗记录风格报头：只迁移视觉语言（像素徽章/红色强调/检索条），角色内容不变 */}
            {isRecord && (
              <div className="rec-masthead">
                <span className="rec-emblem"><i>录</i></span>
                <div className="rec-masthead-text">
                  <div className="rec-title"><b>档案</b><span>记录</span></div>
                  <div className="rec-crumb">{detail?.title || '角色资料'} / {charDetail.group || '登场人物'} / {charDetail.name}</div>
                </div>
                <span className="rec-searchline">REC · {charDetail.short || charDetail.name}</span>
              </div>
            )}
            <button className="modal-zoom-btn" onClick={() => setCharZoomed((z) => !z)} title={charZoomed ? '还原大小' : '放大阅读'} aria-label={charZoomed ? '还原大小' : '放大阅读'}>
              <Icon name={charZoomed ? 'zoom' : 'fullscreen'} size={17} />
            </button>
            <button className="media-detail-close" onClick={() => { setCharDetail(null); setCharZoomed(false); }} aria-label="关闭"><Icon name="close" size={18} /></button>
            <div className="char-head">
              <div className="char-avatar-wrap">
                <CoverImage src={charDetail.image} title={charDetail.name} className="char-avatar" badge={charRoleTag(charDetail.role) || charDetail.group || ''} hue={th.hue} />
                <span className="char-avatar-ring" aria-hidden="true" />
                {charDetail.image && <span className="img-zoom-hint" onClick={(e) => { e.stopPropagation(); setLightbox({ src: charDetail.image!, title: charDetail.name }); }} title="点击放大角色图">⤢</span>}
              </div>
              <div className="char-head-info">
                <h2 data-mami={/巴麻美|Mami|マミ/.test(charDetail.name) ? '1' : undefined}>{charDetail.name}</h2>
                <div className="char-head-tags">
                  {charDetail.role && <span className="char-role-pill">{charRoleTag(charDetail.role)}</span>}
                  {charDetail.animal && <span className="char-animal-pill">🐾 {charDetail.animal}</span>}
                  {charDetail.group && <span className="char-group-pill">{charDetail.group}</span>}
                  {traits.map((t, ti) => <span key={ti} className="char-trait" style={{ animationDelay: `${260 + ti * 110}ms` }}>{t}</span>)}
                </div>
                <div className="char-info-grid">
                {charDetail.short && charDetail.short !== charDetail.name && (
                  <p className="sm-text char-short-line"><span className="char-info-k">常用简称</span><span className="char-info-v"><b>{charDetail.short}</b></span></p>
                )}
                {charDetail.aliasStd && charDetail.aliasStd !== charDetail.name && (
                  <p className="sm-text"><span className="char-info-k">圈内通用译名</span><span className="char-info-v">{charDetail.aliasStd}</span></p>
                )}
                {charDetail.nameOriginal && <p className="muted sm-text"><span className="char-info-k">原名</span><span className="char-info-v">{charDetail.nameOriginal}</span></p>}
                {charDetail.alias && <p className="muted sm-text"><span className="char-info-k">别名</span><span className="char-info-v">{charDetail.alias}</span></p>}
                {(charDetail.birthday || charDetail.bloodType || charDetail.age) && (
                  <>
                    {charDetail.birthday && <p className="sm-text"><span className="char-info-k">生日</span><span className="char-info-v">{charDetail.birthday}</span></p>}
                    {charDetail.bloodType && <p className="sm-text"><span className="char-info-k">血型</span><span className="char-info-v">{charDetail.bloodType}</span></p>}
                    {charDetail.age && <p className="sm-text"><span className="char-info-k">年龄</span><span className="char-info-v">{charDetail.age}</span></p>}
                  </>
                )}
                {charDetail.roleDetail && <p className="sm-text"><span className="char-info-k">身份定位</span><span className="char-info-v">{charDetail.roleDetail}</span></p>}
                {cv && <p className="sm-text"><span className="char-info-k">声优 / CV</span><span className="char-info-v"><b className="char-cv">{cv}</b></span></p>}
                </div>
              </div>
            </div>
            <div className="char-body">
              <h3><span className="char-body-dot" />角色介绍</h3>
              <div className="char-desc-lines">
                {paras.map((p, i) => <p key={i} style={{ animationDelay: `${180 + i * 90}ms` }}>{isRecord ? recordMarks(p) : p}</p>)}
              </div>
              {charDetail.followUp && <div className="char-followup"><span className="char-followup-mark">↳</span><span className="char-info-k">后续登场</span>{charDetail.followUp}</div>}
            </div>
            {relations.length > 0 && (
              <div className="char-rel-section">
                <h3><span className="char-body-dot" />角色关系图 <span className="char-rel-count">{relations.length} 条真实关系 · 点击查看角色</span></h3>
                <CharRelationGraph current={charDetail.name} relations={detail?.charRelations || []} characters={detail?.characters || []} onSelect={switchChar} />
                <div className="char-rel-legend">
                  {Object.entries(REL_TYPE_META).map(([k, meta]) => <span key={k} className="char-rel-leg"><i style={{ background: meta.color }} />{meta.label}</span>)}
                </div>
              </div>
            )}
          </div>
        </div>
        );
      })()}

      {/* 图片放大灯箱：封面/横幅/角色图全屏查看，滚轮缩放、Esc 关闭 */}
      {lightbox && (
        <div className="lightbox-backdrop" onClick={() => setLightbox(null)}>
          <button className="lightbox-close" onClick={() => setLightbox(null)} aria-label="关闭"><Icon name="close" size={22} /></button>
          <img className="lightbox-img" src={lightbox.src} alt={lightbox.title} onClick={(e) => e.stopPropagation()} />
          <div className="lightbox-caption">{lightbox.title} · 点击空白处 / Esc 关闭</div>
        </div>
      )}
    </div>
  );
}

/** 角色关系线语义配色：不同关系类型一眼可辨 */
const REL_TYPE_META: Record<string, { color: string; label: string }> = {
  family: { color: '#f08a6c', label: '亲属' },
  romance: { color: '#e5639b', label: '恋人' },
  friend: { color: '#5ec9a8', label: '好友' },
  mentor: { color: '#8b9ff5', label: '师徒' },
  colleague: { color: '#5aa9e6', label: '同伴' },
  rival: { color: '#e05656', label: '对手' },
  other: { color: '#a99bb8', label: '其他' },
};

/** 关系图节点短名：优先用角色简称，过长则截断，避免环形排布时文字重叠 */
function relShortName(name: string, characters?: NonNullable<UniversalMedia['characters']>): string {
  const c = characters?.find((x) => x.name === name);
  const s = c?.short || name;
  return s.length > 5 ? s.slice(0, 5) : s;
}

/**
 * 角色关系图（SVG）：以当前角色为中心，环形分布所有与之有真实关系的角色。
 * 关系数据来自角色描述中写明的内容，非编造；点击关联节点可跳转到该角色详情。
 */
function CharRelationGraph({ current, relations, characters, onSelect }: {
  current: string;
  relations: NonNullable<UniversalMedia['charRelations']>;
  characters?: NonNullable<UniversalMedia['characters']>;
  onSelect: (name: string) => void;
}) {
  // 汇总与当前角色相关的关系，按对方名字去重（同一对方多条关系时合并标签）
  const seen = new Map<string, { labels: string[]; types: string[] }>();
  for (const r of relations) {
    const other = r.a === current ? r.b : (r.b === current ? r.a : '');
    if (!other || other === current) continue;
    if (!seen.has(other)) seen.set(other, { labels: [], types: [] });
    const s = seen.get(other)!;
    if (r.label && !s.labels.includes(r.label)) s.labels.push(r.label);
    if (r.type && !s.types.includes(r.type)) s.types.push(r.type);
  }
  const nodes = [...seen.entries()].slice(0, 10).map(([name, s]) => ({
    name, label: s.labels.join(' · '), type: s.types[0] || 'other',
  }));
  if (!nodes.length) return null;

  const cx = 300, cy = 190, rx = 210, ry = 128;
  const n = nodes.length;
  const placed = nodes.map((node, i) => {
    const angle = (-90 + (360 / n) * i) * Math.PI / 180;
    return { ...node, x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
  });

  return (
    <svg className="char-rel-svg" viewBox="0 0 600 380" role="img" aria-label={`${current} 的角色关系图`}>
      {placed.map((node) => {
        const meta = REL_TYPE_META[node.type] || REL_TYPE_META.other;
        const mx = (cx + node.x) / 2, my = (cy + node.y) / 2;
        const labelShort = node.label.length > 9 ? node.label.slice(0, 9) + '…' : node.label;
        const clickable = !!characters?.some((c) => c.name === node.name);
        return (
          <g key={node.name}>
            <line x1={cx} y1={cy} x2={node.x} y2={node.y} stroke={meta.color} strokeWidth={2} strokeOpacity={0.75} />
            <g className={clickable ? 'char-rel-node is-clickable' : 'char-rel-node'} onClick={() => clickable && onSelect(node.name)}>
              <title>{node.name} · {meta.label}：{node.label}</title>
              <circle cx={node.x} cy={node.y} r={30} fill="var(--ch-deep, #1b1f2e)" stroke={meta.color} strokeWidth={2.5} />
              <circle cx={node.x} cy={node.y} r={30} fill={meta.color} fillOpacity={0.12} />
              <text x={node.x} y={node.y + 4} textAnchor="middle" className="char-rel-node-t">{relShortName(node.name, characters)}</text>
            </g>
            <g className="char-rel-label">
              <rect x={mx - labelShort.length * 6 - 6} y={my - 11} width={labelShort.length * 12 + 12} height={19} rx={9} fill="var(--ch-soft, #232838)" stroke={meta.color} strokeOpacity={0.5} />
              <text x={mx} y={my + 3} textAnchor="middle" className="char-rel-label-t" fill={meta.color}>{labelShort}</text>
            </g>
          </g>
        );
      })}
      <g className="char-rel-center">
        <circle cx={cx} cy={cy} r={38} fill="var(--ch-primary, #e5639b)" fillOpacity={0.2} stroke="var(--ch-primary, #e5639b)" strokeWidth={3} />
        <circle cx={cx} cy={cy} r={31} fill="var(--ch-deep, #1b1f2e)" />
        <text x={cx} y={cy + 5} textAnchor="middle" className="char-rel-center-t">{relShortName(current, characters)}</text>
      </g>
    </svg>
  );
}

/**
 * 全品类角色场景配置：每个 motif 都有专属意象、字样与动效语言。
 * 三个已有场景（档案袋/舞台/魔法结界）保留，其余用 scene-thematic 统一骨架 + 数据属性分主题。
 */
const THEME_SCENES: Record<string, { glyph: string; label: string; props: [string, string, string] }> = {
  'elf-magic': { glyph: '✧', label: '精灵魔法 · 千年时光', props: ['符文', '苔痕', '星尘'] },
  'curse-energy': { glyph: '呪', label: '咒力结算 · 领域展开', props: ['咒印', '屏障', '业火'] },
  'spy-family': { glyph: '✦', label: '黄昏特工 · 家庭档案', props: ['眼线', '密函', '合影'] },
  'apothecary': { glyph: '药', label: '后宫药屋 · 毒理手记', props: ['药柜', '银针', '香囊'] },
  'blue-prison': { glyph: '⚽', label: '蓝色监狱 · 进球协议', props: ['球门', '战术板', '号码牌'] },
  'chainsaw-dark': { glyph: '⚡', label: '公安除魔 · 警报启动', props: ['警灯', '契约', '锯齿'] },
  'student-council': { glyph: '♛', label: '学生会 · 告白攻防', props: ['议事录', '选票', '秒表'] },
  'dungeon-cooking': { glyph: '♨', label: '迷宫饭 · 地下厨房', props: ['汤锅', '食材牌', '法杖'] },
  'cosplay-craft': { glyph: '✂', label: '更衣人偶 · 裁缝工坊', props: ['纸样', '针线', '假发'] },
  'volleyball-court': { glyph: '◐', label: '排球少年 · 赛场轨迹', props: ['球网', '发球线', '球影'] },
  'titan-wall': { glyph: '▥', label: '进击的巨人 · 城墙内外', props: ['城墙', '立体机动', '蒸汽'] },
  'film-sci': { glyph: '◎', label: '流浪地球 · 行星发动机', props: ['星轨', '冰原', '尾焰'] },
  'film-fantasy': { glyph: '炎', label: '哪吒 · 我命由我', props: ['风火轮', '混天绫', '天劫'] },
  'film-poetry': { glyph: '诗', label: '长安三万里 · 唐诗山河', props: ['墨痕', '卷轴', '长安月'] },
  'film-wuxia': { glyph: '剑', label: '卧虎藏龙 · 竹林江湖', props: ['竹影', '青冥', '轻功'] },
  'game-myth': { glyph: '悟', label: '黑神话 · 天命之路', props: ['金箍', '妖雾', '古刹'] },
  'game-openworld': { glyph: '◇', label: '原神 · 七国元素', props: ['风纹', '岩印', '星尘'] },
  'game-moba': { glyph: '◆', label: '王者荣耀 · 峡谷对战', props: ['兵线', '防御塔', '五杀'] },
  'game-space': { glyph: '✧', label: '星穹铁道 · 开拓命途', props: ['列车', '星轨', '命途'] },
  'music-pop': { glyph: '♪', label: '七里香 · 夏日唱片', props: ['黑胶', '雨痕', '歌词'] },
  'music-rock': { glyph: '♫', label: '倔强 · 现场 Stage', props: ['吉他', '荧光棒', '鼓点'] },
  'music-ballad': { glyph: '☾', label: '月亮代表我的心 · 气声', props: ['月光', '波纹', '老唱片'] },
  'music-festival': { glyph: '灯', label: '难忘今宵 · 团圆舞台', props: ['灯笼', '舞台', '除夕'] },
  'classic-dream': { glyph: '梦', label: '红楼梦 · 大观园', props: ['落花', '诗社', '朱门'] },
  'classic-pilgrim': { glyph: '经', label: '西游记 · 取经路', props: ['经卷', '山妖', '莲灯'] },
  'classic-war': { glyph: '策', label: '三国演义 · 群雄逐鹿', props: ['战旗', '沙盘', '烽火'] },
  'classic-outlaw': { glyph: '义', label: '水浒传 · 逼上梁山', props: ['酒旗', '雨夜', '梁山'] },
  'classic-ghost': { glyph: '狐', label: '聊斋 · 狐鬼情义', props: ['狐火', '灯笼', '荒寺'] },
  'classic-satire': { glyph: '讽', label: '儒林外史 · 科举百态', props: ['科榜', '毛笔', '旧砚'] },
};

/** 黑暗记录风格：仅对正文做少量红色关键词强调，不改动原有文案内容。 */
function recordMarks(text: string): React.ReactNode {
  const re = /(\d+(?:\.\d+)?|怪谈|异常|机密|科长|非正规|生存者|调查|探员|员工|记录)/g;
  const out: React.ReactNode[] = [];
  let last = 0, m: RegExpExecArray | null, n = 0;
  while ((m = re.exec(text)) && n < 3) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<em className="rec-mark" key={n}>{m[0]}</em>);
    last = m.index + m[0].length;
    n += 1;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** 同一作品内按角色定位再细分场景，避免「怪谈上班全是探员档案」这类同质化。 */
function charSceneVariant(motif: string | undefined, char: { name?: string; role?: string; group?: string; description?: string } | null) {
  const t = `${char?.name || ''} ${char?.role || ''} ${char?.group || ''} ${char?.description || ''}`;
  if (motif === 'ghost-office') {
    if (/研究|怪谈|怪物|鬼|灵|异|布朗|科长/.test(t)) return { cls: 'scene-variant-anomaly', label: '异常事件记录 / 案件档案', stamp: '异动' };
    if (/管理|上司|李在勋|郭在江|恩哈杰/.test(t)) return { cls: 'scene-variant-management', label: '内部通告 / 管理层', stamp: '内部' };
    if (/外勤|探员|金率音|白思勋|高英恩|朴敏成/.test(t)) return { cls: 'scene-variant-field', label: '外勤报告 / 调查记录', stamp: '外勤' };
    return { cls: 'scene-variant-staff', label: '白日梦株式会社 / 员工档案', stamp: '在编' };
  }
  if (motif === 'idol-stage') {
    if (/VITC|清丽|彩律|信旿|朱丹|비한/.test(t)) return { cls: 'scene-variant-rival', label: '对手团体 / 舞台记录', stamp: '演出' };
    if (/主舞|门面|Center|宣雅炫|柳建佑/.test(t)) return { cls: 'scene-variant-center', label: '出道团体 / 中心位', stamp: 'C位' };
    return { cls: 'scene-variant-member', label: '出道团体 / 成员档案', stamp: '出道' };
  }
  if (motif === 'magical-girl' && /丘比/.test(t)) return { cls: 'scene-variant-contract', label: '契约记录 / 魔法少女', stamp: '契约' };
  return { cls: 'scene-variant-default', label: THEME_SCENES[motif || '']?.label || '角色档案', stamp: '' };
}

/** 生成角色弹窗的场景层：按 motif 切换完全不同的视觉语言。 */
function renderCharScene(motif: string | undefined, char: NonNullable<UniversalMedia['characters']>[number] | null, chars: NonNullable<UniversalMedia['characters']> = []) {
  const variant = charSceneVariant(motif, char);
  const no = Math.max(0, chars.findIndex((c) => c.name === char?.name)) + 1;
  if (motif === 'ghost-office') return (
    <div className={`char-scene scene-record ${variant.cls}`} aria-hidden="true">
      <span className="rec-scan" />
      <span className="rec-beam rec-beam-a" />
      <span className="rec-beam rec-beam-b" />
      <span className="rec-watermark" />
      <span className="rec-tab">{variant.label}</span>
      <span className="rec-no">NO.{String(no).padStart(2, '0')} · 站内档案</span>
      <span className="rec-barcode" />
    </div>
  );
  if (motif === 'idol-stage') return (
    <div className={`char-scene scene-stage ${variant.cls}`} aria-hidden="true">
      <span className="stage-beam stage-beam-1" /><span className="stage-beam stage-beam-2" /><span className="stage-beam stage-beam-3" />
      <span className="stage-glowsticks" /><span className="stage-floor" /><span className="stage-neon">{variant.label}</span>
    </div>
  );
  if (motif === 'magical-girl') return (
    <div className={`char-scene scene-magic ${variant.cls}`} aria-hidden="true">
      <span className="magic-circle" /><span className="magic-ribbon" />
      <span className="magic-star star-a">✦</span><span className="magic-star star-b">✧</span><span className="magic-star star-c">✦</span>
    </div>
  );
  const conf = THEME_SCENES[motif || ''];
  if (!conf) return null;
  return (
    <div className={`char-scene scene-thematic ${variant.cls}`} data-scene={motif} aria-hidden="true">
      <span className="scene-halo" />
      <span className="scene-glyph">{conf.glyph}</span>
      <span className="scene-sweep" />
    </div>
  );
}
/**
 * 角色主题：优先使用「作品专属配色」（中文包 palette，基于作品真实内容人工编写），
 * 让怪谈上班=诡异青、电锯人=血色红、芙莉莲=空灵蓝……真正贴合作品与角色设定。
 * 仅当作品没有专属配色时，才回退到「角色名 + 定位」的 hash 取色（兼容 AniList 普通条目）。
 */
/** hex 颜色 → HSL（用于作品基调上的角色级色相微调） */
function hexToHsl(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  h = (h * 60 + 360) % 360;
  const l = (mx + mn) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return [h, s * 100, l * 100];
}
function hsl(h: number, s: number, l: number) { return `hsl(${((h % 360) + 360) % 360} ${Math.max(0, Math.min(100, s))}% ${Math.max(0, Math.min(100, l))}%)`; }

/**
 * 角色主题：以作品专属配色为基调，再按角色名/定位做小幅色相偏移，
 * 让同一作品里的队长、中心、主舞等不同角色拥有各自的颜色（不再「几乎都差不多」）。
 */
function charTheme(name: string, role?: string, palette?: { primary: string; deep: string; glow: string; soft: string }, group?: string, traits?: string[]) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  let hue = h;
  if (role && /主角|主人公|major|main/i.test(role)) hue = 20 + (h % 50);
  else if (role && /反派|恶|villain|antagonist/i.test(role)) hue = 265 + (h % 40);
  else if (role && /配角|support|配/i.test(role)) hue = 185 + (h % 45);
  if (palette && palette.primary) {
    const base = hexToHsl(palette.primary);
    if (base) {
      // 角色级偏移：由名字 hash 决定，范围 ±26°；队长/中心位再额外暖化偏金，制造区分
      const t = `${group || ''} ${(traits || []).join(' ')}`;
      let shift = ((h % 53) - 26);
      if (/队长|Leader|核心/.test(t)) shift += 12;
      else if (/Center|中心位|门面|主舞/.test(t)) shift -= 12;
      else if (/说唱|Rapper/.test(t)) shift += 20;
      else if (/老幺|忙内|Maknae/.test(t)) shift -= 18;
      const [bh, bs, bl] = base;
      return {
        hue: bh + shift,
        primary: hsl(bh + shift, bs, bl),
        deep: hsl(bh + shift, bs + 6, Math.max(30, bl - 20)),
        glow: hsl(bh + shift + 8, Math.min(100, bs + 14), Math.min(78, bl + 8)),
        soft: hsl(bh + shift, Math.max(18, bs - 26), 95),
      };
    }
    return { hue, ...palette };
  }
  return {
    hue,
    primary: `hsl(${hue} 82% 64%)`,
    deep: `hsl(${hue} 78% 42%)`,
    glow: `hsl(${hue} 95% 60%)`,
    soft: `hsl(${hue} 70% 94%)`,
  };
}
/** 意象 id → CSS 类名（白名单，避免任意字符串注入） */
function motifClass(motif?: string): string {
  const ok = ['ghost-office','idol-stage','elf-magic','curse-energy','spy-family','apothecary',
    'blue-prison','chainsaw-dark','student-council','dungeon-cooking','cosplay-craft',
    'volleyball-court','titan-wall','magical-girl',
    'film-sci','film-fantasy','film-poetry','film-wuxia','game-myth','game-openworld',
    'game-moba','game-space','music-pop','music-rock','music-ballad','music-festival',
    'classic-dream','classic-pilgrim','classic-war','classic-outlaw','classic-ghost','classic-satire'];
  return motif && ok.includes(motif) ? `motif-${motif}` : '';
}
/** 角色定位徽章文案（中文优先） */
function charRoleTag(role?: string) {
  if (!role) return '';
  if (/主角|主人公|major|main/i.test(role)) return '主角';
  if (/反派|恶|villain|antagonist/i.test(role)) return '反派';
  if (/配角|support/i.test(role)) return '配角';
  return role;
}

/** 检索卡片用于「在在线来源直达」的搜索词：中文译名优先，退回原名/英文名 */
function directTitle(m: UniversalMedia): string {
  return (m.chineseTitle || m.titles?.chinese || m.title || m.nativeTitle || m.englishTitle || '').trim();
}

function originLabel(o: string) {
  const map: Record<string, string> = {
    MANGA: '漫画改编', LIGHT_NOVEL: '轻小说改编', NOVEL: '小说改编', ORIGINAL: '原创',
    VISUAL_NOVEL: '视觉小说改编', VIDEO_GAME: '游戏改编', OTHER: '其它',
  };
  return map[o] || o;
}

function MediaCard({ m, pref, onOpen, onTagClick, direct }: { m: UniversalMedia; pref: LangPref; onOpen: () => void; onTagClick?: (t: string) => void; direct?: { count: number; sources: { sourceId: string; sourceName: string }[] } }) {
  const main = displayTitle(m, pref);
  const watch = (m.links || []).filter((l) => l.type === 'watch');
  const cat = categoryBadge(m);
  const tags = (m.tags || []).slice(0, 3);
  return (
    <div className="media-card" onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}>
      <div className="media-cover">
        <CoverImage src={mediaUrl(m.cover)} title={main} />
        {m.score != null && <span className="media-score"><Icon name="star" size={11} /> {score(m.score)}</span>}
        <span className={`media-kind ${cat.cls}`}>{cat.text}</span>
        {m.source && m.source !== 'AniList' && <span className="media-source" title={`来源：${m.source}`}>{m.source === '哔哩哔哩' ? 'B站' : m.source.replace(/^(豆瓣|Apple)\s*/, '')}</span>}
        {m.licensed && <span className="media-licensed" title="正版授权">✓</span>}
      </div>
      <div className="media-title" title={main}>{main}</div>
      <div className="media-subtitle" title={subTitle(m, pref, main)}>{subTitle(m, pref, main) || (m.category === 'novel' && m.author ? `作者：${m.author}` : '')}</div>
      {!!tags.length && (
        <div className="media-tags">{tags.map((t, i) => <span className="media-tag media-tag-click" key={i} title={`点击按「${t}」筛选同类`} onClick={(e) => { e.stopPropagation(); onTagClick?.(t); }}>{t}</span>)}</div>
      )}
      <div className="media-sub">
        <span>{m.year || '—'}</span>
        {m.countryZh && m.countryZh !== m.country && <span>· {m.countryZh}</span>}
        {watch.length > 0 && <span className="media-watch"><Icon name="play" size={10} /> {watch.length} 个观看源</span>}
        {/* 检索卡片直达：只在已探测到「在线来源确实能看」时显示，跳到本 App 在线来源并定位到命中源 */}
        {direct && direct.count > 0 && (() => {
          const q = directTitle(m);
          const src = direct.sources[0]?.sourceId;
          return q ? (
            <Link className="media-direct-link" to={`/sources?q=${encodeURIComponent(q)}${src ? `&source=${encodeURIComponent(src)}` : ''}`}
              title={`在线来源可看：${direct.sources.map((s) => s.sourceName).join('、')}`} onClick={(e) => e.stopPropagation()}>
              <Icon name="link" size={11} /> 直达 · {direct.count} 源
            </Link>
          ) : null;
        })()}
      </div>
    </div>
  );
}
