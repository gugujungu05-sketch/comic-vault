/**
 * 在线来源「标签屏蔽」本地存储。
 *
 * 每个书源、抽奖机各自维护一份「被屏蔽标签」清单：用户在屏蔽设置里整合该源
 * （或所有源）的标签题材后多选，带这些标签的书在发现/搜索/抽奖结果里都不出现。
 *
 * 屏蔽只影响"展示/抽取"，不改书源脚本、不影响已收藏的书；纯本地偏好，
 * 用 localStorage 持久化，无需登录即可生效。
 *
 * 存储标签「原文」（展示友好），匹配时再归一化（小写、去空格标点），
 * 与后端 normalizeTag 对齐，简繁/标点/空格差异不影响匹配。
 */

const LS_KEY = 'cv-blocked-tags';

/** 抽奖机全局屏蔽使用的固定 key */
export const LOTTERY_SCOPE = '__lottery__';
/** 全品类聚合检索（SearchPage）使用的屏蔽 key —— 统一定义，避免设置页与检索页 scope 错位 */
export const UNISEARCH_SCOPE = '__unisearch__';
/** 「全部漫画/全部小说」聚合视图使用的屏蔽 key（按 tab 区分） */
export const allScope = (tab: 'comic' | 'novel') => `__all_${tab}__`;

type BlockMap = Record<string, string[]>;

function read(): BlockMap {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch { return {}; }
}

function write(map: BlockMap) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(map)); } catch { /* 忽略配额/隐私模式 */ }
}

/** 与后端 normalizeTag 保持一致：去空白/标点/符号并转小写 */
export function normalizeTag(t: string): string {
  return String(t || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/**
 * 判断一个标签是否为元数据字段（作者/更新时间/状态/书名等），而非题材标签。
 * 与后端 js-sources.js 的 isMetaTagValue 保持一致，作为前端兜底防线：
 * 旧缓存/部分源把作者、日期、书名塞进 tags 数组时，不在详情页当标签显示。
 */
export function isMetaTag(t: string): boolean {
  const s = String(t ?? '').trim();
  if (!s) return true;
  if (/^\d{1,4}[-/.]\d{1,2}([-/.]\d{1,4})?([\sT]\d{1,2}:\d{2}(:\d{2})?)?$/.test(s)) return true;
  if (/^\d{8,13}$/.test(s)) return true;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) return true;
  if (/^https?:\/\//i.test(s) || /^www\./i.test(s)) return true;
  if (/^\s*(作者|作者名|原作者|画师|作画|插画|出版社|状态|连载状态|更新|更新时间|时间|日期|书名|标题|阅读线路|译者|人气|点击|字数|章节|年份|出版|author|artist|status|update|time|date|title)\s*[:：]/i.test(s)) return true;
  if (/^(连载中|连载|完结|已完结|ongoing|completed|連載中|完結)$/i.test(s)) return true;
  return false;
}

const META_PREFIX_RE = /^(作者|作者名|原作者|画师|作画|插画|出版社|状态|连载状态|更新|更新时间|时间|日期|书名|标题|阅读线路|译者|人气|点击|字数|章节|年份|author|artist|status|update|time|date|title)$/i;
/** 去掉「xxx:yyy」前缀：元数据分组整条丢弃；题材/分类分组保留冒号后的纯标签值 */
function stripTagPrefix(s: string): string {
  const m = s.match(/^\s*([^:：]{1,8})[:：](.+)$/);
  if (!m) return s;
  if (META_PREFIX_RE.test(m[1].trim())) return '';
  return m[2].trim();
}

/** 摊平标签字段（数组或 {分组:[...]} 对象）为「纯题材标签」数组，剔除元数据 */
export function genreTags(raw: unknown, exclude: string[] = []): string[] {
  const arr = Array.isArray(raw)
    ? raw.map(String)
    : (raw && typeof raw === 'object' ? Object.values(raw).flat().map(String) : []);
  const exKeys = exclude.map(normalizeTag).filter(Boolean);
  const out: string[] = [];
  for (const t of arr) {
    const s = stripTagPrefix(String(t ?? '').trim());
    if (!s || isMetaTag(s) || out.includes(s)) continue;
    // 排除与书名/作者完全相同的项（部分源把它们平铺进 tags，无元数据前缀）
    const k = normalizeTag(s);
    if (exKeys.some((e) => e === k)) continue;
    out.push(s);
  }
  return out;
}

/** 按归一化 key 去重，保留首个原文 */
function dedupeKeepOriginal(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const k = normalizeTag(t);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

export const blockedTags = {
  /** 取某个 scope（源 id / __lottery__ / __all_*__）的屏蔽标签原文 */
  get(scope: string): string[] {
    const arr = read()[scope];
    return Array.isArray(arr) ? arr : [];
  },

  /** 设置某个 scope 的屏蔽标签（存原文，按归一化去重）；传空数组即清除 */
  set(scope: string, tags: string[]) {
    const map = read();
    const list = dedupeKeepOriginal(tags);
    if (list.length) map[scope] = list;
    else delete map[scope];
    write(map);
  },

  /** 是否屏蔽了某本书：任一标签归一化后等于/包含屏蔽项即命中 */
  isBlocked(tags: string[] | undefined, blocked: string[]): boolean {
    if (!blocked?.length || !tags?.length) return false;
    const set = new Set(blocked.map(normalizeTag).filter(Boolean));
    return tags.some((t) => {
      const n = normalizeTag(t);
      if (!n) return false;
      for (const b of set) if (b && (n === b || n.includes(b))) return true;
      return false;
    });
  },

  /** 合并多个 scope 的屏蔽清单（聚合视图：各源 + 聚合自身），保留原文 */
  merge(...scopes: string[]): string[] {
    const map = read();
    const all: string[] = [];
    for (const s of scopes) for (const t of (map[s] || [])) all.push(t);
    return dedupeKeepOriginal(all);
  },
};
