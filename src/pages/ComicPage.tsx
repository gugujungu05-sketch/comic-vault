import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, subscriptions } from '../lib/api';
import type { Chapter, Comic, Page } from '../types';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { ImportDialog } from '../components/ImportDialog';
import { ExportDialog } from '../components/ExportDialog';
import { ShareDialog } from '../components/ShareDialog';
import { PageEditor } from '../components/PageEditor';
import { useErrorToast, useToast } from '../components/Toasts';
import { copyText, formatDate } from '../lib/util';
import { loadComicSnapshot, saveComicSnapshot } from '../lib/offlineStore';
import { useSession } from '../lib/session';
import {
  jobsFromComic, chapterTranslatedCount, subscribeTranslations,
} from '../lib/translateStore';
import { pretranslate } from '../lib/pretranslate';

export function ComicPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const errorToast = useErrorToast();
  const [comic, setComic] = useState<Comic | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState<string[] | null>(null);
  const [sharing, setSharing] = useState(false);
  const [folderImport, setFolderImport] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingPage, setEditingPage] = useState<{ chapter: Chapter; page: Page } | null>(null);
  const [fixing, setFixing] = useState(false);
  const [undoInfo, setUndoInfo] = useState<Record<string, number>>({});
  const [addingToChapter, setAddingToChapter] = useState<string | null>(null);
  // 译文缓存变化计数：详情页显示每章「已译 x/y」，预翻译完成时自动刷新
  const [, setTransRev] = useState(0);
  useEffect(() => subscribeTranslations(() => setTransRev((n) => n + 1)), []);
  // 章节多选合并模式 + 漫画级「撤销合并」剩余步数
  const [selChMode, setSelChMode] = useState(false);
  const [selCh, setSelCh] = useState<Record<string, boolean>>({});
  const [mergeUndoN, setMergeUndoN] = useState(0);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const addPagesRef = useMemo(() => ({ current: null as HTMLInputElement | null }), []);
  const { user } = useSession();
  const isOwner = !!user && (comic?.ownerId === user.id || comic?.createdBy === user.id);
  const canWrite = !!user && (isOwner || comic?.scope === 'community');

  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  async function load() {
    if (!id) return;
    try {
      const c = await api.get(id);
      if (!mountedRef.current) return;
      setComic(c);
      saveComicSnapshot(c);
      // 详情主体（封面/章节列表/观看按钮）立即显示。
      // 「撤销」按钮状态属于次要信息：改为后台异步加载，绝不能阻塞首屏——
      // 以前把每章 undoStatus 串在 Promise.all 里再 setLoading(false)，章节一多
      // （例：253 章小说）任一请求经公网网关超时/限流，详情页就一直停在转圈「空白」。
      setLoading(false);
      void (async () => {
        const info: Record<string, number> = {};
        const chs = c.chapters || [];
        // 限制并发，避免一次性打爆网关导致大面积超时。
        const CONC = 8;
        let cursor = 0;
        const workers = Array.from({ length: Math.min(CONC, Math.max(chs.length, 1)) }, async () => {
          for (;;) {
            const cur = cursor++;
            if (cur >= chs.length) break;
            const ch = chs[cur];
            try { info[ch.id] = (await api.undoStatus(c.id, ch.id)).canUndo; } catch { info[ch.id] = 0; }
          }
        });
        await Promise.all(workers);
        if (!mountedRef.current) return;
        setUndoInfo(info);
        try {
          const n = (await api.mergeUndoStatus(c.id)).canUndo;
          if (mountedRef.current) setMergeUndoN(n);
        } catch { /* 失败不影响主流程 */ }
      })();
    } catch (err) {
      if (!mountedRef.current) return;
      setLoading(false);
      const snap = await loadComicSnapshot(id);
      if (snap) {
        setComic(snap);
        toast('离线模式：显示本地书籍详情');
      } else {
        errorToast(err, '加载失败');
      }
    }
  }

  useEffect(() => {
    load();
  }, [id]);

  const chapterMap = useMemo(() => {
    const map = new Map<string, Chapter>();
    comic?.chapters.forEach((c) => map.set(c.id, c));
    return map;
  }, [comic]);

  // v120：统计每话首图 URL 出现次数，用于识别「被误抓进每话的整本书封面」
  const chapterFirstCount = useMemo(() => {
    const cnt = new Map<string, number>();
    comic?.chapters.forEach((ch) => {
      const p = ch.pages[0];
      const src = p?.thumbUrl || p?.url;
      if (src) cnt.set(src, (cnt.get(src) || 0) + 1);
    });
    return cnt;
  }, [comic]);

  if (loading) {
    return (
      <main className="page">
        <div className="empty">
          <Icon name="spinner" size={26} className="spin" />
        </div>
      </main>
    );
  }

  if (!comic) {
    return (
      <main className="page">
        <div className="empty">
          <h3>漫画不存在</h3>
          <button className="btn" onClick={() => navigate('/')}>
            返回书架
          </button>
        </div>
      </main>
    );
  }

  const progressChapter = comic.progress ? chapterMap.get(comic.progress.chapterId) : null;

  /** 在详情页发起「预翻译本章」——后台翻译，进度见全局浮窗，不必进阅读器 */
  function pretranslateOne(ch: Chapter) {
    if (!comic) return;
    if (comic.kind === 'novel') { toast('小说是文字，无需翻译'); return; }
    const jobs = jobsFromComic(comic, [ch.id]);
    if (!jobs.length) { toast('本章已全部预翻译'); return; }
    const added = pretranslate.enqueue(jobs);
    if (added) toast(`已加入预翻译队列：${ch.title} ${added} 页（进度见右下角）`);
  }

  /** 预翻译全书：把所有未翻译页排队，离开页面也继续跑 */
  function pretranslateAll() {
    if (!comic) return;
    if (comic.kind === 'novel') { toast('小说是文字，无需翻译'); return; }
    const jobs = jobsFromComic(comic);
    if (!jobs.length) { toast('全书已全部预翻译'); return; }
    const added = pretranslate.enqueue(jobs);
    if (added) toast(`已加入预翻译队列：全书 ${added} 页（进度见右下角）`);
  }

  async function moveChapter(index: number, delta: number) {
    if (!comic) return;
    const order = comic.chapters.map((c) => c.id);
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    const next = await api.reorderChapters(comic.id, order).catch((err) => {
      errorToast(err);
      return null;
    });
    if (next) setComic({ ...comic, chapters: next.map((c) => ({ ...c, pages: chapterMap.get(c.id)?.pages || c.pages })) });
    else await load();
  }

  async function removeChapter(chapterId: string) {
    if (!comic) return;
    if (!confirm('删除该话及其所有页面？此操作不可撤销。')) return;
    try {
      const next = await api.deleteChapter(comic.id, chapterId);
      setComic({ ...comic, chapters: next });
      toast('已删除');
    } catch (err) {
      errorToast(err);
    }
  }

  async function addChapter() {
    if (!comic) return;
    const title = prompt('新章节标题', `第 ${comic.chapters.length + 1} 话`);
    if (!title) return;
    const next = await api.addChapter(comic.id, { title, number: comic.chapters.length + 1 });
    setComic({ ...comic, chapters: next });
  }

  async function renameChapter(ch: Chapter) {
    const title = prompt('章节标题', ch.title);
    if (!title || !comic) return;
    const next = await api.updateChapter(comic.id, ch.id, { title });
    setComic({ ...comic, chapters: next.map((c) => ({ ...c, pages: chapterMap.get(c.id)?.pages || c.pages })) });
  }

  async function uploadCover(file: File) {
    if (!comic) return;
    try {
      const res = await api.uploadCover(comic.id, file, file.name);
      setComic({ ...comic, coverUrl: res.coverUrl, coverPageId: null });
      toast('封面已更新');
    } catch (err) {
      errorToast(err);
    }
  }

  async function setCoverFromPage(chapterId: string, pageId: string) {
    if (!comic) return;
    try {
      await api.setCoverPage(comic.id, chapterId, pageId);
      await load();
      toast('已设为封面');
    } catch (err) {
      errorToast(err);
    }
  }

  async function deletePickedPages(chapterId: string) {
    if (!comic) return;
    const ids = Object.keys(picked).filter((k) => picked[k]);
    if (!ids.length) return;
    if (!confirm(`删除选中的 ${ids.length} 页？`)) return;
    try {
      for (const pageId of ids) await api.deletePage(comic.id, chapterId, pageId);
      setPicked({});
      await load();
      toast('已删除');
    } catch (err) {
      errorToast(err);
    }
  }

  async function splitWidePages(ch: Chapter) {
    if (!comic) return;
    const wide = ch.pages.filter((p) => p.wide);
    if (!wide.length) {
      toast(`《${ch.title}》里没有检测到跨页（宽 > 高）的页面`);
      return;
    }
    if (!confirm(`识别到 ${wide.length} 张跨页大图，将把它们各自拆成左右两页。继续？`)) return;
    setFixing(true);
    try {
      const res = await api.splitPages(comic.id, ch.id, { rtl: comic.direction === 'rtl' });
      await load();
      toast(`已拆分 ${res.split} 张跨页`);
    } catch (err) {
      errorToast(err, '拆分失败');
    } finally {
      setFixing(false);
    }
  }

  async function mergePickedPages(ch: Chapter) {
    if (!comic) return;
    const ids = Object.keys(picked).filter((k) => picked[k]);
    if (ids.length < 2) {
      toast('请先选择至少 2 页（按顺序两两合并）');
      return;
    }
    if (!confirm(`将按顺序把选中的 ${ids.length} 页两两合并成跨页图。继续？`)) return;
    setFixing(true);
    try {
      const res = await api.mergePages(comic.id, ch.id, { pageIds: ids, rtl: comic.direction === 'rtl' });
      setPicked({});
      await load();
      toast(`已合并出 ${res.merged} 张跨页`);
    } catch (err) {
      errorToast(err, '合并失败');
    } finally {
      setFixing(false);
    }
  }

  /** 页序调整：单页上移/下移、按名称重排、倒序（调用服务端 reorder 即时保存） */
  async function applyPageOrder(chapterId: string, order: string[]) {
    if (!comic) return;
    try {
      await api.reorderPages(comic.id, chapterId, order);
      await load();
    } catch (err) {
      errorToast(err, '保存页序失败');
    }
  }

  /** 撤销该话最近一次页面编辑（上传/删除/排序/移动/合并/拆分/旋转裁剪） */
  async function undoChapterEdit(ch: Chapter) {
    if (!comic) return;
    setFixing(true);
    try {
      const res = await api.undoPageEdit(comic.id, ch.id);
      await load();
      toast(res.remaining > 0 ? `已撤销「${res.label || '上一步'}」，还可撤销 ${res.remaining} 步` : `已撤销「${res.label || '上一步'}」`);
    } catch (err) {
      errorToast(err, '撤销失败');
    } finally {
      setFixing(false);
    }
  }

  /** 往现有章节继续加页：选择图片后上传到该话末尾 */
  async function addPagesToChapter(ch: Chapter, files: FileList | null) {
    if (!comic || !files || !files.length) return;
    const list = Array.from(files).map((f) => ({ name: f.name, blob: f }));
    setFixing(true);
    try {
      await api.uploadPages(comic.id, ch.id, list, ch.pages.length);
      await load();
      toast(`已追加 ${list.length} 页到《${ch.title}》`);
    } catch (err) {
      errorToast(err, '加页失败');
    } finally {
      setFixing(false);
      setAddingToChapter(null);
    }
  }

  /** 章节合并：把勾选的章节按列表顺序合并进第一章（小说拼正文 / 漫画拼页面） */
  async function mergeSelectedChapters() {
    if (!comic) return;
    const ids = comic.chapters.filter((c) => selCh[c.id]).map((c) => c.id);
    if (ids.length < 2) {
      toast('请先勾选至少 2 个章节（按列表顺序合并）');
      return;
    }
    const first = comic.chapters.find((c) => c.id === ids[0])!;
    const title = prompt(`合并后的章节标题（留空保留「${first.title}」）`, first.title);
    if (title === null) return;
    if (!confirm(`将把选中的 ${ids.length} 个章节按顺序合并进「${first.title}」，其余章节从目录移除；合并后可一键撤销。继续？`)) return;
    setFixing(true);
    try {
      const res = await api.mergeChapters(comic.id, ids, title.trim() || undefined);
      setSelCh({});
      setSelChMode(false);
      await load();
      toast(`已合并 ${res.merged} 个章节`);
    } catch (err) {
      errorToast(err, '合并章节失败');
    } finally {
      setFixing(false);
    }
  }

  /** 撤销最近一次章节合并：整本目录与内容恢复到合并前 */
  async function undoLastChapterMerge() {
    if (!comic) return;
    if (!confirm('撤销最近一次章节合并？目录与内容会恢复到合并前的状态。')) return;
    setFixing(true);
    try {
      const res = await api.undoChapterMerge(comic.id);
      setSelCh({});
      await load();
      toast(res.ok ? `已撤销合并${res.label ? `（${res.label}）` : ''}` : '没有可撤销的合并');
    } catch (err) {
      errorToast(err, '撤销合并失败');
    } finally {
      setFixing(false);
    }
  }

  async function movePage(ch: Chapter, idx: number, dir: -1 | 1) {
    const to = idx + dir;
    if (to < 0 || to >= ch.pages.length) return;
    const ids = ch.pages.map((p) => p.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(to, 0, moved);
    await applyPageOrder(ch.id, ids);
  }

  async function sortPages(ch: Chapter, by: 'name' | 'reverse') {
    const pages = ch.pages.slice();
    if (by === 'name') pages.sort((a, b) => String(a.name || a.file).localeCompare(String(b.name || b.file), 'zh-CN', { numeric: true }));
    else pages.reverse();
    await applyPageOrder(ch.id, pages.map((p) => p.id));
    toast(by === 'name' ? '已按名称重排' : '已倒序');
  }

  async function movePickedPages(fromChapterId: string) {    if (!comic) return;
    const ids = Object.keys(picked).filter((k) => picked[k]);
    if (!ids.length) return;
    const target = prompt('移动到哪一话？请输入章节标题', comic.chapters.find((c) => c.id !== fromChapterId)?.title || '');
    if (!target) return;
    const targetChapter = comic.chapters.find((c) => c.title === target);
    if (!targetChapter) {
      errorToast(new Error('找不到该章节'));
      return;
    }
    try {
      const res = await api.movePages(comic.id, fromChapterId, ids, targetChapter.id);
      setPicked({});
      await load();
      toast(`已移动 ${res.moved} 页`);
    } catch (err) {
      errorToast(err);
    }
  }

  return (
    <main className="page">
      <input
        ref={(el) => { addPagesRef.current = el; }}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const target = addingToChapter;
          const ch = comic?.chapters.find((c) => c.id === target);
          if (ch) void addPagesToChapter(ch, e.target.files);
          e.target.value = '';
        }}
      />
      <div className="row" style={{ marginBottom: 12 }}>
        <button className="btn sm ghost" onClick={() => navigate('/')}>
          <Icon name="left" size={14} /> 返回书架
        </button>
      </div>

      <div className="detail-hero anim-fade-up">
        <div className="hero-cover">
          {comic.coverUrl ? <img src={comic.coverUrl} alt={comic.title} onError={(e) => { e.currentTarget.style.display = 'none'; e.currentTarget.parentElement?.classList.add('cover-fallback'); }} /> : <div className="cover-empty"><Icon name="book" size={30} /></div>}
          {canWrite && (
            <div className="row" style={{ marginTop: 8 }}>
              <label className="btn sm" style={{ cursor: 'pointer' }}>
                <Icon name="image" size={14} /> 换封面
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => e.target.files?.[0] && uploadCover(e.target.files[0])}
                />
              </label>
            </div>
          )}
        </div>

        <div>
          <div className="row">
            <h1 className="page-title" style={{ marginRight: 8 }}>{comic.title}</h1>
            {canWrite && (
              <button className="btn icon ghost" onClick={() => setEditing(true)} title="编辑信息">
                <Icon name="edit" />
              </button>
            )}
            <button
              className={`btn icon ghost ${comic.favorite ? 'on' : ''}`}
              onClick={async () => {
                const next = !comic.favorite;
                setComic({ ...comic, favorite: next });
                await api.update(comic.id, { favorite: next }).catch(() => {});
              }}
              title="收藏"
              style={{ color: comic.favorite ? 'var(--warn)' : undefined }}
            >
              <Icon name="star" size={16} fill={comic.favorite ? 'currentColor' : 'none'} />
            </button>
          </div>

          <div className="card-meta" style={{ marginTop: 6 }}>
            <span>{comic.author || '未知作者'}</span>
            {comic.artist && <span>绘者 {comic.artist}</span>}
            {comic.publisher && <span>{comic.publisher}</span>}
            {comic.year ? <span>{comic.year} 年</span> : null}
            {comic.rating ? <span>评分 {comic.rating}</span> : null}
            {comic.ageRating && <span>分级 {comic.ageRating}</span>}
            <span>{comic.chapterCount} 话</span>
            <span>{comic.pageCount} 页</span>
            <span>{comic.direction === 'rtl' ? '日漫顺序 RTL' : '左起 LTR'}</span>
            <span>
              {comic.status === 'completed' ? '已完结' : comic.status === 'hiatus' ? '暂停更新' : '连载中'}
            </span>
            <span>更新于 {formatDate(comic.updatedAt)}</span>
          </div>

          {!!comic.tags.length && (
            <div className="row" style={{ marginTop: 10 }}>
              {comic.tags.map((t) => (
                <span className="chip" key={t}>
                  <Icon name="tag" size={12} /> {t}
                </span>
              ))}
            </div>
          )}

          {comic.description && (
            <p style={{ color: 'var(--muted)', marginTop: 10, whiteSpace: 'pre-wrap' }}>{comic.description}</p>
          )}

          {progressChapter && (
            <div style={{ marginTop: 10, fontSize: 13, color: 'var(--muted)' }}>
              上次读到：<b>{progressChapter.title}</b> 第 {comic.progress!.pageIndex + 1} 页
            </div>
          )}

          <div className="toolbar">
            <button className="btn primary" onClick={() => navigate(`/read/${comic.id}`)}>
              <Icon name="play" size={16} /> {progressChapter ? '继续阅读' : '开始阅读'}
            </button>
            {/* v130 检查更新：像 venera 一样检查书源是否有新章节；能自动导入就导入，不能则提示手动更新 */}
            <button className="btn" disabled={checkingUpdates}
              onClick={async () => {
                if (!comic) return;
                setCheckingUpdates(true);
                try {
                  const r = await subscriptions.checkComicUpdates(comic.id);
                  if (!r.hasSubscription) { toast(r.message || '这本书还没有更新订阅'); return; }
                  if (r.fresh) {
                    const go = confirm(`发现 ${r.fresh} 话新章节${r.freshTitles?.length ? '：' + r.freshTitles.join('、') : ''}\n立即导入更新？`);
                    if (go) {
                      const imp = await subscriptions.importComicUpdates(comic.id);
                      if (imp.imported) { toast(`已更新 ${imp.imported} 话`); await load(); }
                      else toast('没有可导入的新章节');
                    }
                  } else {
                    toast('已是最新，没有新章节');
                  }
                } catch (err) {
                  errorToast(err);
                } finally {
                  setCheckingUpdates(false);
                }
              }}
              title="检查书源是否有新章节：自动更新失败时可在此手动更新">
              <Icon name="refresh" size={16} /> {checkingUpdates ? '检查中…' : '检查更新'}
            </button>
            {comic.kind !== 'novel' && (
              <button className="btn" onClick={pretranslateAll}
                title="后台把全书生肉页翻译成中文，进度见右下角，翻译完进阅读器直接看译文">
                <Icon name="globe" size={16} /> 预翻译全书
              </button>
            )}
            {canWrite && (
              <>
                <button className="btn" onClick={() => setImporting(true)}>
                  <Icon name="upload" size={16} /> 导入并分话
                </button>
                <button className="btn" onClick={() => setExporting([])}>
                  <Icon name="download" size={16} /> 保存到本地
                </button>
                <button className="btn" onClick={() => setSharing(true)}>
                  <Icon name="share" size={16} /> 分享
                </button>
                <button className="btn ghost" onClick={() => setFolderImport(true)}>
                  <Icon name="folder" size={16} /> 从服务器目录导入
                </button>
                <button
                  className="btn ghost"
                  onClick={async () => {
                    try {
                      const copy = await api.duplicate(comic.id);
                      toast('已创建副本');
                      navigate(`/comic/${copy.id}`);
                    } catch (err) {
                      errorToast(err, '创建副本失败');
                    }
                  }}
                >
                  <Icon name="copy" size={16} /> 创建副本
                </button>
              </>
            )}
            {isOwner && (
              <button className="btn danger ghost" onClick={() => setConfirmDelete(true)}>
                <Icon name="trash" size={16} /> 删除
              </button>
            )}
          </div>
        </div>
      </div>

      {comic && <AccessPanel comic={comic} isOwner={isOwner} onChanged={load} />}

      <div className="row" style={{ margin: '18px 0 10px', flexWrap: 'wrap', gap: 6 }}>
        <h2 style={{ fontSize: 17, margin: 0 }}>章节（{comic.chapters.length}）</h2>
        <div className="row" style={{ marginLeft: 'auto', flexWrap: 'wrap', gap: 6 }}>
          {canWrite && selChMode ? (
            <>
              <button className="btn sm primary" onClick={mergeSelectedChapters} disabled={fixing}>
                <Icon name="copy" size={14} /> 合并选中（{comic.chapters.filter((c) => selCh[c.id]).length}）
              </button>
              <button className="btn sm" onClick={() => setSelCh(Object.fromEntries(comic.chapters.map((c) => [c.id, true])))}>
                全选
              </button>
              <button className="btn sm ghost" onClick={() => { setSelChMode(false); setSelCh({}); }}>
                取消
              </button>
            </>
          ) : (
            <>
              {canWrite && (
                <>
                  {comic.chapters.length > 1 && (
                    <button className="btn sm" onClick={() => { setSelChMode(true); setSelCh({}); }} title="把多个章节按顺序合并为一章">
                      <Icon name="copy" size={14} /> 合并章节
                    </button>
                  )}
                  {mergeUndoN > 0 && (
                    <button className="btn sm ghost" onClick={undoLastChapterMerge} disabled={fixing} title="恢复到最近一次合并前">
                      撤销合并（{mergeUndoN}）
                    </button>
                  )}
                  <button className="btn sm ghost" onClick={async () => {
                    if (!comic || !confirm('清理所有 0 页 / 无正文的空章节？有内容的章节不会受影响。')) return;
                    setFixing(true);
                    try {
                      const r = await api.cleanEmptyChapters(comic.id);
                      await load();
                      toast(r.removed ? `已清理 ${r.removed} 个空章节` : '没有空章节需要清理');
                    } catch (err) { errorToast(err, '清理失败'); }
                    finally { setFixing(false); }
                  }} disabled={fixing} title="删除导入失败留下的空话">
                    <Icon name="trash" size={14} /> 清理空章
                  </button>
                  <button className="btn sm" onClick={addChapter}>
                    <Icon name="plus" size={14} /> 新建空章节
                  </button>
                  <button className="btn sm" onClick={() => setImporting(true)}>
                    <Icon name="upload" size={14} /> 导入图片
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>

      <div className="chapter-list">
        {comic.chapters.map((ch, i) => {
          // v120：章节封面修复。部分书源（如 rawkuma）把作品封面误抓进每话第一页，
          // 导致每话缩略图都是整本书封面。若某张首图在「多话」中重复出现，判定为封面误抓，
          // 改用该话第二页做缩略图；单话出现的首图正常保留。
          const first = ch.pages[0];
          const firstSrc = first?.thumbUrl || first?.url;
          const dupFirst = firstSrc && (chapterFirstCount.get(firstSrc) || 0) > 1;
          const thumb = dupFirst ? (ch.pages[1] || first) : first;
          const open = expanded === ch.id;
          return (
            <div key={ch.id}>
              <div className={`chapter-item${selChMode && selCh[ch.id] ? ' sel' : ''}`}
                style={selChMode ? { cursor: 'pointer' } : undefined}
                onClick={selChMode ? () => setSelCh({ ...selCh, [ch.id]: !selCh[ch.id] }) : undefined}
              >
                {selChMode && (
                  <input
                    type="checkbox"
                    className="ch-check"
                    checked={!!selCh[ch.id]}
                    onChange={(e) => setSelCh({ ...selCh, [ch.id]: e.target.checked })}
                    onClick={(e) => e.stopPropagation()}
                  />
                )}
                <div className="chapter-thumb">
                  {thumb && <img src={thumb.thumbUrl || thumb.url} alt="" loading="lazy" />}
                </div>
                <div className="chapter-main">
                  <div className="chapter-title">
                    {ch.title}
                    {comic.progress?.chapterId === ch.id && <span className="badge accent">在读</span>}
                  </div>
                  <div className="chapter-sub">
                    {comic.kind === 'novel' ? '文字章节' : `${ch.pages.length} 页`}{ch.uploadedByName ? ` · 由 ${ch.uploadedByName} 上传` : ''}
                    {comic.kind !== 'novel' && (() => {
                      const done = chapterTranslatedCount(comic.id, comic.title, ch);
                      return done > 0 ? <span className="badge accent" style={{ marginLeft: 8 }}>已译 {done}/{ch.pages.length}</span> : null;
                    })()}
                  </div>
                </div>
                {!selChMode && (
                <div className="row">
                  {comic.kind !== 'novel' && (
                    <button className="btn sm ghost" onClick={() => pretranslateOne(ch)} title="后台预翻译本章（生肉→中文），进度见右下角">
                      <Icon name="globe" size={14} />
                    </button>
                  )}
                  <button className="btn sm" onClick={() => navigate(`/read/${comic.id}?chapter=${ch.id}`)}>
                    <Icon name="play" size={14} />
                  </button>
                  {comic.kind !== 'novel' && (
                    <button className="btn sm ghost" onClick={() => setExpanded(open ? null : ch.id)} title="管理页面">
                      <Icon name={open ? 'up' : 'down'} size={14} />
                    </button>
                  )}
                  {canWrite && (
                    <>
                      <button className="btn sm ghost" onClick={() => renameChapter(ch)} title="重命名">
                        <Icon name="edit" size={14} />
                      </button>
                      <button className="btn sm ghost" onClick={() => moveChapter(i, -1)} disabled={i === 0} title="上移">
                        <Icon name="up" size={14} />
                      </button>
                      <button
                        className="btn sm ghost"
                        onClick={() => moveChapter(i, 1)}
                        disabled={i === comic.chapters.length - 1}
                        title="下移"
                      >
                        <Icon name="down" size={14} />
                      </button>
                      <button className="btn sm ghost" onClick={() => setExporting([ch.id])} title="导出该话">
                        <Icon name="download" size={14} />
                      </button>
                      {(!ch.uploadedBy || ch.uploadedBy === user?.id) && (
                        <button className="btn sm ghost" onClick={() => removeChapter(ch.id)} title="删除自己上传的这一话">
                          <Icon name="trash" size={14} />
                        </button>
                      )}
                    </>
                  )}
                </div>
                )}
              </div>

              {open && (
                <div style={{ padding: '10px 10px 14px', border: '1px solid var(--border)', borderTop: 'none', borderRadius: '0 0 10px 10px', background: 'var(--bg-soft)' }}>
                  {ch.pages.length === 0 ? (
                    <div style={{ color: 'var(--muted)', fontSize: 13 }}>该章节还没有页面，点击「导入图片」添加。</div>
                  ) : (
                    <>
                      <div className="row" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                        <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                          已选 {Object.values(picked).filter(Boolean).length} 页
                        </span>
                        <button className="btn sm" onClick={() => deletePickedPages(ch.id)}>
                          <Icon name="trash" size={13} /> 删除选中
                        </button>
                        <button className="btn sm" onClick={() => movePickedPages(ch.id)}>
                          <Icon name="right" size={13} /> 移动到其它话
                        </button>
                        <button className="btn sm" onClick={() => mergePickedPages(ch)} disabled={fixing}>
                          <Icon name="image" size={13} /> 合并选中为跨页
                        </button>
                        <button
                          className="btn sm ghost"
                          onClick={() => setPicked(Object.fromEntries(ch.pages.map((p) => [p.id, true])))}
                        >
                          全选
                        </button>
                        <button className="btn sm ghost" onClick={() => setPicked({})}>
                          取消选择
                        </button>
                        <span style={{ width: 8 }} />
                        <button className="btn sm primary" onClick={() => splitWidePages(ch)} disabled={fixing}>
                          <Icon name="grid" size={13} /> 拆分跨页
                          {ch.pages.filter((p) => p.wide).length ? `（${ch.pages.filter((p) => p.wide).length}）` : ''}
                        </button>
                        <span style={{ width: 8 }} />
                        <button className="btn sm ghost" onClick={() => sortPages(ch, 'name')} title="按文件名自然排序">
                          按名称排序
                        </button>
                        <button className="btn sm ghost" onClick={() => sortPages(ch, 'reverse')} title="整话倒序">
                          倒序
                        </button>
                        <span style={{ width: 8 }} />
                        <button
                          className="btn sm"
                          disabled={fixing}
                          onClick={() => { setAddingToChapter(ch.id); addPagesRef.current?.click(); }}
                          title="选择图片追加到这一话"
                        >
                          <Icon name="plus" size={13} /> 继续加页
                        </button>
                        <button
                          className="btn sm ghost"
                          disabled={fixing || !undoInfo[ch.id]}
                          onClick={() => undoChapterEdit(ch)}
                          title={undoInfo[ch.id] ? `可撤销 ${undoInfo[ch.id]} 步` : '暂无可撤销的操作'}
                        >
                          <Icon name="left" size={13} /> 撤销
                          {undoInfo[ch.id] ? `（${undoInfo[ch.id]}）` : ''}
                        </button>
                        {Object.keys(picked).filter((k) => picked[k]).length === 1 && (
                          <button
                            className="btn sm"
                            onClick={() => {
                              const pid = Object.keys(picked).find((k) => picked[k])!;
                              const pg = ch.pages.find((p) => p.id === pid);
                              if (pg) setEditingPage({ chapter: ch, page: pg });
                            }}
                          >
                            <Icon name="edit" size={13} /> 编辑该页
                          </button>
                        )}
                      </div>
                      {ch.pages.some((p) => p.wide) && (
                        <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
                          带「跨页」标记的页面是宽幅大图，双页阅读时会独占一屏；也可以用「拆分跨页」切成两张。
                        </div>
                      )}
                      <div className="thumb-grid">
                        {ch.pages.map((p, idx) => (
                          <button
                            key={p.id}
                            className={picked[p.id] ? 'active' : ''}
                            onClick={() => setPicked({ ...picked, [p.id]: !picked[p.id] })}
                            onDoubleClick={() => setCoverFromPage(ch.id, p.id)}
                            title="单击选择，双击设为封面；左右键调整页序"
                          >
                            <img src={p.thumbUrl || p.url} alt="" loading="lazy" />
                            <span className="n">{idx + 1}</span>
                            {p.wide && <span className="wide-tag">跨页</span>}
                            <span className="page-move">
                              <span role="button" title="前移一页" onClick={(e) => { e.stopPropagation(); movePage(ch, idx, -1); }}
                                style={{ opacity: idx === 0 ? 0.3 : 1 }}>↑</span>
                              <span role="button" title="后移一页" onClick={(e) => { e.stopPropagation(); movePage(ch, idx, 1); }}
                                style={{ opacity: idx === ch.pages.length - 1 ? 0.3 : 1 }}>↓</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {comic.chapters.length === 0 && (
          <div className="empty">
            <Icon name="folder" size={28} />
            <h3>还没有章节</h3>
            <div>导入图片后会自动按规则分成一话一话</div>
          </div>
        )}
      </div>

      {editing && (
        <EditMetaDialog
          comic={comic}
          onClose={() => setEditing(false)}
          onSaved={(c) => {
            setComic({ ...comic, ...c });
            setEditing(false);
          }}
        />
      )}
      {importing && (
        <ImportDialog
          comicId={comic.id}
          onClose={() => setImporting(false)}
          onDone={() => {
            setImporting(false);
            load();
          }}
        />
      )}
      {exporting && (
        <ExportDialog
          comicId={comic.id}
          comicTitle={comic.title}
          chapters={comic.chapters}
          initialSelected={exporting}
          isNovel={comic.kind === 'novel'}
          onClose={() => setExporting(null)}
        />
      )}
      {sharing && (
        <ShareDialog
          comic={comic}
          chapters={comic.chapters}
          onClose={() => setSharing(false)}
          onChanged={(share) => setComic({ ...comic, share })}
        />
      )}
      {folderImport && (
        <FolderImportDialog
          comicId={comic.id}
          onClose={() => setFolderImport(false)}
          onDone={() => {
            setFolderImport(false);
            load();
            toast('导入完成');
          }}
        />
      )}
      {editingPage && (
        <PageEditor
          comicId={comic.id}
          chapter={editingPage.chapter}
          page={editingPage.page}
          direction={comic.direction}
          onClose={() => setEditingPage(null)}
          onDone={() => {
            setEditingPage(null);
            setPicked({});
            load();
          }}
        />
      )}
      {confirmDelete && (
        <Modal
          title="删除漫画"
          onClose={() => setConfirmDelete(false)}
          width={420}
          footer={
            <>
              <button className="btn ghost" onClick={() => setConfirmDelete(false)}>
                取消
              </button>
              <button
                className="btn danger"
                onClick={async () => {
                  await api.remove(comic.id);
                  toast('已删除');
                  navigate('/');
                }}
              >
                确认删除
              </button>
            </>
          }
        >
          <div>将删除《{comic.title}》的全部章节与图片文件，此操作不可撤销。</div>
        </Modal>
      )}
    </main>
  );
}

function EditMetaDialog({
  comic,
  onClose,
  onSaved,
}: {
  comic: Comic;
  onClose: () => void;
  onSaved: (c: Partial<Comic>) => void;
}) {
  const [form, setForm] = useState({
    title: comic.title,
    author: comic.author,
    artist: comic.artist,
    description: comic.description,
    tags: comic.tags.join(', '),
    status: comic.status,
    direction: comic.direction,
    language: comic.language,
    publisher: comic.publisher || '',
    year: comic.year ? String(comic.year) : '',
    rating: comic.rating ? String(comic.rating) : '',
    ageRating: comic.ageRating || '',
  });
  const [busy, setBusy] = useState(false);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState('');
  const errorToast = useErrorToast();

  async function save() {
    setBusy(true);
    try {
      /* 先上传新封面，再保存文字信息：两步都成功才算编辑完成 */
      if (coverFile) await api.uploadCover(comic.id, coverFile, coverFile.name);
      const updated = await api.update(comic.id, {
        title: form.title,
        author: form.author,
        artist: form.artist,
        description: form.description,
        tags: form.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
        status: form.status,
        direction: form.direction,
        language: form.language,
        publisher: form.publisher.trim(),
        year: Number(form.year) || null,
        rating: Number(form.rating) || null,
        ageRating: form.ageRating.trim(),
      });
      onSaved(updated);
    } catch (err) {
      errorToast(err, '保存失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="编辑漫画信息"
      icon={<Icon name="edit" />}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            保存
          </button>
        </>
      }
    >
      <div className="field">
        <label>封面</label>
        <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {coverPreview || comic.coverUrl ? (
            <img src={coverPreview || comic.coverUrl || undefined} alt="封面" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} style={{ width: 64, height: 88, objectFit: 'cover', borderRadius: 6 }} />
          ) : (
            <div style={{ width: 64, height: 88, borderRadius: 6, background: 'var(--panel-2, #1b2130)', display: 'grid', placeItems: 'center', fontSize: 26 }}>📖</div>
          )}
          <label className="btn sm" style={{ cursor: 'pointer' }}>
            ＋ 更换封面
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setCoverFile(f);
                setCoverPreview(URL.createObjectURL(f));
                e.target.value = '';
              }}
            />
          </label>
          <span style={{ color: 'var(--muted)', fontSize: 12 }}>
            {coverFile ? `已选择：${coverFile.name}（保存时上传）` : '支持 JPG / PNG / WebP，不更换请留空'}
          </span>
        </div>
      </div>
      <div className="field">
        <label>标题</label>
        <input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
      </div>
      <div className="grid-2">
        <div className="field">
          <label>作者</label>
          <input className="input" value={form.author} onChange={(e) => setForm({ ...form, author: e.target.value })} />
        </div>
        <div className="field">
          <label>绘者</label>
          <input className="input" value={form.artist} onChange={(e) => setForm({ ...form, artist: e.target.value })} />
        </div>
        <div className="field">
          <label>连载状态</label>
          <select className="select" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as Comic['status'] })}>
            <option value="ongoing">连载中</option>
            <option value="completed">已完结</option>
            <option value="hiatus">暂停更新</option>
          </select>
        </div>
        <div className="field">
          <label>阅读方向</label>
          <select
            className="select"
            value={form.direction}
            onChange={(e) => setForm({ ...form, direction: e.target.value as 'ltr' | 'rtl' })}
          >
            <option value="ltr">从左往右 LTR</option>
            <option value="rtl">从右往左 RTL</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label>标签（逗号分隔）</label>
        <input className="input" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
      </div>
      <div className="grid-2">
        <div className="field">
          <label>出版社</label>
          <input className="input" value={form.publisher} onChange={(e) => setForm({ ...form, publisher: e.target.value })} />
        </div>
        <div className="field">
          <label>发行年份</label>
          <input className="input" type="number" value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} />
        </div>
        <div className="field">
          <label>评分（0-5）</label>
          <input className="input" type="number" step="0.5" value={form.rating} onChange={(e) => setForm({ ...form, rating: e.target.value })} />
        </div>
        <div className="field">
          <label>年龄分级</label>
          <input className="input" placeholder="如 Teen / Mature" value={form.ageRating} onChange={(e) => setForm({ ...form, ageRating: e.target.value })} />
        </div>
      </div>
      <div className="field">
        <label>简介</label>
        <textarea className="textarea" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </div>
    </Modal>
  );
}

function FolderImportDialog({
  comicId,
  onClose,
  onDone,
}: {
  comicId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [dir, setDir] = useState('');
  const [mode, setMode] = useState<'folder' | 'flat'>('folder');
  const [per, setPer] = useState(30);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const errorToast = useErrorToast();

  async function run() {
    setBusy(true);
    try {
      const res = await api.importFolder({ dir, mode, pagesPerChapter: per, comicId });
      toast(`已导入 ${res.chapters.length} 话`);
      onDone();
    } catch (err) {
      errorToast(err, '导入失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="从服务器目录导入"
      icon={<Icon name="folder" />}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={run} disabled={busy || !dir}>
            {busy ? '导入中…' : '开始导入'}
          </button>
        </>
      }
    >
      <div style={{ color: 'var(--muted)', fontSize: 12 }}>
        直接读取运行 ComicVault 的机器上的目录，无需上传，适合一次导入几十 GB 的本地漫画。
      </div>
      <div className="field">
        <label>目录绝对路径</label>
        <input className="input" placeholder="/home/user/manga/某部作品" value={dir} onChange={(e) => setDir(e.target.value)} />
      </div>
      <div className="grid-2">
        <div className="field">
          <label>分话方式</label>
          <select className="select" value={mode} onChange={(e) => setMode(e.target.value as 'folder' | 'flat')}>
            <option value="folder">每个子目录一话</option>
            <option value="flat">平铺后按页数切分</option>
          </select>
        </div>
        {mode === 'flat' && (
          <div className="field">
            <label>每话页数</label>
            <input className="input" type="number" value={per} onChange={(e) => setPer(Number(e.target.value) || 30)} />
          </div>
        )}
      </div>
      <button
        className="btn sm ghost"
        onClick={() => {
          copyText(dir);
          toast('已复制路径模板');
        }}
      >
        <Icon name="copy" size={14} /> 复制当前路径
      </button>
    </Modal>
  );
}

/** 可见性、下载权限、发布到公共书库（仅创建者可改） */
function AccessPanel({ comic, isOwner, onChanged }: {
  comic: Comic;
  isOwner: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const errorToast = useErrorToast();
  const navigate = useNavigate();
  const community = comic.scope === 'community';

  async function patch(body: Record<string, unknown>) {
    try {
      await api.update(comic.id, body as never);
      toast('已更新');
      onChanged();
    } catch (err) {
      errorToast(err, '更新失败');
    }
  }

  if (!isOwner) {
    return (
      <div className="access-panel">
        <Icon name="globe" size={17} />
        <div>
          <b>{comic.ownerName || '某位用户'}</b> 创建 · {community ? '公共书库（大家可协作补全）' : '公开漫画'}
          <div className="muted sm-text">只有上传者本人能删除自己添加的话、名字、标签与封面</div>
        </div>
        {community && (
          <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => navigate('/community')}>
            去公共书库协作
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="access-panel owner">
      <div className="row wrap" style={{ gap: 12 }}>
        <b className="row" style={{ gap: 6 }}><Icon name="lock" size={15} /> 可见性与权限</b>
        <label className="row" style={{ gap: 6 }}>
          <span className="muted sm-text">可见性</span>
          <select
            className="select" style={{ width: 170 }}
            disabled={community}
            value={community ? 'public' : comic.visibility || 'private'}
            onChange={(e) => patch({ visibility: e.target.value })}
          >
            <option value="private">私密（仅自己 + 分享链接）</option>
            <option value="public">公开（所有人可见）</option>
          </select>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={comic.allowDownload !== false} onChange={(e) => patch({ allowDownload: e.target.checked })} />
          允许下载
        </label>
        <button
          className="btn sm"
          onClick={() => patch(community
            ? { scope: 'personal' }
            : { scope: 'community', visibility: 'public' })}
        >
          {community ? '从公共书库撤回' : '发布到公共书库'}
        </button>
        {community && <button className="btn sm ghost" onClick={() => navigate('/community')}>协作编辑</button>}
      </div>
      <div className="muted sm-text" style={{ marginTop: 8 }}>
        私密漫画通过分享链接也能直接打开；关闭下载后，公开访问与分享访问都不能下载。
      </div>
    </div>
  );
}
