
const ROLIA_PAGE_SIZE = 24;
const ROLIA_DEFAULT_BASE = "https://roliascan.com";
const ROLIA_DEFAULT_IMAGE_BASE = "https://roliascan.org";
const ROLIA_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// 站点题材全量 112 项：[post_tag id, 展示名（中文 + 站点英文原名，仅用于显示）]
// 排序按站点实际使用量降序（取证于 WP /wp-json/wp/v2/tags?orderby=count&order=desc）
const ROLIA_GENRES = [
  [17, "奇幻 Fantasy"], [5, "动作 Action"], [26, "剧情 Drama"],
  [2, "恋爱 Romance"], [19, "冒险 Adventure"], [61, "喜剧 Comedy"],
  [18, "韩漫 Manhwa"], [55, "异世界 Isekai"], [117, "福利 Ecchi"],
  [93, "日常 Slice of Life"], [56, "格斗 Martial Arts"], [149, "心理 Psychological"],
  [34, "悬疑 Mystery"], [11, "少年 Shounen"], [187, "血腥 Gore"],
  [29, "转生 Reincarnation"], [97, "日漫 Manga"], [65, "超自然 Supernatural"],
  [41, "条漫 Long Strip"], [40, "全彩 Full Color"], [33, "科幻 Sci-Fi"],
  [316, "悲剧 Tragedy"], [66, "历史 Historical"], [37, "时间旅行 Time Travel"],
  [48, "网漫 Web Comic"], [184, "惊悚 Thriller"], [14, "校园 School"],
  [47, "后宫 Harem"], [67, "恐怖 Horror"], [35, "国漫 Manhua"],
  [105, "青年 Seinen"], [68, "武侠 Wuxia"], [248, "犯罪 Crime"],
  [9, "体育 Sports"], [536, "性暴力 Sexual Violence"], [27, "校园生活 School Life"],
  [119, "成年角色 Adult Cast"], [404, "成人 Mature"], [46, "怪物 Monsters"],
  [49, "改编 Adaptation"], [45, "魔法 Magic"], [718, "仙侠 Xianxia"],
  [912, "哲理 Philosophical"], [244, "医疗 Medical"], [277, "游戏 Video Game"],
  [236, "生存 Survival"], [162, "恶魔 Demons"], [865, "超英 Superhero"],
  [110, "神话 Mythology"], [120, "都市奇幻 Urban Fantasy"], [1365, "玄幻 Xuanhuan"],
  [1504, "百合 Yuri"], [6, "超能力 Super Power"], [1408, "东方 Eastern"],
  [1451, "成人 Adult"], [8, "获奖 Award Winning"], [1130, "游戏 Game"],
  [134, "组织犯罪 Organized Crime"], [396, "机甲 Mecha"], [138, "职场 Workplace"],
  [742, "肉 Smut"], [228, "不良少年 Delinquents"], [429, "娱乐圈 Showbiz"],
  [287, "悬念 Suspense"], [131, "军事 Military"], [266, "料理 Cooking"],
  [616, "游戏 Video Games"], [231, "怪物娘 Monster Girls"], [10, "团队竞技 Team Sports"],
  [215, "幽灵 Ghosts"], [486, "暧昧向 Romantic Subtext"], [241, "末世 Post-Apocalyptic"],
  [209, "吸血鬼 Vampire"], [1190, "性转 Gender Bender"], [350, "网漫 Webtoon"],
  [355, "恶役千金 Villainess"], [1749, "魔法少女 Magical Girls"], [541, "恋爱关系 Love Status Quo"],
  [694, "音乐 Music"], [866, "官方全彩 Official Colored"], [1068, "搞笑 Gag Humor"],
  [605, "恶搞 Parody"], [206, "太空 Space"], [89, "美食 Gourmet"],
  [358, "格斗竞技 Combat Sports"], [505, "职场 Office Workers"], [577, "自出版 Self-Published"],
  [240, "动物 Animals"], [356, "黑手党 Mafia"], [617, "虚拟现实 Virtual Reality"],
  [1131, "重生 Regression"], [1132, "直播 Streaming"], [1133, "魂穿 Transmigiration"],
  [1146, "育儿 Childcare"], [98, "轻小说 Light Novel"], [1911, "其他 Other"],
  [202, "情色 Erotica"], [150, "侦探 Detective"], [163, "忍者 Ninja"],
  [716, "小说 Novel"], [1116, "擦边 Suggestive"], [717, "改编国漫 Adapted to Manhua"],
  [724, "变装 Crossdressing"], [570, "宅文化 Otaku Culture"], [551, "魔法性转 Magical Sex Shift"],
  [964, "复仇 Revenge"], [1062, "女性向 Josei"], [803, "外星人 Aliens"],
  [1071, "少女 Shoujo"], [1085, "逆后宫 Reverse Harem"], [1115, "丧尸 Zombies"],
  [2023, "百合 Shoujo Ai"],
];

// 站点作品类型 / 连载状态（取值域已实测）
// ★ 展示名统一采用「中文 英文」格式，与题材一致；**回传给接口时必须用英文原名**
//   （用 roliaGenreBare 取第一个空格之后的部分）。
//   v1.0.3：原先这两项是裸英文，用户反馈与题材的「中英文」风格不统一。
// ★ 分类里**不列 Novel**：Venera 没有文本渲染通道，纯文字章节点进去只能报错，
//   把它做成可点的分类等于给一个必然失败的入口（v1.0.5 移除）。
const ROLIA_TYPES = ["日漫 Manga", "韩漫 Manhwa", "国漫 Manhua"];
const ROLIA_STATUSES = ["连载中 Ongoing", "已完结 Completed", "暂停更新 Hiatus", "已取消 Cancelled"];

// 但内部仍要认得 Novel：详情页徽章解析、以及「屏蔽小说」开关都靠它。
const ROLIA_TYPE_NOVEL = "Novel";

// 站点英文原名 ↔ 展示名的双向映射（VALUES 含 Novel，LABEL 也给 Novel 留了展示名，
// 这样万一从别处拿到 Novel 值也能正常显示，不会变成裸英文）
const ROLIA_TYPE_VALUES = ROLIA_TYPES.map(roliaGenreBare).concat([ROLIA_TYPE_NOVEL]);
const ROLIA_TYPE_LABEL = {};
for (let ti = 0; ti < ROLIA_TYPES.length; ti++) {
  ROLIA_TYPE_LABEL[roliaGenreBare(ROLIA_TYPES[ti])] = ROLIA_TYPES[ti];
}
ROLIA_TYPE_LABEL[ROLIA_TYPE_NOVEL] = "小说 " + ROLIA_TYPE_NOVEL;

// ★ 可跳转的类型（不含 Novel）。分类页里已经没有 Novel 了，若还允许跳就会跳进一个
//   被「屏蔽小说」筛空的分类，等于又一个必然空白的入口。
const ROLIA_TYPE_JUMP = {};
for (let tj = 0; tj < ROLIA_TYPES.length; tj++) {
  ROLIA_TYPE_JUMP[roliaGenreBare(ROLIA_TYPES[tj])] = ROLIA_TYPES[tj];
}
const ROLIA_STATUS_VALUES = ROLIA_STATUSES.map(roliaGenreBare);
const ROLIA_STATUS_LABEL = {};
for (let si = 0; si < ROLIA_STATUSES.length; si++) {
  ROLIA_STATUS_LABEL[roliaGenreBare(ROLIA_STATUSES[si])] = ROLIA_STATUSES[si];
}

/**
 * 站点英文原名 → 「中文 英文」展示名。
 * ★ 幂等：传入的若已经是展示名（含中文前缀），会先用 roliaGenreBare 剥掉中文再查表，
 *   所以同一段文字被处理两次也不会变成「日漫 日漫 Manga」。
 *   查不到时原样返回（保留未知取值，不吞信息）。
 */
function roliaTypeLabel(v) {
  const s = roliaStr(v).trim();
  if (!s) return "";
  return ROLIA_TYPE_LABEL[roliaGenreBare(s)] || s;
}
function roliaStatusLabel(v) {
  const s = roliaStr(v).trim();
  if (!s) return "";
  return ROLIA_STATUS_LABEL[roliaGenreBare(s)] || s;
}

// 排序：★ optionList 用 "-" 分割「值-文本」，所以值和文本里都不能出现 "-"
const ROLIA_SORTS = [
  ["post_desc", "最新收录"],
  ["popular_desc", "最热"],
  ["release_desc", "最新发布"],
  ["post_asc", "最早收录"],
  ["release_asc", "最早发布"],
  ["title_asc", "标题 A→Z"],
  ["title_desc", "标题 Z→A"],
];

// 展示名 → 站点英文原名（"日常 Slice of Life" → "Slice of Life"）
// ★ 必须取「第一个空格之后」的全部，不能用 split(" ").pop()：
//   "Light Novel" 会被截成 "Novel" 而与真·Novel(716) 撞键，导致点标签跳错分类。
function roliaGenreBare(label) {
  const s = roliaStr(label);
  const sp = s.indexOf(" ");
  return sp > 0 ? s.slice(sp + 1) : s;
}

// 站点题材 id → 展示名（详情页把数字 tag id 映射回名字时用）
const ROLIA_GENRE_LABEL = {};
const ROLIA_GENRE_ID = {};
for (let gi = 0; gi < ROLIA_GENRES.length; gi++) {
  const gid = ROLIA_GENRES[gi][0];
  const gname = ROLIA_GENRES[gi][1];
  ROLIA_GENRE_LABEL[String(gid)] = gname;
  ROLIA_GENRE_ID[roliaGenreBare(gname)] = gid;
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function roliaStr(v) {
  return v === null || v === undefined ? "" : String(v);
}

function roliaPad2(n) {
  return n < 10 ? "0" + n : "" + n;
}

/** HTML 实体解码（站点标题/简介里大量实体，如 &#039; &hellip; &#8220;） */
function roliaDecodeEntities(input) {
  let s = roliaStr(input);
  s = s.replace(/&#x([0-9a-fA-F]+);/g, function (_m, hex) {
    return String.fromCharCode(parseInt(hex, 16));
  });
  s = s.replace(/&#(\d+);/g, function (_m, dec) {
    return String.fromCharCode(parseInt(dec, 10));
  });
  return s
    .replace(/&hellip;/g, "…")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&rsquo;|&lsquo;|&#039;/g, "'")
    .replace(/&ldquo;/g, "“")
    .replace(/&rdquo;/g, "”")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function roliaStripTags(input) {
  return roliaStr(input)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function roliaClean(input) {
  return roliaStripTags(roliaDecodeEntities(input));
}

function roliaAbs(url, base) {
  let s = roliaStr(url).trim().replace(/^['"]|['"]$/g, "");
  if (!s) return "";
  if (s.indexOf("//") === 0) return "https:" + s;
  if (/^https?:\/\//i.test(s)) return s;
  const root = roliaStr(base).replace(/\/+$/, "");
  if (s.charAt(0) === "/") return root + s;
  return root + "/" + s;
}

function roliaJsonHeaders(base, extra) {
  const h = {
    "User-Agent": ROLIA_UA,
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
  };
  const root = roliaStr(base).replace(/\/+$/, "");
  if (root) h["Referer"] = root + "/";
  if (extra) {
    for (const k in extra) {
      if (Object.prototype.hasOwnProperty.call(extra, k)) h[k] = extra[k];
    }
  }
  return h;
}

function roliaHtmlHeaders(base, referer) {
  const root = roliaStr(base).replace(/\/+$/, "");
  return {
    "User-Agent": ROLIA_UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
    "Referer": roliaStr(referer) || root + "/",
  };
}

function roliaAssert(res, what, url) {
  if (!res || typeof res.status !== "number") {
    throw new Error(what + "：没有任何响应");
  }
  if (res.status < 200 || res.status >= 400) {
    if (res.status === 403) {
      // 带 _t= 的是「防爬 token」通道。403 在这里几乎总是 token 无效/为空，
      // 而不是 UA —— 之前把两者混成一句诊断，把排查方向带偏了整整一轮。
      if (roliaStr(url).indexOf("_t=") >= 0) {
        throw new Error(what + " 被站点拒绝（HTTP 403）：章节接口校验未通过。"
          + "常见于防爬 token 无效/为空（引擎 Convert.md5 传字符串会静默失败）——"
          + "本源已内置纯 JS MD5 兜底，若仍 403 说明站点改了 token 算法。");
      }
      throw new Error(what + " 被站点拒绝（HTTP 403）。已实测：roliascan 对「非浏览器 User-Agent」一律 403，"
        + "若改了请求头（或站点改版）请检查本源的 UA 设置。");
    }
    throw new Error(what + " 请求失败（HTTP " + res.status + "）");
  }
  return res;
}

async function roliaGetJson(url, base, referer) {
  const res = roliaAssert(await Network.get(url, roliaJsonHeaders(base, referer ? { "Referer": referer } : null)), "接口", url);
  try {
    return JSON.parse(res.body);
  } catch (e) {
    throw new Error("接口返回的不是 JSON：" + roliaStr(res.body).slice(0, 140));
  }
}

/** 同上，但连响应头一起返回（WP REST 的 X-WP-TotalPages 要靠它拿 maxPage） */
async function roliaGetJsonEx(url, base) {
  const res = roliaAssert(await Network.get(url, roliaJsonHeaders(base, null)), "接口", url);
  let data = null;
  try {
    data = JSON.parse(res.body);
  } catch (e) {
    throw new Error("接口返回的不是 JSON：" + roliaStr(res.body).slice(0, 140));
  }
  return { data: data, headers: res.headers || {} };
}

/**
 * 大小写不敏感地取响应头。
 * Venera 返回的 headers 形态不统一（普通对象 / Dart Map 桥接），这里两条路径都兜住。
 */
function roliaHeaderOf(headers, name) {
  const want = roliaStr(name).toLowerCase();
  const h = headers || {};
  if (typeof h.get === "function" && typeof h.forEach === "function") {
    let found = "";
    try {
      h.forEach(function (v, k) {
        if (!found && roliaStr(k).toLowerCase() === want) found = roliaStr(v);
      });
    } catch (e) { /* 不是可遍历 Map，走下面的对象路径 */ }
    if (found) return found;
  }
  try {
    for (const k of Object.keys(h)) {
      if (roliaStr(k).toLowerCase() === want) return roliaStr(h[k]);
    }
  } catch (e) { /* ignore */ }
  return "";
}

async function roliaPostJson(url, base, payload) {
  const res = roliaAssert(
    await Network.post(url, roliaJsonHeaders(base, { "Content-Type": "application/json" }), JSON.stringify(payload)),
    "接口",
    url
  );
  try {
    return JSON.parse(res.body);
  } catch (e) {
    throw new Error("接口返回的不是 JSON：" + roliaStr(res.body).slice(0, 140));
  }
}

// ---------------------------------------------------------------------------
// 列表接口 POST /wp-json/manga/v1/load
// ---------------------------------------------------------------------------

function roliaLoadPayload(page, o) {
  return {
    page: page,
    search: roliaStr(o && o.search),
    years: "[]",
    genres: o && o.genres && o.genres.length ? JSON.stringify(o.genres) : "[]",
    types: o && o.types && o.types.length ? JSON.stringify(o.types) : "[]",
    statuses: o && o.statuses && o.statuses.length ? JSON.stringify(o.statuses) : "[]",
    sort: (o && o.sort) || "post_desc",
    genreMatchMode: (o && o.genreMatchMode) || "any",
  };
}

async function roliaLoadList(base, page, o) {
  const arr = await roliaPostJson(base + "/wp-json/manga/v1/load", base, roliaLoadPayload(page, o));
  if (!Array.isArray(arr)) throw new Error("列表接口返回格式异常（期望数组）");
  return arr;
}

/**
 * 计算 maxPage。
 * 站点每页固定 24 条：不满页 ⇒ 必是末页；满页才会去探一次下一页，
 * 避免出现「有下一页按钮、点进去却是空白」。
 */
async function roliaResolveMaxPage(base, page, o, count) {
  const cur = page < 1 ? 1 : page;
  if (count < ROLIA_PAGE_SIZE) return cur;
  try {
    const next = await roliaLoadList(base, cur + 1, o);
    return next.length > 0 ? cur + 1 : cur;
  } catch (e) {
    return cur + 1;
  }
}

function roliaDescription(v) {
  const s = roliaClean(v);
  if (!s || s === "No description available." || s === "N/A") return "";
  return s;
}

/** 列表项 → Comic（load 接口 / auth search / latest-chapters 三种形态通用） */
function roliaComic(item, base) {
  const it = item || {};
  const id = roliaStr(it.id !== undefined && it.id !== null ? it.id : it.manga_id).trim();
  // 站点给的是裸英文（"Manhwa"），显示统一转成「中文 英文」（v1.0.3）
  const type = roliaTypeLabel(it.type || it.manga_type);
  const status = roliaStatusLabel(it.status || it.manga_status);
  const sub = [];
  if (type) sub.push(type);
  if (status) sub.push(status);
  return new Comic({
    id: id,
    title: roliaClean(it.title) || "(无标题)",
    subTitle: sub.join(" · "),
    cover: roliaAbs(it.cover || it.thumbnail, base),
    tags: type ? [type] : [],
    description: roliaDescription(it.description),
  });
}

// ---------------------------------------------------------------------------
// 搜索：必须与网站 ?s= 同源
//
// ★ 2026-09-18 实测修正（v1.0.2）：
//   站点有三条搜索通道，结果各不相同。搜 "only see" 的对照：
//
//   ① POST /wp-json/manga/v1/load {search}      → 4 条，**不含**目标作品
//      （它是「整串子串」匹配，目标标题是《...the Only One I Can See》，没有连续的 "only see"）
//   ② POST /auth/search  {query,limit}          → 23 条，第一条就是目标（靠 alt_titles 别名命中）
//   ③ GET  /wp-json/wp/v2/search?search=&subtype=manga
//                                                → X-WP-Total 71 / 3 页，第一条就是目标，
//                                                  **且与网站 ?s= 页面第一条完全一致**
//
//   结论：网站 `?s=` 是 WordPress 原生结果页，对应的就是 ③。
//   旧版把 ① 当主链路，它「有结果但结果错」，于是②根本不会被触发 —— 这正是
//   「搜 'only see' 找不到《You're the Only One I Can See》」的根因。
// ---------------------------------------------------------------------------

/** ③ WordPress 核心 search：结果集与排序 = 网站 ?s= 页面 */
async function roliaSearchWpRest(base, keyword, page) {
  const cur = page && page > 0 ? page : 1;
  const url = base + "/wp-json/wp/v2/search?search=" + encodeURIComponent(keyword)
    + "&subtype=manga&per_page=" + ROLIA_PAGE_SIZE + "&page=" + cur;
  const r = await roliaGetJsonEx(url, base);
  const rows = Array.isArray(r.data) ? r.data : [];
  const totalPages = parseInt(roliaHeaderOf(r.headers, "X-WP-TotalPages"), 10);
  const maxPage = totalPages > 0
    ? totalPages
    // 响应头缺失时退回「满页才探下一页」
    : (rows.length >= ROLIA_PAGE_SIZE ? cur + 1 : cur);
  return { rows: rows, maxPage: maxPage };
}

/**
 * ③ 只给 id / title / url，**没有封面**，所以再用一次 `include=` 批量补齐
 * （WP REST 的 include 支持逗号分隔多 id，一页一次请求即可）。
 * ⚠️ include 的返回顺序不等于请求顺序，必须按 id 建 map 后按「搜索结果顺序」重组。
 */
async function roliaComicMetaByIds(base, ids) {
  const map = {};
  const list = [];
  for (const x of ids || []) {
    const s = roliaStr(x).trim();
    if (s && list.indexOf(s) < 0) list.push(s);
  }
  if (!list.length) return map;
  const url = base + "/wp-json/wp/v2/manga?include=" + list.join(",")
    + "&per_page=" + Math.min(list.length, 100)
    + "&_embed=wp:featuredmedia,wp:term";
  let rows = [];
  try {
    const r = await roliaGetJsonEx(url, base);
    rows = Array.isArray(r.data) ? r.data : [];
  } catch (e) {
    // 补不齐不拖垮主结果：id + 标题已足够点进详情页
    return map;
  }
  for (const it of rows) {
    const o = {};
    try {
      const fm = it._embedded && it._embedded["wp:featuredmedia"];
      if (fm && fm[0]) o.cover = roliaAbs(fm[0].source_url, base);
    } catch (e) { /* ignore */ }
    try {
      o.description = roliaClean(it.excerpt && it.excerpt.rendered)
        || roliaClean(it.content && it.content.rendered);
    } catch (e) { /* ignore */ }
    const tags = [];
    try {
      const terms = it._embedded && it._embedded["wp:term"];
      if (Array.isArray(terms)) {
        for (const grp of terms) {
          if (!Array.isArray(grp)) continue;
          for (const t of grp) {
            const n = roliaClean(t && t.name);
            if (n && tags.indexOf(n) < 0) tags.push(n);
          }
        }
      }
    } catch (e) { /* ignore */ }
    o.tags = tags.slice(0, 10);
    map[roliaStr(it.id).trim()] = o;
  }
  return map;
}

/**
 * ③ 的结果可能是 id 重复（同一作品多个 subtype 命中），必须先按 id 去重，
 * 保序才能跟网站顺序一致。
 */
function roliaSearchRowsToCards(base, rows, meta) {
  const seen = {};
  const out = [];
  for (const r of rows) {
    const id = roliaStr(r && r.id).trim();
    if (!id || seen[id]) continue;
    seen[id] = true;
    const extra = (meta && meta[id]) || {};
    const title = roliaClean(r && r.title);
    out.push(new Comic({
      id: id,
      title: title || "(无标题)",
      subTitle: "",
      cover: extra.cover || "",
      tags: extra.tags || [],
      description: roliaDescription(extra.description),
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 章节：token + 章节列表 + 章节内容
// ---------------------------------------------------------------------------

/**
 * 纯 JS MD5（RFC 1321）→ 32 位小写 hex。不依赖引擎 Convert。
 *
 * ★ 为什么必须有这条兜底：引擎侧 `case "md5": md5.convert(value)` 的形参是 List<int>，
 *   JS 侧传字符串会抛「type 'String' is not a subtype of type 'List<int>'」，
 *   而这个异常**不会中断 JS 流程**，token 会静默变成空串 → 请求带 `_t=` 空值 →
 *   站点回 403 {"success":false,"message":"Invalid request"}，看上去像「被反爬拦了」，
 *   实际是本地算不出 token。保留一条纯 JS 通道后，引擎版本差异再也踩不到。
 *   （已与 node:crypto 对拍 9/9 一致，含空串 / 中文 / 超长 / 标准向量）
 */
function roliaMd5Hex(str) {
  // 手写 UTF-8 编码：不依赖 unescape / TextEncoder（QuickJS 里前者属 Annex B，不保证存在）
  const s = roliaStr(str);
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) {
      bytes.push(c);
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const c2 = s.charCodeAt(i + 1);
      if (c2 >= 0xdc00 && c2 <= 0xdfff) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        i++;
        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    } else {
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const lo = bitLen % 4294967296;
  const hi = Math.floor(bitLen / 4294967296);
  bytes.push(lo & 0xff, (lo >>> 8) & 0xff, (lo >>> 16) & 0xff, (lo >>> 24) & 0xff);
  bytes.push(hi & 0xff, (hi >>> 8) & 0xff, (hi >>> 16) & 0xff, (hi >>> 24) & 0xff);

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const K = [];
  for (let i = 0; i < 64; i++) K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
  const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
             5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
             4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
             6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  const add = function (x, y) { return ((x >>> 0) + (y >>> 0)) >>> 0; };
  const rotl = function (x, n) { return ((x << n) | (x >>> (32 - n))) >>> 0; };
  for (let off = 0; off < bytes.length; off += 64) {
    const M = new Array(16);
    for (let j = 0; j < 16; j++) {
      M[j] = bytes[off + j * 4] | (bytes[off + j * 4 + 1] << 8)
        | (bytes[off + j * 4 + 2] << 16) | (bytes[off + j * 4 + 3] << 24);
    }
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = add(F, add(A, add(K[i], M[g])));
      A = D; D = C; C = B;
      B = add(B, rotl(F, S[i]));
    }
    a0 = add(a0, A); b0 = add(b0, B); c0 = add(c0, C); d0 = add(d0, D);
  }
  const hex8 = function (n) { let s = (n >>> 0).toString(16); while (s.length < 8) s = "0" + s; return s; };
  const word = function (n) {
    return hex8(((n & 0xff) << 24) | (((n >>> 8) & 0xff) << 16)
      | (((n >>> 16) & 0xff) << 8) | ((n >>> 24) & 0xff));
  };
  return word(a0) + word(b0) + word(c0) + word(d0);
}

/**
 * 章节接口防爬 token = md5(unix秒 + "mng_ch_" + UTC年月日时) 的前 16 位十六进制
 *
 * ★ 官方源 canonical 写法是 `Convert.md5(Convert.encodeUtf8(s))`（jm.js:79 / jm.js:858 /
 *   zaimanhua.js:50 都是这个形态）。**少一层 encodeUtf8 就会把字符串直接喂给
 *   dart 的 md5.convert(List<int>)** → 抛类型异常 → token 变空 → 章节接口 403。
 *   这里走引擎通道 + 结果校验，校验不过就用上面的纯 JS 实现兜底，并对最终 token 做形状断言。
 */
function roliaChapterToken() {
  const ts = Math.floor(Date.now() / 1000);
  const d = new Date(ts * 1000);
  const hour = roliaStr(d.getUTCFullYear()) + roliaPad2(d.getUTCMonth() + 1)
    + roliaPad2(d.getUTCDate()) + roliaPad2(d.getUTCHours());
  const raw = roliaStr(ts) + "mng_ch_" + hour;

  let hex = "";
  try {
    if (typeof Convert !== "undefined" && typeof Convert.md5 === "function"
      && typeof Convert.encodeUtf8 === "function" && typeof Convert.hexEncode === "function") {
      hex = roliaStr(Convert.hexEncode(Convert.md5(Convert.encodeUtf8(raw))));
    }
  } catch (e) {
    hex = "";
  }
  if (!/^[0-9a-f]{32}$/.test(hex)) hex = roliaMd5Hex(raw);

  const token = hex.slice(0, 16);
  if (!/^[0-9a-f]{16}$/.test(token)) {
    throw new Error("章节接口 token 生成失败（引擎 Convert.md5 与内置 MD5 均未产出合法摘要），"
      + "无法拉取章节列表 —— 请把本条日志连同 Venera 版本一起反馈。");
  }
  return { token: token, ts: ts };
}

/**
 * 过滤掉读不了的纯文字章节。
 * ★ 为什么是「过滤」而不是「标个记让人点」：标了记用户照样会点，点了照样报错，
 *   等于把一个必然失败的入口摆在列表里。直接不列，列表里就只剩能读的。
 *   若一部作品**全部**章节都是文字，则由调用方抛明确错误（见 loadInfo）。
 */
function roliaReadableChapters(entries) {
  const out = [];
  for (const c of entries || []) {
    if (roliaStr(c && c.chapter_type) === "text") continue;
    out.push(c);
  }
  return out;
}

/**
 * 章节**必须升序**（第 1 话在前）：用户在 Venera 里读完第 10 话点「下一话」应当是第 11 话。
 * v1.0.2 之前用 order=DESC（最新在前），导致「下一话」是第 9 话 —— 已修。
 *
 * ★ 除了让服务端 ASC，这里再做一层**本地数值排序**：
 *   1) 服务端将来若改成字符串比较，"10" 会排在 "9" 前面；
 *   2) 小数话号（如 12.5）、卷号混排等边界也要稳。
 *   取不到数字的章节（番外/特典）排在最后，并保持原有相对顺序。
 */
function roliaChapterNum(c) {
  const m = roliaStr(c && c.chapter).match(/-?\d+(?:\.\d+)?/);
  if (!m) return NaN;
  const n = parseFloat(m[0]);
  return isNaN(n) ? NaN : n;
}

function roliaSortChaptersAsc(list) {
  const arr = (list || []).slice();
  arr.sort(function (a, b) {
    const na = roliaChapterNum(a);
    const nb = roliaChapterNum(b);
    const aOk = !isNaN(na);
    const bOk = !isNaN(nb);
    if (aOk && bOk) {
      if (na !== nb) return na - nb;
      const ia = parseFloat(roliaStr(a && a.id)) || 0;
      const ib = parseFloat(roliaStr(b && b.id)) || 0;
      return ia - ib;
    }
    if (aOk) return -1;
    if (bOk) return 1;
    return 0;
  });
  return arr;
}

/** 拉取作品的全部章节原始对象（limit 上限 500，has_more 时按 offset 续拉） */
async function roliaFetchChapters(base, mangaId) {
  const all = [];
  let offset = 0;
  for (let guard = 0; guard < 20; guard++) {
    const t = roliaChapterToken();
    const url = base + "/auth/manga-chapters?manga_id=" + encodeURIComponent(mangaId)
      + "&offset=" + offset + "&limit=500&order=ASC&_t=" + t.token + "&_ts=" + t.ts;
    const data = await roliaGetJson(url, base);
    const list = data && Array.isArray(data.chapters) ? data.chapters : [];
    for (let i = 0; i < list.length; i++) all.push(list[i]);
    offset += list.length;
    if (list.length === 0) break;
    if (data && data.has_more === false) break;
    if (list.length < 500) break;
  }
  return roliaSortChaptersAsc(all);
}

function roliaChapterLabel(c) {
  const num = roliaStr(c && c.chapter).trim();
  const name = roliaClean(c && c.title).trim();
  const isText = roliaStr(c && c.chapter_type) === "text";
  let label = num ? "第 " + num + " 话" : "未知章节";
  if (name && name !== "N/A") label += " · " + name;
  if (isText) label += "（文字）";
  return label;
}

/**
 * ★ 必须用 Map，不能用普通对象。
 * JS 会把形如 "321092" 的整数型键按数值升序重排，普通对象会把章节顺序彻底洗牌；
 * Map 严格保留插入顺序。
 */
function roliaChapterMap(entries) {
  const m = new Map();
  for (let i = 0; i < entries.length; i++) {
    const c = entries[i];
    const cid = roliaStr(c && c.id).trim();
    if (!cid || m.has(cid)) continue;
    m.set(cid, roliaChapterLabel(c));
  }
  return m;
}

function roliaIsChapterImage(u) {
  const s = roliaStr(u).toLowerCase();
  if (!/\.(?:jpe?g|png|webp|gif|avif)(?:\?|#|$)/.test(s)) return false;
  if (s.indexOf("/storage/chapters/") < 0) return false; // 正文图唯一可靠特征（已实测）
  if (/(?:logo|avatar|banner|icon|placeholder|loading|blank|spacer|pixel)/.test(s)) return false;
  return true;
}

/** 从 HTML 里抽取正文漫画图（按 /storage/chapters/ 白名单过滤封面/推荐图） */
function roliaExtractImages(html, baseUrl) {
  const out = [];
  const text = roliaStr(html);
  const re = /(?:data-src|data-lazy-src|data-original|data-url|src)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const u = roliaAbs(roliaDecodeEntities(m[1]), baseUrl);
    if (!/^https?:\/\//i.test(u)) continue;
    if (!roliaIsChapterImage(u)) continue;
    if (out.indexOf(u) < 0) out.push(u);
  }
  return out;
}

/** 兜底：直接抓阅读页正文图（章节内容接口异常时使用） */
async function roliaImagesFromReadPage(base, mangaId, chapterId) {
  const entries = await roliaFetchChapters(base, mangaId);
  let target = null;
  for (let i = 0; i < entries.length; i++) {
    if (roliaStr(entries[i] && entries[i].id) === roliaStr(chapterId)) {
      target = entries[i];
      break;
    }
  }
  const readUrl = roliaStr(target && target.url) || (base + "/");
  const res = await Network.get(readUrl, roliaHtmlHeaders(base, base));
  if (!res || res.status < 200 || res.status >= 400) return [];
  return roliaExtractImages(res.body, readUrl);
}

// ---------------------------------------------------------------------------
// 详情页 HTML：类型 / 状态 / 年份 / 简介（这些字段 REST 接口不提供，已实测 taxonomies 404）
// ---------------------------------------------------------------------------

function roliaParseDetailHtml(html) {
  const out = { type: "", status: "", year: "", description: "", cover: "" };
  const text = roliaStr(html);
  if (!text) return out;

  // 简介：站点用单引号写 meta（<meta name='description' content='...'>）
  let m = text.match(/<meta\s+name=['"]description['"]\s+content=['"]([\s\S]{0,1500}?)['"]\s*\/?>/i);
  if (!m) m = text.match(/<meta\s+content=['"]([\s\S]{0,1500}?)['"]\s+name=['"]description['"]/i);
  if (m) out.description = roliaClean(m[1]);

  // 类型 / 状态 / 年份：<!-- Type/Status/Year badges --> 与 <!-- Stats --> 之间的徽章区
  const b = text.match(/Type\/Status\/Year\s+badges\s*-->([\s\S]{0,3000}?)(?:<!--\s*Stats|<!--\s*Author|<!--\s*Genres)/i);
  if (b) {
    const parts = b[1].replace(/<[^>]*>/g, "|").split("|");
    for (let i = 0; i < parts.length; i++) {
      const v = roliaDecodeEntities(parts[i]).trim();
      if (!v) continue;
      if (!out.type && ROLIA_TYPE_VALUES.indexOf(v) >= 0) out.type = v;
      else if (!out.status && ROLIA_STATUS_VALUES.indexOf(v) >= 0) out.status = v;
      else if (!out.year && /^(?:19|20)\d{2}$/.test(v)) out.year = v;
    }
  }

  // 封面兜底
  const oi = text.match(/<meta\s+property=['"]og:image['"]\s+content=['"]([^'"]+)['"]/i);
  if (oi) out.cover = roliaDecodeEntities(oi[1]);
  return out;
}

// ===========================================================================
// 漫画源定义
// ===========================================================================

class Roliascan extends ComicSource {
  name = "Roliascan";

  key = "roliascan";

  version = "1.0.6";

  minAppVersion = "1.5.0";

  // 更新地址：本文件为自维护副本，留空表示不参与官方源自动更新
  url = "";

  static baseUrl = ROLIA_DEFAULT_BASE;
  static imageBase = ROLIA_DEFAULT_IMAGE_BASE;

  /**
   * v1.0.4：域名改成**下拉选择**，一键切换。
   * 选项名单来自 `research/probe_contract3.txt` 的活体矩阵，两条硬结论：
   *   · 接口（load / 详情 HTML / 章节）只有 `roliascan.com`、`www.roliascan.com` 完整；
   *     `roliascan.org` 系一律 404；`roliascans.org` 详情可用但**列表只返回 3 条**。
   *   · 正文图 `/storage/chapters/` 只有 `roliascan.org`、`www.roliascan.org` 出得来；
   *     `roliascan.com` 系对该路径返回 **404**（com 只放封面 `/content/media/`）。
   * 所以两个下拉的候选并不相同，不能互相串用。
   *
   * 另配两个「自定义」输入框（留空即不启用）：下拉是封闭集合，站点哪天换域名
   * 就只能靠它兜底，否则用户会被锁死在过期选项里。
   */
  settings = {
    base_url: {
      title: "Content Site",
      type: "select",
      options: [
        { value: "https://roliascan.com", text: "roliascan.com（主站 · 推荐）" },
        { value: "https://www.roliascan.com", text: "www.roliascan.com（完整镜像）" },
        { value: "https://roliascans.org", text: "roliascans.org ⚠ 列表仅 3 条，仅当上面两个都连不上时选" },
      ],
      default: ROLIA_DEFAULT_BASE,
    },
    image_base: {
      title: "Image Site",
      type: "select",
      options: [
        { value: "https://roliascan.org", text: "roliascan.org（正文图 · 推荐）" },
        { value: "https://www.roliascan.org", text: "www.roliascan.org（镜像）" },
        { value: "https://roliascan.com", text: "roliascan.com（仅封面，正文图 404）" },
      ],
      default: ROLIA_DEFAULT_IMAGE_BASE,
    },
    base_url_custom: {
      title: "Custom Content Site",
      type: "input",
      validator: null,
      default: "",
    },
    image_base_custom: {
      title: "Custom Image Site",
      type: "input",
      validator: null,
      default: "",
    },
    // Venera 读不了纯文字章节，默认把小说作品从列表里筛掉（开关关掉可恢复显示）
    hide_novel: {
      title: "Hide Novels",
      type: "switch",
      default: true,
    },
  };

  translation = {
    "zh_CN": {
      "Content Site": "内容站点（接口 / 详情 / 章节都走它，默认 roliascan.com）",
      "Image Site": "图片站点（正文图专用域，默认 roliascan.org；该域才提供 /storage/ 图片）",
      "Custom Content Site": "自定义内容站点（留空则使用上面的下拉；站点换域名时填这里，需带 https://）",
      "Custom Image Site": "自定义图片站点（留空则使用上面的下拉；站点换图床时填这里，需带 https://）",
      "Hide Novels": "屏蔽小说（小说是纯文字、Venera 无法阅读，开启后不在列表里显示；关掉则照常显示）",
    },
    "zh_TW": {
      "Content Site": "內容站點（介面 / 詳情 / 章節都走它，預設 roliascan.com）",
      "Image Site": "圖片站點（正文圖專用域，預設 roliascan.org）",
      "Custom Content Site": "自訂內容站點（留空則使用上方下拉；站點換域名時填這裡，需帶 https://）",
      "Custom Image Site": "自訂圖片站點（留空則使用上方下拉；站點換圖床時填這裡，需帶 https://）",
      "Hide Novels": "屏蔽小說（小說是純文字、Venera 無法閱讀，開啟後不在列表裡顯示；關掉則照常顯示）",
    },
    "en": {},
  };

  static normalize(u, fallback) {
    const s = roliaStr(u).trim().replace(/\/+$/, "");
    return /^https?:\/\/[^/]+$/i.test(s) ? s : fallback;
  }

  /**
   * 取某个域名设置：**自定义输入优先**，其次下拉，最后常量兜底。
   * ★ 每一处都要自己 try/catch 读设置——`init()` 是在 `Future.delayed(50ms)` 里
   *   不 await 执行的，存在竞态；而且解析期（parse）读设置会直接让源装不进去。
   */
  static pickHost(src, customKey, selectKey, fallback) {
    let custom = "";
    try {
      custom = roliaStr(src.loadSetting(customKey)).trim();
    } catch (e) {
      custom = "";
    }
    if (custom) {
      const c = Roliascan.normalize(custom, "");
      if (c) return c; // 填了就用（填了非法值会自动回落到下面）
    }
    let sel = "";
    try {
      sel = roliaStr(src.loadSetting(selectKey)).trim();
    } catch (e) {
      sel = "";
    }
    return Roliascan.normalize(sel, fallback);
  }

  /** 是否屏蔽小说（type = Novel 的作品）。解析期读设置会直接让源装不进去，所以只在这里读。 */
  static hideNovel(src) {
    let v = null;
    try {
      v = src.loadSetting("hide_novel");
    } catch (e) {
      v = null;
    }
    return v === true || v === "true" || v === 1;
  }

  static applySettings(src) {
    Roliascan.baseUrl = Roliascan.pickHost(src, "base_url_custom", "base_url", ROLIA_DEFAULT_BASE);
    Roliascan.imageBase = Roliascan.pickHost(src, "image_base_custom", "image_base", ROLIA_DEFAULT_IMAGE_BASE);
    return Roliascan.baseUrl;
  }

  /**
   * 列表层筛掉小说。
   * ★ 只在**展示层**过滤，分页仍按过滤前的条数算（否则某页被滤掉几条后会误判成末页，漏掉后面几页）。
   */
  static stripNovelsRaw(hide, items) {
    if (!hide) return items;
    const out = [];
    for (const it of items || []) {
      if (roliaStr(it && it.type).trim() === ROLIA_TYPE_NOVEL) continue;
      out.push(it);
    }
    return out;
  }

  static stripNovels(src, items) {
    return Roliascan.stripNovelsRaw(Roliascan.hideNovel(src), items);
  }

  /**
   * ★ init() 在客户端是被 Future.delayed(50ms) 丢掉回调里执行的（不 await），
   * 有竞态风险；所以每个入口都会再调一次 applySettings()，保证设置一定生效。
   */
  init() {
    Roliascan.applySettings(this);
  }

  // -------------------------------------------------------------------------
  // 探索页：一次请求内并发拉多个分区
  // -------------------------------------------------------------------------
  explore = [
    {
      title: "Roliascan",
      type: "singlePageWithMultiPart",
      load: async () => {
        const base = Roliascan.applySettings(this);
        const hide = Roliascan.hideNovel(this);

        const latest = async () => {
          const data = await roliaPostJson(base + "/wp-json/manga/v1/latest-chapters?page=1", base, {});
          const rows = data && Array.isArray(data.data) ? data.data : [];
          const seen = {};
          const comics = [];
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i] || {};
            const id = roliaStr(r.manga_id).trim();
            if (!id || seen[id]) continue; // 同一作品的多个章节只保留最新一条
            if (hide && roliaStr(r.manga_type).trim() === ROLIA_TYPE_NOVEL) continue;
            seen[id] = true;
            const tp = roliaTypeLabel(r.manga_type);
            comics.push(
              new Comic({
                id: id,
                title: roliaClean(r.title) || "(无标题)",
                subTitle: [tp, roliaStatusLabel(r.manga_status)].filter(Boolean).join(" · "),
                cover: roliaAbs(r.cover, base),
                tags: tp ? [tp] : [],
                description: "",
              })
            );
          }
          return comics;
        };

        const sorted = async (sort) => {
          const arr = Roliascan.stripNovelsRaw(hide, await roliaLoadList(base, 1, { sort: sort }));
          return arr.map((it) => roliaComic(it, base));
        };

        const typed = async (type) => {
          const arr = Roliascan.stripNovelsRaw(hide, await roliaLoadList(base, 1, { types: [type] }));
          return arr.map((it) => roliaComic(it, base));
        };

        const jobs = [
          latest().then((c) => ["最近更新", c]).catch(() => null),
          sorted("popular_desc").then((c) => ["热门排行", c]).catch(() => null),
          sorted("post_desc").then((c) => ["最新收录", c]).catch(() => null),
          sorted("release_desc").then((c) => ["最近发布", c]).catch(() => null),
          typed("Manhwa").then((c) => ["韩漫 Manhwa", c]).catch(() => null),
          typed("Manga").then((c) => ["日漫 Manga", c]).catch(() => null),
        ];

        const results = await Promise.all(jobs);
        const out = {};
        for (let i = 0; i < results.length; i++) {
          const r = results[i];
          if (r && r[1] && r[1].length) out[r[0]] = r[1];
        }
        if (Object.keys(out).length === 0) {
          throw new Error("探索页所有分区都加载失败，请检查网络或站点地址设置（当前：" + base + "）");
        }
        return out;
      },
    },
  ];

  // -------------------------------------------------------------------------
  // 分类页
  // -------------------------------------------------------------------------
  category = {
    title: "Roliascan",
    parts: [
      {
        name: "题材",
        type: "fixed",
        categories: ROLIA_GENRES.map(function (g) {
          return {
            label: g[1],
            target: { page: "category", attributes: { category: g[1], param: "genre:" + g[0] } },
          };
        }),
      },
      {
        name: "类型",
        type: "fixed",
        categories: ROLIA_TYPES.map(function (t) {
          return {
            label: t,
            // param 里必须是站点英文名（接口不认中文），category 用展示名做页标题
            target: { page: "category", attributes: { category: t, param: "type:" + roliaGenreBare(t) } },
          };
        }),
      },
      {
        name: "状态",
        type: "fixed",
        categories: ROLIA_STATUSES.map(function (s) {
          return {
            label: s,
            target: { page: "category", attributes: { category: s, param: "status:" + roliaGenreBare(s) } },
          };
        }),
      },
    ],
    enableRankingPage: false,
  };

  // -------------------------------------------------------------------------
  // 分类漫画列表
  // param 编码了筛选维度：genre:<id> / type:<名称> / status:<名称>
  // -------------------------------------------------------------------------
  categoryComics = {
    optionList: [
      {
        label: "排序",
        options: ROLIA_SORTS.map(function (s) {
          return s[0] + "-" + s[1];
        }),
        notShowWhen: null,
        showWhen: null,
      },
      {
        label: "多题材匹配",
        options: ["any-任一题材", "all-全部题材"],
        notShowWhen: null,
        showWhen: null,
      },
    ],

    load: async (category, param, options, page) => {
      const base = Roliascan.applySettings(this);
      const opts = options && options.length ? options : [];
      const sort = opts[0] || ROLIA_SORTS[0][0];
      const mode = opts[1] === "all" ? "all" : "any";
      const p = roliaStr(param);
      const cur = page && page > 0 ? page : 1;

      const q = { sort: sort, genreMatchMode: mode };
      if (p.indexOf("genre:") === 0) {
        q.genres = [parseInt(p.slice(6), 10)];
      } else if (p.indexOf("type:") === 0) {
        const v = roliaGenreBare(p.slice(5));
        if (ROLIA_TYPE_VALUES.indexOf(v) >= 0) q.types = [v];
      } else if (p.indexOf("status:") === 0) {
        const v = roliaGenreBare(p.slice(7));
        if (ROLIA_STATUS_VALUES.indexOf(v) >= 0) q.statuses = [v];
      }

      const arr = await roliaLoadList(base, cur, q);
      const shown = Roliascan.stripNovels(this, arr);
      return {
        comics: shown.map((it) => roliaComic(it, base)),
        // ★ 分页按**过滤前**的条数算，否则某页被滤掉几条就会被误判成末页
        maxPage: await roliaResolveMaxPage(base, cur, q, arr.length),
      };
    },
  };

  // -------------------------------------------------------------------------
  // 搜索
  // 优先走列表接口的 search 参数（可分页、字段最全）；
  // 若无结果再退回站内 /auth/search 做模糊匹配（单页）。
  // -------------------------------------------------------------------------
  search = {
    // WordPress 核心 search 不支持排序，结果由站点按相关性给出。
    // 与其摆一个点了没反应的排序下拉，不如不给（诚实比好看重要）。
    optionList: [],

    load: async (keyword, options, page) => {
      const base = Roliascan.applySettings(this);
      const key = roliaStr(keyword).trim();
      const cur = page && page > 0 ? page : 1;
      if (!key) return { comics: [], maxPage: 1 };

      let err = null;

      // ① 主链路：WordPress 核心 search —— 与网站 ?s= 同源。
      //    ⚠️ 这条通道的结果**不带 type**，所以「屏蔽小说」管不到它；
      //       小说作品仍可能出现在这里，点进去会由 loadInfo 给出明确说明。
      try {
        const r = await roliaSearchWpRest(base, key, cur);
        if (r.rows.length > 0) {
          const meta = await roliaComicMetaByIds(base, r.rows.map((x) => x.id));
          return { comics: roliaSearchRowsToCards(base, r.rows, meta), maxPage: r.maxPage };
        }
      } catch (e) {
        err = e;
      }
      if (cur > 1) return { comics: [], maxPage: cur };

      // ② 兜底：站点自研搜索（命中别名 / 作者 / 简介，字段齐全，单页一次给全）
      try {
        const data = await roliaPostJson(base + "/auth/search", base, { query: key, limit: 100 });
        const rows = data && Array.isArray(data.results) ? data.results : [];
        if (rows.length > 0) {
          // 这条通道的结果带 type，可以筛小说
          const shown = Roliascan.stripNovels(this, rows);
          return { comics: shown.map((it) => roliaComic(it, base)), maxPage: 1 };
        }
      } catch (e2) {
        if (!err) err = e2;
      }

      // ③ 最后兜底：列表接口的 search 参数（整串子串匹配，命中率最低）
      try {
        const arr = Roliascan.stripNovels(this, await roliaLoadList(base, 1, { search: key, sort: ROLIA_SORTS[0][0] }));
        if (arr.length > 0) {
          return { comics: arr.map((it) => roliaComic(it, base)), maxPage: 1 };
        }
      } catch (e3) {
        if (!err) err = e3;
      }

      // 三条都空：若过程中抛出过真实错误，如实上报，不要伪装成「没有结果」
      if (err) throw err;
      return { comics: [], maxPage: 1 };
    },

    enableTagsSuggestions: false,
  };

  // -------------------------------------------------------------------------
  // 作品详情 / 章节内容
  // -------------------------------------------------------------------------
  comic = {
    loadInfo: async (id) => {
      const base = Roliascan.applySettings(this);
      const mid = (roliaStr(id).match(/\d+/) || [roliaStr(id)])[0];
      if (!mid) throw new Error("漫画 id 无效：" + roliaStr(id));

      // 1) WP REST：标题 / 封面 / 题材 / 作者 / 链接
      const wp = await roliaGetJson(
        base + "/wp-json/wp/v2/manga/" + encodeURIComponent(mid) + "?_embed=wp:featuredmedia,wp:term",
        base
      );
      const title = roliaClean(wp && wp.title && wp.title.rendered) || "漫画 " + mid;
      const slug = roliaStr(wp && wp.slug).trim();
      const link = /^https?:\/\//i.test(roliaStr(wp && wp.link))
        ? roliaStr(wp.link)
        : base + "/manga/" + slug + "/";
      // 收录时间：站点常存在「条目已建、章节未传」的占位作品，报错时要能说清这一点
      const publishDate = roliaStr(wp && wp.date).replace(/T.*$/, "").trim();

      // 2) 封面
      let cover = "";
      const emb = (wp && wp._embedded) || {};
      const fm = emb["wp:featuredmedia"];
      if (Array.isArray(fm) && fm.length) cover = roliaStr(fm[0] && fm[0].source_url);

      // 3) 题材 / 作者：优先 _embedded 里的名称，回退用 tags 数字 id 查静态表
      const genreList = [];
      const authorList = [];
      const terms = emb["wp:term"];
      if (Array.isArray(terms)) {
        for (let g = 0; g < terms.length; g++) {
          const grp = terms[g];
          if (!Array.isArray(grp) || !grp.length) continue;
          const tax = roliaStr(grp[0] && grp[0].taxonomy);
          for (let k = 0; k < grp.length; k++) {
            const nm = roliaClean(grp[k] && grp[k].name).trim();
            if (!nm) continue;
            if (tax === "post_tag") {
              // 站点给的是英文原名（Action），统一换成「中文 英文」展示名（v1.0.3）
              const gid = ROLIA_GENRE_ID[nm];
              genreList.push(gid !== undefined ? ROLIA_GENRE_LABEL[String(gid)] : nm);
            } else if (tax === "manga_author") authorList.push(nm);
          }
        }
      }
      if (genreList.length === 0 && Array.isArray(wp && wp.tags)) {
        for (let t = 0; t < wp.tags.length; t++) {
          const nm = ROLIA_GENRE_LABEL[roliaStr(wp.tags[t])];
          if (nm) genreList.push(nm);
        }
      }

      // 4) 详情页（类型/状态/年份/简介）+ 章节列表，并发
      let detail = { type: "", status: "", year: "", description: "", cover: "" };
      let chapters = new Map();
      let chapterError = null;

      let totalChapters = 0;
      let textChapters = 0;
      const jobs = [
        roliaFetchChapters(base, mid)
          .then(function (entries) {
            totalChapters = (entries || []).length;
            const readable = roliaReadableChapters(entries);
            textChapters = totalChapters - readable.length;
            chapters = roliaChapterMap(readable);
          })
          .catch(function (e) {
            chapterError = e;
          }),
        Network.get(link, roliaHtmlHeaders(base, base))
          .then(function (res) {
            if (res && res.status >= 200 && res.status < 400) detail = roliaParseDetailHtml(res.body);
          })
          .catch(function () {}),
      ];
      await Promise.all(jobs);

      if (chapters.size === 0) {
        // ① 请求本身失败（403 / 网络 / token）——把真实原因带出来
        if (chapterError) {
          throw new Error("章节列表请求失败：" + roliaStr(chapterError.message || chapterError)
            + "（漫画 id=" + mid + "）");
        }
        // ② 全都是文字章节 ⇒ 这是一部小说，直接说清原因，
        //    而不是给出一堆点不开的章节让用户逐个试错。
        if (totalChapters > 0 && textChapters === totalChapters) {
          throw new Error("《" + title + "》是小说 / 纯文字作品：共 " + totalChapters
            + " 章全部是没有图片的正文，Venera 的章节只支持图片、没有文本渲染通道，无法阅读。"
            + "请在站点网页版阅读；若不想在列表里看到这类作品，可在设置里开启「屏蔽小说」。");
        }
        // ③ 接口正常返回但 chapters 为空 ⇒ **站点自己还没有上传章节**（不是本源的故障）。
        //    这类「条目已建、章节未传」的占位作品在该站并不少见（如 Rooster Fighter）。
        //    原文案「没有取到章节列表」听起来像源坏了，会误导排查方向。
        throw new Error("《" + title + "》站点尚未上传任何章节（章节接口返回 total=0），"
          + "这不是本源的问题。"
          + (publishDate ? "该作品收录于 " + publishDate + "，可能还在准备中。" : "")
          + "可到站点页面确认：" + link);
      }

      const tags = {};
      if (authorList.length) tags["作者"] = authorList;
      if (genreList.length) tags["题材"] = genreList;
      if (detail.type) tags["类型"] = [roliaTypeLabel(detail.type)];
      if (detail.status) tags["状态"] = [roliaStatusLabel(detail.status)];
      if (detail.year) tags["年份"] = [detail.year];

      return {
        title: title,
        cover: cover || roliaDecodeEntities(detail.cover) || "",
        description: detail.description || "",
        tags: tags,
        chapters: chapters,
        isFavorite: false,
        url: link,
        recommend: [],
      };
    },

    loadEp: async (comicId, epId) => {
      const base = Roliascan.applySettings(this);
      const cid = (roliaStr(epId).match(/\d+/) || [roliaStr(epId)])[0];
      if (!cid) {
        // 空 epId 通常不是用户点错了，而是上一环节「章节列表」没取到（如 token 失败）的次生现象，
        // 原文案只说「id 无效」，会把排查方向带偏。
        throw new Error("章节 id 为空（入参 " + JSON.stringify(roliaStr(epId)) + "）。"
          + "若此前章节列表加载失败，请先返回详情页重新加载再进章节。");
      }

      let data = null;
      let apiError = null;
      try {
        data = await roliaGetJson(base + "/auth/chapter-content?chapter_id=" + encodeURIComponent(cid), base);
      } catch (e) {
        apiError = e;
      }

      const images = [];
      if (data && Array.isArray(data.images)) {
        for (let i = 0; i < data.images.length; i++) {
          const u = roliaAbs(data.images[i], base);
          if (u && images.indexOf(u) < 0) images.push(u);
        }
      }
      if (images.length) return { images: images };

      // 文字章节（仅 Novel 类型会出现）：正文是 HTML 段落，Venera 没有文本渲染通道。
      // 尽量抽出正文内嵌的插图，抽不到就给出明确原因。
      if (data && roliaStr(data.chapter_type) === "text") {
        const inline = roliaExtractImages(data.content, base);
        if (inline.length) return { images: inline };
        throw new Error("本章是小说/文字章节（Novel），正文为纯文字，Venera 阅读器只能渲染图片、无法显示文字。"
          + "请在浏览器中打开站点阅读。");
      }

      // 接口异常 → 抓阅读页兜底
      const mid = (roliaStr(comicId).match(/\d+/) || [roliaStr(comicId)])[0];
      if (mid) {
        try {
          const fallback = await roliaImagesFromReadPage(base, mid, cid);
          if (fallback.length) return { images: fallback };
        } catch (e) {
          // 忽略，走下面的报错
        }
      }

      throw new Error("没有取到本章图片（chapter_id=" + cid + "）"
        + (apiError ? "，接口异常：" + roliaStr(apiError.message || apiError) : "")
        + "。若站点改版请更新本源。");
    },

    /**
     * 正文图片托管在 roliascan.org。
     * ★ 实测：该域对「非浏览器 User-Agent」返回 403（不带 UA / 带浏览器 UA 均 200）。
     *   引擎在 headers 缺 UA 时会自动补一个 Chrome webUA，本来就已安全；
     *   这里仍然显式带上浏览器 UA，避免将来引擎行为变化或用户改域名后踩坑。
     *   Referer 指向内容站（实测 UA / UA+Referer 均为 200）。
     */
    onImageLoad: (url, comicId, epId) => {
      Roliascan.applySettings(this);
      const target = roliaStr(url);
      return {
        url: target,
        method: "GET",
        headers: {
          "User-Agent": ROLIA_UA,
          "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
          "Referer": Roliascan.baseUrl + "/",
        },
        // 兜底：去掉 Referer 只用 UA 重试（实测同样 200）
        onLoadFailed: () => ({
          url: target,
          method: "GET",
          headers: {
            "User-Agent": ROLIA_UA,
            "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          },
        }),
      };
    },

    onThumbnailLoad: (url) => {
      Roliascan.applySettings(this);
      return {
        headers: {
          "User-Agent": ROLIA_UA,
          "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          "Referer": Roliascan.baseUrl + "/",
        },
      };
    },

    /**
     * 点标签 → 跳分类页。
     * ★ 按 namespace 决定命中优先级：本站 "Manga"/"Manhwa"/"Manhua" 既是题材(post_tag)
     *   又是类型(manga_type)，"Novel" 同理；从哪个标签区点进去就该走哪个维度。
     *   作者之类无法映射的标签一律兜底为搜索。
     */
    onClickTag: (namespace, tag) => {
      const name = roliaStr(tag).trim();
      const ns = roliaStr(namespace).trim();
      // ★ 名字可能是「中文 英文」展示名，也可能是纯英文（详情页标签两种都会出现），
      //   一律先剥成站点英文名再查表。
      const bare = roliaGenreBare(name);
      const genreId = ROLIA_GENRE_ID[bare];
      const typeHit = ROLIA_TYPE_JUMP[bare]; // 不含 Novel：分类里没有它，跳过去就是空页
      const statusHit = ROLIA_STATUS_LABEL[bare];

      const order = ns === "类型" ? ["type", "genre", "status"]
        : ns === "状态" ? ["status", "genre", "type"]
          : ["genre", "type", "status"];

      for (let i = 0; i < order.length; i++) {
        const kind = order[i];
        if (kind === "genre" && genreId !== undefined) {
          return { page: "category", attributes: { category: name, param: "genre:" + genreId } };
        }
        if (kind === "type" && typeHit) {
          return { page: "category", attributes: { category: typeHit, param: "type:" + bare } };
        }
        if (kind === "status" && statusHit) {
          return { page: "category", attributes: { category: statusHit, param: "status:" + bare } };
        }
      }
      return { page: "search", attributes: { keyword: name } };
    },

    enableTagsTranslate: false,
  };
}
