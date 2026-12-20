import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { drive, downloadDriveFile, type DriveFile, type DriveFolder, type DriveShare, type DriveSubscription } from '../lib/api';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { useErrorToast, useToast } from '../components/Toasts';
import { copyText, formatBytes, formatDate } from '../lib/util';

/**
 * 云盘（v120 / v131 文件夹）：像网盘软件一样，文件存在这里，支持文件夹归类、
 * 带进度的上传 / 下载、生成分享、订阅别人的分享并接收更新提醒。
 * 三个 Tab：我的文件 / 我的分享 / 我的订阅。
 */
type Tab = 'files' | 'shares' | 'subs';

export function DrivePage() {
  const toast = useToast();
  const errorToast = useErrorToast();
  const [tab, setTab] = useState<Tab>('files');
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [shares, setShares] = useState<DriveShare[]>([]);
  const [subs, setSubs] = useState<DriveSubscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const fileInput = useRef<HTMLInputElement>(null);

  // 目录导航
  const [curFolder, setCurFolder] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renaming, setRenaming] = useState<DriveFolder | null>(null);
  const [renameName, setRenameName] = useState('');

  // 上传 / 下载进度
  const [uploadPct, setUploadPct] = useState<{ loaded: number; total: number; name: string } | null>(null);
  const [dlPct, setDlPct] = useState<{ loaded: number; total: number; name: string } | null>(null);

  // 移动到文件夹
  const [moveOpen, setMoveOpen] = useState(false);
  const [moving, setMoving] = useState(false);

  // v133 文件操作：预览 / 重命名 / 压缩 / 解压 / 系统分享
  const [previewFile, setPreviewFile] = useState<DriveFile | null>(null);
  const [renamingFile, setRenamingFile] = useState<DriveFile | null>(null);
  const [renameFileName, setRenameFileName] = useState('');
  const [zipOpen, setZipOpen] = useState(false);
  const [zipName, setZipName] = useState('');
  const [busyFile, setBusyFile] = useState<string | null>(null);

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
      const [f, fd, s, b] = await Promise.all([drive.files(), drive.folders(), drive.shares(), drive.subscriptions()]);
      setFiles(f.files); setFolders(fd.folders); setShares(s.shares); setSubs(b.subscriptions);
    } catch (e) { errorToast(e, '加载网盘失败'); }
    finally { setLoading(false); }
  }, [errorToast]);
  useEffect(() => { void load(); }, [load]);

  const updateCount = subs.filter((s) => s.hasUpdate).length;

  /** 面包屑：从根到当前文件夹 */
  const crumbs = useMemo(() => {
    const list: DriveFolder[] = [];
    let cur = curFolder;
    let guard = 0;
    while (cur && guard++ < 64) {
      const f = folders.find((x) => x.id === cur);
      if (!f) break;
      list.unshift(f);
      cur = f.parentId;
    }
    return list;
  }, [curFolder, folders]);

  const visibleFolders = folders.filter((f) => (f.parentId || null) === curFolder);
  const visibleFiles = files.filter((f) => (f.folderId || null) === curFolder);

  async function onUpload(list: FileList | null) {
    if (!list?.length) return;
    const names = [...list].map((f) => f.name);
    setUploadPct({ loaded: 0, total: [...list].reduce((s, f) => s + f.size, 0), name: names[0] + (list.length > 1 ? ` 等 ${list.length} 个` : '') });
    try {
      const form = new FormData();
      for (let i = 0; i < list.length; i++) form.append('files', list[i]);
      if (curFolder) form.append('folderId', curFolder);
      const r = await drive.upload(form, (loaded, total) => setUploadPct({ loaded, total, name: names[0] + (list.length > 1 ? ` 等 ${list.length} 个` : '') }));
      toast(`已上传 ${r.files.length} 个文件${r.rejected?.length ? `，${r.rejected.length} 个类型不支持` : ''}`);
      await load();
    } catch (e) { errorToast(e, '上传失败'); }
    finally { setUploadPct(null); if (fileInput.current) fileInput.current.value = ''; }
  }

  async function onDownload(f: DriveFile) {
    setDlPct({ loaded: 0, total: f.size || 0, name: f.name });
    try {
      await downloadDriveFile(f.downloadUrl, f.name, (loaded, total) => setDlPct({ loaded, total, name: f.name }));
      toast(`已下载「${f.name}」`);
    } catch (e) { errorToast(e, '下载失败'); }
    finally { setDlPct(null); }
  }

  function toggleSel(id: string) {
    setSelected((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  async function onDelete(id: string) {
    if (!confirm('确定删除这个文件？删除后所有引用它的分享也会更新。')) return;
    try { await drive.remove(id); toast('已删除'); setSelected((p) => { const n = new Set(p); n.delete(id); return n; }); await load(); }
    catch (e) { errorToast(e, '删除失败'); }
  }

  function canPreview(f: DriveFile) {
    return /^(image\/|video\/|audio\/|application\/pdf$|text\/)/.test(f.mime || '')
      || /\.(jpg|jpeg|png|webp|gif|bmp|svg|avif|mp4|webm|mp3|m4a|wav|pdf|txt|md|json)$/i.test(f.name);
  }
  function canUnzip(f: DriveFile) {
    return /\.(zip|cbz|rar|cbr|7z|cb7|tar|gz|tgz)$/i.test(f.name);
  }
  async function onRenameFile() {
    if (!renamingFile) return;
    const name = renameFileName.trim();
    if (!name) return;
    try {
      await drive.renameFile(renamingFile.id, name);
      toast('已重命名'); setRenamingFile(null); await load();
    } catch (e) { errorToast(e, '重命名失败'); }
  }
  async function onZip() {
    setBusyFile('__zip__');
    try {
      const name = zipName.trim() || '打包.zip';
      const r = await drive.zipFiles([...selected], name, curFolder);
      toast(`已压缩成「${r.file.name}」放进当前文件夹`);
      setZipOpen(false); setSelected(new Set()); await load();
    } catch (e) { errorToast(e, '压缩失败'); }
    finally { setBusyFile(null); }
  }
  async function onUnzip(f: DriveFile) {
    if (!confirm(`解压「${f.name}」？解出的文件会放进当前文件夹。`)) return;
    setBusyFile(f.id);
    try {
      const r = await drive.unzipFile(f.id, curFolder);
      toast(`已解压 ${r.count} 个文件到当前文件夹`); await load();
    } catch (e) { errorToast(e, '解压失败'); }
    finally { setBusyFile(null); }
  }
  async function onShare(f: DriveFile) {
    const url = drive.previewUrl(f.id);
    const data: ShareData = { title: f.name, text: f.name, url };
    try {
      if (navigator.share) { await navigator.share(data); }
      else { await copyText(url); toast('链接已复制，可粘贴到任意软件分享'); }
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') { await copyText(url).catch(() => {}); toast('链接已复制'); }
    }
  }

  /** 像其他网盘一样识别剪贴板里的网盘分享链接，一键打开 */
  async function onPasteLink() {
    try {
      const text = await navigator.clipboard.readText();
      const m = text.match(/(?:drive\/s\/|drive\/share\/)([A-Za-z0-9_-]{6,})/);
      if (!m) { toast('剪贴板里没有网盘分享链接', 'err'); return; }
      const token = m[1];
      if (confirm(`识别到网盘分享链接，是否打开？\n${text.slice(0, 120)}`)) {
        window.location.assign(drive.sharePageUrl(token));
      }
    } catch { toast('无法读取剪贴板，请检查浏览器权限', 'err'); }
  }

  async function createFolder() {
    const name = newFolderName.trim();
    if (!name) return;
    try {
      await drive.createFolder(name, curFolder);
      toast('文件夹已创建');
      setCreatingFolder(false); setNewFolderName('');
      await load();
    } catch (e) { errorToast(e, '创建文件夹失败'); }
  }

  async function renameFolder() {
    if (!renaming) return;
    try {
      await drive.updateFolder(renaming.id, { name: renameName.trim() });
      toast('已重命名');
      setRenaming(null);
      await load();
    } catch (e) { errorToast(e, '重命名失败'); }
  }

  async function deleteFolder(f: DriveFolder) {
    if (!confirm(`删除文件夹「${f.name}」？里面的文件和子文件夹会移到上级目录，不会丢失。`)) return;
    try { await drive.deleteFolder(f.id); toast('文件夹已删除'); await load(); }
    catch (e) { errorToast(e, '删除文件夹失败'); }
  }

  async function moveSelected(dest: string | null) {
    setMoving(true);
    try {
      await drive.moveFiles([...selected], dest);
      toast(`已移动 ${selected.size} 个文件到「${dest ? folders.find((f) => f.id === dest)?.name || '文件夹' : '根目录'}」`);
      setMoveOpen(false); setSelected(new Set());
      await load();
    } catch (e) { errorToast(e, '移动失败'); }
    finally { setMoving(false); }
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

  function pct(o: { loaded: number; total: number } | null) {
    if (!o || !o.total) return 0;
    return Math.min(100, Math.round((o.loaded / o.total) * 100));
  }

  /** 移动目标：根目录 + 所有文件夹（缩进层级），排除当前文件夹自身（移到原地无意义） */
  const moveTargets = useMemo(() => {
    const depth = (f: DriveFolder): number => {
      let d = 0; let cur = f.parentId; let guard = 0;
      while (cur && guard++ < 64) { const p = folders.find((x) => x.id === cur); if (!p) break; d++; cur = p.parentId; }
      return d;
    };
    return folders
      .filter((f) => f.id !== curFolder)
      .sort((a, b) => depth(a) - depth(b) || a.name.localeCompare(b.name, 'zh'))
      .map((f) => ({ folder: f, depth: depth(f) }));
  }, [folders, curFolder]);

  return (
    <main className="page drive-page">
      <div className="drive-head">
        <div>
          <h1><Icon name="folder" size={22} /> 我的网盘</h1>
          <p className="muted">文件存在这里，支持文件夹归类、带进度的上传下载，可生成分享链接、订阅别人的分享。</p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => void onUpload(e.target.files)} />
          <button className="btn" onClick={() => void onPasteLink()} title="自动识别剪贴板里的网盘分享链接"><Icon name="link" size={15} /> 识别剪贴板</button>
          <button className="btn" onClick={() => setCreatingFolder(true)}><Icon name="folder" size={15} /> 新建文件夹</button>
          <button className="btn primary" onClick={() => fileInput.current?.click()} disabled={!!uploadPct}>
            <Icon name={uploadPct ? 'spinner' : 'plus'} size={16} className={uploadPct ? 'spin' : ''} />
            {uploadPct ? `上传中 ${pct(uploadPct)}%` : '上传文件'}
          </button>
        </div>
      </div>

      {/* 上传 / 下载进度条 */}
      {(uploadPct || dlPct) && (
        <div className="panel drive-progress">
          {uploadPct && (
            <div className="drive-progress-row">
              <Icon name={uploadPct.loaded >= uploadPct.total ? 'spinner' : 'upload'} size={15} className={uploadPct.loaded >= uploadPct.total ? 'spin' : ''} />
              <span className="drive-progress-name" title={uploadPct.name}>上传 {uploadPct.name}</span>
              <div className="drive-progress-bar"><div style={{ width: `${pct(uploadPct)}%` }} /></div>
              <span className="muted sm-text">{formatBytes(uploadPct.loaded)} / {formatBytes(uploadPct.total || uploadPct.loaded)} · {pct(uploadPct)}%</span>
            </div>
          )}
          {dlPct && (
            <div className="drive-progress-row">
              <Icon name="download" size={15} />
              <span className="drive-progress-name" title={dlPct.name}>下载 {dlPct.name}</span>
              <div className="drive-progress-bar"><div style={{ width: `${pct(dlPct)}%` }} /></div>
              <span className="muted sm-text">{formatBytes(dlPct.loaded)} / {formatBytes(dlPct.total || dlPct.loaded)} · {pct(dlPct)}%</span>
            </div>
          )}
        </div>
      )}

      <div className="drive-tabs">
        <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>我的文件 <span className="cnt">{files.length}</span></button>
        <button className={tab === 'shares' ? 'active' : ''} onClick={() => setTab('shares')}>我的分享 <span className="cnt">{shares.length}</span></button>
        <button className={tab === 'subs' ? 'active' : ''} onClick={() => setTab('subs')}>我的订阅 {updateCount > 0 && <span className="badge danger">{updateCount} 更新</span>}</button>
      </div>

      {loading ? (
        <div className="empty"><Icon name="spinner" size={26} className="spin" /></div>
      ) : tab === 'files' ? (
        <div className="drive-files">
          {/* 面包屑 */}
          {curFolder && (
            <div className="drive-crumbs">
              <button className="link-btn" onClick={() => setCurFolder(null)}>全部文件</button>
              {crumbs.map((f, i) => (
                <span key={f.id}>
                  {' / '}
                  {i < crumbs.length - 1
                    ? <button className="link-btn" onClick={() => setCurFolder(f.id)}>{f.name}</button>
                    : <b>{f.name}</b>}
                </span>
              ))}
              <button className="btn sm ghost" onClick={() => setCurFolder(crumbs[crumbs.length - 2]?.id ?? null)} title="返回上级"><Icon name="left" size={13} /> 上级</button>
            </div>
          )}
          {selected.size > 0 && (
            <div className="drive-bulk">
              <span>已选 {selected.size} 个</span>
              <button className="btn sm primary" onClick={() => openShareDialog()}><Icon name="share" size={14} /> 生成分享</button>
              <button className="btn sm" onClick={() => { setZipName(`打包_${selected.size}个文件.zip`); setZipOpen(true); }}><Icon name="file" size={14} /> 压缩成 ZIP</button>
              <button className="btn sm" onClick={() => setMoveOpen(true)}><Icon name="folder" size={14} /> 移动到…</button>
              <button className="btn sm ghost" onClick={() => setSelected(new Set())}>取消选择</button>
            </div>
          )}
          {!visibleFolders.length && !visibleFiles.length ? (
            <div className="empty"><Icon name="folder" size={40} /><p>{curFolder ? '这个文件夹是空的' : '网盘里还没有文件'}</p><p className="muted sm-text">点右上角「上传文件」开始，或先建个文件夹归类</p></div>
          ) : (
            <div className="drive-file-list">
              {visibleFolders.map((f) => (
                <div key={f.id} className="drive-file is-folder" onDoubleClick={() => setCurFolder(f.id)}>
                  <span className="drive-file-icon"><Icon name="folder" size={20} /></span>
                  <div className="drive-file-info" style={{ cursor: 'pointer' }} onClick={() => setCurFolder(f.id)}>
                    <div className="drive-file-name">{f.name}</div>
                    <div className="muted sm-text">文件夹</div>
                  </div>
                  <div className="drive-file-actions">
                    <button className="btn sm ghost" onClick={() => { setRenaming(f); setRenameName(f.name); }} title="重命名"><Icon name="edit" size={15} /></button>
                    <button className="btn sm ghost" onClick={() => deleteFolder(f)} title="删除文件夹"><Icon name="trash" size={15} /></button>
                  </div>
                </div>
              ))}
              {visibleFiles.map((f) => (
                <div key={f.id} className={`drive-file${selected.has(f.id) ? ' sel' : ''}`}>
                  <input type="checkbox" checked={selected.has(f.id)} onChange={() => toggleSel(f.id)} />
                  <span className="drive-file-icon"><Icon name={/^image\//.test(f.mime) ? 'image' : 'file'} size={20} /></span>
                  <div className="drive-file-info">
                    <div className="drive-file-name" title={f.name}>{f.name}</div>
                    <div className="muted sm-text">{formatBytes(f.size)} · {formatDate(f.createdAt)}</div>
                  </div>
                  <div className="drive-file-actions">
                    {canPreview(f) && <button className="btn sm ghost" onClick={() => setPreviewFile(f)} title="在线打开"><Icon name="eye" size={15} /></button>}
                    <button className="btn sm ghost" onClick={() => void onShare(f)} title="分享到其他软件"><Icon name="share" size={15} /></button>
                    <button className="btn sm ghost" onClick={() => onDownload(f)} title="下载（显示进度）"><Icon name="download" size={15} /></button>
                    {canUnzip(f) && <button className="btn sm ghost" disabled={busyFile === f.id} onClick={() => void onUnzip(f)} title="解压到当前文件夹"><Icon name="folder" size={15} /></button>}
                    <button className="btn sm ghost" onClick={() => { setRenamingFile(f); setRenameFileName(f.name); }} title="重命名"><Icon name="edit" size={15} /></button>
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

      {/* 在线预览 */}
      {previewFile && (
        <Modal title={previewFile.name} icon={<Icon name="eye" size={16} />} onClose={() => setPreviewFile(null)}
          footer={<div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => void onShare(previewFile)}><Icon name="share" size={14} /> 分享</button>
            <button className="btn primary" onClick={() => onDownload(previewFile)}><Icon name="download" size={14} /> 下载</button>
          </div>}>
          <div className="drive-preview-box">
            {/^image\//.test(previewFile.mime || '') || /\.(jpg|jpeg|png|webp|gif|bmp|svg|avif)$/i.test(previewFile.name) ? (
              <img src={drive.previewUrl(previewFile.id)} alt={previewFile.name} />
            ) : /\.pdf$/i.test(previewFile.name) ? (
              <iframe src={drive.previewUrl(previewFile.id)} title={previewFile.name} />
            ) : /^(video\/|audio\/)/.test(previewFile.mime || '') || /\.(mp4|webm|mp3|m4a|wav)$/i.test(previewFile.name) ? (
              <video src={drive.previewUrl(previewFile.id)} controls style={{ maxWidth: '100%' }} />
            ) : (
              <iframe src={drive.previewUrl(previewFile.id)} title={previewFile.name} className="drive-preview-text" />
            )}
          </div>
        </Modal>
      )}

      {/* 重命名文件 */}
      {renamingFile && (
        <Modal title="重命名文件" icon={<Icon name="edit" size={16} />} onClose={() => setRenamingFile(null)}
          footer={<div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setRenamingFile(null)}>取消</button>
            <button className="btn primary" onClick={() => void onRenameFile()}>保存</button>
          </div>}>
          <div className="prop-field">
            <span className="prop-label">文件名</span>
            <input className="input" autoFocus value={renameFileName} onChange={(e) => setRenameFileName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void onRenameFile()} style={{ width: '100%' }} />
          </div>
        </Modal>
      )}

      {/* 压缩成 ZIP */}
      {zipOpen && (
        <Modal title={`压缩 ${selected.size} 个文件`} icon={<Icon name="file" size={16} />} onClose={() => setZipOpen(false)}
          footer={<div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setZipOpen(false)}>取消</button>
            <button className="btn primary" disabled={busyFile === '__zip__'} onClick={() => void onZip()}>{busyFile === '__zip__' ? '压缩中…' : '开始压缩'}</button>
          </div>}>
          <div className="prop-field">
            <span className="prop-label">压缩包文件名（.zip）</span>
            <input className="input" autoFocus value={zipName} onChange={(e) => setZipName(e.target.value)} style={{ width: '100%' }} />
          </div>
          <p className="muted sm-text" style={{ marginTop: 8 }}>压缩好的 zip 会放进当前文件夹，可再下载或分享。</p>
        </Modal>
      )}

      {/* 新建文件夹 */}
      {creatingFolder && (
        <Modal title="新建文件夹" icon={<Icon name="folder" size={16} />} onClose={() => setCreatingFolder(false)}
          footer={<div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setCreatingFolder(false)}>取消</button>
            <button className="btn primary" onClick={() => void createFolder()}>创建</button>
          </div>}>
          <div className="prop-field">
            <span className="prop-label">名称（创建在{curFolder ? `「${crumbs[crumbs.length - 1]?.name}」内` : '根目录'}）</span>
            <input className="input" autoFocus value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void createFolder()} placeholder="例如：韩漫 / 烘焙资料" style={{ width: '100%' }} />
          </div>
        </Modal>
      )}

      {/* 重命名文件夹 */}
      {renaming && (
        <Modal title="重命名文件夹" icon={<Icon name="edit" size={16} />} onClose={() => setRenaming(null)}
          footer={<div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setRenaming(null)}>取消</button>
            <button className="btn primary" onClick={() => void renameFolder()}>保存</button>
          </div>}>
          <div className="prop-field">
            <span className="prop-label">名称</span>
            <input className="input" autoFocus value={renameName} onChange={(e) => setRenameName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void renameFolder()} style={{ width: '100%' }} />
          </div>
        </Modal>
      )}

      {/* 移动文件到文件夹 */}
      {moveOpen && (
        <Modal title={`移动 ${selected.size} 个文件`} icon={<Icon name="folder" size={16} />} onClose={() => setMoveOpen(false)}
          footer={<div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setMoveOpen(false)}>取消</button>
            <button className="btn primary" onClick={() => void moveSelected(null)} disabled={moving}>移到根目录</button>
          </div>}>
          {moveTargets.length === 0 ? (
            <p className="muted">还没有其他文件夹，可以点「移到根目录」，或先新建文件夹。</p>
          ) : (
            <div className="drive-move-list">
              {moveTargets.map(({ folder, depth }) => (
                <button key={folder.id} className="drive-move-item" disabled={moving}
                  style={{ paddingLeft: 12 + depth * 20 }}
                  onClick={() => void moveSelected(folder.id)}>
                  <Icon name="folder" size={16} /> <span>{folder.name}</span>
                  <Icon name="right" size={14} className="drive-move-go" />
                </button>
              ))}
            </div>
          )}
          <p className="muted sm-text" style={{ marginTop: 8 }}>点某个文件夹即移动进去；「移到根目录」移回最外层。</p>
        </Modal>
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
