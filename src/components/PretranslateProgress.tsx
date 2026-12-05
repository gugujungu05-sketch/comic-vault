import { useEffect, useState } from 'react';
import { pretranslate, type PretranslateState } from '../lib/pretranslate';
import { Icon } from './Icon';

/**
 * 全局预翻译进度浮窗：任何页面（书架 / 详情 / 阅读器）都能看到后台翻译进度。
 * 用户点详情页「预翻译全书」后离开页面，任务继续跑，进度依旧可见，可随时取消。
 */
export function PretranslateProgress() {
  const [state, setState] = useState<PretranslateState>(() => pretranslate.getState());
  const [hidden, setHidden] = useState(false);

  useEffect(() => pretranslate.subscribe(setState), []);

  // 新一轮任务开始时自动展开浮窗
  useEffect(() => {
    if (state.running && state.total > 0) setHidden(false);
  }, [state.running, state.total]);

  const active = state.running || state.done > 0 || state.failed > 0;
  if (!active || hidden) return null;

  const finished = state.done + state.failed;
  const total = state.total || 1;
  const pct = Math.min(100, Math.round((finished / total) * 100));

  return (
    <div className={`pretranslate-float${state.running ? ' running' : ''}`} role="status" aria-live="polite">
      <div className="pt-head">
        <span className="pt-title">
          <Icon name={state.running ? 'spinner' : 'check'} size={15} className={state.running ? 'spin' : ''} />
          {state.running ? 'AI 预翻译进行中' : state.canceled ? '预翻译已取消' : '预翻译完成'}
        </span>
        <button className="pt-close" title="关闭浮窗" onClick={() => setHidden(true)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {!!state.comicTitle && <div className="pt-comic" title={state.comicTitle}>{state.comicTitle}</div>}
      <div className="pt-bar"><span style={{ width: `${pct}%` }} /></div>
      <div className="pt-meta">
        <span>{finished} / {state.total} 页 · {pct}%</span>
        {state.failed > 0 && <span className="pt-fail">失败 {state.failed}</span>}
      </div>
      {state.currentLabel && <div className="pt-current">{state.currentLabel}</div>}
      <div className="pt-actions">
        {state.running ? (
          <button className="btn sm ghost" onClick={() => pretranslate.cancel()}>取消剩余任务</button>
        ) : (
          <button className="btn sm ghost" onClick={() => { setHidden(true); pretranslate.dismiss(); }}>清除记录</button>
        )}
      </div>
    </div>
  );
}
