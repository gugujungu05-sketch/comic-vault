import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { translation } from '../lib/api';
import type { TranslateMeta, TranslateEdit } from '../types';

/**
 * v114 译后编辑：AI 翻译「参差不齐」，人工微调是最终兜底。
 * 列出本页每个原文→译文框，可直接改译文、字色、字号、隐藏某框；
 * 保存时服务端基于消字底图秒级重渲染，不重跑识别/翻译（不花 token）。
 */
export function TranslationEditor({
  transUrl,
  onClose,
  onSaved,
  absUrl,
  toast,
}: {
  /** 当前译文图 URL（形如 /api/translate/image/<key>.png） */
  transUrl: string;
  onClose: () => void;
  onSaved: (newUrl: string) => void;
  /** 把相对接口路径补全为后端绝对地址（与阅读器其它译文地址一致） */
  absUrl: (u: string) => string;
  toast: (msg: string, kind?: 'ok' | 'err') => void;
}) {
  const key = (() => {
    const m = /\/api\/translate\/image\/([a-f0-9-]+)\.png/i.exec(transUrl);
    return m ? m[1] : '';
  })();
  const [meta, setMeta] = useState<TranslateMeta | null>(null);
  const [edits, setEdits] = useState<TranslateEdit[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    if (!key) {
      setErr('此译文没有可编辑数据，请点「重翻」后再编辑');
      setLoading(false);
      return;
    }
    translation.meta(key)
      .then((m) => {
        if (!alive) return;
        setMeta(m);
        setEdits((m.regions || []).map((r) => ({
          translation: r.translation,
          color: r.color || '',
          fontSizeOffset: 0,
          hide: !!r.keepOriginal,
        })));
      })
      .catch((e) => { if (alive) setErr((e as Error)?.message || '读取译文数据失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [key]);

  function patch(i: number, v: Partial<TranslateEdit>) {
    setEdits((prev) => prev.map((e, j) => (j === i ? { ...e, ...v } : e)));
  }

  async function save() {
    if (!meta) return;
    setSaving(true);
    try {
      const r = await translation.edit(key, edits);
      onSaved(absUrl(r.url));
      toast('译文已更新');
      onClose();
    } catch (e) {
      toast('保存失败：' + (e as Error)?.message, 'err');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="编辑本页译文" icon={<Icon name="edit" size={16} />} onClose={onClose} width={720}
      footer={
        <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={save} disabled={saving || !meta}>
            {saving ? '渲染中…' : '保存并重新排版'}
          </button>
        </div>
      }>
      {loading && <div className="muted">正在读取本页文字框…</div>}
      {err && <div style={{ color: 'var(--danger, #e5484d)' }}>{err}</div>}
      {meta && (
        <>
          <p className="muted sm-text" style={{ marginTop: 0 }}>
            共 {meta.regions.length} 处文字。改完点「保存并重新排版」即时生效（不会重新调用翻译，不额外扣费）。
            灰色的是保留原图的美术字/名牌，如需强制翻译可取消「保留原图」并填写译文。
          </p>
          <div style={{ display: 'grid', gap: 10 }}>
            {meta.regions.map((r, i) => (
              <div key={i} className="trans-edit-row" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
                <div className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                    <input type="checkbox" checked={!!edits[i]?.hide} onChange={(e) => patch(i, { hide: e.target.checked })} />
                    保留原图
                  </label>
                  <span className="muted sm-text" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    title={r.original}>原文：{r.original || '—'}</span>
                  <span className="muted" style={{ fontSize: 11 }}>#{i + 1}</span>
                </div>
                <input
                  className="input"
                  value={edits[i]?.translation ?? ''}
                  onChange={(e) => patch(i, { translation: e.target.value, hide: false })}
                  placeholder="输入译文"
                  style={{ width: '100%', boxSizing: 'border-box' }}
                />
                <div className="row" style={{ gap: 8, marginTop: 6, alignItems: 'center' }}>
                  <span className="muted sm-text">字色</span>
                  <input type="color" value={edits[i]?.color || '#111111'} onChange={(e) => patch(i, { color: e.target.value })}
                    style={{ width: 34, height: 26, padding: 0, border: 'none', background: 'none' }} />
                  <span className="muted sm-text" style={{ marginLeft: 8 }}>字号</span>
                  <input type="range" min={-16} max={24} value={edits[i]?.fontSizeOffset ?? 0}
                    onChange={(e) => patch(i, { fontSizeOffset: Number(e.target.value) })} style={{ flex: 1 }} />
                  <span className="muted" style={{ fontSize: 11, minWidth: 26 }}>{edits[i]?.fontSizeOffset ?? 0}</span>
                  {(r.vertical || r.effect !== 'none') && (
                    <span className="muted sm-text">{r.vertical ? '竖排' : ''} {r.effect !== 'none' ? r.effect : ''}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}
