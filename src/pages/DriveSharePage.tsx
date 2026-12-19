import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { drive, downloadDriveFile, type DriveShareDetail } from '../lib/api';
import { Icon } from '../components/Icon';
import { useErrorToast, useToast } from '../components/Toasts';
import { formatBytes, formatDate } from '../lib/util';

/** 网盘分享落地页（v120 / v131 进度）：密码解锁、带进度的转存与下载、订阅更新提醒。 */
export function DriveSharePage() {
  const { token = '' } = useParams();
  const toast = useToast();
  const errorToast = useErrorToast();
  const [detail, setDetail] = useState<DriveShareDetail | null>(null);
  const [needPw, setNeedPw] = useState(false);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  // 转存进度（逐文件，能看到每一个文件完成）
  const [savePct, setSavePct] = useState<{ done: number; total: number; name: string } | null>(null);
  // 下载进度
  const [dlPct, setDlPct] = useState<{ loaded: number; total: number; name: string } | null>(null);

  const load = useCallback(async (pw?: string) => {
    setLoading(true);
    try {
      const d = await drive.shareDetail(token, pw);
      if (d.needPassword) { setNeedPw(true); setDetail(null); }
      else { setNeedPw(false); setDetail(d); }
    } catch (e) { errorToast(e, '打开分享失败'); setDetail(null); }
    finally { setLoading(false); }
  }, [token, errorToast]);
  useEffect(() => { void load(); }, [load]);

  async function onSaveAll() {
    if (!detail?.files.length) return;
    setBusy(true);
    setSavePct({ done: 0, total: detail.files.length, name: detail.files[0].name });
    let saved = 0, failed = 0;
    try {
      // 逐文件转存：每完成一个就推进进度条，失败的不影响后面的
      for (let i = 0; i < detail.files.length; i++) {
        const f = detail.files[i];
        setSavePct({ done: i, total: detail.files.length, name: f.name });
        try {
          const r = await drive.saveToMine(token, [f.id]);
          if (r.saved > 0) saved++; else failed++;
        } catch { failed++; }
        setSavePct({ done: i + 1, total: detail.files.length, name: f.name });
      }
      toast(`已转存 ${saved} 个文件到你的网盘${failed ? `，${failed} 个失败` : ''}`);
    } catch (e) { errorToast(e, '转存失败（请先登录）'); }
    finally { setBusy(false); setSavePct(null); }
  }

  async function onSaveOne(id: string, name: string) {
    try {
      const r = await drive.saveToMine(token, [id]);
      toast(r.saved > 0 ? `已转存「${name}」` : '这个文件已在你的网盘或转存失败');
    } catch (e) { errorToast(e, '转存失败（请先登录）'); }
  }

  async function onDownload(f: { id: string; name: string; size: number }) {
    setDlPct({ loaded: 0, total: f.size || 0, name: f.name });
    try {
      await downloadDriveFile(drive.downloadUrl(f.id), f.name, (loaded, total) => setDlPct({ loaded, total, name: f.name }));
      toast(`已下载「${f.name}」`);
    } catch (e) { errorToast(e, '下载失败'); }
    finally { setDlPct(null); }
  }

  async function onSubscribe() {
    if (!detail) return;
    setBusy(true);
    try {
      await drive.subscribe(token, !detail.subscribed);
      toast(detail.subscribed ? '已取消订阅' : '已订阅，分享更新时会提醒你');
      await load(password || undefined);
    } catch (e) { errorToast(e, '操作失败（请先登录）'); }
    finally { setBusy(false); }
  }

  if (loading) return <main className="page"><div className="empty"><Icon name="spinner" size={26} className="spin" /></div></main>;

  if (needPw) {
    return (
      <main className="page drive-share-page">
        <div className="panel drive-pw-panel">
          <Icon name="lock" size={32} />
          <h2>这个分享需要密码</h2>
          <p className="muted">向分享者索取访问密码</p>
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            placeholder="输入密码" onKeyDown={(e) => e.key === 'Enter' && void load(password)} style={{ width: '100%' }} />
          <button className="btn primary" onClick={() => void load(password)}>解锁查看</button>
        </div>
      </main>
    );
  }

  if (!detail) {
    return <main className="page"><div className="empty"><Icon name="folder" size={40} /><p>分享不存在或已失效</p><Link className="btn" to="/drive">去我的网盘</Link></div></main>;
  }

  return (
    <main className="page drive-share-page">
      <div className="drive-share-head">
        <div>
          <h1><Icon name="folder" size={22} /> {detail.title}</h1>
          <p className="muted">
            分享者：{detail.owner?.name || '未知'} · {detail.files.length} 个文件 · 更新版本 rev {detail.rev}
            {detail.expiresAt ? ` · ${formatDate(detail.expiresAt)} 过期` : ''}
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={onSaveAll} disabled={busy}><Icon name="download" size={15} /> 转存到我的网盘</button>
          <button className={`btn ${detail.subscribed ? '' : 'primary'}`} onClick={onSubscribe} disabled={busy}>
            <Icon name={detail.subscribed ? 'check' : 'plus'} size={15} /> {detail.subscribed ? '已订阅' : '订阅更新'}
          </button>
        </div>
      </div>
      {detail.subscribed && <p className="muted sm-text">✓ 已订阅：分享者更新文件后，你会在「我的网盘 → 我的订阅」收到提醒。</p>}

      {/* 转存 / 下载进度 */}
      {(savePct || dlPct) && (
        <div className="panel drive-progress">
          {savePct && (
            <div className="drive-progress-row">
              <Icon name={savePct.done >= savePct.total ? 'spinner' : 'download'} size={15} className={savePct.done >= savePct.total ? 'spin' : ''} />
              <span className="drive-progress-name" title={savePct.name}>转存 {savePct.name}</span>
              <div className="drive-progress-bar"><div style={{ width: `${Math.round((savePct.done / Math.max(1, savePct.total)) * 100)}%` }} /></div>
              <span className="muted sm-text">{savePct.done} / {savePct.total} 个文件</span>
            </div>
          )}
          {dlPct && (
            <div className="drive-progress-row">
              <Icon name="download" size={15} />
              <span className="drive-progress-name" title={dlPct.name}>下载 {dlPct.name}</span>
              <div className="drive-progress-bar"><div style={{ width: `${dlPct.total ? Math.min(100, Math.round((dlPct.loaded / dlPct.total) * 100)) : 0}%` }} /></div>
              <span className="muted sm-text">{formatBytes(dlPct.loaded)} / {formatBytes(dlPct.total || dlPct.loaded)} · {dlPct.total ? Math.min(100, Math.round((dlPct.loaded / dlPct.total) * 100)) : 0}%</span>
            </div>
          )}
        </div>
      )}

      <div className="drive-file-list">
        {detail.files.map((f) => (
          <div key={f.id} className="drive-file">
            <span className="drive-file-icon"><Icon name={/^image\//.test(f.mime) ? 'image' : 'file'} size={20} /></span>
            <div className="drive-file-info">
              <div className="drive-file-name" title={f.name}>{f.name}</div>
              <div className="muted sm-text">{formatBytes(f.size)} · {formatDate(f.createdAt)}</div>
            </div>
            <div className="drive-file-actions">
              {detail.allowDownload && (
                <button className="btn sm primary" onClick={() => void onDownload(f)} title="下载（显示进度）"><Icon name="download" size={14} /> 下载</button>
              )}
              <button className="btn sm ghost" onClick={() => void onSaveOne(f.id, f.name)} title="转存此文件"><Icon name="plus" size={14} /></button>
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
