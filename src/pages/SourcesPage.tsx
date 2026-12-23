import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { ImageSearchButton } from '../components/ImageSearchButton';
import { ImportTargetDialog } from '../components/ImportTargetDialog';
import { ReaderView } from '../components/ReaderView';
import CoverImage from '../components/CoverImage';
import { useErrorToast, useToast } from '../components/Toasts';
import { useSession } from '../lib/session';
import { api, online as onlineApi, sources as sourcesApi, mediaUrl, subscriptions as subsApi, type Subscription } from '../lib/api';
import { importTaskStore } from '../lib/importTask';
import { runImportCycle } from '../lib/importRunner';
import { onlineShelfLocal } from '../lib/onlineShelfLocal';
import { blockedTags, LOTTERY_SCOPE, allScope, normalizeTag, genreTags } from '../lib/blockedTags';
import type {
  OnlineShelfItem,
  SourceChapterItem,
  SourceComicDetail,
  SourceInfo,
  SourceSearchItem,
  SourceTagStat,
  LotteryItem,
  LotteryGenre,
  RemoteRepo,
  RemoteSourceItem,
} from '../lib/api';
import type { Chapter, Page } from '../types';

type MediaTab = 'comic' | 'novel';

/** 「全部漫画 / 全部小说」虚拟聚合源 */
const ALL_SOURCES = '__all__';

/**
 * 在线来源封面统一走服务端图片代理：服务端会对 pstatic.net（NAVER/WEBTOON CDN）
 * 自动做 webtoon-phinf→swebtoon-phinf 域名替换 + wsrv.nl 中转，绕开 DNS 污染与防盗链。
 * 之前让浏览器直连 pstatic 原图，在国内网络必失败，故改为一律走代理。
 */
function coverUrl(sid: string | undefined, url: string | undefined): string {
  if (!url) return '';
  if (!sid) return mediaUrl(url);
  return mediaUrl(`/api/online/img?sid=${encodeURIComponent(sid.replace(/^js:/, ''))}&u=${encodeURIComponent(url)}`);
}

/** 合并云端+本地书架，并为本地项补上封面代理地址，保证未登录收藏也有封面 */
function mergedShelf(remote: OnlineShelfItem[]): OnlineShelfItem[] {
  return onlineShelfLocal.merge(remote).map((it) => ({
    ...it,
    coverProxy: it.coverProxy || coverUrl(it.sourceKey, it.cover),
  }));
}

export default function SourcesPage() {
  const { user: sessionUser } = useSession();
  // 检索页「直达在线来源」：/?q=书名 进来后自动跨源搜索该作品
  const [searchParams] = useSearchParams();
  const directQuery = (searchParams.get('q') || '').trim();
  const directSource = (searchParams.get('source') || '').trim();
  const [list, setList] = useState<SourceInfo[]>([]);
  const [loadError, setLoadError] = useState<string>('');
  const [tab, setTab] = useState<MediaTab>('comic');
  const [activeId, setActiveId] = useState('');
  const [kw, setKw] = useState('');
  const [searchMode, setSearchMode] = useState<'fuzzy' | 'exact'>('fuzzy');
  const [searching, setSearching] = useState(false);
  /** v139 增量搜索进度：边搜边显示，不再等最慢的源 */
  const [searchProgress, setSearchProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<SourceSearchItem[]>([]);
  const [discoverTabs, setDiscoverTabs] = useState<{ index: number; title: string }[]>([]);
  const [discoverTab, setDiscoverTab] = useState(0);
  const [discoverPage, setDiscoverPage] = useState(1);
  const [discoverMaxPage, setDiscoverMaxPage] = useState(1);
  const [discovering, setDiscovering] = useState(false);
  const [searched, setSearched] = useState(false);
  /** 原网站分类筛选：当前源的分类维度 + 选中项 */
  const [categories, setCategories] = useState<{ name: string; options: { name: string; param: string }[] }[]>([]);
  const [activeCategory, setActiveCategory] = useState<{ part: string; name: string; param: string } | null>(null);
  const [detail, setDetail] = useState<(SourceComicDetail & { checked: Set<number>; sourceId?: string; sourceName?: string }) | null>(null);
  /** 详情页标签多选：单击切换选中，可批量「搜同类 / 屏蔽」 */
  const [detailTagSelected, setDetailTagSelected] = useState<string[]>([]);
  const [importing, setImporting] = useState<{ done: number; total: number; failed: number } | null>(null);
  /** 导入目标选择对话框：勾选章节后先选"加入已有书/新建"，再执行导入 */
  const [importTargetOpen, setImportTargetOpen] = useState(false);
  const [shelfComics, setShelfComics] = useState<Awaited<ReturnType<typeof api.list>>['comics']>([]);
  /** v121 收藏更新提示：key(shelf item) → {newCount, fresh} */
  const [shelfUpdates, setShelfUpdates] = useState<Record<string, { newCount: number; latestChapterTitle: string; chaptersTotal: number; fresh: { title: string; url: string }[] }>>({});
  /** v121 "更新导入"：待导入的新章节 + 来源信息 */
  const [updateImportCtx, setUpdateImportCtx] = useState<{
    sourceKey: string; sourceName: string; title: string; cover: string;
    chapters: { title: string; url: string }[];
  } | null>(null);
  const [importProgressLabel, setImportProgressLabel] = useState('');
  /** 当前详情页最新发起的导入任务 id：旧任务的残留轮询不得覆盖新任务的标签 */
  const activeImportTaskRef = useRef('');
  const [importedComicId, setImportedComicId] = useState('');
  const [shelf, setShelf] = useState<OnlineShelfItem[]>([]);
  /** 书架视图：收藏（主动加入） / 历史（在线阅读自动记录） / 站点同步（源账号书架），彻底分开显示 */
  const [shelfView, setShelfView] = useState<'favorite' | 'history' | 'remote'>('favorite');
  const [bookmarked, setBookmarked] = useState(false);
  const [novelImporting, setNovelImporting] = useState(false);
  const [showManage, setShowManage] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [accountCookie, setAccountCookie] = useState('');
  const [accountInfo, setAccountInfo] = useState<{ website: string; canPasswordLogin: boolean; hasCaptcha: boolean; loggedIn: boolean; cookieCount: number; credentialCount: number }>({ website: '', canPasswordLogin: false, hasCaptcha: false, loggedIn: false, cookieCount: 0, credentialCount: 0 });
  const [accountUser, setAccountUser] = useState('');
  const [accountPwd, setAccountPwd] = useState('');
  const [accountCaptcha, setAccountCaptcha] = useState('');
  const [captchaNonce, setCaptchaNonce] = useState(() => Date.now());
  // 站点账号书架同步：结果按源隔离存本地（remote_ 前缀），带同步时间，可刷新
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<{ ok: boolean; msg: string; count: number; at: number } | null>(null);
  // 更新/上新检测：订阅在线书源作品，服务端定时重抓详情，发现新话提示
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [subsModal, setSubsModal] = useState(false);
  // 各源登录态：顶栏「站点账号」按钮显示当前源是否已登录（不依赖弹窗打开）
  const [loginStatus, setLoginStatus] = useState<Record<string, { loggedIn: boolean; cookieCount: number; credentialCount: number }>>({});
  const activeLogin = activeId ? loginStatus[activeId] : undefined;
  const [onlineReader, setOnlineReader] = useState<OnlineReaderState | null>(null);
  /** 书源选择器是否展开：手机上 65 个源按钮平铺会占满首屏、把漫画列表挤到几屏之外，
   *  默认收起只显示当前源，点「切换来源」才展开。 */
  const [showSourcePicker, setShowSourcePicker] = useState(false);
  /** 官网筛选区是否展开：维度多选时默认收起，避免挤压漫画列表首屏 */
  const [showFilters, setShowFilters] = useState(false);
  /* 抽奖机：按类型/题材从所有源抽取书籍，跨源去重 */
  const [showLottery, setShowLottery] = useState(false);
  const [lotteryGenres, setLotteryGenres] = useState<LotteryGenre[]>([]);
  const [lotteryGenre, setLotteryGenre] = useState('all');
  const [lotteryMedia, setLotteryMedia] = useState<'comic' | 'novel' | 'all'>('all');
  const [lotteryCount, setLotteryCount] = useState(12);
  const [lotteryItems, setLotteryItems] = useState<LotteryItem[]>([]);
  const [lotteryPoolSize, setLotteryPoolSize] = useState(0);
  const [lotteryRolling, setLotteryRolling] = useState(false);
  const [lotteryMsg, setLotteryMsg] = useState('');
  /* 标签屏蔽：每个源 / 抽奖机各自维护一份被屏蔽标签清单 */
  const [blockScope, setBlockScope] = useState('');          // 当前屏蔽设置针对的 scope（源 id / __lottery__ / __all_*__）
  const [blockScopeName, setBlockScopeName] = useState('');  // 展示用名称
  const [showBlock, setShowBlock] = useState(false);
  const [blockTags, setBlockTags] = useState<SourceTagStat[]>([]);
  const [blockLoading, setBlockLoading] = useState(false);
  const [blockSelected, setBlockSelected] = useState<string[]>([]); // 选中的标签原文（提交时归一化）
  const [blockRev, setBlockRev] = useState(0); // 屏蔽变更版本号，驱动已加载结果重新过滤
  /* 浏览器返回键：把「详情(1)/阅读器(2)」当作历史层压入 history.state，
     popstate 时按目标层卸载对应 UI，而不是让浏览器退回主页。 */
  const viewLayerRef = useRef(0);
  /** 发现/搜索/分类加载的竞态守卫：每次发起新请求自增，旧请求返回时序号不匹配即丢弃，
   *  避免切源后旧的慢请求覆盖新源结果，或失败请求清空当前已展示的内容。 */
  const loadSeqRef = useRef(0);
  const toast = useToast();
  const errorToast = useErrorToast();

  const active = list.find((s) => s.id === activeId) || null;
  const tabSources = useMemo(() => list.filter((s) => (s.mediaType || 'comic') === tab), [list, tab]);
  /** 聚合模式：跨当前分类的所有书源搜索/发现，结果去重 */
  const isAll = activeId === ALL_SOURCES;
  // 详情可能来自「全部」聚合结果，必须用结果自带的来源，而不是当前选中的虚拟源
  const detailSourceId = detail?.sourceId || activeId;
  const detailSourceName = detail?.sourceName || active?.name || '';

  // 书架封面失败时从源站重拉：只对该条目刷新一次，避免坏图反复请求导致死循环。
  const coverRefreshTried = useRef<Set<string>>(new Set());
  const refreshShelfCover = (it: OnlineShelfItem) => {
    if (!it.id || coverRefreshTried.current.has(it.id)) return;
    coverRefreshTried.current.add(it.id);
    onlineApi.refreshCover(it.id).then((r) => {
      setShelf((prev) => prev.map((x) => x.id === it.id ? { ...x, cover: r.cover, coverProxy: r.coverProxy } : x));
    }).catch(() => { /* 刷新失败保持占位 */ });
  };

  // 收藏 / 阅读历史 / 站点同步 三视图分开：站点同步项 id 以 remote_ 开头，单独展示
  const isRemote = (x: OnlineShelfItem) => (x.id || '').startsWith('remote_');
  const favShelf = useMemo(() => shelf.filter((x) => x.favorite !== false && !isRemote(x)), [shelf]);
  const historyShelf = useMemo(
    () => shelf.filter((x) => !!x.progress && !isRemote(x)).sort((a, b) => (b.progress!.updatedAt || 0) - (a.progress!.updatedAt || 0)),
    [shelf],
  );
  const remoteShelf = useMemo(() => shelf.filter(isRemote), [shelf]);
  const shownShelf = shelfView === 'favorite' ? favShelf : shelfView === 'history' ? historyShelf : remoteShelf;

  async function load() {
    try {
      const [r, s] = await Promise.all([sourcesApi.list(), onlineApi.shelf().catch(() => ({ items: [] }))]);
      setList(r.sources);
      setLoadError('');
      // 未登录云端书架为空时，本地兜底书架仍要显示，保证收藏/阅读历史不丢
      setShelf(mergedShelf(s.items || []));
      // 并发拉取每个源的登录态，顶栏按钮据此显示「已登录」角标
      refreshLoginStatus(r.sources);
      const first = r.sources.find((x) => (x.mediaType || 'comic') === tab)?.id || ALL_SOURCES;
      setActiveId((cur) => cur || first);
      if (first) loadDiscover(first, 0, 1);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '网络异常');
      errorToast(err, '加载书源失败');
    }
  }

  async function refreshLoginStatus(sources = list) {
    const real = sources.filter((s) => s.id !== ALL_SOURCES);
    if (!real.length) return;
    const pairs = await Promise.all(real.map(async (s) => {
      try {
        const r = await sourcesApi.getCookies(s.id);
        return [s.id, { loggedIn: !!r.loggedIn, cookieCount: r.cookieCount || 0, credentialCount: r.credentialCount || 0 }] as const;
      } catch { return [s.id, { loggedIn: false, cookieCount: 0, credentialCount: 0 }] as const; }
    }));
    setLoginStatus(Object.fromEntries(pairs));
  }

  /** 某个 scope 生效的屏蔽标签（归一化 key）。聚合视图会合并该分类下所有源的屏蔽。 */
  function effectiveBlocked(scope: string): string[] {
    if (scope.startsWith('__all_')) {
      const t = tab === 'novel' ? 'novel' : 'comic';
      return blockedTags.merge(allScope(t), ...list.filter((s) => (s.mediaType || 'comic') === t).map((s) => s.id));
    }
    return blockedTags.get(scope);
  }

  /** 打开屏蔽设置：加载 scope 的标签整合清单 + 已选中的标签 */
  async function openBlockSettings(scope: string, name: string) {
    setBlockScope(scope);
    setBlockScopeName(name);
    setBlockSelected(blockedTags.get(scope));
    setShowBlock(true);
    setBlockTags([]);
    setBlockLoading(true);
    try {
      // 抽奖机 / 聚合视图用全局标签整合；单源用该源的标签（scope 保留 js: 前缀，与后端路由一致）
      const isGlobal = scope === LOTTERY_SCOPE || scope.startsWith('__all_');
      const r = isGlobal ? await sourcesApi.allTags() : await sourcesApi.sourceTags(scope);
      setBlockTags(r.tags || []);
    } catch (err) {
      errorToast(err, '标签整合失败');
    } finally {
      setBlockLoading(false);
    }
  }

  /** 保存屏蔽设置并让已加载的结果立即重新过滤 */
  function saveBlockSettings() {
    blockedTags.set(blockScope, blockSelected);
    setBlockRev((v) => v + 1);
    setShowBlock(false);
    toast(blockSelected.length ? `已屏蔽 ${blockSelected.length} 个标签` : '已清空屏蔽设置');
  }

  /** 当前浏览视图（单源 / 聚合）生效的屏蔽清单 */
  const viewBlocked = useMemo(() => {
    const scope = isAll ? allScope(tab) : activeId;
    return scope ? effectiveBlocked(scope) : [];
    // blockRev/list 变化都要重算：list 决定聚合时要合并哪些源
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAll, tab, activeId, blockRev, list]);

  /** 结果前端再过一道屏蔽：聚合模式结果在本地合并、抽奖书池在服务端过滤，这里统一兜底 */
  const shownResults = useMemo(() => results.filter((it) => !blockedTags.isBlocked(it.tags, viewBlocked)), [results, viewBlocked]);

  /** v139 增量跨源搜索：受控并发（16 路）+ 单源 9s 超时 + 每完成一个源立即渲染，
   *  不再用 Promise.all 等 96 个源里最慢的那个（以前经常卡几十秒一片空白）。 */
  async function searchIncremental(targets: SourceInfo[], query: string, seq: number, mode: 'fuzzy' | 'exact' = 'fuzzy') {
    const seen = new Set<string>();
    const merged: SourceSearchItem[] = [];
    let done = 0;
    let idx = 0;
    const q = query.toLowerCase().replace(/\s+/g, '');
    setSearchProgress({ done: 0, total: targets.length });
    async function worker() {
      while (idx < targets.length) {
        const s = targets[idx++];
        let items: SourceSearchItem[] = [];
        try {
          const r = await sourcesApi.search(s.id, query, 1, blockedTags.get(s.id), 9000);
          items = r.items || [];
        } catch { /* 单源失败/超时不影响其它源 */ }
        if (seq !== loadSeqRef.current) return;
        const adds: SourceSearchItem[] = [];
        for (const it of items) {
          const key = `${String(it.title || '').trim()}|${String(it.author || '')}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (mode === 'exact' && String(it.title || '').toLowerCase().replace(/\s+/g, '') !== q) continue;
          adds.push({ ...it, sourceId: s.id, sourceName: s.name });
        }
        if (adds.length) {
          merged.push(...adds);
          setResults([...merged]);
        }
        done++;
        setSearchProgress({ done, total: targets.length });
      }
    }
    await Promise.all(Array.from({ length: Math.min(16, targets.length) }, () => worker()));
    if (seq !== loadSeqRef.current) return;
    setSearchProgress(null);
    setSearched(true);
    if (!merged.length) toast(mode === 'exact' ? '精准搜索无完全匹配，试试模糊搜索' : '没有搜到结果，试试别的关键词或换个书源');
    else if (targets.length > 1) toast(`已搜索 ${targets.length} 个来源，找到 ${merged.length} 个结果`);
  }

  /** 点击结果卡片上的标签 → 按该标签搜索同类作品（所有源通用：标签作关键词） */
  function searchByTag(tag: string) {
    setKw(tag);
    setDetail(null);
    // doSearch 读取 kw state，需等更新后触发；直接传标签走同样的搜索逻辑
    searchTagNow(tag);
  }
  /** 用指定标签作为关键词立即搜索（不依赖 kw state 更新时序） */
  async function searchTagNow(tag: string) {
    const targets = isAll ? tabSources : (active ? [active] : []);
    if (!targets.length) return;
    const seq = ++loadSeqRef.current;
    setSearching(true);
    resetToList();
    setResults([]);
    try {
      await searchIncremental(targets, tag, seq, 'fuzzy');
      if (seq === loadSeqRef.current) setSearchMode('fuzzy');
    } catch (err) {
      if (seq === loadSeqRef.current) errorToast(err, '按标签搜索失败');
    } finally {
      if (seq === loadSeqRef.current) setSearching(false);
    }
  }
  /** 把某个标签直接加入当前视图的屏蔽列表（结果卡片上点 ⊘ 触发） */
  function blockTagDirectly(tag: string, e: React.MouseEvent) {
    e.stopPropagation();
    const scope = isAll ? allScope(tab) : activeId;
    if (!scope) return;
    const prev = blockedTags.get(scope);
    if (prev.some((x) => normalizeTag(x) === normalizeTag(tag))) {
      toast(`「${tag}」已在屏蔽列表`);
      return;
    }
    blockedTags.set(scope, [...prev, tag]);
    setBlockRev((v) => v + 1);
    toast(`已屏蔽标签「${tag}」`);
  }

  /** 选中单源时拉取该源在原网站的分类筛选维度 */
  useEffect(() => {
    setCategories([]);
    setActiveCategory(null);
    if (!activeId || isAll) return;
    let alive = true;
    sourcesApi.categories(activeId).then((r) => { if (alive) setCategories(r.categories || []); }).catch(() => {});
    return () => { alive = false; };
  }, [activeId, isAll]);

  /** 点击某个分类选项 → 加载该分类的书（复刻原网站筛选） */
  async function loadCategory(part: string, name: string, param: string) {
    if (!activeId || isAll) return;
    const seq = ++loadSeqRef.current;
    setActiveCategory({ part, name, param });
    resetToList();
    setDetail(null);
    setResults([]);
    setSearching(true);
    try {
      const r = await sourcesApi.categoryBooks(activeId, part, param, 1, blockedTags.get(activeId));
      if (seq !== loadSeqRef.current) return;
      setResults(r.items || []);
      setSearched(true);
    } catch (err) { if (seq === loadSeqRef.current) errorToast(err, '分类加载失败'); }
    finally { if (seq === loadSeqRef.current) setSearching(false); }
  }

  /* ---- 历史层管理：详情=1，阅读器=2，列表=0 ---- */
  const setLayer = (n: number) => { viewLayerRef.current = n; };
  function pushLayer(n: number) {
    if (n <= viewLayerRef.current) return;
    // 合并保留 React Router 自身的 state 字段，避免干扰路由前进/后退
    try { window.history.pushState({ ...(window.history.state || {}), cvSourcesLayer: n }, ''); } catch { /* 忽略 */ }
    setLayer(n);
  }
  function backOneLayer() {
    if (viewLayerRef.current > 0) window.history.back(); // popstate 统一卸载
  }
  function resetToList() {
    // 切 tab/源/搜索时把当前历史条目标记为列表层（不动栈深，避免误跳主页）
    try { window.history.replaceState({ ...(window.history.state || {}), cvSourcesLayer: 0 }, ''); } catch { /* 忽略 */ }
    setLayer(0);
    setDetail(null);
  }

  useEffect(() => {
    // 进入本页时把当前条目标记为列表层 0
    try { window.history.replaceState({ ...(window.history.state || {}), cvSourcesLayer: 0 }, ''); } catch { /* 忽略 */ }
    setLayer(0);
    const onPop = (e: PopStateEvent) => {
      const target = (e.state && e.state.cvSourcesLayer) || 0;
      setLayer(target);
      if (target <= 0) {
        setOnlineReader(null);
        setDetail(null);
        refreshShelf();
      } else if (target === 1) {
        setOnlineReader(null); // 从阅读器退回详情
        refreshShelf();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 检索页「直达」：来源列表就绪后，用 URL 里的书名自动跨全部来源搜索
  const directDoneRef = useRef(false);
  useEffect(() => {
    if (!directQuery || !list.length || directDoneRef.current) return;
    directDoneRef.current = true;
    setKw(directQuery);
    setActiveId(ALL_SOURCES);
    // 等 state 生效后再触发跨源搜索
    window.setTimeout(() => {
      const seq = ++loadSeqRef.current;
      setSearching(true);
      setResults([]);
      void (async () => {
        // 检索页直达：漫画源和小说源都搜，命中的源排最前，保证「能看」的结果先出来
        const targets = list.filter((s) => s.id !== ALL_SOURCES);
        if (directSource) {
          targets.sort((a, b) => {
            const ak = String(a.id).replace(/^js:/, ''), bk = String(b.id).replace(/^js:/, '');
            return (bk === directSource ? 1 : 0) - (ak === directSource ? 1 : 0);
          });
        }
        try {
          await searchIncremental(targets, directQuery, seq, 'fuzzy');
        } finally {
          if (seq === loadSeqRef.current) setSearching(false);
        }
      })();
    }, 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directQuery, list.length]);

  useEffect(() => {
    if (!activeId && tabSources.length) setActiveId(tabSources[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, tabSources.length]);

  async function refreshShelf() {
    try {
      const s = await onlineApi.shelf();
      setShelf(mergedShelf(s.items || []));
    } catch {
      // 未登录时云端 401，仍显示本地兜底书架
      setShelf(mergedShelf([]));
    }
    // 订阅列表（更新/上新检测）只在登录本站账号时有数据，失败静默
    try { const r = await subsApi.list(); setSubs(r.subscriptions || []); } catch { setSubs([]); }
    // v121 收藏更新检测：仅登录用户；异步执行不阻塞书架显示（后端有 30 分钟缓存）
    if (sessionUser) {
      void onlineApi.checkShelfUpdates().then((r) => setShelfUpdates(r.updates || {})).catch(() => {});
    }
  }

  async function loadDiscover(sid: string, tab = 0, page = 1) {
    if (!sid) return;
    // 竞态守卫 + 加载即清空：切换来源时立刻把上一个源（如爱漫画）的列表/分类清掉，
    // 绝不让旧内容停留在屏幕上被误认成「所有源都是爱漫画」；旧请求返回时序号不匹配直接丢弃。
    const seq = ++loadSeqRef.current;
    setDiscovering(true);
    setResults([]);
    setDiscoverTabs([]);
    setSearched(false);
    setActiveCategory(null);
    try {
      if (sid === ALL_SOURCES) {
        // 聚合发现：并发拉所有同类书源，按标题去重。
        // 渐进式渲染——每个源返回就立即追加到列表，快的源先显示，慢源不阻塞整屏；
        // 单个源 12s 超时，失效源直接跳过。这样首屏不再等最慢的源（此前 8s 超时会丢慢源）。
        type Disco = Awaited<ReturnType<typeof sourcesApi.discover>>;
        const sources = tabSources;
        const seen = new Set<string>();
        // v139：聚合发现最多 300 张卡片、每源最多 12 张。
        // 之前 91 源 × 50 条一次渲染 4000+ 张卡片，DOM 与封面图片直接把页面拖卡。
        const MAX_AGG_ITEMS = 300;
        const PER_SOURCE = 12;
        const tabsSeen: NonNullable<Disco['tabs']> = [];
        setDiscoverMaxPage(1);
        setDiscoverTab(tab);
        setDiscoverPage(page);
        const withTimeout = (p: Promise<Disco | null>) => Promise.race([
          p,
          new Promise<null>((r) => setTimeout(() => r(null), 12000)),
        ]);
        await Promise.all(sources.map(async (s) => {
          const r = await withTimeout(
            sourcesApi.discover(s.id, tab, page, blockedTags.get(s.id)).catch(() => null),
          );
          if (seq !== loadSeqRef.current || !r) return; // 已被更新的请求取代，丢弃旧结果
          // 按源批量去重后一次性追加，减少 setState 次数
          const add: SourceSearchItem[] = [];
          for (const it of r.items || []) {
            if (add.length >= PER_SOURCE) break;
            const key = it.title.trim();
            if (seen.has(key)) continue;
            seen.add(key);
            add.push({ ...it, sourceId: s.id, sourceName: s.name });
          }
          if (add.length) setResults((prev) => prev.length >= MAX_AGG_ITEMS ? prev : [...prev, ...add]);
          if (r.tabs?.length && !tabsSeen.length) { tabsSeen.push(...r.tabs); setDiscoverTabs(r.tabs); }
          if ((r.maxPage || 1) > 1) setDiscoverMaxPage((m) => Math.max(m, r.maxPage || 1));
        }));
      } else {
        const r = await sourcesApi.discover(sid, tab, page, blockedTags.get(sid));
        if (seq !== loadSeqRef.current) return; // 已被更新的请求取代，丢弃旧结果
        setDiscoverTabs(r.tabs || []);
        setResults(r.items || []);
        setDiscoverMaxPage(r.maxPage || 1);
        setDiscoverTab(r.tab ?? tab);
        setDiscoverPage(page);
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return; // 旧请求失败不得清空当前新请求的内容
      setDiscoverTabs([]);
      errorToast(err, '该来源加载失败，可点「切换来源」换一个试试');
    } finally {
      if (seq === loadSeqRef.current) setDiscovering(false);
    }
  }

  /** 打开抽奖机：题材清单只拉一次 */
  async function openLottery() {
    setShowLottery(true);
    if (!lotteryGenres.length) {
      try { setLotteryGenres((await sourcesApi.lotteryGenres()).genres || []); } catch {}
    }
  }

  /** 抽一次：先显示滚动动画，再落结果（首抽会构建书池，稍慢；之后跨源书池命中缓存秒开） */
  async function drawLottery(refresh = false) {
    if (lotteryRolling) return;
    setLotteryRolling(true);
    setLotteryMsg('');
    try {
      const genres = lotteryGenre === 'all' ? ['all'] : [lotteryGenre];
      const r = await sourcesApi.lottery({
        media: lotteryMedia, genres, count: lotteryCount, refresh,
        blocked: blockedTags.get(LOTTERY_SCOPE),
      });
      // 至少滚一帧动画，避免命中缓存时瞬间跳出、没有抽奖手感
      await new Promise((res) => setTimeout(res, 620));
      // 前端再过一道屏蔽（与服务端规则一致，双保险）
      const lottoBlocked = blockedTags.get(LOTTERY_SCOPE);
      setLotteryItems((r.items || []).filter((it) => !blockedTags.isBlocked(it.tags, lottoBlocked)));
      setLotteryPoolSize(r.poolSize || 0);
      if (!r.items?.length) setLotteryMsg('这个题材暂时没抽到书，换个题材或点「换一批」试试');
    } catch (err) {
      setLotteryMsg('抽奖失败，请稍后重试');
      errorToast(err, '抽奖失败');
    } finally {
      setLotteryRolling(false);
    }
  }

  async function doSearch(modeOverride?: 'fuzzy' | 'exact', kwOverride?: string) {
    const q = (kwOverride ?? kw).trim();
    if (!q) return;
    const mode = modeOverride || searchMode;
    const targets = isAll ? tabSources : (active ? [active] : []);
    if (!targets.length) return;
    const seq = ++loadSeqRef.current;
    setSearching(true);
    // 从书籍详情里再次搜索时，先退出详情，否则结果被详情面板遮住，看起来像「搜索没反应」
    resetToList();
    setResults([]);
    try {
      await searchIncremental(targets, q, seq, mode);
    } catch (err) {
      if (seq === loadSeqRef.current) errorToast(err, '搜索失败');
    } finally {
      if (seq === loadSeqRef.current) setSearching(false);
    }
  }

  async function openComic(item: SourceSearchItem) {
    // 聚合结果自带 sourceId，不依赖当前选中的 active（「全部」模式下 active 为空）
    const sid = item.sourceId || activeId;
    if (!sid) return;
    setSearching(true);
    setDetailTagSelected([]);
    try {
      const r = await sourcesApi.comic(sid, item.link);
      // 部分源（如我爱漫画网）详情页只给占位封面，但列表卡片里有真实封面；用列表封面兜底
      const detailCover = /zwfm|\/static\/|logo/i.test(r.cover || '') && item.cover ? item.cover : r.cover;
      setDetail({
        ...r,
        cover: detailCover,
        sourceId: sid,
        sourceName: item.sourceName || active?.name || '',
        bookId: r.bookId || item.link,
        checked: new Set((r.chapters || []).map((_, i) => i)),
      });
      pushLayer(1); // 详情纳入浏览器历史，返回键先关详情
      const s = await onlineApi.shelf().catch(() => ({ items: [] as OnlineShelfItem[] }));
      const allShelf = onlineShelfLocal.merge(s.items || []);
      // 只有主动收藏才算「已在书架」；仅阅读历史的不算，避免收藏按钮状态错乱
      setBookmarked(!!allShelf.find((x) => x.key === `${sid.replace(/^js:/, '')}:${r.bookId || item.link}` && x.favorite !== false));
    } catch (err) {
      errorToast(err, '读取章节失败');
    } finally {
      setSearching(false);
    }
  }

  async function openShelfItem(item: OnlineShelfItem) {
    const sourceId = `js:${item.sourceKey}`;
    setDetailTagSelected([]);
    try {
      const r = await sourcesApi.comic(sourceId, item.bookId);
      setDetail({
        ...r,
        bookId: r.bookId || item.bookId,
        checked: new Set((r.chapters || []).map((_, i) => i)),
      });
      pushLayer(1); // 详情纳入历史，返回键先回列表而不是跳主页
      setActiveId(sourceId);
      setTab(item.kind);
      // 从历史视图打开的书不一定被收藏，按实际标记显示收藏按钮状态
      setBookmarked(item.favorite !== false);
      setKw('');
      setResults([]);
      if (item.progress && r.chapters?.length) {
        const i = r.chapters.findIndex((c) => c.url === item.progress!.chapterUrl);
        if (i >= 0) startOnlineRead(item.bookId, r.chapters, i, item);
      }
    } catch (err) {
      errorToast(err, '读取收藏失败（源站可能失效）');
    }
  }

  async function bookmark(detail2: SourceComicDetail & { checked: Set<number>; sourceId?: string; sourceName?: string }) {
    const sid = detail2.sourceId || detailSourceId;
    if (!sid) return;
    const sourceKey = sid.replace(/^js:/, '');
    const key = `${sourceKey}:${detail2.bookId}`;
    const addInput = {
      sourceKey,
      sourceName: detail2.sourceName || detailSourceName,
      bookId: detail2.bookId || '',
      title: detail2.title,
      cover: detail2.cover,
      author: detail2.author || '',
      kind: (detail2.kind || tab) as 'comic' | 'novel',
      chaptersTotal: detail2.chapters?.length || 0,
    };
    try {
      if (bookmarked) {
        // 取消收藏：只翻 favorite 标记，不删条目——若这本书有阅读历史要保留在「历史」里
        const it = shelf.find((x) => x.key === key);
        if (it) {
          if (!sessionUser && it.id.startsWith('local_')) onlineShelfLocal.setFavorite(it.id, false);
          else await onlineApi.setFavorite(it.id, false);
        }
        setBookmarked(false);
        toast('已取消收藏（阅读记录仍保留在历史）');
      } else {
        const it = shelf.find((x) => x.key === key);
        if (it) {
          // 已在历史里（自动阅读加入过）：直接翻为收藏，不重复建条目
          if (!sessionUser && it.id.startsWith('local_')) onlineShelfLocal.setFavorite(it.id, true);
          else await onlineApi.setFavorite(it.id, true);
        } else if (sessionUser) {
          await onlineApi.addToShelf({ sourceId: sid, ...addInput, favorite: true });
        } else {
          // 未登录：写本地兜底书架
          onlineShelfLocal.add({ ...addInput, favorite: true });
        }
        setBookmarked(true);
        toast('已收藏到书架');
      }
      refreshShelf();
    } catch (err) {
      // 云端写入失败（如登录态失效）时降级为本地，避免收藏丢失
      if (!bookmarked) {
        const it = shelf.find((x) => x.key === key);
        if (it && it.id.startsWith('local_')) onlineShelfLocal.setFavorite(it.id, true);
        else onlineShelfLocal.add({ ...addInput, favorite: true });
        setBookmarked(true);
        toast('已收藏到书架（本地）');
        refreshShelf();
      } else {
        errorToast(err, '书架操作失败');
      }
    }
  }

  /** 点"导入选中章节"：先弹目标选择对话框（预匹配同名书/可新建），确认后再真正导入 */
  async function importChapters() {
    if (!detail) return;
    const picked = (detail.chapters || []).filter((_, i) => detail.checked.has(i));
    if (!picked.length) return toast('请先勾选要导入的章节');
    try {
      const res = await api.list();
      setShelfComics(res.comics || []);
    } catch {
      setShelfComics([]);
    }
    setImportTargetOpen(true);
  }

  /** 真正执行导入：targetComicId=null 新建漫画，否则加入指定书架书 */
  async function doImportChapters(targetComicId: string | null) {
    setImportTargetOpen(false);
    if (!detail) return;
    const chapters = detail.chapters || [];
    const picked = chapters.filter((_, i) => detail.checked.has(i));
    if (!picked.length) return toast('请先勾选要导入的章节');
    // 用户选定目标书时，续导到该书；选新建则不传 comicId。
    const forcedComicId = targetComicId || '';
    setImporting({ done: 0, total: picked.length, failed: 0 });
    const ctx = {
      sourceId: detailSourceId, sourceName: detailSourceName, title: detail.title,
      cover: detail.cover, comicUrl: detail.bookId || detail.url,
      bookId: detail.bookId || detail.url, kind: detail.kind || 'comic',
      picked: picked.map((c) => ({ title: c.title, url: c.url })),
    };
    const taskId = importTaskStore.start(`正在导入 ${detail.title} · 0/${picked.length} 话`, ctx);
    importTaskStore.progress(taskId, { total: picked.length });
    activeImportTaskRef.current = taskId;
    const r = await runImportCycle(ctx, forcedComicId, taskId, {
      isActive: () => activeImportTaskRef.current === taskId,
      onImageLabel: (label) => { if (activeImportTaskRef.current === taskId) setImportProgressLabel(label); },
      onChapterProgress: (done, total, failed) => setImporting({ done, total, failed }),
      onComicId: (id) => setImportedComicId(id),
      onFirstError: (err) => errorToast(err, '导入失败'),
    });
    if (activeImportTaskRef.current === taskId) setImportProgressLabel('');
    setImporting(null);
    if (r.done) {
      importTaskStore.finish(taskId, r.done, r.total, r.failed, r.comicId);
      toast(`导入完成：成功 ${r.done} 话${r.failed ? `，失败 ${r.failed} 话` : ''}`);
    } else {
      importTaskStore.clear(taskId);
    }
  }

  /** v121 收藏更新导入：把源站新增章节导入到用户选定的书架书（复用逐章导入执行器） */
  async function doUpdateImport(targetComicId: string | null) {
    const ctxInfo = updateImportCtx;
    setUpdateImportCtx(null);
    if (!ctxInfo || !ctxInfo.chapters.length) return;
    const sourceId = ctxInfo.sourceKey.startsWith('js:') ? ctxInfo.sourceKey : `js:${ctxInfo.sourceKey}`;
    const ctx = {
      sourceId,
      sourceName: ctxInfo.sourceName,
      title: ctxInfo.title,
      cover: ctxInfo.cover,
      comicUrl: ctxInfo.sourceKey,
      bookId: ctxInfo.sourceKey,
      kind: 'comic' as const,
      picked: ctxInfo.chapters.map((c) => ({ title: c.title, url: c.url })),
    };
    setImporting({ done: 0, total: ctxInfo.chapters.length, failed: 0 });
    const taskId = importTaskStore.start(`更新导入《${ctxInfo.title}》· 0/${ctxInfo.chapters.length} 话`, ctx);
    importTaskStore.progress(taskId, { total: ctxInfo.chapters.length });
    activeImportTaskRef.current = taskId;
    const r = await runImportCycle(ctx, targetComicId || '', taskId, {
      isActive: () => activeImportTaskRef.current === taskId,
      onChapterProgress: (done, total, failed) => setImporting({ done, total, failed }),
      onComicId: (id) => setImportedComicId(id),
      onFirstError: (err) => errorToast(err, '更新导入失败'),
    });
    setImporting(null);
    if (r.done) {
      importTaskStore.finish(taskId, r.done, r.total, r.failed, r.comicId);
      toast(`更新导入完成：成功 ${r.done} 话${r.failed ? `，失败 ${r.failed} 话` : ''}`);
      // 导入后刷新收藏状态（章节数已更新，旧的更新角标清除）
      void onlineApi.checkShelfUpdates(true).then((resp) => setShelfUpdates(resp.updates || {})).catch(() => {});
    } else {
      importTaskStore.clear(taskId);
    }
  }

  async function importNovelBook() {
    if (!detailSourceId || !detail?.bookId) return;
    setNovelImporting(true);
    const taskId = importTaskStore.start(`正在整本导入《${detail.title}》…`);
    try {
      const r = await onlineApi.importBook(detailSourceId, detail.bookId);
      toast(`已加入书库：《${detail.title}》共 ${r.comic.chapterCount} 章，可在书库里编辑`);
      importTaskStore.finish(taskId, r.comic.chapterCount || 1, r.comic.chapterCount || 1, 0, r.comic.id);
      onImportedNavigate(r.comic.id);
    } catch (err) {
      importTaskStore.clear(taskId);
      errorToast(err, '整本导入失败');
    } finally {
      setNovelImporting(false);
    }
  }

  function onImportedNavigate(comicId: string) {
    setImportedComicId(comicId);
  }

  async function startOnlineRead(bookId: string, chapters: SourceChapterItem[], index: number, shelfItem?: OnlineShelfItem | null) {
    if (!detailSourceId) return;
    // 小说是文本整本源，没有图片章节（loadEp 不存在），在线阅读必然崩溃。
    // 拦截并引导用户整本导入后在书库阅读。
    if (detail?.kind === 'novel' || (list.find((s) => s.id === detailSourceId)?.mediaType || 'comic') === 'novel') {
      toast('小说请点「整本加入书库」，导入后在书库中阅读');
      return;
    }
    // 在线阅读的每一本都自动进书架，确保翻页进度能落库、回来能「继续阅读」。
    // 以前只有先手动收藏的书才有 shelfId，直接点章节播放的书进度完全不保存。
    let sid = shelfItem?.id || '';
    const sourceKey = detailSourceId.replace(/^js:/, '');
    const key = `${sourceKey}:${bookId}`;
    const addInput = {
      sourceKey,
      sourceName: detail?.sourceName || detailSourceName,
      bookId,
      title: detail?.title || shelfItem?.title || '在线阅读',
      cover: detail?.cover || '',
      author: detail?.author || '',
      kind: (detail?.kind || 'comic') as 'comic' | 'novel',
      chaptersTotal: chapters.length,
    };
    if (!sid) {
      const existing = shelf.find((x) => x.key === key);
      if (existing) {
        sid = existing.id;
      } else if (sessionUser) {
        try {
          // 仅记录阅读历史，不占用收藏：favorite=false
          const r = await onlineApi.addToShelf({ sourceId: detailSourceId, ...addInput, favorite: false });
          sid = r?.item?.id || '';
          refreshShelf();
        } catch { /* 云端失败降级为本地 */ }
      }
      // 未登录或云端失败：写入本地兜底书架，保证进度能记录（同样标记为历史）
      if (!sid) {
        sid = onlineShelfLocal.add({ ...addInput, favorite: false }).id;
        refreshShelf();
      }
    }
    setOnlineReader({
      sourceKey: detailSourceId.replace(/^js:/, ''),
      sourceId: detailSourceId,
      bookId,
      title: detail?.title || shelfItem?.title || '在线阅读',
      chapters: chapters.map((c, i) => ({
        id: c.url,
        title: c.title,
        number: i + 1,
        pages: [] as Page[],
      })) as Chapter[],
      index,
      shelfId: sid,
    });
    pushLayer(2); // 阅读器纳入历史，返回键退回详情/列表
  }

  /** 详情页标签：摊平后只保留题材标签，剔除作者/更新时间/状态/书名等元数据（一个不漏地留题材） */
  const detailTagList: string[] = genreTags(
    detail?.tags as unknown,
    [detail?.title, detail?.author].filter(Boolean) as string[],
  );

  /** 详情页标签单击：切换选中态（支持多选） */
  function toggleDetailTag(tag: string) {
    setDetailTagSelected((prev) =>
      prev.some((x) => normalizeTag(x) === normalizeTag(tag))
        ? prev.filter((x) => normalizeTag(x) !== normalizeTag(tag))
        : [...prev, tag],
    );
  }

  /** 详情页「搜同类」：按选中的标签（可多选）在该书所属源内搜索；未选中则提示 */
  function searchTagInDetail() {
    const tags = detailTagSelected.length ? detailTagSelected : (detailTagList.length ? [detailTagList[0]] : []);
    if (!tags.length) { toast('这本书没有可搜索的题材标签'); return; }
    const src = list.find((s) => s.id === detailSourceId);
    if (src) {
      setDetail(null);
      setDetailTagSelected([]);
      searchTagsNowIn([src], tags);
    } else {
      // 聚合详情找不到具体源：退回每个源都搜（searchByTag 只搜一个标签，这里逐标签合并）
      setDetail(null);
      setDetailTagSelected([]);
      searchTagsNowIn(tabSources, tags);
    }
  }

  /** 按一组标签搜同类：①当前已加载列表里按真实 tags 本地筛（最快最准，立即可用）
   *  ②服务端「书名→标签」索引反查 ③源站搜索兜底。全程站内、不跳外链。 */
  async function searchTagsNowIn(targets: SourceInfo[], tags: string[]) {
    if (!targets.length || !tags.length) return;
    setSearching(true);
    try {
      const seen = new Set<string>();
      const merged: SourceSearchItem[] = [];
      const addItems = (items: SourceSearchItem[], s: SourceInfo) => {
        for (const it of items || []) {
          const key = `${it.title.trim()}|${it.author || ''}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push({ ...it, sourceId: s.id, sourceName: s.name });
        }
      };
      const tagKeys = tags.map(normalizeTag).filter(Boolean);
      // ① 当前列表里按真实 tags 过滤（发现/搜索结果自带 tags，最可靠）
      const hit = (itemTags?: string[]) => {
        if (!itemTags?.length) return false;
        const set = new Set(itemTags.map(normalizeTag));
        return tagKeys.some((k) => set.has(k));
      };
      for (const it of results) {
        const s = targets.find((x) => x.id === (it.sourceId || activeId));
        if (hit(it.tags)) addItems([it], s || targets[0]);
      }
      // ② 服务端标签索引反查（覆盖当前页之外的书）
      await Promise.all(targets.map(async (s) => {
        try {
          const r = await sourcesApi.byTags(s.id, tags, blockedTags.get(s.id));
          addItems(r.items || [], s);
        } catch { /* 该源无索引，忽略 */ }
      }));
      // ③ 结果太少时补源站搜索兜底
      if (merged.length < 6) {
        await Promise.all(targets.flatMap((s) => tags.map(async (tag) => {
          try {
            const r = await sourcesApi.search(s.id, tag, 1, blockedTags.get(s.id));
            addItems(r.items || [], s);
          } catch { /* 忽略单源失败 */ }
        })));
      }
      setResults(merged);
      setSearchMode('fuzzy');
      setSearched(true);
      toast(merged.length ? `找到 ${merged.length} 部含「${tags.join('、')}」的同类作品` : `「${tags.join('、')}」暂时没有找到同类作品`);
    } catch (err) { errorToast(err, '按标签搜索失败'); }
    finally { setSearching(false); }
  }

  /** 详情页「屏蔽所选」：把选中标签批量加入屏蔽清单，关闭详情并刷新当前列表（让命中书立即消失） */
  function blockTagsInDetail() {
    const tags = detailTagSelected.length ? detailTagSelected : (detailTagList.length ? [detailTagList[0]] : []);
    if (!tags.length) { toast('这本书没有可屏蔽的题材标签'); return; }
    const scope = detailSourceId && detailSourceId !== ALL_SOURCES ? detailSourceId : (isAll ? allScope(tab) : activeId);
    if (!scope) return;
    const prev = blockedTags.get(scope);
    const add = tags.filter((t) => !prev.some((x) => normalizeTag(x) === normalizeTag(t)));
    if (!add.length) { toast('所选标签都已在屏蔽列表'); return; }
    blockedTags.set(scope, [...prev, ...add]);
    setBlockRev((v) => v + 1);
    setDetail(null);
    setDetailTagSelected([]);
    toast(`已屏蔽 ${add.length} 个标签：${add.join('、')}`);
    // shownResults 会用 viewBlocked 即时过滤，带这些标签的书立即从当前列表消失（无需重新请求网络）
  }

  /** 详情页单个 ⊘ 快捷屏蔽：把该标签加入屏蔽，关闭详情，命中书立即从列表消失 */
  function blockTagInDetail(tag: string, e: React.MouseEvent) {
    e.stopPropagation();
    const scope = detailSourceId && detailSourceId !== ALL_SOURCES ? detailSourceId : (isAll ? allScope(tab) : activeId);
    if (!scope) return;
    const prev = blockedTags.get(scope);
    if (prev.some((x) => normalizeTag(x) === normalizeTag(tag))) { toast(`「${tag}」已在屏蔽列表`); return; }
    blockedTags.set(scope, [...prev, tag]);
    setBlockRev((v) => v + 1);
    setDetailTagSelected((sel) => sel.filter((x) => normalizeTag(x) !== normalizeTag(tag)));
    setDetail(null);
    toast(`已屏蔽标签「${tag}」`);
  }

  return (
    <main className="page sources-page">
      {importTargetOpen && detail && (
        <ImportTargetDialog
          sourceTitle={detail.title || ''}
          chapterTitles={(detail.chapters || []).filter((_, i) => detail.checked.has(i)).map((c) => c.title || '')}
          comics={shelfComics}
          onConfirm={(targetId) => doImportChapters(targetId)}
          onClose={() => setImportTargetOpen(false)}
        />
      )}
      {updateImportCtx && (
        <ImportTargetDialog
          sourceTitle={updateImportCtx.title}
          chapterTitles={updateImportCtx.chapters.map((c) => c.title)}
          comics={shelfComics}
          onConfirm={(targetId) => doUpdateImport(targetId)}
          onClose={() => setUpdateImportCtx(null)}
        />
      )}
      <div className="page-head sources-head" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="sources-head-title">
          <h1>在线来源</h1>
          <p className="muted sources-subtitle" style={{ marginTop: 4 }}>
            内置多来源：搜到即可收藏到书架在线看，也能一键加入自己的书库离读、编辑
          </p>
        </div>
        <div className="row sources-head-actions" style={{ marginLeft: 'auto', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={openLottery} title="从所有来源按题材抽取多本书推荐">
            <Icon name="dice" size={16} /> 抽奖机
          </button>
          <button className="btn" onClick={async () => {
            setAccountCookie(''); setAccountUser(''); setAccountPwd(''); setAccountCaptcha(''); setCaptchaNonce(Date.now());
            if (activeId) {
              try {
                const info = await sourcesApi.getCookies(activeId);
                setAccountInfo({
                  website: info.website || '', canPasswordLogin: !!info.canPasswordLogin, hasCaptcha: !!info.hasCaptcha,
                  loggedIn: !!info.loggedIn, cookieCount: info.cookieCount || 0, credentialCount: info.credentialCount || 0,
                });
              } catch { setAccountInfo({ website: '', canPasswordLogin: false, hasCaptcha: false, loggedIn: false, cookieCount: 0, credentialCount: 0 }); }
            }
            setShowAccount(true);
          }} title={activeLogin?.loggedIn ? '该源已保存登录态，点击查看 / 清除' : '可选：登录站点以解锁会员或受限章节'}>
            <Icon name="book" size={16} /> 站点账号
            {activeLogin?.loggedIn && <span className="acct-badge" title="当前源已登录">已登录</span>}
          </button>
          <button className="btn" onClick={() => setShowManage(true)}>
            <Icon name="settings" size={16} /> 书源管理
          </button>
        </div>
      </div>

      {/* 我的在线书架：收藏 / 阅读历史 分开 */}
      {!!shelf.length && !onlineReader && (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="row" style={{ gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>我的在线书架</h2>
            {subs.length > 0 && (
              <button className="btn sm ghost" onClick={() => setSubsModal(true)} title="查看追更订阅与上新提示">
                <Icon name="clock" size={13} /> 追更 {subs.length}
                {subs.some((x) => (x.newCount || 0) > 0) && <span className="sub-badge">{subs.reduce((n, x) => n + (x.newCount || 0), 0)}</span>}
              </button>
            )}
            <div className="row" style={{ gap: 6 }}>
              <button className={`chip ${shelfView === 'favorite' ? 'active' : ''}`} onClick={() => setShelfView('favorite')}>
                <Icon name="star" size={12} /> 我的收藏 <span className="chip-count">{favShelf.length}</span>
              </button>
              <button className={`chip ${shelfView === 'history' ? 'active' : ''}`} onClick={() => setShelfView('history')}>
                <Icon name="clock" size={12} /> 阅读历史 <span className="chip-count">{historyShelf.length}</span>
              </button>
              {remoteShelf.length > 0 && (
                <button className={`chip ${shelfView === 'remote' ? 'active' : ''}`} onClick={() => setShelfView('remote')}>
                  <Icon name="globe" size={12} /> 站点同步 <span className="chip-count">{remoteShelf.length}</span>
                </button>
              )}
            </div>
            <span className="muted" style={{ marginLeft: 'auto', fontSize: 12 }}>
              {shelfView === 'favorite' ? '主动收藏，长期保留' : shelfView === 'history' ? '读过自动记录，进度随时续读' : '来自源站账号书架，在该源下单独显示'}
            </span>
          </div>
          {shownShelf.length ? (
            <div className="comic-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))' }}>
              {shownShelf.map((it) => {
                const upd = shelfUpdates[it.key];
                return (
                <div key={it.id} className="comic-card" style={{ cursor: 'pointer' }} onClick={() => openShelfItem(it)}>
                  <div className="cover">
                    <CoverImage src={it.coverProxy} title={it.title} onError={() => refreshShelfCover(it)} />
                    <span className="wide-tag" style={{ position: 'absolute', top: 6, left: 6 }}>
                      {isRemote(it) ? '站点同步' : (it.kind === 'novel' ? '小说' : '漫画')}
                    </span>
                    {!!upd?.newCount && (
                      <span className="sub-badge" style={{ position: 'absolute', bottom: 6, right: 6 }} title={`源站更新了 ${upd.newCount} 话：${upd.latestChapterTitle}`}>
                        ↑{upd.newCount} 话更新
                      </span>
                    )}
                  </div>
                  <div className="card-body">
                    <div className="card-title" title={it.title}>{it.title}</div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      {it.progress ? (
                        <span className="shelf-continue" title="点击继续阅读">
                          <Icon name="play" size={11} /> 继续阅读 · {it.progress.chapterTitle || `第 ${it.progress.pageIndex + 1} 页`}
                        </span>
                      ) : (`开始阅读 · ${it.sourceName}`)}
                    </div>
                    {!!upd?.newCount && (
                      <button
                        className="btn sm primary"
                        style={{ marginTop: 6, width: '100%' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setUpdateImportCtx({
                            sourceKey: it.sourceKey,
                            sourceName: it.sourceName,
                            title: it.title,
                            cover: it.cover || '',
                            chapters: upd.fresh || [],
                          });
                          void api.list().then((res) => setShelfComics(res.comics || [])).catch(() => setShelfComics([]));
                        }}
                      >
                        <Icon name="download" size={13} /> 更新导入 {upd.newCount} 话
                      </button>
                    )}
                  </div>
                  <button
                    className="btn sm ghost"
                    style={{ position: 'absolute', top: 6, right: 6, opacity: 0.85 }}
                    onClick={async (e) => {
                      e.stopPropagation();
                      try {
                        const isLocal = it.id.startsWith('local_');
                        if (shelfView === 'favorite') {
                          // 收藏视图：取消收藏，但保留阅读历史条目
                          if (isLocal) onlineShelfLocal.setFavorite(it.id, false);
                          else await onlineApi.setFavorite(it.id, false);
                          toast('已取消收藏，阅读记录保留在历史');
                        } else {
                          // 历史视图：删除这条阅读记录（若同时是收藏会一并移除）
                          if (isLocal) onlineShelfLocal.remove(it.id);
                          else await onlineApi.removeFromShelf(it.id);
                          toast('已删除阅读记录');
                        }
                        refreshShelf();
                      } catch (err) { errorToast(err, '移除失败'); }
                    }}
                    title={shelfView === 'favorite' ? '取消收藏（保留阅读历史）' : '删除这条阅读记录'}
                  >×</button>
                </div>
                );
              })}
            </div>
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              {shelfView === 'favorite'
                ? '还没有收藏。在搜索结果详情里点「收藏到书架」即可添加。'
                : '还没有阅读记录。在线看过书后，这里会自动按最近阅读排序。'}
            </p>
          )}
        </section>
      )}

      {/* 漫画 / 小说 分类 */}
      {!onlineReader && (
        <div className="row" style={{ gap: 10, marginBottom: 12 }}>
          {([['comic', '漫画'], ['novel', '小说']] as [MediaTab, string][]).map(([k, label]) => (
            <button key={k} className={`chip ${tab === k ? 'active' : ''}`} onClick={() => {
              setTab(k); setResults([]); resetToList(); setKw(''); setSearched(false);
      const first = list.find((s) => (s.mediaType || 'comic') === k)?.id || ALL_SOURCES;
      setActiveId(first);
      if (first) loadDiscover(first, 0, 1);
            }}>
              {label}
            </button>
          ))}
        </div>
      )}

      {!onlineReader && (
        <>
          {/* 书源选择：默认只显示当前源 + 「切换来源」，点开才展开全部，避免手机上 65 个按钮淹没首屏 */}
          <div style={{ marginBottom: 16 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                className={`btn sm ${isAll ? 'primary' : ''}`}
                onClick={() => { setActiveId(ALL_SOURCES); resetToList(); setKw(''); setSearched(false); setShowSourcePicker(false); loadDiscover(ALL_SOURCES, 0, 1); }}
                title="跨所有来源聚合搜索与发现，按标题去重"
              >
                <Icon name="grid" size={14} /> 全部{tab === 'comic' ? '漫画' : '小说'}（{tabSources.length} 源）
              </button>
              <button
                className="btn sm"
                onClick={() => setShowSourcePicker((v) => !v)}
                title="展开/收起来源列表"
              >
                <Icon name="globe" size={14} /> {isAll ? '选择来源' : (active?.name || '选择来源')}
                <span style={{ marginLeft: 4, fontSize: 11 }}>{showSourcePicker ? '▲' : '▼'}</span>
              </button>
              <button
                className="btn sm ghost"
                title="重新探测所有源的健康状态（失效源恢复后即时回血）"
                onClick={async () => {
                  try {
                    await sourcesApi.recheckHealth();
                    toast('正在重新检测所有源…');
                    setTimeout(() => load(), 4000);
                  } catch { toast('重新检测失败', 'err'); }
                }}
              >
                <Icon name="refresh" size={14} /> 检测
              </button>
            </div>
            {showSourcePicker && (
              <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border, #333)' }}>
                {tabSources.map((s) => {
                  const h = s.health;
                  const bad = h && !h.ok && !h.stale && !h.netFail;
                  const healthTitle = h
                    ? (h.netFail
                        ? `当前网络不可达（源本身可能正常，可在本机客户端使用）${h.err ? ` · ${h.err}` : ''}`
                        : `${h.ok ? '正常' : (h.stale ? '曾异常（有缓存可降级）' : '异常')}${h.ms ? ` · ${(h.ms / 1000).toFixed(1)}s` : ''}${h.items ? ` · ${h.items} 本` : ''}${h.err ? ` · ${h.err}` : ''}`)
                    : '尚未探测';
                  return (
                    <button
                      key={s.id}
                      className={`btn sm ${s.id === activeId ? 'primary' : ''}`}
                      onClick={() => { setActiveId(s.id); resetToList(); setKw(''); setShowSourcePicker(false); loadDiscover(s.id, 0, 1); }}
                      title={`${s.name} · ${healthTitle}`}
                      style={bad ? { borderColor: 'var(--danger, #e5484d)' } : undefined}
                    >
                      <Icon name="globe" size={14} /> {s.name}
                      {bad && <span style={{ color: 'var(--danger, #e5484d)', marginLeft: 4 }}>●</span>}
                    </button>
                  );
                })}
                {!tabSources.length && (
                  loadError ? (
                    <span className="muted" style={{ color: 'var(--danger, #e5484d)' }}>
                      书源加载失败：{loadError}
                      <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => { setLoadError(''); load(); }}>重试</button>
                    </span>
                  ) : <span className="muted">这个分类还没有来源</span>
                )}
              </div>
            )}
          </div>

          {/* 搜索 */}
          <div className="row sources-search" style={{ gap: 8, marginBottom: 18 }}>
            <input
              className="input"
              style={{ maxWidth: 420 }}
              placeholder={tab === 'novel' ? '输入小说名搜索…' : '输入漫画名搜索…'}
              value={kw}
              onChange={(e) => setKw(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && doSearch()}
            />
            <ImageSearchButton
              compact
              label="以图搜图"
              onPick={(q) => {
                setKw(q);
                setDetail(null);
                setShowSourcePicker(false);
                void doSearch(undefined, q);
              }}
            />
            <button className="btn primary" onClick={() => doSearch()} disabled={searching || (!active && !isAll)}>
              {searching ? <Icon name="spinner" size={16} className="spin" /> : <Icon name="search" size={16} />}
              搜索
            </button>
            <button
              className={`btn sm ${searchMode === 'exact' ? 'primary' : ''}`}
              onClick={() => {
                const next = searchMode === 'fuzzy' ? 'exact' : 'fuzzy';
                setSearchMode(next);
                if (kw.trim() && searched) doSearch(next);
              }}
              title="模糊：包含关键词；精准：标题完全一致"
            >
              {searchMode === 'exact' ? '🎯 精准' : '🔍 模糊'}
            </button>
          </div>
          {searching && searchProgress && (
            <div className="muted" style={{ margin: '-10px 0 14px', fontSize: 12 }}>
              正在搜索 {searchProgress.done}/{searchProgress.total} 个来源 · 已找到 {shownResults.length} 条（边搜边显示）
            </div>
          )}

          {/* 发现分类（未搜索时显示）：手机端横向滚动单行，避免铺满首屏 */}
          {!searched && !detail && !!discoverTabs.length && (
            <div className="row discover-tabs" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
              {discoverTabs.map((t) => (
                <button key={t.index} className={`chip ${discoverTab === t.index ? 'active' : ''}`}
                  onClick={() => loadDiscover(activeId, t.index, 1)}>{t.title}</button>
              ))}
            </div>
          )}

          {/* 原网站分类筛选：默认折叠成一行「筛选」按钮，点开才展开所有维度，避免手机上挤压列表 */}
          {!detail && !isAll && !!categories.length && (
            <div className="panel" style={{ padding: 10, marginBottom: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <button className="btn sm ghost" onClick={() => setShowFilters((v) => !v)} title="展开/收起官网筛选">
                  <Icon name="filter" size={14} /> 官网筛选（{active?.name || ''}）
                  <span style={{ marginLeft: 4, fontSize: 11 }}>{showFilters ? '▲' : '▼'}</span>
                  {activeCategory && <span className="chip-count" style={{ marginLeft: 6 }}>1</span>}
                </button>
                {activeCategory && (
                  <button className="btn sm ghost" onClick={() => { setActiveCategory(null); setResults([]); setSearched(false); if (activeId) loadDiscover(activeId, discoverTab, 1); }}>清除筛选</button>
                )}
              </div>
              {showFilters && categories.map((g) => (
                <div key={g.name} className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6, marginTop: 8 }}>
                  <span className="muted" style={{ fontSize: 12, minWidth: 42 }}>{g.name}</span>
                  {g.options.map((o) => (
                    <button key={o.param} className={`chip ${activeCategory?.param === o.param ? 'active' : ''}`}
                      onClick={() => { loadCategory(g.name, o.name, o.param); setShowFilters(false); }}>{o.name}</button>
                  ))}
                </div>
              ))}
            </div>
          )}
          {!searched && !detail && (
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h2 style={{ margin: 0, fontSize: 15, marginTop: 4 }}>发现 · {isAll ? `全部${tab === 'comic' ? '漫画' : '小说'}` : (active?.name || '')}</h2>
              <div className="row" style={{ gap: 6 }}>
                <button
                  className={`btn sm ${viewBlocked.length ? 'primary' : ''}`}
                  onClick={() => openBlockSettings(isAll ? allScope(tab) : activeId, isAll ? `全部${tab === 'comic' ? '漫画' : '小说'}` : (active?.name || '当前源'))}
                  title="整合本源所有标签，选择要屏蔽的题材，带这些标签的书将不再出现"
                >
                  <Icon name="eye" size={14} /> 屏蔽标签
                  {viewBlocked.length > 0 && <span className="chip-count">{viewBlocked.length}</span>}
                </button>
                {!searched && discoverMaxPage > 1 && (
                <div className="row" style={{ gap: 6 }}>
                  <button className="btn sm" disabled={discovering || discoverPage <= 1}
                    onClick={() => loadDiscover(activeId, discoverTab, discoverPage - 1)}>← 上一页</button>
                  <span className="muted">{discoverPage} / {discoverMaxPage}</span>
                  <button className="btn sm" disabled={discovering || discoverPage >= discoverMaxPage}
                    onClick={() => loadDiscover(activeId, discoverTab, discoverPage + 1)}>下一页 →</button>
                </div>
                )}
              </div>
            </div>
          )}

          {/* 搜索/发现结果 */}
          {!!shownResults.length && !detail && (
            <div className="comic-grid">
              {shownResults.map((r, i) => {
                // 标签可能是字符串数组，或 { 分组: [...] } 对象——全部摊平展示，一个不漏
                const raw = r.tags as unknown;
                const tagList: string[] = Array.isArray(raw)
                  ? raw.map(String)
                  : (raw && typeof raw === 'object' ? Object.values(raw).flat().map(String) : []);
                return (
                <div key={i} className="comic-card" style={{ cursor: 'pointer' }} onClick={() => openComic(r)}>
                  <div className="cover">
                    <CoverImage src={r.cover ? coverUrl(r.sourceId || activeId, r.cover) : ''} title={r.title} />
                  </div>
                  <div className="card-body">
                    <div className="card-title">{r.title}</div>
                    {r.author && <div className="muted" style={{ fontSize: 12 }}>{r.author}</div>}
                    {!!tagList.length && (
                      <div className="card-tag-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                        {tagList.map((t, ti) => (
                          <span key={ti} className="card-tag" style={{ display: 'inline-flex', alignItems: 'center', gap: 2,
                            fontSize: 11, padding: '2px 4px', borderRadius: 5, background: 'var(--surface-2, rgba(128,128,128,.15))',
                            border: '1px solid var(--border)', cursor: 'pointer' }}
                            title={`点标签查找同类 · 右键屏蔽`}
                            onClick={(e) => { e.stopPropagation(); searchByTag(t); }}
                            onContextMenu={(e) => blockTagDirectly(t, e)}>
                            {t}
                            <button className="card-tag-block" title="屏蔽此标签"
                              onClick={(e) => blockTagDirectly(t, e)}
                              style={{ border: 0, background: 'transparent', color: 'var(--muted)', padding: '0 2px', cursor: 'pointer', fontSize: 12, lineHeight: 1 }}>⊘</button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                );
              })}
            </div>
          )}

          {/* 详情 */}
          {detail && (
            <div className="panel" style={{ marginTop: 4 }}>
              <div className="row" style={{ alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
                {detail.cover && (
                  <CoverImage src={coverUrl(detailSourceId, detail.cover)} title={detail.title} style={{ width: 120, borderRadius: 10, flex: 'none' }} />
                )}
                <div style={{ flex: 1, minWidth: 220 }}>
                  <h2 style={{ margin: '0 0 8px' }}>{detail.title}</h2>
                  {!!detail.author && <div className="muted" style={{ marginBottom: 6 }}>{detail.author}</div>}
                  {!!detail.description && (
                    <p className="muted" style={{ fontSize: 13, marginTop: 0, maxHeight: 84, overflow: 'hidden' }}>
                      {detail.description}
                    </p>
                  )}
                  {!!detailTagList.length && (
                    <div className="detail-tags">
                      <div className="detail-tags-head">
                        本作品在原网站的标签（{detailTagList.length}）· 点选标签可多选，再搜同类或屏蔽
                      </div>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                        <button className="btn sm ghost" onClick={() => setDetailTagSelected([...detailTagList])}>全选</button>
                        <button className="btn sm ghost" onClick={() => setDetailTagSelected([])} disabled={!detailTagSelected.length}>取消选择</button>
                        <span className="muted" style={{ fontSize: 12 }}>已选 {detailTagSelected.length} 个</span>
                      </div>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {detailTagList.map((t, ti) => {
                          const on = detailTagSelected.some((x) => normalizeTag(x) === normalizeTag(t));
                          const blocked = blockedTags.get(detailSourceId && detailSourceId !== ALL_SOURCES ? detailSourceId : (isAll ? allScope(tab) : activeId)).some((x) => normalizeTag(x) === normalizeTag(t));
                          return (
                            <span key={ti} className={`detail-tag ${on ? 'selected' : ''} ${blocked ? 'is-blocked' : ''}`}
                              title={on ? '点击取消选择' : '点击选中（可多选）'}
                              onClick={() => toggleDetailTag(t)}>
                              <span className="detail-tag-check">{on ? '✓' : ''}</span>{t}
                              <button className="detail-tag-block" title={blocked ? '已屏蔽，点击无变化' : '屏蔽此标签'}
                                onClick={(e) => blockTagInDetail(t, e)}>⊘</button>
                            </span>
                          );
                        })}
                      </div>
                      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                        <button className="btn sm primary" onClick={searchTagInDetail}>
                          <Icon name="search" size={14} /> 搜同类{detailTagSelected.length ? `（${detailTagSelected.length}）` : ''}
                        </button>
                        <button className="btn sm" onClick={blockTagsInDetail} disabled={!detailTagSelected.length}>
                          🚫 屏蔽所选{detailTagSelected.length ? `（${detailTagSelected.length}）` : ''}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <button className="btn sm" onClick={() => backOneLayer()}>← 返回</button>
                    <button className={`btn sm ${bookmarked ? 'primary' : ''}`} onClick={() => bookmark(detail)}>
                      <Icon name="star" size={14} /> {bookmarked ? '已在书架' : '收藏到书架'}
                    </button>
                    {detail.url && detailSourceId && !detailSourceId.startsWith('__') && (() => {
                      const sub = subs.find((x) => x.url === detail.url && x.sourceId === detailSourceId);
                      return (
                        <button className={`btn sm ${sub ? 'primary' : ''}`} title="订阅后服务端定时检测上新，发现新话自动提示" onClick={async () => {
                          if (sub) {
                            try { await subsApi.remove(sub.id); setSubs((v) => v.filter((x) => x.id !== sub.id)); toast('已取消追更'); }
                            catch (err) { errorToast(err, '取消失败'); }
                          } else {
                            try {
                              const r = await subsApi.add({ sourceId: detailSourceId, url: detail.url, title: detail.title, cover: detail.cover });
                              setSubs((v) => [r.subscription, ...v]);
                              toast(`已订阅追更${r.subscription.enabled ? '，每 ' + r.subscription.intervalMin + ' 分钟检测上新' : ''}`);
                            } catch (err) {
                              const m = (err as Error)?.message || '';
                              if (/未登录|401|请先登录/.test(m)) toast('请先登录本站账号后再订阅追更', 'err');
                              else errorToast(err, '订阅失败');
                            }
                          }
                        }}>
                          <Icon name="clock" size={14} /> {sub ? (sub.newCount ? `追更中 · ${sub.newCount} 话更新` : '追更中') : '追更上新'}
                        </button>
                      );
                    })()}
                    {detail.chapters && detail.kind !== 'novel' && (list.find((s) => s.id === detailSourceId)?.mediaType || 'comic') !== 'novel' && (
                      <>
                        <button className="btn sm" onClick={() => setDetail((d) => (d ? { ...d, checked: new Set(d.chapters!.map((_, i) => i)) } : d))}>全选</button>
                        <button className="btn sm" onClick={() => setDetail((d) => (d ? { ...d, checked: new Set() } : d))}>清空</button>
                        <span className="muted">已选 {detail.checked.size} / {detail.chapters.length} 话</span>
                      </>
                    )}
                  </div>
                  <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
                    {/* 小说是文本整本源：即使源给出了章节目录，也不能逐话走图片导入（loadEp 不存在会崩），
                        必须整本抓取正文生成 EPUB 再自动分章。 */}
                    {detail.chapters && detail.kind !== 'novel' && (list.find((s) => s.id === detailSourceId)?.mediaType || 'comic') !== 'novel' ? (
                      <button className="btn primary" onClick={importChapters} disabled={!!importing || !detail.checked.size}>
                        <Icon name="download" size={16} />
                        {importing ? `导入中 ${importing.done}/${importing.total}…` : '导入选中章节到书库'}
                      </button>
                    ) : (
                      <button className="btn primary" onClick={importNovelBook} disabled={novelImporting}>
                        <Icon name="download" size={16} />
                        {novelImporting ? '正在预备导入，请稍候…（整本抓正文，可能需十几秒）' : '整本加入书库（自动分章，可编辑）'}
                      </button>
                    )}
                    {importedComicId && (
                      <Link className="btn" to={`/comic/${importedComicId}`}>查看已入库的{detail.kind === 'novel' ? '小说' : '漫画'}</Link>
                    )}
                  </div>
                  {importing && (
                    <div style={{ marginTop: 10, maxWidth: 420 }}>
                      <div className="progress-mini">
                        <i style={{ width: `${Math.round((importing.done / importing.total) * 100)}%` }} />
                      </div>
                      {importProgressLabel && <div className="muted sm-text" style={{ marginTop: 4 }}>{importProgressLabel}</div>}
                    </div>
                  )}
                </div>
              </div>

              {/* 章节列表：漫画=勾选导入+单话在线阅读；小说=只读目录（整本导入后在书库读） */}
              {detail.chapters && (
                <div
                  className="chapter-list"
                  style={{ marginTop: 16, maxHeight: 380, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 6 }}
                >
                  {detail.chapters.map((ch, i) => {
                    const isNovel = detail.kind === 'novel' || (list.find((s) => s.id === detailSourceId)?.mediaType || 'comic') === 'novel';
                    if (isNovel) {
                      return <div key={i} className="chapter-item" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', opacity: .85 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{ch.title}</span>
                      </div>;
                    }
                    return (
                    <label
                      key={i}
                      className="chapter-item"
                      style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px' }}
                    >
                      <input
                        type="checkbox"
                        checked={detail.checked.has(i)}
                        onChange={() =>
                          setDetail((d) => {
                            if (!d) return d;
                            const next = new Set(d.checked);
                            if (next.has(i)) next.delete(i);
                            else next.add(i);
                            return { ...d, checked: next };
                          })
                        }
                      />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{ch.title}</span>
                      {/* 小说是文本整本源，没有 loadEp（图片章节），在线阅读会报 source.comic.loadEp is not a function。
                          小说只能整本导入后在书库里读，故不显示 ▶ 在线阅读按钮。 */}
                      {detail.kind !== 'novel' && (list.find((s) => s.id === detailSourceId)?.mediaType || 'comic') !== 'novel' && (
                        <button
                          className="btn sm ghost"
                          title="在线阅读（不下载）"
                          onClick={(e) => {
                            e.preventDefault();
                            startOnlineRead(detail.bookId || '', detail.chapters || [], i, shelf.find((x) => x.key === `${detailSourceId.replace(/^js:/, '')}:${detail.bookId}`));
                          }}
                        >▶</button>
                      )}
                    </label>
                    );
                    }
                  )}
                </div>
              )}
              {!detail.chapters && (
                <p className="muted" style={{ marginTop: 14 }}>
                  小说整本下载后自动分章入书库；也可以先收藏到书架，随时回来导入。
                </p>
              )}
            </div>
          )}

          {!shownResults.length && !detail && !searching && !discovering && (
            <div className="empty">
              <h3>{viewBlocked.length && results.length ? '结果都被屏蔽了' : (searched ? '没有找到结果' : '这个来源暂时没有可浏览的内容')}</h3>
              <p>
                {viewBlocked.length && results.length
                  ? `当前有 ${viewBlocked.length} 个标签被屏蔽，点上方「屏蔽标签」可查看或调整。`
                  : (searched ? '换个关键词或书源试试。' : '可以在上方搜索框输入名称，或换一个来源。')}
              </p>
            </div>
          )}
          {discovering && !results.length && (
            <div className="empty"><p>正在加载…</p></div>
          )}
        </>
      )}

      {onlineReader && (
        <OnlineReader
          state={onlineReader}
          onExit={() => backOneLayer()}
          onStateChange={(next) => setOnlineReader((prev) => {
            if (!prev) return prev;
            return typeof next === 'function' ? next(prev) : { ...next };
          })}
        />
      )}

      {/* 抽奖机：跨所有来源按类型/题材抽书，自动去重 */}
      {showLottery && (
        <Modal title="书籍抽奖机" icon={<Icon name="dice" />} onClose={() => setShowLottery(false)} width={720}>
          <p className="muted" style={{ margin: '0 0 14px', fontSize: 13, lineHeight: 1.7 }}>
            从<b>所有来源</b>按类型与题材抽取书籍，自动<b>跨源去重</b>（同一本书只出现一次）。抽到后点封面即可查看详情、在线观看或加入书库。
          </p>

          {/* 类型 */}
          <div style={{ marginBottom: 12 }}>
            <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>类型</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {([['all', '全部'], ['comic', '漫画'], ['novel', '小说']] as const).map(([k, label]) => (
                <button key={k} className={`chip ${lotteryMedia === k ? 'active' : ''}`}
                  onClick={() => { setLotteryMedia(k); setLotteryItems([]); }}>{label}</button>
              ))}
            </div>
          </div>

          {/* 题材标签 */}
          <div style={{ marginBottom: 12 }}>
            <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>题材标签</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {(lotteryGenres.length ? lotteryGenres : [{ id: 'all', label: '随便来点' }]).map((g) => (
                <button key={g.id} className={`chip ${lotteryGenre === g.id ? 'active' : ''}`}
                  onClick={() => { setLotteryGenre(g.id); setLotteryItems([]); }}>{g.label}</button>
              ))}
            </div>
          </div>

          {/* 数量 + 抽奖按钮 */}
          <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
            <span className="muted" style={{ fontSize: 12 }}>抽取数量</span>
            <select className="input" style={{ width: 72 }} value={lotteryCount}
              onChange={(e) => setLotteryCount(parseInt(e.target.value, 10) || 12)}>
              {[6, 9, 12, 18, 24].map((n) => <option key={n} value={n}>{n} 本</option>)}
            </select>
            <button className="btn primary" disabled={lotteryRolling} onClick={() => drawLottery(false)}>
              {lotteryRolling
                ? <><Icon name="spinner" size={16} className="spin" /> 抽取中…</>
                : <><Icon name="dice" size={16} /> {lotteryItems.length ? '再抽一次' : '开始抽奖'}</>}
            </button>
            {lotteryItems.length > 0 && (
              <button className="btn sm" disabled={lotteryRolling} onClick={() => drawLottery(true)} title="重新从各源拉取候选">
                <Icon name="refresh" size={14} /> 换一批书源
              </button>
            )}
            {lotteryPoolSize > 0 && <span className="muted" style={{ fontSize: 11 }}>候选池 {lotteryPoolSize} 本</span>}
          </div>

          {/* 抽奖机屏蔽标签：整合所有源所有书的标签题材，多选后带这些标签的书不会被抽到 */}
          <div className="block-inline" style={{ marginBottom: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="muted" style={{ fontSize: 12 }}>
                屏蔽标签 <span className="muted" style={{ fontSize: 11 }}>· 带这些题材的书不会被抽到</span>
              </span>
              <div className="row" style={{ gap: 6 }}>
                {blockedTags.get(LOTTERY_SCOPE).length > 0 && (
                  <button className="btn sm ghost" onClick={() => { blockedTags.set(LOTTERY_SCOPE, []); setLotteryItems([]); setBlockRev((v) => v + 1); toast('已清空抽奖机屏蔽标签'); }}>清空</button>
                )}
                <button className="btn sm" onClick={() => openBlockSettings(LOTTERY_SCOPE, '抽奖机（所有源）')}>
                  <Icon name="eye" size={14} /> 设置屏蔽
                  {blockedTags.get(LOTTERY_SCOPE).length > 0 && <span className="chip-count">{blockedTags.get(LOTTERY_SCOPE).length}</span>}
                </button>
              </div>
            </div>
            {!!blockedTags.get(LOTTERY_SCOPE).length && (
              <div className="lottery-tags" style={{ marginTop: 8 }}>
                {blockedTags.get(LOTTERY_SCOPE).map((t) => <span key={t} className="lottery-tag blocked">{t}</span>)}
              </div>
            )}
          </div>

          {/* 抽奖动画占位 */}
          {lotteryRolling && (
            <div className="lottery-rolling">
              <div className="lottery-dice"><Icon name="dice" size={44} /></div>
              <div className="muted" style={{ fontSize: 13 }}>正在从各个来源抽取并去重…</div>
            </div>
          )}

          {lotteryMsg && !lotteryRolling && <p className="muted" style={{ fontSize: 13 }}>{lotteryMsg}</p>}

          {/* 抽奖结果 */}
          {!!lotteryItems.length && !lotteryRolling && (
            <div className="comic-grid lottery-grid">
              {lotteryItems.map((it, i) => (
                <div key={`${it.sourceId}-${it.link}-${i}`} className="comic-card lottery-card"
                  style={{ cursor: 'pointer', animationDelay: `${Math.min(i, 16) * 45}ms` }}
                  onClick={() => {
                    setShowLottery(false);
                    openComic(it);
                  }}>
                  <div className="cover">
                    <CoverImage src={it.coverProxy || (it.cover ? coverUrl(it.sourceId, it.cover) : '')} title={it.title} />
                    <span className="wide-tag" style={{ position: 'absolute', top: 6, left: 6 }}>
                      {it.media === 'novel' ? '小说' : '漫画'}
                    </span>
                  </div>
                  <div className="card-body">
                    <div className="card-title" title={it.title}>{it.title}</div>
                    <div className="muted" style={{ fontSize: 11 }}>{it.sourceName}</div>
                    {!!it.tags?.length && (
                      <div className="lottery-tags">
                        {it.tags.slice(0, 2).map((t, ti) => <span key={ti} className="lottery-tag">{t}</span>)}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {/* 标签屏蔽设置：整合当前 scope 所有书的标签题材，多选屏蔽 */}
      {showBlock && (
        <Modal
          title={`屏蔽标签 · ${blockScopeName}`}
          icon={<Icon name="eye" />}
          onClose={() => setShowBlock(false)}
          width={620}
          footer={
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end', width: '100%' }}>
              <button className="btn" onClick={() => setBlockSelected([])} disabled={!blockSelected.length}>清空选择</button>
              <button className="btn primary" onClick={saveBlockSettings}>
                完成{blockSelected.length ? `（屏蔽 ${blockSelected.length} 个）` : ''}
              </button>
            </div>
          }
        >
          <p className="muted" style={{ margin: '0 0 12px', fontSize: 13, lineHeight: 1.7 }}>
            这里整合了<b>{blockScopeName}</b>所有书的标签题材。选中标签后，<b>带该标签的书都不会再出现</b>（发现、搜索、抽奖均已过滤），可多选，点「完成」生效。
          </p>
          <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <button className="btn sm" onClick={() => openBlockSettings(blockScope, blockScopeName)} title="重新抓取该范围的最新标签">
              <Icon name="refresh" size={14} /> 重新整合
            </button>
            <span className="muted" style={{ fontSize: 11 }}>
              共 {blockTags.length} 个标签{blockTags.length ? ` · 按出现频率排序` : ''}
            </span>
          </div>
          {blockLoading ? (
            <div className="empty"><p>正在整合标签题材，请稍候…</p></div>
          ) : blockTags.length ? (
            <div className="block-tag-grid">
              {blockTags.map((t) => {
                const on = blockSelected.some((x) => normalizeTag(x) === normalizeTag(t.tag));
                return (
                  <button
                    key={t.tag}
                    className={`chip ${on ? 'active' : ''}`}
                    onClick={() => setBlockSelected((prev) =>
                      on ? prev.filter((x) => normalizeTag(x) !== normalizeTag(t.tag)) : [...prev, t.tag],
                    )}
                    title={t.sources?.length ? `出现于：${t.sources.slice(0, 6).join('、')}` : undefined}
                  >
                    {t.tag} <span className="chip-count">×{t.count}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="empty">
              <p>这个范围暂时没有整合到标签。部分书源不提供题材标签，可稍后点「重新整合」重试。</p>
            </div>
          )}
        </Modal>
      )}

      {showAccount && (
        <Modal title="站点账号（可选）" onClose={() => setShowAccount(false)} width={560}>
          {/* 当前登录态：一眼看清是否生效、能否管理 */}
          <div className={`acct-status ${accountInfo.loggedIn ? 'on' : ''}`}>
            <div className="row" style={{ gap: 8 }}>
              <span className="acct-dot" />
              <b>{accountInfo.loggedIn ? '登录态已生效' : '当前未登录'}</b>
              <span className="muted" style={{ fontSize: 12 }}>· {active?.name || '未选择来源'}</span>
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
              {accountInfo.loggedIn
                ? `已保存 ${accountInfo.cookieCount} 项 Cookie${accountInfo.credentialCount ? `、${accountInfo.credentialCount} 项账号凭据` : ''}。该源的后续请求会自动携带。`
                : '不登录也能正常浏览、搜索、看免费内容，无需任何账号。'}
            </div>
            <div className="muted" style={{ fontSize: 11, marginTop: 8, lineHeight: 1.7, opacity: 0.85 }}>
              说明：源站登录后，下方「同步站点书架」可把该站账号里的<b>收藏/书架/阅读记录</b>拉到本 App，在该源下单独显示并及时更新。未登录也能正常浏览免费内容；部分站点未开放书架接口时会有对应提示。
            </div>
            {/* 站点书架同步：登录后在下方一键同步，结果按源隔离显示 */}
            {activeId && (
              <div className="panel" style={{ padding: 10, marginTop: 10, background: 'var(--surface-2, rgba(127,127,127,.06))' }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button className="btn sm primary" disabled={syncing || !accountInfo.loggedIn} onClick={async () => {
                    setSyncing(true);
                    try {
                      const r = await sourcesApi.syncShelf(activeId);
                      if (!r.ok) {
                        if (r.needLogin) throw new Error('请先登录该站点账号');
                        throw new Error(r.error || '同步失败');
                      }
                      const items = r.items || [];
                      // sourceKey 存去掉 js: 前缀的源 id，与 openShelfItem 的 `js:${sourceKey}` 拼接保持一致
                      const bareKey = activeId.replace(/^js:/, '');
                      onlineShelfLocal.syncShelf(bareKey, r.source || active?.name || '', items, r.syncedAt || Date.now());
                      // 同时落库服务端，主书架「站点同步书架」与其他设备也能看到
                      onlineApi.saveSyncedShelf({
                        sourceKey: bareKey,
                        sourceName: r.source || active?.name || '',
                        items,
                        syncedAt: r.syncedAt || Date.now(),
                      }).catch(() => {});
                      setSyncResult({ ok: true, msg: `已同步 ${items.length} 本`, count: items.length, at: r.syncedAt || Date.now() });
                      setShelfView('remote'); // 同步后直接切到「站点同步」书架，避免用户看不到结果
                      setShowAccount(false); // 关掉账号弹窗，露出书架
                      toast(`已同步 ${items.length} 本书到「${active?.name || '该源'}」书架，已切换到站点同步视图`);
                    } catch (err) {
                      const m = (err as Error)?.message || '同步失败';
                      setSyncResult({ ok: false, msg: m, count: 0, at: Date.now() });
                      errorToast(err, '同步书架失败');
                    } finally { setSyncing(false); }
                  }}>
                    <Icon name="globe" size={14} /> {syncing ? '同步中…' : '同步站点书架'}
                  </button>
                  {(() => { const s = onlineShelfLocal.syncedShelf(activeId); return s.syncedAt ? <span className="muted" style={{ fontSize: 11 }}>上次同步 {new Date(s.syncedAt).toLocaleString()} · {s.items.length} 本</span> : null; })()}
                </div>
                {syncResult && <div className="muted" style={{ fontSize: 11, marginTop: 6, color: syncResult.ok ? 'var(--accent, #4caf50)' : '#e5484d' }}>{syncResult.ok ? '✓ ' : ''}{syncResult.msg}</div>}
                <div className="muted" style={{ fontSize: 10, marginTop: 6, opacity: .8 }}>
                  同步结果只在本源书架区显示，与本站本地收藏分开。需该站点已登录且开放书架接口（拷贝漫画 / 漫蛙等）。
                </div>
              </div>
            )}
            {accountInfo.loggedIn && (
              <button className="btn sm danger" style={{ marginTop: 10 }} onClick={async () => {
                if (!activeId) return;
                try {
                  await sourcesApi.logoutSource(activeId);
                  setAccountInfo((x) => ({ ...x, loggedIn: false, cookieCount: 0, credentialCount: 0 }));
                  setAccountCookie('');
                  onlineShelfLocal.clearSyncedShelf(activeId);
                  setSyncResult(null);
                  refreshLoginStatus();
                  toast('已清除该源登录态与同步书架');
                } catch (err) { errorToast(err, '清除失败'); }
              }}>一键清除登录态</button>
            )}
          </div>
          {!sessionUser && (
            <div className="muted" style={{ fontSize: 12, marginBottom: 10, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8 }}>
              💡 站点的「账号密码登录」和「保存 Cookie」需要本站账号（右上角「登录 / 注册」）；仅浏览和打开官网无需登录。
            </div>
          )}

          {/* 方式一：官网登录入口（仅作备用，不再要求跳站） */}
          {accountInfo.website && (
            <div className="panel" style={{ padding: 12, marginBottom: 12 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>① 官网登录入口（备用）</div>
              <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                优先用下方「站内直接登录」。只有在站点改版、验证码识别失败时，才需要打开官网；登录后仍可用「方式三」粘贴 Cookie。
              </div>
              <a className="btn primary" href={accountInfo.website} target="_blank" rel="noopener noreferrer">
                <Icon name="globe" size={15} /> 打开官网登录
              </a>
            </div>
          )}

          {/* 方式二：站内直接账密登录（漫蛙等站点验证码由后端代理，不再跳官网） */}
          {accountInfo.canPasswordLogin && (
            <div className="panel" style={{ padding: 12, marginBottom: 12 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>② 站内直接登录（无需打开官网）</div>
              <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                账号密码只提交给本站后端，由后端用该站点的官方登录接口完成验证；验证码也直接显示在这里。
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input className="input" style={{ flex: 1, minWidth: 140 }} placeholder="用户名 / 邮箱"
                  value={accountUser} onChange={(e) => setAccountUser(e.target.value)} />
                <input className="input" type="password" style={{ flex: 1, minWidth: 140 }} placeholder="密码"
                  value={accountPwd} onChange={(e) => setAccountPwd(e.target.value)} />
                {accountInfo.hasCaptcha && activeId && (
                  <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                    <img src={sourcesApi.captchaUrl(activeId, captchaNonce)} alt="验证码"
                      onClick={() => setCaptchaNonce(Date.now())}
                      title="点击刷新验证码" style={{ height: 34, minWidth: 88, objectFit: 'contain', background: '#fff', borderRadius: 4, cursor: 'pointer', border: '1px solid var(--border)' }} />
                    <input className="input" style={{ width: 110 }} placeholder="图形验证码"
                      value={accountCaptcha} onChange={(e) => setAccountCaptcha(e.target.value)} />
                  </div>
                )}
                <button className="btn primary" onClick={async () => {
                  if (!activeId || !accountUser.trim() || !accountPwd) { errorToast(new Error('请填写账号和密码'), '登录失败'); return; }
                  if (accountInfo.hasCaptcha && !accountCaptcha.trim()) { errorToast(new Error('请填写图形验证码'), '登录失败'); return; }
                  try {
                    const r = await sourcesApi.accountLogin(activeId, accountUser.trim(), accountPwd, accountCaptcha.trim() || undefined);
                    if (!r.ok) throw new Error(r.error || '登录失败');
                    toast(r.message || '登录成功');
                    setAccountPwd(''); setAccountCaptcha(''); setCaptchaNonce(Date.now());
                    const st = await sourcesApi.getCookies(activeId);
                    setAccountInfo((x) => ({ ...x, hasCaptcha: !!st.hasCaptcha, loggedIn: !!st.loggedIn, cookieCount: st.cookieCount || 0, credentialCount: st.credentialCount || 0 }));
                    refreshLoginStatus();
                  } catch (err) { errorToast(err, '登录失败'); setCaptchaNonce(Date.now()); }
                }}>直接登录</button>
              </div>
            </div>
          )}

          {/* 方式三：粘贴 Cookie（兜底，所有源通用） */}
          <div className="panel" style={{ padding: 12 }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>③ 粘贴 Cookie（通用兜底）</div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
              在官网登录后的页面按 F12 → Network → 任选请求 → 复制请求头 Cookie，粘贴到下面。留空保存 = 清除登录态。
            </div>
            <textarea
              className="textarea" rows={3} value={accountCookie}
              onChange={(e) => setAccountCookie(e.target.value)}
              placeholder="key1=value1; key2=value2"
              style={{ fontFamily: 'monospace', fontSize: 11, width: '100%' }}
            />
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
              <button className="btn sm primary" onClick={async () => {
                if (!activeId) { errorToast(new Error('请先选择一个来源'), '保存失败'); return; }
                try {
                  const r = await sourcesApi.saveCookies(activeId, accountCookie.trim());
                  toast(r.cleared ? '已清除该站点登录态' : `已保存登录态（${r.count || 0} 项）`);
                  setAccountInfo((x) => ({
                    ...x,
                    loggedIn: r.cleared ? false : !!(r.login?.loggedIn ?? true),
                    cookieCount: r.cleared ? 0 : (r.login?.cookieCount ?? (r.count || 0)),
                    credentialCount: r.cleared ? 0 : (r.login?.credentialCount ?? 0),
                  }));
                  refreshLoginStatus();
                  setShowAccount(false);
                } catch (err) { errorToast(err, '保存失败'); }
              }}>保存 Cookie</button>
            </div>
          </div>
        </Modal>
      )}

      {/* 追更 / 更新上新检测：订阅列表 + 立即检查 + 开关 + 删除 */}
      {subsModal && (
        <Modal title="追更 · 上新检测" onClose={() => setSubsModal(false)} width={560}>
          <div className="muted" style={{ fontSize: 12, marginBottom: 12, lineHeight: 1.7 }}>
            服务端按设定间隔重抓作品详情，比对章节发现新话后显示提示；开启「自动下载」会把新话自动导入书库。
          </div>
          {subs.length === 0 ? (
            <div className="empty"><p>还没有追更订阅。在在线书源的作品详情页点「追更上新」即可订阅。</p></div>
          ) : (
            <div className="sub-list">
              {subs.map((s) => (
                <div key={s.id} className="sub-item">
                  <div className="sub-item-main">
                    <b>{s.title}</b>
                    <span className="muted" style={{ fontSize: 11 }}>{s.sourceName} · {s.chapterCount} 话 · 每 {s.intervalMin} 分钟</span>
                    {(s.newCount || 0) > 0 && <span className="sub-new">↑ {s.newCount} 话更新</span>}
                    {s.lastError && <span className="sub-err" title={s.lastError}>检测失败</span>}
                    <span className="muted" style={{ fontSize: 11 }}>{s.lastCheckAt ? `上次检测 ${new Date(s.lastCheckAt).toLocaleString()}` : '尚未检测'}</span>
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <button className="btn sm ghost" disabled={s.checking} onClick={async () => {
                      try {
                        const r = await subsApi.check(s.id);
                        setSubs((v) => v.map((x) => x.id === s.id ? r.subscription : x));
                        toast(r.fresh ? `发现 ${r.fresh} 话更新${r.imported ? `，已导入 ${r.imported} 话` : ''}` : '暂无新章节');
                      } catch (err) { errorToast(err, '检测失败'); }
                    }}>{s.checking ? '检测中…' : '立即检测'}</button>
                    <button className="btn sm ghost" onClick={async () => {
                      try { await subsApi.update(s.id, { enabled: !s.enabled }); setSubs((v) => v.map((x) => x.id === s.id ? { ...x, enabled: !s.enabled } : x)); }
                      catch (err) { errorToast(err, '操作失败'); }
                    }}>{s.enabled ? '暂停' : '启用'}</button>
                    <button className="btn sm danger" onClick={async () => {
                      try { await subsApi.remove(s.id); setSubs((v) => v.filter((x) => x.id !== s.id)); toast('已删除订阅'); }
                      catch (err) { errorToast(err, '删除失败'); }
                    }}>删除</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {showManage && (
        <SourceManager
          list={list}
          onClose={() => setShowManage(false)}
          onChanged={() => {
            setList([]);
            setActiveId('');
            load();
          }}
        />
      )}
    </main>
  );
}

/* ------------------------------ 在线阅读器（复用 ReaderView，按话拉取） ------------------------------ */

interface OnlineReaderState {
  sourceKey: string;
  sourceId: string;
  bookId: string;
  title: string;
  chapters: Chapter[];
  index: number;
  shelfId: string;
}

function OnlineReader({
  state,
  onExit,
  onStateChange,
}: {
  state: OnlineReaderState;
  onExit: () => void;
  onStateChange: (s: OnlineReaderState | ((prev: OnlineReaderState) => OnlineReaderState)) => void;
}) {
  const errorToast = useErrorToast();

  async function ensurePages(ch: Chapter) {
    try {
      const r = await onlineApi.chapterImages(state.sourceKey, state.bookId, ch.id);
      const pages: Page[] = (r.images || []).map((u, i) => ({ id: `${ch.id}_${i}`, url: u, file: '', width: 0, height: 0 }));
      // 用函数式更新基于最新 state 追加，避免链式多章并发加载时旧闭包互相覆盖，
      // 导致刚加载好的章节 pages 被后来的空 state 清掉（表现为"一话只显示几张就没了"）。
      onStateChange((prev) => ({
        ...prev,
        chapters: prev.chapters.map((c) => (c.id === ch.id && !c.pages.length ? { ...c, pages } : c)),
      }));
    } catch (err) {
      errorToast(err, '本章加载失败');
    }
  }

  const saveProgress = (chapterId: string, pageIndex: number) => {
    if (!state.shelfId) return;
    const ch = state.chapters.find((c) => c.id === chapterId);
    const payload = { chapterUrl: chapterId, chapterTitle: ch?.title || '', pageIndex };
    if (state.shelfId.startsWith('local_')) {
      // 未登录的本地兜底项：进度写 localStorage
      onlineShelfLocal.progress(state.shelfId, payload);
    } else {
      onlineApi.progress(state.shelfId, payload).catch(() => {
        // 云端写入失败（登录态失效）时降级为本地，按 key 找到对应本地/远程项
        const key = `${state.sourceKey}:${state.bookId}`;
        const local = onlineShelfLocal.find(key);
        if (local) onlineShelfLocal.progress(local.id, payload);
        else {
          const added = onlineShelfLocal.add({
            sourceKey: state.sourceKey,
            sourceName: '',
            bookId: state.bookId,
            title: state.title,
            kind: 'comic',
            favorite: false,
          });
          onlineShelfLocal.progress(added.id, payload);
        }
      });
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'var(--bg-1, #0b0f14)' }}>
      <ReaderView
        title={`[在线] ${state.title}`}
        chapters={state.chapters}
        direction="ltr"
        initialChapterId={state.chapters[state.index]?.id}
        onExit={onExit}
        ensurePages={ensurePages}
        onProgress={saveProgress}
      />
    </div>
  );
}

/* ------------------------------ v115 远程来源库订阅面板 ------------------------------ */
function RemoteSourcePanel({
  onChanged,
  toast,
  errorToast,
}: {
  onChanged: () => void;
  toast: (msg: string, kind?: 'ok' | 'err') => void;
  errorToast: (err: unknown, title?: string) => void;
}) {
  const [repos, setRepos] = useState<RemoteRepo[]>([]);
  const [index, setIndex] = useState<{ repoId: string; repoName: string; ok: boolean; error?: string; sources: RemoteSourceItem[] }[]>([]);
  const [busy, setBusy] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newBase, setNewBase] = useState('');
  const [openRepo, setOpenRepo] = useState<string | null>('venera-official');

  async function refresh() {
    setBusy(true);
    try {
      const [r, idx] = await Promise.all([sourcesApi.remoteRepos(), sourcesApi.remoteIndex()]);
      setRepos(r.repos || []);
      setIndex(idx.repos || []);
    } catch (err) { errorToast(err, '加载来源库失败'); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); /* eslint-disable-next-line */ }, []);

  async function doInstall(s: RemoteSourceItem) {
    setBusy(true);
    try {
      await sourcesApi.installRemoteSource(s.repoId, s.key, s.fileName);
      toast(`已安装 ${s.name} v${s.version}`);
      await refresh();
      onChanged();
    } catch (err) { errorToast(err, '安装失败'); }
    finally { setBusy(false); }
  }
  async function doUpdateAll() {
    setBusy(true);
    try {
      const r = await sourcesApi.updateAllRemote();
      toast(r.updated.length ? `已更新 ${r.updated.length} 个源` : '所有源已是最新');
      await refresh();
      onChanged();
    } catch (err) { errorToast(err, '更新失败'); }
    finally { setBusy(false); }
  }
  async function doAddRepo() {
    if (!newId.trim() || !newBase.trim()) return toast('请填写库 ID 和地址', 'err');
    setBusy(true);
    try {
      await sourcesApi.saveRemoteRepo({ id: newId.trim(), name: newName.trim() || newId.trim(), base: newBase.trim(), enabled: true });
      toast('来源库已添加');
      setShowAdd(false); setNewId(''); setNewName(''); setNewBase('');
      await refresh();
    } catch (err) { errorToast(err, '添加失败'); }
    finally { setBusy(false); }
  }

  const installedCount = index.reduce((n, r) => n + r.sources.filter((s) => s.installed).length, 0);
  const updateCount = index.reduce((n, r) => n + r.sources.filter((s) => s.hasUpdate).length, 0);

  return (
    <div className="remote-panel">
      <div className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <div style={{ flex: 1 }}>
          <b style={{ fontSize: 13 }}>来源库订阅（Venera 式，源可更新）</b>
          <div className="muted" style={{ fontSize: 11 }}>
            从来源库拉取最新漫画源；源站改版后点「更新全部」即可自动换用新脚本，无需等软件发版。
            {installedCount > 0 && ` 已安装 ${installedCount} 个源`}
            {updateCount > 0 && ` · ${updateCount} 个有更新`}
          </div>
        </div>
        <button className="btn sm ghost" onClick={() => void refresh()} disabled={busy}>刷新</button>
        <button className="btn sm primary" onClick={() => void doUpdateAll()} disabled={busy || !installedCount}>更新全部</button>
        <button className="btn sm ghost" onClick={() => setShowAdd((v) => !v)} disabled={busy}>+ 添加库</button>
      </div>
      {showAdd && (
        <div className="remote-add" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
          <input className="input" style={{ flex: 1, minWidth: 90 }} placeholder="库 ID" value={newId} onChange={(e) => setNewId(e.target.value)} />
          <input className="input" style={{ flex: 1, minWidth: 90 }} placeholder="名称" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <input className="input" style={{ flex: 2, minWidth: 180 }} placeholder="https://…/index.json 所在目录" value={newBase} onChange={(e) => setNewBase(e.target.value)} />
          <button className="btn sm primary" onClick={() => void doAddRepo()} disabled={busy}>保存</button>
        </div>
      )}
      <div className="remote-repos">
        {repos.map((repo) => {
          const r = index.find((x) => x.repoId === repo.id);
          const expanded = openRepo === repo.id;
          return (
            <div key={repo.id} className="remote-repo" style={{ marginBottom: 6 }}>
              <button className="remote-repo-head" onClick={() => setOpenRepo(expanded ? null : repo.id)}>
                <span>{expanded ? '▾' : '▸'} {repo.name}</span>
                <span className="muted" style={{ fontSize: 11 }}>
                  {r ? (r.ok ? `${r.sources.length} 个源` : '连接失败') : '未加载'}
                  {repo.id === 'venera-official' && ' · 官方'}
                </span>
              </button>
              {expanded && r && (
                <div className="remote-source-list">
                  {!r.ok && <div className="muted" style={{ fontSize: 11, padding: 6 }}>{r.error}</div>}
                  {r.sources.map((s) => (
                    <div key={s.localKey} className="remote-source-row">
                      <span style={{ flex: 1, fontSize: 12 }}>
                        {s.name} <span className="muted">v{s.version}</span>
                        {s.installed && <span className="remote-badge ok">已装{s.installedVersion && ` v${s.installedVersion}`}</span>}
                        {s.hasUpdate && <span className="remote-badge upd">有更新</span>}
                      </span>
                      {(!s.installed || s.hasUpdate) && (
                        <button className="btn sm ghost" disabled={busy} onClick={() => void doInstall(s)}>
                          {s.installed ? '更新' : '安装'}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------ 书源管理弹窗 ------------------------------ */
function SourceManager({
  list,
  onClose,
  onChanged,
}: {
  list: SourceInfo[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [rulesText, setRulesText] = useState(
    JSON.stringify(
      {
        search: { url: '/search?q={kw}', item: '.item', title: '.title@text', link: 'a@href', cover: 'img@src|data-src' },
        comic: { title: 'h1@text', cover: '.cover img@src|data-src', chapterItem: '.chapter a', chapterTitle: '@text', chapterLink: '@href' },
        chapter: { image: '.content img@src|data-src|data-original', nextPage: 'a:contains("下一页")@href' },
      },
      null,
      2,
    ),
  );
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const errorToast = useErrorToast();

  async function save() {
    let rules: Record<string, Record<string, string>>;
    try {
      rules = JSON.parse(rulesText);
    } catch {
      return toast('规则不是合法 JSON', 'err');
    }
    setBusy(true);
    try {
      await sourcesApi.save({ name, baseUrl, rules });
      toast('书源已保存');
      setName('');
      setBaseUrl('');
      onChanged();
    } catch (err) {
      errorToast(err, '保存失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="书源管理" icon={<Icon name="globe" />} onClose={onClose} width={640}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>关闭</button>
          <button className="btn primary" onClick={save} disabled={busy || !name.trim() || !baseUrl.trim()}>
            保存书源
          </button>
        </>
      }>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
        内置 JS 来源来自开源项目 Ciallo-Reader（MIT），随软件更新维护。
        你也可以添加自己的规则书源（选择器写法：<code>.thumb img@data-src</code> 取属性，<code>@text</code> 取文本，<code>|</code> 列多个兜底）。
      </p>
      <RemoteSourcePanel onChanged={onChanged} toast={toast} errorToast={errorToast} />
      <div className="field" style={{ marginBottom: 10 }}>
        <label>已加载的 JS 来源（{list.filter((s) => s.kind === 'js').length}）</label>
        <div style={{ maxHeight: 160, overflow: 'auto' }}>
          {list.filter((s) => s.kind === 'js').map((s) => (
            <div key={s.id} className="row" style={{ gap: 8, marginBottom: 4 }}>
              <span style={{ flex: 1, fontSize: 12 }}>
                {s.name} <span className="muted">（{(s.mediaType || 'comic') === 'novel' ? '小说' : '漫画'} · v{s.version || '-'}）</span>
                {s.remote && <span className="remote-badge" title="来自远程来源库，可一键更新">来源库</span>}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <div className="field" style={{ flex: 1 }}>
          <label>自定义书源名称</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：某漫画站" />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label>站点地址</label>
          <input className="input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://example.com" />
        </div>
      </div>
      <div className="field">
        <label>解析规则（JSON）</label>
        <textarea className="input" rows={12} value={rulesText} onChange={(e) => setRulesText(e.target.value)} style={{ fontFamily: 'monospace', fontSize: 12 }} />
      </div>
      {!!list.filter((s) => !s.builtin).length && (
        <div className="field">
          <label>自定义书源</label>
          {list
            .filter((s) => !s.builtin)
            .map((s) => (
              <div key={s.id} className="row" style={{ gap: 8, marginBottom: 6 }}>
                <span style={{ flex: 1 }}>{s.name} <span className="muted">（{s.baseUrl}）</span></span>
                <button
                  className="btn sm"
                  onClick={async () => {
                    try {
                      await sourcesApi.remove(s.id);
                      toast('已删除');
                      onChanged();
                    } catch (err) {
                      errorToast(err, '删除失败');
                    }
                  }}
                >
                  删除
                </button>
              </div>
            ))}
        </div>
      )}
    </Modal>
  );
}
