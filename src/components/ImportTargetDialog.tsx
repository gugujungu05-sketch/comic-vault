import { useEffect, useMemo, useState } from 'react';
import { Modal } from './Modal';
import { Icon } from './Icon';
import type { ComicSummary } from '../types';

/**
 * 在线源导入目标选择：勾选章节后，选择导入到书架的哪一本。
 * - 按源站标题自动预匹配书架中同名/相近的漫画（默认选中，方便检查）
 * - 也可切换到"新建漫画"（用源站标题）
 * - 章节清单只读展示，确认后由调用方执行导入
 */
export function ImportTargetDialog({
  sourceTitle,
  chapterTitles,
  comics,
  onConfirm,
  onClose,
}: {
  sourceTitle: string;
  chapterTitles: string[];
  comics: ComicSummary[];
  /** targetId=null 表示新建漫画 */
  onConfirm: (targetId: string | null) => void;
  onClose: () => void;
}) {
  const norm = (s: string) => String(s || '').replace(/[\s\u3000]+/g, '').toLowerCase();
  const srcNorm = norm(sourceTitle);
  // 预匹配：标题完全相等优先，其次包含关系
  const matched = useMemo(() => {
    if (!srcNorm) return null;
    const exact = comics.find((c) => norm(c.title) === srcNorm);
    if (exact) return exact;
    return comics.find((c) => {
      const n = norm(c.title);
      return n && (n.includes(srcNorm) || srcNorm.includes(n));
    }) || null;
  }, [comics, srcNorm]);

  const [mode, setMode] = useState<'existing' | 'new'>(matched ? 'existing' : 'new');
  const [selected, setSelected] = useState<string>(matched?.id || '');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (mode === 'existing' && matched && !selected) setSelected(matched.id);
  }, [matched, mode, selected]);

  const filtered = useMemo(() => {
    if (!query.trim()) return comics;
    const q = norm(query);
    return comics.filter((c) => norm(c.title).includes(q));
  }, [comics, query]);

  return (
    <Modal
      title="选择导入到书架"
      icon={<Icon name="download" size={18} />}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button
            className="btn primary"
            disabled={mode === 'existing' && !selected}
            onClick={() => onConfirm(mode === 'new' ? null : selected)}
          >
            <Icon name="download" size={15} />
            {mode === 'new' ? '新建并导入' : '导入到所选漫画'}
          </button>
        </>
      }
    >
      <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 10 }}>
        源站《{sourceTitle}》· 已选 {chapterTitles.length} 话。选择导入到书架的哪一本（已自动匹配同名，方便你检查）：
      </div>

      {/* 章节清单（只读） */}
      <details style={{ marginBottom: 12, border: '1px solid var(--border, #333)', borderRadius: 8, padding: 8 }}>
        <summary style={{ cursor: 'pointer', fontSize: 13 }}>查看选中章节（{chapterTitles.length} 话）</summary>
        <ol style={{ margin: '8px 0 0', paddingLeft: 20, fontSize: 12, lineHeight: 1.7, maxHeight: 160, overflow: 'auto' }}>
          {chapterTitles.map((t, i) => <li key={i}>{t || `第 ${i + 1} 话`}</li>)}
        </ol>
      </details>

      {/* 模式切换 */}
      <div className="row" style={{ gap: 8, marginBottom: 12 }}>
        <button className={`btn sm ${mode === 'existing' ? 'primary' : 'ghost'}`} onClick={() => setMode('existing')} disabled={!comics.length}>
          加入已有漫画
        </button>
        <button className={`btn sm ${mode === 'new' ? 'primary' : 'ghost'}`} onClick={() => setMode('new')}>
          新建漫画
        </button>
      </div>

      {mode === 'new' ? (
        <div style={{ padding: 12, background: 'var(--card, #1b1e24)', borderRadius: 8 }}>
          <div style={{ fontWeight: 700 }}>{sourceTitle}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>将以该标题新建一本漫画，再导入所选章节</div>
        </div>
      ) : (
        <>
          <input
            className="input"
            placeholder="搜索书架漫画…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: '100%', marginBottom: 8 }}
          />
          <div style={{ maxHeight: 260, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {filtered.map((c) => (
              <button
                key={c.id}
                className={`btn sm ${selected === c.id ? 'primary' : 'ghost'}`}
                style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                onClick={() => setSelected(c.id)}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.title}</span>
                {matched?.id === c.id && <span style={{ marginLeft: 6, fontSize: 11, opacity: 0.8 }}>· 推荐</span>}
              </button>
            ))}
            {!filtered.length && <div style={{ color: 'var(--muted)', fontSize: 13, padding: 12 }}>没有匹配的漫画，可切到「新建漫画」</div>}
          </div>
        </>
      )}
    </Modal>
  );
}
