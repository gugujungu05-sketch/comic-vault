import { translation, absoluteUrl } from './api';
import { pageKey, readTranslations, writeTranslation, type TransJob } from './translateStore';

/**
 * 全局预翻译管理器（单例）。
 * 用户不必进入阅读器再点按钮——在详情页点「预翻译本章/全书」即可把任务丢进队列，
 * 任务在后台逐页翻译，任何页面都能通过全局进度浮窗看到 已完成/总数 与当前页。
 *
 * 设计要点：
 * - 译文写入 translateStore（与阅读器同一份 localStorage），阅读器打开即命中缓存。
 * - 串行翻译（后端单页接口），进度实时发布；支持取消（当前页结束后停止）。
 * - 刷新页面后未完成任务不自动续跑（图片 URL 可能过期），但已完成页仍在缓存中，
 *   再次发起会自动跳过已翻译页，不会重复消耗。
 */
export interface PretranslateState {
  running: boolean;
  done: number;
  failed: number;
  total: number;
  currentLabel: string;
  comicTitle: string;
  /** 本次会话是否已取消（用户可再次发起重新开始） */
  canceled: boolean;
}

type Listener = (state: PretranslateState) => void;

class PretranslateManager {
  private listeners = new Set<Listener>();
  private queue: TransJob[] = [];
  private running = false;
  private cancelFlag = false;
  private state: PretranslateState = {
    running: false, done: 0, failed: 0, total: 0, currentLabel: '', comicTitle: '', canceled: false,
  };

  getState(): PretranslateState { return { ...this.state }; }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn(this.getState());
    return () => { this.listeners.delete(fn); };
  }

  private emit() {
    const snapshot = this.getState();
    this.listeners.forEach((fn) => fn(snapshot));
  }

  private patch(p: Partial<PretranslateState>) {
    this.state = { ...this.state, ...p };
    this.emit();
  }

  /** 把任务加入队列并开始（若已在跑则追加）。返回本次新加入的任务数。 */
  enqueue(jobs: TransJob[]) {
    const fresh = jobs.filter((j) => {
      if (!j.url) return false;
      const map = readTranslations(j.comicId, j.title);
      return !map[pageKey(j.chapterId, j.pageIdx)];
    });
    if (!fresh.length) return 0;
    const wasCanceled = this.state.canceled;
    this.cancelFlag = false;
    this.queue.push(...fresh);
    this.patch({
      running: true,
      canceled: false,
      done: wasCanceled ? 0 : this.state.done,
      failed: wasCanceled ? 0 : this.state.failed,
      total: wasCanceled ? fresh.length : this.state.total + fresh.length,
      comicTitle: fresh[0].title,
    });
    void this.run();
    return fresh.length;
  }

  cancel() {
    this.cancelFlag = true;
    this.queue = [];
    this.patch({ canceled: true, currentLabel: '' });
  }

  /**
   * 实时翻译任务上报（v120）：阅读器内点「翻译当前页/重翻」时用它驱动全局进度浮窗。
   * 与 enqueue 的区别：调用方自己逐页翻译（要写缓存、切视图、saveMap），这里只负责进度显示。
   * beginLive 开一轮；progressLive 更新当前进度；endLive 收尾。
   */
  beginLive(total: number, comicTitle: string, label = '本页翻译') {
    this.cancelFlag = false;
    this.patch({ running: true, canceled: false, done: 0, failed: 0, total, currentLabel: label, comicTitle });
  }
  progressLive(done: number, failed: number, label: string) {
    this.patch({ done, failed, currentLabel: label });
  }
  endLive(done: number, failed: number) {
    this.patch({ running: false, done, failed, currentLabel: '', comicTitle: '' });
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length && !this.cancelFlag) {
      const job = this.queue.shift()!;
      this.patch({ currentLabel: `${job.chapterTitle} · 第 ${job.pageIdx + 1} 页` });
      try {
        const r = await translation.page(job.url, false, job.comicId);
        // ★跨域修复：译文图地址用后端域名补全（apiBase），不能用 location.origin（Pages 静态站会 404 裂图）
        const url = absoluteUrl(r.url);
        writeTranslation(job.comicId, job.title, job.chapterId, job.pageIdx, url);
        this.patch({ done: this.state.done + 1 });
      } catch {
        this.patch({ failed: this.state.failed + 1 });
      }
    }
    this.running = false;
    this.patch({
      running: false,
      currentLabel: '',
      comicTitle: this.comicTitleOfQueue(),
    });
  }

  private comicTitleOfQueue() { return this.state.comicTitle; }

  /** 进度浮窗在完成/取消后是否显示：保留最近结果，直到下次发起或用户手动关闭 */
  dismiss() {
    if (this.running) return;
    this.queue = [];
    this.patch({ running: false, done: 0, failed: 0, total: 0, currentLabel: '', comicTitle: '', canceled: false });
  }
}

export const pretranslate = new PretranslateManager();
