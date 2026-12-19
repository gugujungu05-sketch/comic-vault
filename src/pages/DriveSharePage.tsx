import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { drive, type DriveShareDetail } from '../lib/api';
import { Icon } from '../components/Icon';
import { useErrorToast, useToast } from '../components/Toasts';
import { formatBytes, formatDate } from '../lib/util';

/** 网盘分享落地页（v120）：像网盘分享链接一样，密码解锁、转存、直接下载、订阅更新提醒。 */
export function DriveSharePage() {
  const { token = '' } = useParams();
  const toast = useToast();
  const errorToast = useErrorToast();
  const [detail, setDetail] = useState<DriveShareDetail | null>(null);
  const [needPw, setNeedPw] = useState(false);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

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
    setBusy(true);
    try {
      const r = await drive.saveToMine(token);
      toast(`已转存 ${r.saved} 个文件到你的网盘`);
    } catch (e) { errorToast(e, '转存失败（请先登录）'); }
    finally { setBusy(false); }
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
                <a className="btn sm primary" href={drive.downloadUrl(f.id)}><Icon name="download" size={14} /> 下载</a>
              )}
              <button className="btn sm ghost" onClick={async () => {
                const r = await drive.saveToMine(token, [f.id]);
                toast(`已转存「${f.name}」`);
                void r;
              }} title="转存此文件"><Icon name="plus" size={14} /></button>
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
