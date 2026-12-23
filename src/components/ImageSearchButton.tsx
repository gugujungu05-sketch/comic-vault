import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { imageSearch, mediaUrl, type ImageSearchResult } from '../lib/api';
import { useErrorToast } from './Toasts';

interface Props {
  /** 选中识别出的关键词后回调（检索页填入并搜索 / 在线来源页跨源搜索） */
  onPick: (query: string) => void;
  /** 书架封面相似命中时可直接打开书 */
  onOpenComic?: (comicId: string) => void;
  /** 按钮文案 */
  label?: string;
  compact?: boolean;
}

const ENGINE_LABELS: Record<string, string> = {
  localOcr: '本地 OCR',
  shelf: '书架相似',
  saucenao: 'SauceNAO',
  tracemoe: 'trace.moe',
  vision: '视觉识别',
};

export function ImageSearchButton({ onPick, onOpenComic, label = '以图搜图', compact = false }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImageSearchResult | null>(null);
  const [preview, setPreview] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const toast = useErrorToast();
  const seqRef = useRef(0);

  const run = useCallback(async (file: File | Blob) => {
    if (!/^image\//.test(file.type) && !(file instanceof File && /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name))) {
      toast('请选择图片文件（JPG / PNG / WebP）');
      return;
    }
    const seq = ++seqRef.current;
    setBusy(true);
    setResult(null);
    setPreview(URL.createObjectURL(file));
    try {
      const r = await imageSearch.recognize(file);
      if (seq !== seqRef.current) return;
      setResult(r);
    } catch (e) {
      if (seq === seqRef.current) toast((e as Error)?.message || '图片识别失败');
    } finally {
      if (seq === seqRef.current) setBusy(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items || []).find((x) => x.type.startsWith('image/'));
      const f = item?.getAsFile();
      if (f) { e.preventDefault(); void run(f); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, run]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const pick = (q: string) => {
    onPick(q);
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        className={`image-search-trigger ${compact ? 'compact' : ''}`}
        onClick={() => setOpen(true)}
        title="上传封面或漫画截图，自动识别作品名并搜索（支持粘贴 / 拖拽 / 拍照）"
      >
        <Icon name="image" size={compact ? 14 : 15} /> {label}
      </button>
      {open && (
        <div className="imgsearch-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="imgsearch-modal" role="dialog" aria-label="以图搜图">
            <div className="imgsearch-head">
              <h3><Icon name="image" size={17} /> 图片识别搜索</h3>
              <button type="button" className="btn sm ghost" onClick={() => setOpen(false)}>关闭</button>
            </div>
            <p className="muted imgsearch-desc">
              上传封面、书架截图或漫画内页，并行调用本地 OCR、书架相似封面、SauceNAO、trace.moe 与视觉识别，自动映射中文译名。支持 <kbd>Ctrl+V</kbd> 粘贴、拖拽或手机拍照。
            </p>

            <div
              className={`imgsearch-drop ${dragOver ? 'over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault(); setDragOver(false);
                const f = e.dataTransfer.files?.[0];
                if (f) void run(f);
              }}
            >
              {preview ? <img src={preview} alt="待识别图片" /> : <div className="imgsearch-placeholder"><Icon name="image" size={34} /><span>点击选择图片，或把图片拖到这里</span></div>}
            </div>

            <div className="imgsearch-actions">
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => fileRef.current?.click()}>
                <Icon name="upload" size={13} /> 选择图片
              </button>
              <button type="button" className="btn sm" disabled={busy} onClick={() => camRef.current?.click()}>
                拍照识别
              </button>
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void run(f); e.target.value = ''; }} />
              <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void run(f); e.target.value = ''; }} />
              {busy && <span className="imgsearch-working"><Icon name="search" size={13} /> 多引擎识别中…</span>}
              {result && !busy && <span className="muted" style={{ marginLeft: 'auto', fontSize: 12 }}>耗时 {(result.elapsedMs / 1000).toFixed(1)}s{result.cached ? ' · 缓存' : ''}</span>}
            </div>

            {busy && (
              <div className="imgsearch-engines">
                {Object.keys(ENGINE_LABELS).map((k) => <span className="imgsearch-engine" key={k}>{ENGINE_LABELS[k]} · 运行中</span>)}
              </div>
            )}

            {result && !busy && (
              <div className="imgsearch-results">
                <div className="imgsearch-engines">
                  {Object.entries(result.engines).map(([k, v]) => (
                    <span className={`imgsearch-engine ${v.ok ? 'ok' : 'fail'}`} key={k} title={v.error || `${v.count} 条结果`}>
                      {ENGINE_LABELS[k] || k} {v.ok ? `${v.count} 条 / ${(v.ms / 1000).toFixed(1)}s` : '跳过'}
                    </span>
                  ))}
                </div>

                {!!result.hits.length && (
                  <div className="imgsearch-block">
                    <div className="imgsearch-block-title">书架相似命中（{result.hits.length}）</div>
                    <div className="imgsearch-shelf-list">
                      {result.hits.map((h) => (
                        <button type="button" key={h.comicId} className="imgsearch-shelf-item"
                          onClick={() => { if (onOpenComic) { onOpenComic(h.comicId); setOpen(false); } else pick(h.title); }}>
                          {(h.coverDataUrl || h.cover) && <img src={h.coverDataUrl || mediaUrl(`/api/files/${h.comicId}/_cover/${h.cover}`)} alt="" />}
                          <span className="imgsearch-shelf-name">{h.title}</span>
                          <small>{Math.round(h.similarity * 100)}%</small>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!!result.candidates.length && (
                  <div className="imgsearch-block">
                    <div className="imgsearch-block-title">识别候选 · 点击立即搜索（{result.candidates.length}）</div>
                    <div className="imgsearch-candidates">
                      {result.candidates.map((c, i) => (
                        <button type="button" key={`${c.query}-${i}`} className="imgsearch-candidate" onClick={() => pick(c.query)}
                          title={`${c.label} · 置信度 ${Math.round(c.confidence * 100)}%`}>
                          <span className="imgsearch-cand-q">{c.query}</span>
                          <small>{c.label}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!!result.ocrText && (
                  <div className="imgsearch-block">
                    <div className="imgsearch-block-title">OCR 原文</div>
                    <div className="imgsearch-ocr" onClick={() => pick(result.ocrText)} title="点击用整段文字搜索">{result.ocrText}</div>
                  </div>
                )}

                {!result.candidates.length && !result.hits.length && (
                  <div className="muted">没有识别到可用文字，试试更清晰的封面或截图，或者换一张图。</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
