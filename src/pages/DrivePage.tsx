import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { drive, type DriveFile, type DriveShare, type DriveSubscription } from '../lib/api';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { useErrorToast, useToast } from '../components/Toasts';
import { copyText, formatBytes, formatDate } from '../lib/util';

/**
 * 云盘（v120）：像网盘软件一样，文件存在这里，可上传、生成分享、订阅别人的分享并接收更新提醒。
 * 三个 Tab：我的文件 / 我的分享 / 我的订阅。
 */
type Tab = 'files' | 'shares' | 'subs';

export function DrivePage() {
  const toast = useToast();
  const errorToast = useErrorToast();
  const [tab, setTab] = useState<Tab>('files');
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [shares, setShares] = useState<DriveShare[]>([]);
  const [subs, setSubs] = useState<DriveSubscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // 分享对话框
  const [shareOpen, setShareOpen] = useState(false);
  const [shareTitle, setShareTitle] = useState('');
  const [sharePassword, setSharePassword] = useState('');
  const [shareExpire, setShareExpire] = useState(0);
  const [shareAllowDl, setShareAllowDl] = useState(true);
  const [editingShare, setEditingShare] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [f, s, b] = await Promise.all([drive.files(), drive.shares(), drive.subscriptions()]);
      setFiles(f.files); setShares(s.shares); setSubs(b.subscriptions);
    } catch (e) { errorToast(e, '加载网盘失败'); }
    finally { setLoading(false); }
  }, [errorToast]);
  useEffect(() => { void load(); }, [load]);

  const updateCount = subs.filter((s) => s.hasUpdate).length;

  async function onUpload(list: FileList | null) {
    if (!list?.length) return;
    setUploading(true);
    try {
      const form = new FormData();
      for (let i = 0; i < list.length; i++) form.append('files', list[i]);
      const r = await drive.upload(form);
      toast(`已上传 ${r.files.length} 个文件${r.rejected?.length ? `，${r.rejected.length} 个类型不支持` : ''}`);
      await load();
    } catch (e) { errorToast(e, '上传失败'); }
    finally { setUploading(false); if (fileInput.current) fileInput.current.value = ''; }
  }

  function toggleSel(id: string) {
    setSelected((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  async function onDelete(id: string) {
    if (!confirm('确定删除这个文件？删除后所有引用它的分享也会更新。')) return;
    try { await drive.remove(id); toast('已删除'); setSelected((p) => { const n = new Set(p); n.delete(id); return n; }); await load(); }
    catch (e) { errorToast(e, '删除失败'); }
  }

  function openShareDialog(token?: string) {
    setEditingShare(token || null);
    if (token) {
      const s = shares.find((x) => x.token === token);
      setShareTitle(s?.title || '');
      setSharePassword(''); setShareExpire(s?.expiresAt || 0); setShareAllowDl(s?.allowDownload !== false);
    } else {
      setShareTitle(''); setSharePassword(''); setShareExpire(0); setShareAllowDl(true);
    }
    setShareOpen(true);
  }

  async function submitShare() {
    if (!selected.size && !editingShare) { toast('请先勾选要分享的文件', 'err'); return; }
    setSaving(true);
    try {
      const body: Parameters<typeof drive.createShare>[0] = {
        fileIds: [...selected], title: shareTitle, allowDownload: shareAllowDl, expiresAt: shareExpire,
      };
      if (editingShare) body.token = editingShare;
      if (sharePassword) body.password = sharePassword;
      const r = await drive.createShare(body);
      let url = '';
      try { url = drive.sharePageUrl(r.token); } catch { url = r.url; }
      toast(`分享${editingShare ? '已更新' : '已创建'}：${url}`);
      if (url) void copyText(url).catch(() => {});
      setShareOpen(false); setSelected(new Set()); await load();
    } catch (e) { errorToast(e, '保存分享失败'); }
    finally { setSaving(false); }
  }

  async function onDeleteShare(token: string) {
    if (!confirm('确定删除这个分享？订阅者将无法继续访问。')) return;
    try { await drive.deleteShare(token); toast('分享已删除'); await load(); }
    catch (e) { errorToast(e, '删除分享失败'); }
  }

  async function onSubscribe(token: string, sub: boolean) {
    try { await drive.subscribe(token, sub); toast(sub ? '已订阅，更新时会提醒你' : '已取消订阅'); await load(); }
    catch (e) { errorToast(e, '操作失败'); }
  }

  async function onMarkRead(s: DriveSubscription) {
    try { await drive.markRead(s.id); await load(); }
    catch (e) { errorToast(e, '标记已读失败'); }
  }

  return (
    <main className="page drive-page">
      <div className="drive-head">
        <div>
          <h1><Icon name="folder" size={22} /> 我的网盘</h1>
          <p className="muted">文件存在这里，可生成分享链接、订阅别人的分享，更新后自动提醒。</p>
        </div>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => void onUpload(e.target.files)} />
        <button className="btn primary" onClick={() => fileInput.current?.click()} disabled={uploading}>
          <Icon name={uploading ? 'spinner' : 'plus'} size={16} className={uploading ? 'spin' : ''} />
          {uploading ? '上传中…' : '上传文件'}
        </button>
      </div>

      <div className="drive-tabs">
        <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>我的文件 <span className="cnt">{files.length}</span></button>
        <button className={tab === 'shares' ? 'active' : ''} onClick={() => setTab('shares')}>我的分享 <span className="cnt">{shares.length}</span></button>
        <button className={tab === 'subs' ? 'active' : ''} onClick={() => setTab('subs')}>我的订阅 {updateCount > 0 && <span className="badge danger">{updateCount} 更新</span>}</button>
      </div>

      {loading ? (
        <div className="empty"><Icon name="spinner" size={26} className="spin" /></div>
      ) : tab === 'files' ? (
        <div className="drive-files">
          {selected.size > 0 && (
            <div className="drive-bulk">
              <span>已选 {selected.size} 个</span>
              <button className="btn sm primary" onClick={() => openShareDialog()}><Icon name="share" size={14} /> 生成分享</button>
              <button className="btn sm ghost" onClick={() => setSelected(new Set())}>取消选择</button>
            </div>
          )}
          {!files.length ? (
            <div className="empty"><Icon name="folder" size={40} /><p>网盘里还没有文件</p><p className="muted sm-text">点右上角「上传文件」开始，像网盘一样存储任意文件</p></div>
          ) : (
            <div className="drive-file-list">
              {files.map((f) => (
                <div key={f.id} className={`drive-file${selected.has(f.id) ? ' sel' : ''}`}>
                  <input type="checkbox" checked={selected.has(f.id)} onChange={() => toggleSel(f.id)} />
                  <span className="drive-file-icon"><Icon name={/^image\//.test(f.mime) ? 'image' : 'file'} size={20} /></span>
                  <div className="drive-file-info">
                    <div className="drive-file-name" title={f.name}>{f.name}</div>
                    <div className="muted sm-text">{formatBytes(f.size)} · {formatDate(f.createdAt)}</div>
                  </div>
                  <div className="drive-file-actions">
                    <a className="btn sm ghost" href={f.downloadUrl} title="下载"><Icon name="download" size={15} /></a>
                    <button className="btn sm ghost" onClick={() => onDelete(f.id)} title="删除"><Icon name="trash" size={15} /></button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'shares' ? (
        <div className="drive-shares">
          {!shares.length ? (
            <div className="empty"><Icon name="share" size={40} /><p>还没有分享</p><p className="muted sm-text">在「我的文件」里勾选文件即可生成分享链接</p></div>
          ) : shares.map((s) => (
            <div key={s.token} className="drive-share">
              <div className="drive-share-main">
                <div className="drive-share-title"><Icon name="link" size={16} /> {s.title}</div>
                <div className="muted sm-text">
                  {s.fileCount} 个文件 · {s.subscriberCount} 人订阅 · rev {s.rev}
                  {s.hasPassword ? ' · 有密码' : ''}{s.expiresAt ? ` · ${formatDate(s.expiresAt)} 过期` : ''}
                  {s.allowDownload ? '' : ' · 禁止下载'}
                </div>
              </div>
              <div className="drive-share-actions">
                <button className="btn sm" onClick={() => { void copyText(drive.sharePageUrl(s.token)).then(() => toast('链接已复制')); }}><Icon name="copy" size={14} /> 复制链接</button>
                <Link className="btn sm" to={`/drive/s/${s.token}`}><Icon name="eye" size={14} /> 预览</Link>
                <button className="btn sm ghost" onClick={() => openShareDialog(s.token)}><Icon name="edit" size={14} /> 编辑</button>
                <button className="btn sm ghost" onClick={() => onDeleteShare(s.token)}><Icon name="trash" size={14} /></button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="drive-subs">
          {!subs.length ? (
            <div className="empty"><Icon name="users" size={40} /><p>还没有订阅</p><p className="muted sm-text">打开别人分享的链接，点「订阅」即可在有更新时收到提醒</p></div>
          ) : subs.map((s) => (
            <div key={s.id} className={`drive-sub${s.hasUpdate ? ' has-update' : ''}`}>
              <div className="drive-sub-main">
                <div className="drive-sub-title">
                  <Icon name="globe" size={16} /> {s.title}
                  {s.hasUpdate && <span className="badge danger">有更新</span>}
                </div>
                <div className="muted sm-text">分享者：{s.owner?.name || '未知'} · 订阅于 {formatDate(s.createdAt)}</div>
              </div>
              <div className="drive-sub-actions">
                <Link className="btn sm primary" to={`/drive/s/${s.shareToken}`} onClick={() => s.hasUpdate && void onMarkRead(s)}>
                  <Icon name="eye" size={14} /> {s.hasUpdate ? '查看更新' : '查看'}
                </Link>
                <button className="btn sm ghost" onClick={() => onSubscribe(s.shareToken, false)}>取消订阅</button>
                <button className="btn sm ghost" onClick={() => { void copyText(drive.sharePageUrl(s.shareToken)).then(() => toast('链接已复制')); }} title="复制链接"><Icon name="copy" size={14} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {shareOpen && (
        <Modal title={editingShare ? '编辑分享' : '生成分享'} icon={<Icon name="share" size={16} />} onClose={() => setShareOpen(false)}
          footer={<div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setShareOpen(false)}>取消</button>
            <button className="btn primary" onClick={submitShare} disabled={saving}>{saving ? '保存中…' : '保存并复制链接'}</button>
          </div>}>
          <div className="prop-field">
            <span className="prop-label">分享标题</span>
            <input className="input" value={shareTitle} onChange={(e) => setShareTitle(e.target.value)} placeholder={`${selected.size} 个文件`} style={{ width: '100%' }} />
          </div>
          <div className="prop-field">
            <span className="prop-label">访问密码（留空则公开）</span>
            <input className="input" type="text" value={sharePassword} onChange={(e) => setSharePassword(e.target.value)} placeholder="不填则任何人可打开" style={{ width: '100%' }} />
          </div>
          <div className="prop-field">
            <span className="prop-label">有效期（小时，0 = 永久）</span>
            <input className="input" type="number" min={0} value={shareExpire} onChange={(e) => setShareExpire(Number(e.target.value))} style={{ width: '100%' }} />
          </div>
          <label className="ck"><input type="checkbox" checked={shareAllowDl} onChange={(e) => setShareAllowDl(e.target.checked)} /> 允许访客直接下载文件</label>
          <p className="muted sm-text" style={{ marginTop: 10 }}>
            生成后链接自动复制。别人打开后可「转存」到自己的网盘、或直接下载；点「订阅」后，你更新这个分享（增删文件）时对方会收到提醒。
          </p>
        </Modal>
      )}
    </main>
  );
}
