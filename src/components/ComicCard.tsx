import { Link } from 'react-router-dom';
import { Icon } from './Icon';
import CoverImage from './CoverImage';
import { coverThumbUrl } from '../lib/util';
import type { ComicSummary } from '../types';

export function ComicCard({
  comic,
  index,
  onToggleFavorite,
  onShare,
  selecting = false,
  selected = false,
  onToggleSelect,
}: {
  comic: ComicSummary;
  index: number;
  onToggleFavorite: (id: string, next: boolean) => void;
  onShare: (comic: ComicSummary) => void;
  selecting?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
}) {
  const isNovel = comic.kind === 'novel';
  const progressPct =
    comic.progress && comic.pageCount ? Math.round(((comic.progress.pageIndex + 1) / comic.pageCount) * 100) : 0;

  // 卡片主体（封面 + 标题）。选择模式下包在普通 div 里、整卡点击都用于勾选，
  // 不再用 <Link>，否则点书会直接跳详情（用户反馈「碰到书就点开书了」）。
  const main = (
    <>
      <div className="cover">
        {isNovel ? (
          // 小说用独立「书籍」样式：书脊 + 书名 + 作者排版，不套漫画的逐页封面
          <div className="novel-cover-art" title={comic.title}>
            {comic.coverUrl && <img className="novel-cover-bg" src={coverThumbUrl(comic.coverUrl)} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} />}
            <div className="novel-cover-spine" />
            <div className="novel-cover-text">
              <span className="novel-cover-kicker">小 说</span>
              <span className="novel-cover-title">{comic.title}</span>
              <span className="novel-cover-rule" />
              <span className="novel-cover-author">{comic.author || '佚名'}</span>
            </div>
          </div>
        ) : (
          <CoverImage src={coverThumbUrl(comic.coverUrl) || undefined} title={comic.title} />
        )}
        <div className="cover-badge">
          <span className="badge">{comic.chapterCount} 章</span>
          {isNovel && <span className="badge novel">小说</span>}
          {comic.share?.enabled && <span className="badge accent">分享中</span>}
          {comic.status === 'completed' && <span className="badge ok">完结</span>}
        </div>
        {!selecting && (
          <button
            className={`card-fav ${comic.favorite ? 'on' : ''}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onToggleFavorite(comic.id, !comic.favorite);
            }}
            aria-label="收藏"
          >
            <Icon name="star" size={14} fill={comic.favorite ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>
      <div className="card-body">
        <div className="card-title">{comic.title}</div>
        <div className="card-meta">
          <span>{isNovel ? `${comic.chapterCount} 章` : `${comic.pageCount} 页`}</span>
          {comic.author && <span>{comic.author}</span>}
          {!isNovel && comic.direction === 'rtl' && <span>日漫顺序</span>}
        </div>
        {progressPct > 0 && (
          <div className="progress-mini" title={`已读 ${progressPct}%`}>
            <i style={{ width: `${Math.min(100, progressPct)}%` }} />
          </div>
        )}
      </div>
    </>
  );

  return (
    <div
      className={`comic-card ${isNovel ? 'is-novel' : ''} ${selecting ? 'selecting' : ''} ${selected ? 'selected' : ''}`}
      style={{ animationDelay: `${Math.min(index, 20) * 30}ms` }}
      onClick={() => { if (selecting) onToggleSelect?.(comic.id); }}
    >
      {selecting && (
        <button
          className={`card-check ${selected ? 'on' : ''}`}
          onClick={(e) => { e.stopPropagation(); onToggleSelect?.(comic.id); }}
          aria-label="选择"
        >
          {selected && <Icon name="check" size={14} />}
        </button>
      )}
      {selecting ? (
        <div style={{ display: 'block' }}>{main}</div>
      ) : (
        <Link to={`/comic/${comic.id}`} style={{ display: 'block' }}>{main}</Link>
      )}
      {!selecting && (
        <div style={{ position: 'absolute', right: 8, bottom: 10, display: 'flex', gap: 6 }}>
          <Link className="btn sm" to={`/read/${comic.id}`} title="开始阅读">
            <Icon name="play" size={14} />
          </Link>
          <button
            className="btn sm"
            onClick={(e) => { e.stopPropagation(); onShare(comic); }}
            title="分享"
          >
            <Icon name="share" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
