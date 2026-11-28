/**
 * 共享的「逐章导入」执行器。
 *
 * 详情页点「导入选中章节」与任务面板点「重新导入」都走这里，保证：
 *  - 进度轮询规则一致（图片级第 x/y 张 → 章节级 done/total），多任务按 taskId 隔离；
 *  - 续导一致：传入已有 comicId 后，服务端按章节标题/来源 URL 跳过已入库章节，
 *    只补失败 / 中断的章节，不会重复下载、也不会拆成「一话一本」。
 */
import { sources } from './api';
import { importTaskStore, type ImportTask } from './importTask';

export type ImportCtx = NonNullable<ImportTask['ctx']>;

export interface RunImportHooks {
  /** 章节级进度变化 */
  onChapterProgress?: (done: number, total: number, failed: number) => void;
  /** 图片级进度文案（供详情页内联显示） */
  onImageLabel?: (label: string) => void;
  /** 是否仍为当前活跃任务；返回 false 时不再更新页面内联标签，防止旧任务残留轮询覆盖新任务 */
  isActive?: () => boolean;
  /** 首次拿到书库 comicId（详情页据此提前显示「查看已入库」入口） */
  onComicId?: (comicId: string) => void;
  /** 第一个失败章节的异常（用于 toast 提示一次） */
  onFirstError?: (err: unknown) => void;
}

export interface RunImportResult {
  comicId: string;
  done: number;
  total: number;
  failed: number;
}

/**
 * 执行一整批章节导入。
 * @param ctx 导入上下文（源 / 书名 / 封面 / 章节列表），来自任务 ctx
 * @param comicId 续导用的已有书 id；首次导入传空字符串
 * @param taskId 已 start 的任务 id，用于进度隔离与暂停控制
 */
export async function runImportCycle(
  ctx: ImportCtx,
  comicId: string,
  taskId: string,
  hooks: RunImportHooks = {},
): Promise<RunImportResult> {
  const picked = ctx.picked || [];
  const total = picked.length;
  let done = 0;
  let failed = 0;
  let curChapter = 1;
  let progAlive = true;
  let outComicId = comicId;

  // 图片级进度轮询：显示「第 N 话 · 第 x/y 张」，不再长时间卡在 0/N。
  // 进度同时写入全局任务栏（按 taskId 隔离），返回 / 切页也继续可见。
  (async () => {
    let lastKey = '';
    let lastChangeAt = Date.now();
    let warned = false;
    while (progAlive) {
      try {
        const pg = await sources.importProgress(taskId);
        if (!pg.idle && pg.imageTotal) {
          const key = `${pg.chapterTitle}|${pg.imageDone}|${pg.imageTotal}`;
          if (key !== lastKey) { lastKey = key; lastChangeAt = Date.now(); warned = false; }
          const stalled = Date.now() - lastChangeAt > 45000;
          const tail = stalled
            ? (warned ? ' · 网络较慢，正在重试…' : ' · 正在重试…')
            : (pg.failed ? ` · 失败 ${pg.failed} 张已跳过` : '');
          if (stalled) warned = true;
          const label = `第 ${curChapter}/${total} 话 · ${pg.chapterTitle || ''} ${pg.imageDone}/${pg.imageTotal} 张${tail}`;
          if (!hooks.isActive || hooks.isActive()) hooks.onImageLabel?.(label);
          importTaskStore.progress(taskId, { label, done: curChapter - 1, total });
        }
      } catch { /* 忽略轮询错误 */ }
      await new Promise((r) => setTimeout(r, 400));
    }
  })();

  for (const ch of picked) {
    // 暂停：任务栏点「暂停」后，导入循环在每话开始前等待，点「继续」再往下走。
    while (importTaskStore.isPaused(taskId)) {
      await new Promise((r) => setTimeout(r, 300));
    }
    curChapter = done + 1;
    try {
      const r = await sources.importChapter({
        comicId: outComicId || undefined,
        taskId,
        sourceId: ctx.sourceId,
        sourceName: ctx.sourceName,
        title: ctx.title,
        cover: ctx.cover,
        comicUrl: ctx.comicUrl,
        bookId: ctx.bookId,
        chapterTitle: ch.title,
        chapterUrl: ch.url,
      });
      if (!outComicId) {
        outComicId = r.comicId;
        hooks.onComicId?.(outComicId);
      }
      done++;
    } catch (err) {
      failed++;
      if (failed === 1) hooks.onFirstError?.(err);
    }
    hooks.onChapterProgress?.(done, total, failed);
    importTaskStore.progress(taskId, {
      done, total, failed,
      label: `正在导入 ${ctx.title} · ${done}/${total} 话`,
    });
  }

  progAlive = false;
  return { comicId: outComicId, done, total, failed };
}
