import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import type { Comic } from '../types';
import { ReaderView } from '../components/ReaderView';
import { NovelReader } from '../components/NovelReader';
import { ExportDialog } from '../components/ExportDialog';
import { Icon } from '../components/Icon';
import { useErrorToast } from '../components/Toasts';
import { loadComicSnapshot, saveComicSnapshot } from '../lib/offlineStore';

export function ReaderPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const errorToast = useErrorToast();
  const [comic, setComic] = useState<Comic | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    api
      .get(id)
      .then((c) => {
        if (!alive) return;
        setComic(c);
        saveComicSnapshot(c);
      })
      .catch(async (err) => {
        const snap = await loadComicSnapshot(id);
        if (snap && alive) setComic(snap);
        else if (alive) {
          errorToast(err, '加载失败');
          navigate('/');
        }
      });
    return () => { alive = false; };
  }, [id]);

  if (!comic) {
    return (
      <div className="reader">
        <div className="empty" style={{ margin: 'auto', color: '#aaa' }}>
          <Icon name="spinner" size={26} className="spin" />
        </div>
      </div>
    );
  }

  // 小说走独立阅读器：上下滑动、目录跳转、进度定位、字体/背景调节
  if (comic.kind === 'novel') {
    const nChapter = params.get('chapter') || comic.progress?.chapterId || comic.chapters[0]?.id;
    const nRatio = nChapter === comic.progress?.chapterId
      ? Math.min(1, (comic.progress?.pageIndex ?? 0) / 1000) : 0;
    return (
      <NovelReader
        comic={comic}
        initialChapterId={nChapter}
        initialRatio={nRatio}
        onProgress={(chapterId, pageIndex) => {
          api.setProgress(comic.id, chapterId, pageIndex).catch(() => {});
        }}
        onExit={() => navigate(`/comic/${comic.id}`)}
      />
    );
  }

  const startChapter = params.get('chapter') || comic.progress?.chapterId || comic.chapters[0]?.id;
  const startPage = Number(params.get('page') || (startChapter === comic.progress?.chapterId ? comic.progress?.pageIndex ?? 0 : 0));

  return (
    <>
      <ReaderView
        title={comic.title}
        chapters={comic.chapters}
        direction={comic.direction}
        initialChapterId={startChapter}
        initialPageIndex={startPage}
        comicId={comic.id}
        onPagesChanged={(updated) =>
          setComic((prev) =>
            prev
              ? { ...prev, chapters: prev.chapters.map((c) => (c.id === updated.id ? updated : c)) }
              : prev,
          )
        }
        onProgress={(chapterId, pageIndex) => {
          api.setProgress(comic.id, chapterId, pageIndex).catch(() => {});
        }}
        onExit={() => navigate(`/comic/${comic.id}`)}
        onOpenDetail={() => navigate(`/comic/${comic.id}`)}
        headerExtra={
          <button className="btn sm ghost" onClick={() => setExporting(true)} title="保存到本地">
            <Icon name="download" size={15} /> 导出
          </button>
        }
      />
      {exporting && (
        <ExportDialog
          comicId={comic.id}
          comicTitle={comic.title}
          chapters={comic.chapters}
          onClose={() => setExporting(false)}
        />
      )}
    </>
  );
}
