import { useEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { translation } from '../lib/api';
import type { TranslateMeta, TranslateEdit } from '../types';

/**
 * 译后可视化编辑器（v120 重做）：
 * - 左侧「所见即所得」画布：显示当前译文图，每个文字框可【直接拖动】改位置；选中框高亮。
 * - 右侧属性面板：改文字、字号、字体（9 档）、字色、描边、特效字、渐变字、加粗/斜体/发光/竖排、保留原图。
 * - 保存时服务端基于消字底图秒级重渲染，不重跑识别/翻译（不花 token）。
 */

const FONTS: { id: TranslateEdit['fontType']; label: string }[] = [
  { id: 'sans', label: '黑体' },
  { id: 'serif', label: '宋体' },
  { id: 'hand', label: '楷体' },
  { id: 'round', label: '圆体' },
  { id: 'ming', label: '明朝' },
  { id: 'kai', label: '楷书' },
  { id: 'gothic', label: '日式黑体' },
  { id: 'mono', label: '等宽' },
  { id: 'decor', label: '装饰字' },
];
const EFFECTS: { id: NonNullable<TranslateEdit['effect']>; label: string }[] = [
  { id: 'none', label: '普通' },
  { id: 'sound', label: '拟声字' },
  { id: 'explosion', label: '爆炸字' },
  { id: 'speed', label: '速度字' },
  { id: 'outline', label: '描边空心字' },
];
const SWATCHES = ['#111111', '#ffffff', '#ff2d2d', '#ff7a00', '#ffe600', '#22c55e', '#16a6ff', '#7c3aed', '#ff4fa3', '#8b5cf6'];

function normFont(v: string | undefined): NonNullable<TranslateEdit['fontType']> {
  return FONTS.some((f) => f.id === v) ? (v as NonNullable<TranslateEdit['fontType']>) : 'sans';
}
function normEffect(v: string | undefined): NonNullable<TranslateEdit['effect']> {
  return EFFECTS.some((e) => e.id === v) ? (v as NonNullable<TranslateEdit['effect']>) : 'none';
}

export function TranslationEditor({
  transUrl,
  onClose,
  onSaved,
  absUrl,
  toast,
}: {
  transUrl: string;
  onClose: () => void;
  onSaved: (newUrl: string) => void;
  absUrl: (u: string) => string;
  toast: (msg: string, kind?: 'ok' | 'err') => void;
}) {
  const key = (() => {
    const m = /\/api\/translate\/image\/([a-f0-9-]+)\.png/i.exec(transUrl);
    return m ? m[1] : '';
  })();
  const [meta, setMeta] = useState<TranslateMeta | null>(null);
  const [edits, setEdits] = useState<TranslateEdit[]>([]);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [showBoxes, setShowBoxes] = useState(true);
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ i: number; startX: number; startY: number; dx: number; dy: number } | null>(null);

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
          color: r.color || '#111111',
          fontSizeOffset: 0,
          hide: !!r.keepOriginal,
          dx: 0, dy: 0,
          fontType: normFont(r.fontType),
          effect: normEffect(r.effect),
          gradient: r.gradient === 'linear' ? 'linear' : 'none',
          gradientColor: r.gradientColor || '',
          stroke: r.stroke || '',
          bold: !!r.bold,
          italic: !!r.italic,
          glow: !!r.glow,
          vertical: !!r.vertical,
        })));
        if (m.regions?.length) setSelected(0);
      })
      .catch((e) => { if (alive) setErr((e as Error)?.message || '读取译文数据失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [key]);

  function patch(i: number, v: Partial<TranslateEdit>) {
    setEdits((prev) => prev.map((e, j) => (j === i ? { ...e, ...v } : e)));
  }

  /** 画布内拖动框：像素位移换算回原图坐标（scale = 容器宽 / 原图宽） */
  function onBoxPointerDown(e: React.PointerEvent, i: number) {
    e.preventDefault();
    e.stopPropagation();
    setSelected(i);
    const el = canvasRef.current;
    if (!el || !meta) return;
    dragRef.current = { i, startX: e.clientX, startY: e.clientY, dx: edits[i]?.dx || 0, dy: edits[i]?.dy || 0 };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onBoxPointerMove(e: React.PointerEvent) {
    const d = dragRef.current;
    const el = canvasRef.current;
    if (!d || !el || !meta) return;
    const scale = el.clientWidth / meta.w;
    const ndx = Math.round(d.dx + (e.clientX - d.startX) / scale);
    const ndy = Math.round(d.dy + (e.clientY - d.startY) / scale);
    patch(d.i, { dx: ndx, dy: ndy });
  }
  function onBoxPointerUp() { dragRef.current = null; }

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

  const cur = edits[selected];
  const curRegion = meta?.regions?.[selected];
  const imgUrl = absUrl(transUrl);

  return (
    <Modal title="编辑本页译文" icon={<Icon name="edit" size={16} />} onClose={onClose} width={980}
      footer={
        <div className="row" style={{ gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <button className="btn ghost sm" onClick={() => { setEdits((meta?.regions || []).map((r: TranslateMeta['regions'][number]) => ({
            translation: r.translation, color: r.color || '#111111', fontSizeOffset: 0, hide: !!r.keepOriginal,
            dx: 0, dy: 0, fontType: normFont(r.fontType), effect: normEffect(r.effect),
            gradient: r.gradient === 'linear' ? 'linear' : 'none', gradientColor: r.gradientColor || '',
            stroke: r.stroke || '', bold: !!r.bold, italic: !!r.italic, glow: !!r.glow, vertical: !!r.vertical,
          }))); toast('已还原全部改动'); }}>还原全部</button>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn ghost" onClick={onClose}>取消</button>
            <button className="btn primary" onClick={save} disabled={saving || !meta}>
              {saving ? '渲染中…' : '保存并重新排版'}
            </button>
          </div>
        </div>
      }>
      {loading && <div className="muted">正在读取本页文字框…</div>}
      {err && <div style={{ color: 'var(--danger, #e5484d)' }}>{err}</div>}
      {meta && (
        <div className="trans-editor-layout">
          {/* 左：可视化画布 */}
          <div className="trans-editor-stage">
            <div className="trans-editor-toolbar">
              <label className="muted sm-text" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} />
                显示文字框
              </label>
              <span className="muted sm-text">拖动框调整位置 · 点框选中编辑</span>
            </div>
            <div className="trans-editor-canvas" ref={canvasRef}>
              <img src={imgUrl} alt="译文预览" draggable={false} />
              {showBoxes && meta.regions.map((r, i) => {
                const e = edits[i];
                if (e?.hide) return null;
                const left = ((r.x1 + (e?.dx || 0)) / meta.w) * 100;
                const top = ((r.y1 + (e?.dy || 0)) / meta.h) * 100;
                const w = ((r.x2 - r.x1) / meta.w) * 100;
                const h = ((r.y2 - r.y1) / meta.h) * 100;
                return (
                  <div key={i}
                    className={`trans-box${selected === i ? ' selected' : ''}`}
                    style={{ left: `${left}%`, top: `${top}%`, width: `${w}%`, height: `${h}%` }}
                    onPointerDown={(ev) => onBoxPointerDown(ev, i)}
                    onPointerMove={onBoxPointerMove}
                    onPointerUp={onBoxPointerUp}
                    onPointerCancel={onBoxPointerUp}>
                    <span className="trans-box-idx">{i + 1}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 右：属性面板 */}
          <div className="trans-editor-props">
            <div className="trans-props-head">
              <strong>文字框 {selected + 1} / {meta.regions.length}</strong>
              <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                {meta.regions.map((_, i) => (
                  <button key={i} className={`trans-idx-btn${selected === i ? ' active' : ''}`} onClick={() => setSelected(i)}>{i + 1}</button>
                ))}
              </div>
            </div>
            {cur && curRegion && (
              <div className="trans-props-body">
                <label className="ck"><input type="checkbox" checked={!!cur.hide} onChange={(e) => patch(selected, { hide: e.target.checked })} /> 保留原图（不翻译此框）</label>

                <div className="prop-field">
                  <span className="prop-label">原文</span>
                  <div className="prop-original" title={curRegion.original}>{curRegion.original || '—'}</div>
                </div>
                <div className="prop-field">
                  <span className="prop-label">译文</span>
                  <textarea className="input" value={cur.translation ?? ''} onChange={(e) => patch(selected, { translation: e.target.value, hide: false })}
                    placeholder="输入译文" rows={2} style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical' }} />
                </div>

                <div className="prop-field">
                  <span className="prop-label">字号 <b>{cur.fontSizeOffset ?? 0}</b></span>
                  <input type="range" min={-20} max={30} value={cur.fontSizeOffset ?? 0}
                    onChange={(e) => patch(selected, { fontSizeOffset: Number(e.target.value) })} style={{ width: '100%' }} />
                </div>

                <div className="prop-field">
                  <span className="prop-label">位置微调（像素）</span>
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn sm ghost" onClick={() => patch(selected, { dx: (cur.dx || 0) - 2 })} title="左移">←</button>
                    <button className="btn sm ghost" onClick={() => patch(selected, { dx: (cur.dx || 0) + 2 })} title="右移">→</button>
                    <button className="btn sm ghost" onClick={() => patch(selected, { dy: (cur.dy || 0) - 2 })} title="上移">↑</button>
                    <button className="btn sm ghost" onClick={() => patch(selected, { dy: (cur.dy || 0) + 2 })} title="下移">↓</button>
                    <button className="btn sm ghost" onClick={() => patch(selected, { dx: 0, dy: 0 })} title="复位">复位</button>
                    <span className="muted sm-text">{cur.dx || 0}, {cur.dy || 0}</span>
                  </div>
                </div>

                <div className="prop-field">
                  <span className="prop-label">字体</span>
                  <select className="input" value={cur.fontType || 'sans'} onChange={(e) => patch(selected, { fontType: e.target.value as TranslateEdit['fontType'] })} style={{ width: '100%' }}>
                    {FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                  </select>
                </div>

                <div className="prop-field">
                  <span className="prop-label">特效字</span>
                  <select className="input" value={cur.effect || 'none'} onChange={(e) => patch(selected, { effect: e.target.value as TranslateEdit['effect'] })} style={{ width: '100%' }}>
                    {EFFECTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                  </select>
                </div>

                <div className="prop-field">
                  <span className="prop-label">文字颜色</span>
                  <div className="swatches">
                    {SWATCHES.map((c) => (
                      <button key={c} className={`swatch${(cur.color || '') === c ? ' active' : ''}`} style={{ background: c }}
                        title={c} onClick={() => patch(selected, { color: c })} />
                    ))}
                    <input type="color" value={/^#[0-9a-f]{6}$/i.test(cur.color || '') ? cur.color : '#111111'}
                      onChange={(e) => patch(selected, { color: e.target.value })} title="自定义颜色"
                      style={{ width: 26, height: 26, padding: 0, border: 'none', background: 'none' }} />
                  </div>
                </div>

                <div className="prop-field">
                  <span className="prop-label">描边颜色</span>
                  <div className="row" style={{ gap: 6 }}>
                    <input type="color" value={/^#[0-9a-f]{6}$/i.test(cur.stroke || '') ? cur.stroke : '#000000'}
                      onChange={(e) => patch(selected, { stroke: e.target.value })} style={{ width: 30, height: 26, padding: 0, border: 'none', background: 'none' }} />
                    <button className="btn sm ghost" onClick={() => patch(selected, { stroke: '' })}>无描边</button>
                    <span className="muted sm-text">{cur.stroke || '无'}</span>
                  </div>
                </div>

                <div className="prop-field">
                  <label className="ck"><input type="checkbox" checked={cur.gradient === 'linear'} onChange={(e) => patch(selected, { gradient: e.target.checked ? 'linear' : 'none' })} /> 渐变字</label>
                  {cur.gradient === 'linear' && (
                    <div className="row" style={{ gap: 6, marginTop: 6 }}>
                      <input type="color" value={/^#[0-9a-f]{6}$/i.test(cur.gradientColor || '') ? cur.gradientColor : '#ff7a00'}
                        onChange={(e) => patch(selected, { gradientColor: e.target.value })} style={{ width: 30, height: 26, padding: 0, border: 'none', background: 'none' }} />
                      <span className="muted sm-text">另一端颜色（主色取文字颜色）</span>
                    </div>
                  )}
                </div>

                <div className="prop-field">
                  <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                    <label className="ck"><input type="checkbox" checked={!!cur.bold} onChange={(e) => patch(selected, { bold: e.target.checked })} /> 加粗</label>
                    <label className="ck"><input type="checkbox" checked={!!cur.italic} onChange={(e) => patch(selected, { italic: e.target.checked })} /> 斜体</label>
                    <label className="ck"><input type="checkbox" checked={!!cur.glow} onChange={(e) => patch(selected, { glow: e.target.checked })} /> 发光</label>
                    <label className="ck"><input type="checkbox" checked={!!cur.vertical} onChange={(e) => patch(selected, { vertical: e.target.checked })} /> 竖排</label>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
