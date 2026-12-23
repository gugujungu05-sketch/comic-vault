/**
 * 全品类聚合检索（漫画 / 轻小说 / 动画 / 影视 / 游戏 / 音乐）
 *
 * 说明：本模块是「聚合检索」，把若干公开元数据 API 归一化成统一结构，
 * 让用户一次搜索就能看到多品类条目 + 各平台的多语言译名 + 正版发布/观看信息。
 * 数据来自各公开元数据库，本模块不声称"比谁更全"，只做聚合与规范化。
 *
 * 数据源（免费、无需 API Key）：
 *   - AniList GraphQL：ACGN 全品类（MANGA/NOVEL/ANIME/MOVIE/MUSIC），
 *     多语言标题与同义词、简介、封面、评分、人气、标签、年份、集/话/卷数、
 *     制作公司、原作来源、正版授权标记、官方外链（观看 / 官方 / 社交）、分集观看地址。
 *
 * 所有上游请求都在服务端发起以规避跨域；单个源失败优雅降级，不影响其它源。
 */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.js';
import { vndbSearch, vndbDetail, vndbTitleMatch, loadVndbCatalog, queryLibrary } from './vndb.js';
import { SOURCES as META_SOURCES, search as metaSearch, detail as metaDetail } from './meta-sources.js';

const ANILIST = 'https://graphql.anilist.co';
const UA_DEFAULT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36';

/* ------------------------------ 中文本地化（零成本本地映射 + GLM 按需翻译缓存） ------------------------------ */
/* AniList 的简介/标签几乎全是英文，原生语言标题是日文。中文元数据库（Bangumi/维基）在部分环境不可达，
   因此采用两层策略：① 常见标签/枚举用本地映射即时中文化；② 标题/简介用 GLM 文本翻译后落盘缓存，
   只翻一次（详情打开时按需），后续命中缓存不再消耗 token。参考 VeneraX「识别/翻译解耦 + 预翻译缓存」思路。 */

const I18N_FILE = path.join(DATA_DIR, 'unisearch-i18n-v2.json');
// v1 缓存同样含已翻译落盘的中文标题/简介/译名对照（70 条），旧版只读 v2 导致这些本地沉淀被浪费、
// 大量作品反复"现翻译"。合并两份离线缓存，命中率翻倍、零 token、云端立即可用。
const I18N_FILE_V1 = path.join(DATA_DIR, 'unisearch-i18n.json');
let i18nCache = null;
function loadI18n() {
  if (i18nCache) return i18nCache;
  i18nCache = {};
  // v1 先读、v2 后读：v2 是较新的翻译结果，同 id 时覆盖 v1
  for (const file of [I18N_FILE_V1, I18N_FILE]) {
    try {
      const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [id, val] of Object.entries(obj || {})) {
        i18nCache[id] = { ...(i18nCache[id] || {}), ...val };
      }
    } catch { /* 单个文件缺失/损坏不影响另一份 */ }
  }
  return i18nCache;
}
function saveI18n() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(I18N_FILE, JSON.stringify(i18nCache || {}, null, 2), 'utf8');
  } catch { /* 缓存写失败不影响功能 */ }
}
/* 详情杂项翻译去重：同一条目并发打开只触发一次后台 GLM 翻译 */
const metaInFlight = new Set();
function getI18n(id) { return loadI18n()[id] || null; }
function putI18n(id, patch) {
  const c = loadI18n();
  c[id] = { ...(c[id] || {}), ...patch, ts: Date.now() };
  saveI18n();
}

/* 常见英文标签 → 中文（AniList tags/genres 是有限枚举，本地映射零延迟零成本） */
const TAG_ZH = {
  'Action':'动作','Adventure':'冒险','Comedy':'喜剧','Drama':'剧情','Fantasy':'奇幻','Horror':'恐怖','Mystery':'悬疑',
  'Romance':'恋爱','Sci-Fi':'科幻','Slice of Life':'日常','Sports':'运动','Supernatural':'超自然','Thriller':'惊悚',
  'Psychological':'心理','Historical':'历史','Military':'军事','Mecha':'机甲','Music':'音乐','School':'校园',
  'Shounen':'少年','Shoujo':'少女','Seinen':'青年','Josei':'女性','Kids':'儿童','Family':'家庭','Harem':'后宫',
  'Isekai':'异世界','Reincarnation':'转生','Time Loop':'时间循环','Time Travel':'穿越时空','Time Manipulation':'时间操控',
  'Magic':'魔法','Superpower':'超能力','Martial Arts':'武侠','Samurai':'武士','Ninja':'忍者','Pirates':'海盗',
  'Detective':'侦探','Crime':'犯罪','Political':'政治','War':'战争','Survival':'生存','Post-Apocalyptic':'末世',
  'Cyberpunk':'赛博朋克','Space':'太空','Aliens':'外星人','Kaiju':'怪兽','Monster':'怪物','Demons':'恶魔',
  'Ghosts':'幽灵','Vampires':'吸血鬼','Witches':'魔女','Mythology':'神话','Folklore':'民俗','Philosophy':'哲学',
  'Religion':'宗教','Space Opera':'太空歌剧','Gunfighter':'枪战','Western':'西部','Superhero':'超级英雄',
  'Team Sports':'团队运动','Football':'足球','Basketball':'篮球','Baseball':'棒球','Volleyball':'排球','Rugby':'橄榄球',
  'Golf':'高尔夫','Tennis':'网球','Boxing':'拳击','Wrestling':'摔跤','Racing':'赛车','Fishing':'钓鱼',
  'Cooking':'美食','Gourmet':'美食','Music Industry':'音乐产业','Idols':'偶像','Acting':'演艺','Art':'艺术',
  'Photography':'摄影','Journalism':'新闻','Business':'商业','Medicine':'医疗','Law':'法律','Courtroom':'法庭',
  'Food':'美食','Travel':'旅行','Nature':'自然','Animals':'动物','Kemonomimi':'兽耳','Nekomimi':'猫耳',
  'Crossdressing':'女装','Gender Bending':'性转','Cosplay':'角色扮演','Otaku Culture':'御宅文化','Gaming':'游戏',
  'Anime Industry':'动画产业','Manga Industry':'漫画产业','Award Winning':'获奖作品','Adaptation':'改编',
  'Original':'原创','Visual Novel':'视觉小说','Erotica':'情色','Ecchi':'绅士','Gore':'血腥','Violence':'暴力',
  'Male Protagonist':'男主角','Female Protagonist':'女主角','Primarily Teen Cast':'青少年主角','Ensemble Cast':'群像剧',
  'Found Family':'寻亲','Coming of Age':'成长','Friendship':'友情','Rivalry':'宿敌','Revenge':'复仇',
  'Tragedy':'悲剧','Melancholy':'忧郁','Emotional':'情感','Feel Good':'治愈','Iyashikei':'治愈系','Wholesome':'温馨',
  'Dark':'黑暗','Gritty':'写实','Satire':'讽刺','Parody':'恶搞','Slapstick':'搞笑','Deadpan':'冷幽默',
  'Time Manipulation':'时间操控','Memory Manipulation':'记忆操控','Mind Control':'精神控制','Illusions':'幻觉',
  'Dream':'梦境','Alternate Universe':'平行世界','Isekai':'异世界','Transport':'穿越','Summoning':'召唤',
  'Dragons':'龙','Elf':'精灵','Dwarves':'矮人','Fairy':'妖精','Gods':'神明','Angels':'天使','Fallen Angels':'堕天使',
  'Giant Robots':'巨型机器人','Mecha':'机甲','Cyborg':'赛博格','Android':'仿生人','AI':'人工智能',
  'Steampunk':'蒸汽朋克','Dieselpunk':'柴油朋克','Atom Punk':'原子朋克','Retro':'复古','Vintage':'复古',
  'College':'大学','High School':'高中','Middle School':'初中','Elementary School':'小学','Workplace':'职场',
  'Childhood Friends':'青梅竹马','Siblings':'兄弟姐妹','Parents':'父母','Teacher-Student':'师生','Master-Servant':'主仆',
  'Butler':'管家','Maid':'女仆','Idol':'偶像','Princess':'公主','Prince':'王子','King':'国王','Queen':'女王',
  'Villain':'反派','Anti-Hero':'反英雄','Hero':'英雄','Chosen One':'天选之人','Destiny':'命运','Fate':'命运',
  'Swordplay':'剑术','Archery':'射箭','Magic Knight':'魔法骑士','Assassin':'刺客','Mercenary':'佣兵','Knight':'骑士',
  'Witch':'魔女','Wizard':'巫师','Sorcerer':'术士','Shaman':'萨满','Onmyouji':'阴阳师','Yokai':'妖怪',
  'Gambling':'赌博','Psychological Game':'心理博弈','Chess':'棋类','Board Game':'桌游','Video Games':'电子游戏',
  'Delinquents':'不良少年','Yakuza':'黑道','Gang':'帮派','Terrorism':'恐怖主义','Spy':'间谍','Assassination':'暗杀',
  'Heist':'盗贼','Treasure Hunt':'寻宝','Archaeology':'考古','Fossils':'化石','Dinosaurs':'恐龙',
  'Apocalypse':'末日','Zombies':'丧尸','Plague':'瘟疫','Disaster':'灾难','Natural Disaster':'自然灾害',
  'Time Skip':'时间跳跃','Memory Loss':'失忆','Amnesia':'失忆','Reincarnation':'转生','Isekai':'异世界',
  'Transmigration':'穿越','Possession':'附身','Body Swap':'身体互换','Immortality':'永生','Curse':'诅咒',
  'Contract':'契约','Pact':'契约','Sacrifice':'献祭','Resurrection':'复活','Afterlife':'来世','Reincarnation':'转世',
  'Hospital':'医院','Prison':'监狱','Court':'法庭','Politics':'政治','Election':'选举','Revolution':'革命',
  'Space Station':'空间站','Moon':'月球','Mars':'火星','Galaxy':'银河','Universe':'宇宙','Dimension':'次元',
  'Virtual Reality':'虚拟现实','Simulation':'模拟','Game World':'游戏世界','Dungeon':'地下城','Labyrinth':'迷宫',
  'Treasure':'宝藏','Quest':'任务','Journey':'旅程','Pilgrimage':'朝圣','Road Trip':'公路旅行',
  'Solo Leveling':'单人升级','Level Up':'升级','System':'系统','Skill':'技能','Ranking':'排名','Tournament':'大赛',
  'Betrayal':'背叛','Loyalty':'忠诚','Honor':'荣誉','Duty':'责任','Sacrifice':'牺牲','Redemption':'救赎',
  'Forbidden Love':'禁忌之恋','First Love':'初恋','Unrequited Love':'单恋','Love Triangle':'三角恋','Marriage':'婚姻',
  'Wedding':'婚礼','Pregnancy':'怀孕','Baby':'婴儿','Childhood':'童年','Growth':'成长','Coming Home':'归乡',
  'Black Comedy':'黑色幽默','Absurdist':'荒诞','Surreal':'超现实','Experimental':'实验性','Avant Garde':'先锋',
  'Gothic':'哥特','Noir':'黑色电影','Film Noir':'黑色电影','Splatter':'血浆','Torture':'酷刑','Psychological Horror':'心理恐怖',
  'Body Horror':'肉体恐怖','Cosmic Horror':'宇宙恐怖','Eldritch':'诡秘','Lovecraftian':'克苏鲁',
  'Space Western':'太空西部','Space Fantasy':'太空奇幻','Planetary Romance':'行星传奇','Solar System':'太阳系',
  // Apple App Store / Apple Music 分类（iTunes 来源标签中文化）
  'Games':'游戏','Entertainment':'娱乐','Education':'教育','Lifestyle':'生活','Health & Fitness':'健康健美',
  'Photo & Video':'摄影与录像','Social Networking':'社交','Reference':'参考资料','Travel':'旅行',
  'Shopping':'购物','Sports':'体育','News':'新闻','Business':'商务','Utilities':'工具','Productivity':'效率',
  'Finance':'财务','Weather':'天气','Food & Drink':'美食佳饮','Stickers':'贴纸','Catalog':'商品',
  'Newsstand':'报刊杂志','Role Playing':'角色扮演','Puzzle':'益智','Strategy':'策略','Simulation':'模拟',
  'Racing':'竞速','Casual':'休闲','Board':'桌游','Card':'卡牌','Music & Audio':'音乐','Books':'图书',
  'Comics':'漫画','Manga':'漫画','Kids Games':'儿童游戏','Action Games':'动作游戏',
};

const FORMAT_ZH = {
  TV:'TV 动画', TV_SHORT:'短篇动画', MOVIE:'剧场版', OVA:'OVA', ONA:'网络动画', SPECIAL:'特别篇',
  MANGA:'漫画', NOVEL:'轻小说', ONE_SHOT:'短篇漫画', MUSIC:'音乐', GAME:'游戏',
};
const STATUS_ZH = {
  FINISHED:'已完结', ONGOING:'连载中', RELEASING:'连载中', NOT_YET_RELEASED:'未播出',
  CANCELLED:'已取消', HIATUS:'休刊中',
};
const ORIGIN_ZH = {
  MANGA:'漫画改编', LIGHT_NOVEL:'轻小说改编', NOVEL:'小说改编', ORIGINAL:'原创',
  VISUAL_NOVEL:'视觉小说改编', VIDEO_GAME:'游戏改编', OTHER:'其它', MANGA_ADAPTATION:'漫画改编',
};
const COUNTRY_ZH = {
  JP:'日本', CN:'中国', KR:'韩国', TW:'中国台湾', HK:'中国香港', US:'美国', GB:'英国',
  FR:'法国', DE:'德国', CA:'加拿大', AU:'澳大利亚', IT:'意大利', ES:'西班牙', RU:'俄罗斯',
};
function zhTag(t) { return TAG_ZH[t] || t; }
function localizedTags(tags) { return (tags || []).map((t) => zhTag(String(t))); }

/* 用 GLM 文本翻译（思考模型必须开思考，6s 左右；只在详情/批量按需触发，结果落盘缓存） */
async function glmTranslate(payload) {
  const db = loadDbSafe();
  const t = (db?.settings && db.settings.translate) || {};
  const key = String(t.apiKey || '');
  const baseUrl = String(t.baseUrl || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
  const model = fastTextModel(baseUrl, t.model);
  if (!key) return null;
  const prompt = '你是ACG领域翻译。把下面的内容翻译成简体中文：作品名用通用中文译名（无译名则音译），简介自然流畅，标签用简短中文词。只输出一行合法JSON，不要多余文字，格式：{"title":"...","desc":"...","tags":["...","..."]}\n原文：' + JSON.stringify(payload);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 45000);
  try {
    const r = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
      body: JSON.stringify(fastTextBody(baseUrl, model, prompt, 2048)),
      signal: ac.signal,
    });
    if (!r.ok) return null;
    const j = await r.json();
    const content = j?.choices?.[0]?.message?.content;
    if (!content) return null;
    const match = String(content).match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    return {
      title: typeof parsed.title === 'string' ? parsed.title : '',
      desc: typeof parsed.desc === 'string' ? parsed.desc : '',
      tags: Array.isArray(parsed.tags) ? parsed.tags.filter((x) => typeof x === 'string') : [],
    };
  } catch { return null; }
  finally { clearTimeout(timer); }
}
/* 批量翻译：一次 GLM 调用翻译多条（标题/简介/标签），按 id 返回。效率远高于逐条调用。 */
async function glmTranslateBatch(items) {
  const db = loadDbSafe();
  const t = (db?.settings && db.settings.translate) || {};
  const key = String(t.apiKey || '');
  const baseUrl = String(t.baseUrl || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
  const model = fastTextModel(baseUrl, t.model);
  // 本地数据包兜底：GLM key 失效/无 key 时，用内置中文资料至少把热门作品的标题/简介/标签翻出来。
  // 这样即使翻译服务不可用，也不会出现「完全不翻译 / 只翻译名字」。
  const zhFallback = () => {
    const out = {};
    for (const it of (items || [])) {
      const pack = matchZhPack(it.title, it.id ? String(it.id).replace(/^anilist:/, '') : '');
      if (!pack) continue;
      const title = String(pack.titleZh || pack.title || '').trim();
      const desc = String(pack.description || '').trim();
      const tags = Array.isArray(pack.tags) ? pack.tags.filter((x) => typeof x === 'string') : [];
      if (title || desc) out[it.id] = { title, desc, tags, _src: 'pack' };
    }
    return out;
  };
  if (!items.length) return {};
  if (!key) return zhFallback();
  const input = items.map((it) => ({ id: it.id, title: it.title || '', desc: (it.desc || '').slice(0, 500), tags: (it.tags || []).slice(0, 8) }));
  const prompt = '你是ACG领域翻译。把数组里每一条翻译成简体中文：作品名用通用中文译名（无译名则音译），简介自然流畅，标签用简短中文词。只输出一个合法JSON数组，元素顺序与输入一致，每个元素格式：{"id":"原id","title":"...","desc":"...","tags":["..."]}，不要多余文字。\n原文数组：' + JSON.stringify(input);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 60000);
  try {
    const r = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
      // 纯文本批量翻译用非思考的 air（关闭 thinking），避免思考链吃掉 token 导致空结果/错位
      body: JSON.stringify(fastTextBody(baseUrl, model, prompt, 8192)),
      signal: ac.signal,
    });
    if (!r.ok) return zhFallback(); // 401 key 过期等：走本地数据包兜底
    const j = await r.json();
    let content = j?.choices?.[0]?.message?.content;
    // 思考模型偶尔把结果放在 reasoning 之后，剥离 <think> 标签
    if (content && typeof content === 'string' && content.includes('<think>')) {
      content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    }
    if (!content) return zhFallback();
    const match = String(content).match(/\[[\s\S]*\]/);
    if (!match) return zhFallback();
    const arr = JSON.parse(match[0]);
    const out = {};
    for (const row of (Array.isArray(arr) ? arr : [])) {
      if (!row || !row.id) continue;
      const src = items.find((x) => x.id === row.id);
      const title = typeof row.title === 'string' ? row.title.trim() : '';
      const desc = typeof row.desc === 'string' ? row.desc.trim() : '';
      /* 幻觉校验：GLM 偶发把两条结果错位（A 的 id 配 B 的标题/简介）。
         只在「原文与译文都是 CJK」时用汉字重合度粗判——因为翻译后必然不含原文的拉丁字母，
         若对拉丁字母原文也做重合校验，会误杀所有「罗马音/英文原名 → 中文」的正常翻译。 */
      if (src && src.desc && desc && /[\u4e00-\u9fff]/.test(src.desc)) {
        const clean = (s) => String(s).replace(/[\s\W]/g, '');
        const a = clean(src.desc).slice(0, 40);
        const b = clean(desc);
        let overlap = 0;
        for (let i = 0; i < a.length - 1; i += 1) if (b.includes(a.slice(i, i + 2))) { overlap += 1; if (overlap >= 2) break; }
        if (!overlap && !b.includes(clean(src.title).slice(0, 2))) continue;  // 疑似错位，丢弃整条
      }
      out[row.id] = {
        title,
        desc,
        tags: Array.isArray(row.tags) ? row.tags.filter((x) => typeof x === 'string') : [],
      };
    }
    // GLM 没翻出的条目，用本地数据包补齐（热门作品即使 key 失效也有中文）
    const fb = zhFallback();
    for (const [id, v] of Object.entries(fb)) if (!out[id] || (!out[id].title && !out[id].desc)) out[id] = v;
    return out;
  } catch { return zhFallback(); }
  finally { clearTimeout(timer); }
}
function loadDbSafe() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'db.json'), 'utf8')); }
  catch { return null; }
}

/* 文本翻译任务专用模型：thinking 模型（glm-5.3-flash 等）思考链会吃掉大量时间，
   榜单/详情后台翻译 60s 仍返回空 → 用户看到"还要现翻译、一直是英文"。
   纯文本批量翻译用 glm-4.5-air（实测 1-6s、质量稳定、无思考链），并显式关闭 thinking。
   仅当 baseUrl 不是智谱（用户自定义 OpenAI 兼容服务）时尊重用户配置的模型。 */
function fastTextModel(baseUrl, configured) {
  if (!/bigmodel\.cn/i.test(String(baseUrl || ''))) return String(configured || 'glm-4-flash');
  // 智谱：thinking 系列一律换成极快的 air；非 thinking 的 flash/air 保留
  if (/glm-(5\.|4\.5|4\.6|4\.1v-thinking)/i.test(String(configured || ''))) return 'glm-4.5-air';
  return String(configured || 'glm-4.5-air');
}
function fastTextBody(baseUrl, model, prompt, maxTokens) {
  const body = { model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens || 4096 };
  if (/bigmodel\.cn/i.test(String(baseUrl || ''))) body.thinking = { type: 'disabled' };
  return body;
}

/* 后台预热中文译名：榜单/搜索结果里未翻译的 AniList 条目，自动批量送 GLM 翻译并落盘缓存。
 * 这样即使用户前端缓存了旧版本（不会主动调 /localize），只要重新拉了榜单数据，
 * 服务端就会把中文备好，前端一 rebuild 就是中文标题+中文简介。
 * 纯后台、去重、限流，绝不阻塞接口响应。 */
const warmInFlight = new Set();
function warmTranslateBackground(items) {
  try {
    const pending = (items || []).filter((m) => {
      if (!m || !String(m.id || '').startsWith('anilist:')) return false;
      if (getI18n(m.id) || warmInFlight.has(m.id)) return false;
      const hasZh = /[\u4e00-\u9fff]/.test(String(m.title || '')) && !/[\u3040-\u30ff]/.test(String(m.title || ''));
      // 已是中文标题且简介也中文的无需翻译
      if (hasZh && /[\u4e00-\u9fff]/.test(String(m.description || ''))) return false;
      return true;
    }).slice(0, 12);
    if (!pending.length) return;
    pending.forEach((m) => warmInFlight.add(m.id));
    setImmediate(async () => {
      try {
        const map = await glmTranslateBatch(pending.map((m) => ({
          id: m.id, title: m.title || '', desc: m.description || '', tags: m.tagsOriginal || m.tags || [],
        })));
        for (const [id, zh] of Object.entries(map)) {
          if (zh && (zh.title || zh.desc)) putI18n(id, zh);
        }
      } catch { /* 预热失败不影响功能，下次再试 */ }
      finally { pending.forEach((m) => warmInFlight.delete(m.id)); }
    });
  } catch { /* 忽略 */ }
}

/* 详情「杂项字段」中文化：角色名 / 制作人员 / 制作公司 / 榜单语境 / 相关作品标题 / 分集标题。
   这些字段 AniList 返回英文或罗马音（Frieren / MADHOUSE / highest rated all time），
   标题简介翻译函数 glmTranslate 不覆盖它们，用户看到「角色介绍什么都还是英文」。
   做法：把去重后的字符串数组一次性交给 GLM 翻译，用「原文→译文」配对回填并做幻觉校验，落盘缓存。

   ⚠️ 重要修复（2026-11-29）：旧实现用 {"i":序号,"zh":...} 让 GLM 只回填序号，
   但思考模型 glm-5.3-flash 输出的序号经常整体错位一位（实测把「立花泷」的译文标到
   「宫水三叶」的序号上），导致缓存里 5 条 metaMap 全部串位（角色张冠李戴）。
   新实现要求 GLM 在每条里原样回带 src 原文，用它做 key 精确回填，从根源杜绝错位。 */
async function glmTranslateMeta(items) {
  const db = loadDbSafe();
  const t = (db?.settings && db.settings.translate) || {};
  const key = String(t.apiKey || '');
  const baseUrl = String(t.baseUrl || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
  const model = fastTextModel(baseUrl, t.model);
  if (!key || !items.length) return {};
  // 精简 prompt：思考模型对长 prompt + 多条字符串很慢（30 条偶发 >95s 超时）。
  // 优先保留角色/相关作品/制作/榜单，分集标题只取前面几条，总量控制在 24 条内。
  // src 必须原样照抄输入（不翻译、不改写），用它在服务端精确匹配，避免按序号错位的老问题。
  const prompt = '你是ACG翻译。把数组每条字符串翻成简体中文：人名用通用译名(无则音译)，公司名用通行译名，榜单语境翻成简短中文，作品名用通用译名，分集标题翻成自然中文。只输出JSON数组，每个元素为{"src":"原文","zh":"中文"}，src必须逐字照抄输入的原文(不翻译不改写)，顺序可变但要一一对应，不要多余文字。\n' + JSON.stringify(items);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 40000);
  try {
    const r = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      // 独立连接：长驻服务的全局 fetch 连接池常被发现页预热/并发请求占满，
      // 导致这里的 GLM 调用排队 90s+；Connection: close 用短连接绕开。
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}`, 'Connection': 'close' },
      body: JSON.stringify(fastTextBody(baseUrl, model, prompt, 4096)),
      signal: ac.signal,
    });
    if (!r.ok) return {};
    const j = await r.json();
    let content = j?.choices?.[0]?.message?.content;
    if (content && typeof content === 'string' && content.includes('<think>')) {
      content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    }
    if (!content) return {};
    const match = String(content).match(/\[[\s\S]*\]/);
    if (!match) return {};
    const arr = JSON.parse(match[0]);
    const itemSet = new Set(items);
    const out = {};
    for (const row of (Array.isArray(arr) ? arr : [])) {
      // 用原文精确匹配；同时兼容模型万一仍返回旧格式 i 的情况（不信任 i，只信任 src）
      const src = typeof row?.src === 'string' ? row.src.trim() : '';
      const zh = typeof row?.zh === 'string' ? row.zh.trim() : '';
      if (!src || !zh || !itemSet.has(src)) continue;
      // 幻觉校验：拉丁字母/假名原文的译文必须含汉字（防原样返回/错位）；已是中文则保留
      if (/[\u3040-\u30ffA-Za-z]/.test(src) && !/[\u4e00-\u9fff]/.test(zh)) continue;
      // 防「张冠李戴」：译文不应与另一条输入的原文相同（模型串行症状）
      if (itemSet.has(zh) && zh !== src) continue;
      out[src] = zh;
    }
    return out;
  } catch { return {}; }
  finally { clearTimeout(timer); }
}
/* 把 metaMap 应用到详情条目的各字段；原文存到 xxxOriginal 供「查看原文」。
   角色/制作/相关作品现在中文优先用 AniList native（汉字），罗马音原文放 xxxOriginal；
   GLM 翻译的 key 是罗马音原文，所以对这些条目要翻译 xxxOriginal 回填到展示字段。 */
function applyMetaZh(item, map) {
  if (!map || !Object.keys(map).length) return;
  const tr = (s) => (map[s] || s);
  if (item.characters) for (const c of item.characters) {
    // 原文（罗马音）命中译文 → 覆盖展示名；native 已是中文则不动
    const orig = c.nameOriginal || c.name;
    const zh = map[orig];
    if (zh) { c.nameOriginal = orig; c.name = zh; }
    for (const v of (c.voiceActors || [])) {
      const vo = v.nameOriginal || v.name;
      const vzh = map[vo];
      if (vzh) { v.nameOriginal = vo; v.name = vzh; }
    }
  }
  if (item.staff) for (const s of item.staff) {
    const orig = s.nameOriginal || s.name;
    const zh = map[orig];
    if (zh) { s.nameOriginal = orig; s.name = zh; }
  }
  if (item.studios) for (const s of item.studios) {
    if (s.name && map[s.name]) { s.nameOriginal = s.name; s.name = tr(s.name); }
  }
  if (item.rankings) for (const r of item.rankings) {
    if (r.context && map[r.context]) { r.contextOriginal = r.context; r.context = tr(r.context); }
  }
  if (item.relations) for (const r of item.relations) {
    const orig = r.titleOriginal || r.title;
    const zh = map[orig];
    if (zh) { r.titleOriginal = orig; r.title = zh; }
  }
  if (item.streamingEpisodes) for (const e of item.streamingEpisodes) {
    if (e.title && map[e.title]) { e.titleOriginal = e.title; e.title = tr(e.title); }
  }
}

/* native 是否为「可当中文直接展示」的汉字名：含汉字且不含日文假名/韩文。
   AniList native 对中文作品/人名常返回繁中或日文汉字（宮水三葉/立花瀧/上白石萌音），
   可直接展示；但「君の名は。」含假名，就不能当中文，须走 romaji→GLM 翻译。 */
const KANA_OR_HANGUL = /[\u3040-\u30ff\uac00-\ud7af]/;
function isChineseNative(s) {
  const str = String(s || '');
  return /[\u4e00-\u9fff\uf900-\ufaff]/.test(str) && !KANA_OR_HANGUL.test(str);
}

/* 本地中文译名词典（罗马音/英文/片假名 → 中文）。
   云端环境运行时无法落盘，GLM 后台翻译写不进缓存，导致角色/相关作品一直是英文。
   这里内置热门作品的角色/作品/声优通用译名，零延迟、零成本、无错位、云端立即可用；
   冷门条目仍走 AniList native（汉字）或 GLM 后台兜底（本地环境能落盘）。 */
const NAME_ZH = {
  // 电锯人
  'Denji':'电次','デンジ':'电次','Reze':'蕾塞','レゼ':'蕾塞','Makima':'玛奇玛','マキマ':'玛奇玛',
  'Power':'帕瓦','パワー':'帕瓦','Beam':'比姆','ビーム':'比姆','Aki Hayakawa':'早川秋','早川アキ':'早川秋',
  'Kobeni Higashiyama':'东山小红','Himeno':'姬野','Angel Devil':'天使恶魔','天使の悪魔':'天使恶魔',
  'Pochita':'波奇塔','Kishibe':'岸边','Yoshida':'吉田','Fami':'法米','Yoru':'夜','Bouryoku no Majin':'暴力魔人','Nyaako':'喵子','Fairouz Ai':'菲鲁兹·蓝','IRIS OUT':'IRIS OUT',
  'Chainsaw Man':'电锯人','Chainsaw Man: Reze-hen':'电锯人 蕾塞篇','Chainsaw Man: Shikaku-hen':'电锯人 剧场版',
  'Tomori Kusunoki':'楠木灯','户谷菊之介':'户谷菊之介','Kikunosuke Toya':'户谷菊之介',
  // 常见制作公司 / 原作者
  'MAPPA':'MAPPA','Tatsuki Fujimoto':'藤本树','ufotable':'ufotable','Kyoto Animation':'京都动画',
  'MADHOUSE':'Madhouse','A-1 Pictures':'A-1 Pictures','Wit Studio':'WIT STUDIO','Bones':'BONES',
  'Shaft':'SHAFT','Studio Ghibli':'吉卜力工作室','Toei Animation':'东映动画','Pierrot':'小丑社',
  // 葬送的芙莉莲
  'Frieren':'芙莉莲','Himmel':'辛美尔','Fern':'菲伦','Stark':'修塔尔克','Sein':'塞因',
  'Sousou no Frieren':'葬送的芙莉莲',
  // 你的名字 / 新海诚
  'Kimi no Na wa.':'你的名字。','Kimi no Na wa':'你的名字。','Tenki no Ko':'天气之子','Suzume':'铃芽之旅',
  'Mitsuha Miyamizu':'宫水三叶','Taki Tachibana':'立花泷','Tsukasa Fujii':'藤井司','Yotsuha Miyamizu':'宫水四叶',
  'Mone Kamishiraishi':'上白石萌音','Ryuunosuke Kamiki':'神木隆之介',
  // 咒术回战
  'Yuji Itadori':'虎杖悠仁','Gojo Satoru':'五条悟','Megumi Fushiguro':'伏黑惠','Nobara Kugisaki':'钉崎野蔷薇',
  'Sukuna':'宿傩','Aoi Todo':'东堂葵','Jujutsu Kaisen':'咒术回战',
  // 鬼灭之刃
  'Tanjiro Kamado':'灶门炭治郎','Nezuko Kamado':'灶门祢豆子','Zenitsu Agatsuma':'我妻善逸',
  'Inosuke Hashibira':'嘴平伊之助','Giyu Tomioka':'富冈义勇','Kimetsu no Yaiba':'鬼灭之刃',
  // 进击的巨人
  'Eren Jaeger':'艾伦·耶格尔','Mikasa Ackerman':'三笠·阿克曼','Armin Arlert':'阿尔敏',
  'Levi Ackerman':'利威尔·阿克曼','Shingeki no Kyojin':'进击的巨人',
  // 海贼王 / 火影 / 死神 / 银魂
  'Monkey D. Luffy':'蒙奇·D·路飞','Roronoa Zoro':'罗罗诺亚·索隆','Nami':'娜美','ONE PIECE':'海贼王',
  'Naruto Uzumaki':'漩涡鸣人','Sasuke Uchiha':'宇智波佐助','NARUTO':'火影忍者','BORUTO':'博人传',
  'Ichigo Kurosaki':'黑崎一护','BLEACH':'死神','Gintoki Sakata':'坂田银时','Shinpachi Shimura':'志村新八',
  'Kagura':'神乐','Shinsuke Takasugi':'高杉晋助','Gintama':'银魂',
  // 欢迎来到实力至上主义教室
  'Kiyotaka Ayanokoji':'绫小路清隆','Suzune Horikita':'堀北铃音','Kei Karuizawa':'轻井泽惠',
  'Arisu Sakayanagi':'坂柳有栖','Youkoso Jitsuryoku Shijou Shugi no Kyoushitsu e':'欢迎来到实力至上主义的教室',
  // 辉夜 / 春物 / 实教等常见
  'Kaguya Shinomiya':'四宫辉夜','Miyuki Shirogane':'白银御行','Kaguya-sama':'辉夜大小姐想让我告白',
  'Houtarou Oreki':'折木奉太郎','Eru Chitanda':'千反田爱瑠','OreGairu':'我的青春恋爱物语果然有问题',
  // 榜单语境
  // 榜单常见日文/英文热门作品（列表首次加载即中文，无需等 GLM）
  'Solo Leveling':'我独自升级','나 혼자만 레벨업':'我独自升级','Ore dake Level Up na Ken':'我独自升级',
  'Blue Lock':'蓝色监狱','BLUELOCK':'蓝色监狱','Haikyuu!!':'排球少年!!','Haikyuu':'排球少年',
  'Spy x Family':'间谍过家家','SPY×FAMILY':'间谍过家家','Tokyo Revengers':'东京复仇者',
  'Oshi no Ko':'我推的孩子','【推しの子】':'我推的孩子','Dandadan':'胆大党','ダンダダン':'胆大党',
  'Kaiju No. 8':'怪兽8号','怪獣8号':'怪兽8号','The Apothecary Diaries':'药屋少女的呢喃',
  '薬屋のひとりごと':'药屋少女的呢喃','Dungeon Meshi':'迷宫饭','ダンジョン飯':'迷宫饭',
  'Hell\'s Paradise':'地狱乐','Jigokuraku':'地狱乐','Vinland Saga':'冰海战记','Berserk':'剑风传奇',
  'Mushoku Tensei':'无职转生','Re:ZERO -Starting Life in Another World-':'Re:从零开始的异世界生活',
  'That Time I Got Reincarnated as a Slime':'关于我转生变成史莱姆这档事','Overlord':'OVERLORD',
  'Sword Art Online':'刀剑神域','Fullmetal Alchemist: Brotherhood':'钢之炼金术师 FA',
  'Steins;Gate':'命运石之门','Psycho-Pass':'心理测量者','Neon Genesis Evangelion':'新世纪福音战士',
  'Cowboy Bebop':'星际牛仔','Ghost in the Shell':'攻壳机动队','Detective Conan':'名侦探柯南',
  'Dragon Ball':'龙珠','Dragon Ball Z':'龙珠Z','One-Punch Man':'一拳超人','Mob Psycho 100':'灵能百分百',
  'Kaguya-sama: Love Is War':'辉夜大小姐想让我告白','The Promise of Neverland':'约定的梦幻岛',
  'Yakusoku no Neverland':'约定的梦幻岛','Tsuki ga Kirei':'月色真美','Hyouka':'冰菓',
  'Bocchi the Rock!':'孤独摇滚!','Lycoris Recoil':'莉可丽丝','Summertime Render':'夏日重现',
  'To Your Eternity':'致不灭的你','Ranking of Kings':'国王排名','Made in Abyss':'来自深渊',
  // 榜单语境
  'highest rated all time':'史上评分最高','most popular all time':'史上最热门',
  'highest rated':'评分最高','most popular':'最热门','top rated':'评分最高',
  'favorite':'最受欢迎','trending':'正在热播',
  // 韩漫 / 国漫热门（搜索结果中文标题兜底）
  'Goedame Tteoreojyeodo Chulgeuneul Haeya Haneunguna':'怪谈上班','괴담에 떨어져도 출근을 해야 하는구나':'怪谈上班',
  'Got Dropped into a Ghost Story, Still Gotta Work':'怪谈上班',
  'Debut Mot Hamyeon Jungneun Byeong Geollim':'出道死','데뷔 못 하면 죽는 병 걸림':'出道死',
  'Omniscient Reader':'全知读者视角','전지적 독자 시점':'全知读者视角',
  'The Beginning After The End':'没有尽头的开始','나 혼자만 레벨업':'我独自升级',
  // JoJo 系列（AniList 相关作品标题，避免 GLM 误译成"星尘斗士"）
  'JoJo no Kimyou na Bouken: Steel Ball Run - 1st STAGE':'JOJO的奇妙冒险 飙马野郎 第1赛段',
  'JoJo no Kimyou na Bouken: Steel Ball Run - 4th-6th STAGE':'JOJO的奇妙冒险 飙马野郎 第4-6赛段',
  'JoJo no Kimyou na Bouken: Steel Ball Run':'JOJO的奇妙冒险 飙马野郎',
  'ジョジョの奇妙な冒険 スティール・ボール・ラン 4th-6th STAGE':'JOJO的奇妙冒险 飙马野郎 第4-6赛段',
  'Gyro Zeppeli':'杰洛·齐贝林','Johnny Joestar':'乔尼·乔斯达','Funny Valentine':'法尼·瓦伦泰',
  'Diego Brando':'迪亚哥·布兰度','Hot Pants':'热裤','Lucy Steel':'露西·斯蒂尔',
  // === i18n 离线缓存固化（已翻译落盘的译名，云端零延迟） ===
  'Aisha Greyrat':'爱莎·格雷拉特',
  'Alicia Hynal':'艾丽西亚·海纳尔',
  'Anna Nagase':'永濑安娜',
  'Ao no Hako':'蓝箱',
  'Asta':'阿斯塔',
  'Aura':'阿乌拉',
  'Black Clover':'黑色四叶草',
  'Bonny Clinkenbeard':'邦妮·克林肯比尔德',
  'Captain Hoover':'胡佛船长',
  'Charlotte':'夏洛特',
  'Charlotte Roselei':'夏洛特·罗斯蕾',
  'Chinatsu no Haha':'千夏的母亲',
  'Dante Zogratis':'丹特·佐格拉提斯',
  'Dice':'迪斯',
  'Eisen':'艾冉',
  'Elinalise Dragonroad':'艾莉娜丽洁·德拉格罗德',
  'Episode 1 - your name.':'第1话 - 你的名字。',
  'Eris Boreas Greyrat':'艾莉丝·伯雷亚斯·格雷拉特',
  'Ferdinand':'斐迪南',
  'Flamme':'芙兰梅',
  'Geomeun Gom':'黑熊',
  'Haruna Matsuda':'松田春奈',
  'Haven':'海文',
  'Heiter':'海塔',
  'Hildebrand':'希尔德布兰特',
  'Ito Nishimiya':'西宫糸',
  'Jack the Ripper':'开膛手杰克',
  'Jemina':'杰米娜',
  'Jorge':'豪尔赫',
  'Josef Vayezid':'约瑟夫·瓦耶齐德',
  'Judithe':'尤蒂特',
  'Julius Novachrono':'尤里乌斯·诺瓦克罗诺',
  'Kana Ichinose':'一之濑香奈',
  'Kana Yuuki':'悠木碧',
  'Kimi no Na wa.':'你的名字。',
  'Kimi no Na wa. Another Side: Earthbound':'你的名字。Another Side: Earthbound',
  'Koe no Katachi':'声之形',
  'Koe no Katachi Specials':'声之形 特别篇',
  'Koigokoro♥Koushinchuu':'恋心♥更新中',
  'Kotonoha no Niwa':'言叶之庭',
  'Kraft':'克拉夫特',
  'Laurenz':'劳伦茨',
  'Leonore':'蕾欧诺蕾',
  'Liebe':'利贝',
  'Lilia':'莉莉雅',
  'Marcella':'玛塞拉',
  'Maria Ishida':'石田玛丽亚',
  'Masaki Terasoma':'寺杣昌纪',
  'Masami Nagasawa':'长泽雅美',
  'Matthias':'马提亚斯',
  'Megumi Han':'潘惠美',
  'Miki Kawai':'川井未希',
  'Miki Okudera':'奥寺美纪',
  'Miyoko Sahara':'佐原美世子',
  'Muriella':'缪莉艾拉',
  'Myne':'梅茵',
  'Nacht Faust':'纳赫特·法乌斯特',
  'Noelle Silva':'诺艾尔·希尔瓦',
  'Norn Greyrat':'诺伦·格雷拉特',
  'Nozel Silva':'诺泽尔·希尔瓦',
  'Oepari Jack':'乌帕里·杰克',
  'Paul Greyrat':'保罗·格雷拉特',
  'Qual':'库瓦尔',
  'Rihyarda':'莉夏尔达',
  'Roxy Migurdia':'洛琪希·米格路迪亚',
  'Rudeus Greyrat':'鲁迪乌斯·格雷拉特',
  'Ruijerd Superdia':'瑞杰路德·斯佩路德',
  'Satsuki Yukino':'雪乃五月',
  'Serie':'赛丽艾',
  'Suntory Minami Alps no Tennen Mizu':'三得利 南阿尔卑斯天然水',
  'Sylphiette':'希露菲叶特',
  'Taisuke Iwasaki':'岩崎太辅',
  'Tama':'小玉',
  'Tenki no Ko':'天气之子',
  'Theodore':'西奥多',
  'Toshishita no Otokonoko':'年下的男孩子',
  'Vlad':'弗拉德',
  'Wilfried':'威尔弗里德',
  'Yami Sukehiro':'夜见·介宏',
  'Your Name.':'你的名字。',
  'Yuno':'由诺',
  'Yuu Kobayashi':'小林优',
  'Zayar':'扎亚尔',
  'Zenith Greyrat':'捷妮丝·格雷拉特',
  'Zenon Zogratis':'泽农·佐格拉提斯',
  'highest rated':'评分最高',
  'highest rated all time':'史上评分最高',
  'most popular':'最受欢迎',
  'most popular all time':'史上最受欢迎',
};
function zhName(s) {
  const key = String(s || '').trim();
  return NAME_ZH[key] || '';
}
/* 统一的「中文名 + 原文」挑选：
   ① native 是纯汉字 → 直接用（最权威）；② 查本地词典；③ 都不中 → 用罗马音原文(original)，
   留待 GLM 后台兜底翻译。返回 { display, original }，original 供「查看原文」及 applyMetaZh 匹配。 */
function pickName(full, native) {
  const romaji = String(full || '').trim();
  const nat = String(native || '').trim();
  if (isChineseNative(nat)) return { display: nat, original: romaji || nat };
  const dict = zhName(romaji) || zhName(nat);
  if (dict) return { display: dict, original: romaji || nat };
  const display = romaji || nat;
  return { display, original: display };
}

/* 分类：把 AniList 的 format 归到更好理解的品类，供前端筛选 */
export const UNI_CATEGORIES = [
  { key: 'all', label: '全部', hint: '综合所有品类' },
  { key: 'manga', label: '漫画', hint: '日漫 / 港漫 / 条漫' },
  { key: 'novel', label: '小说', hint: '轻小说 / 网络小说 / 实体小说 / 正版电子书' },
  { key: 'anime', label: '动画', hint: 'TV / 网络 / OVA' },
  { key: 'movie', label: '影视', hint: '剧场版 / 电影' },
  { key: 'game', label: '游戏', hint: '改编游戏 / 原作游戏' },
  { key: 'music', label: '音乐', hint: '华语歌曲 / 专辑 / 原声' },
  { key: 'classic', label: '中国古典小说', hint: '四大名著 / 志怪 / 世情 / 讽刺' },
];

/* AniList 详情字段（列表页与详情共用；全部多语言与正版信息字段都在内） */
const MEDIA_FIELDS = `
  id
  title { romaji native english }
  synonyms
  coverImage { extraLarge large medium color }
  bannerImage
  description(asHtml: false)
  type
  format
  status
  episodes
  chapters
  volumes
  duration
  seasonYear
  averageScore
  meanScore
  popularity
  favourites
  genres
  tags { name rank isMediaSpoiler }
  siteUrl
  externalLinks { site url type language color icon }
  startDate { year month day }
  countryOfOrigin
  source
  isLicensed
  studios(isMain: true) { nodes { name siteUrl } }
  rankings { rank type context year }
`;

const SEARCH_QUERY = `
  query($q: String, $type: MediaType, $format: MediaFormat, $genre: [String], $page: Int, $perPage: Int) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { hasNextPage total }
      media(search: $q, type: $type, format: $format, genre_in: $genre, sort: SEARCH_MATCH, isAdult: false) {
        ${MEDIA_FIELDS}
      }
    }
  }
`;

/* 通用「详细筛选」查询：排序 / 年份 / 状态 / 地区 / 格式 / 最低评分 / 题材 全维度。
   参考漫画 / 动漫 / 小说站点的筛选面板，参数均为可选，AniList 官方 GraphQL 原生支持。 */
const FILTER_QUERY = `
  query($q: String, $type: MediaType, $format: MediaFormat, $format_in: [MediaFormat],
        $genre: [String], $sort: [MediaSort], $status: MediaStatus, $country: CountryCode,
        $year: FuzzyDateInt, $yearEnd: FuzzyDateInt, $minScore: Int, $page: Int, $perPage: Int) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { hasNextPage total }
      media(search: $q, type: $type, format: $format, format_in: $format_in, genre_in: $genre,
            sort: $sort, status: $status, countryOfOrigin: $country,
            startDate_greater: $year, startDate_lesser: $yearEnd,
            averageScore_greater: $minScore, isAdult: false) {
        ${MEDIA_FIELDS}
      }
    }
  }
`;

/* 题材筛选清单：中文名 → AniList genre 英文值。用于前端标签 chips 与按题材浏览。 */
export const UNI_GENRES = [
  { key: 'Action', label: '热血 / 动作' },
  { key: 'Adventure', label: '冒险' },
  { key: 'Fantasy', label: '奇幻' },
  { key: 'Romance', label: '恋爱' },
  { key: 'Comedy', label: '搞笑' },
  { key: 'Drama', label: '剧情' },
  { key: 'Sci-Fi', label: '科幻' },
  { key: 'Mystery', label: '悬疑' },
  { key: 'Horror', label: '恐怖' },
  { key: 'Thriller', label: '惊悚' },
  { key: 'Slice of Life', label: '日常' },
  { key: 'Psychological', label: '心理' },
  { key: 'Supernatural', label: '超自然' },
  { key: 'Historical', label: '历史' },
  { key: 'Sports', label: '运动' },
  { key: 'School', label: '校园' },
  { key: 'Mecha', label: '机甲' },
  { key: 'Music', label: '音乐' },
];
const GENRE_ZH = Object.fromEntries(UNI_GENRES.map((g) => [g.key, g.label]));
/* 中文题材标签 → AniList genre 英文枚举。详情标签多为中文，点标签搜同类时用它转成可检索的 genre。 */
const TAG_TO_GENRE = {
  '热血': 'Action', '动作': 'Action', '冒险': 'Adventure', '奇幻': 'Fantasy', '魔幻': 'Fantasy',
  '恋爱': 'Romance', '爱情': 'Romance', '搞笑': 'Comedy', '喜剧': 'Comedy', '剧情': 'Drama',
  '科幻': 'Sci-Fi', '悬疑': 'Mystery', '推理': 'Mystery', '恐怖': 'Horror', '惊悚': 'Thriller',
  '日常': 'Slice of Life', '心理': 'Psychological', '超自然': 'Supernatural', '历史': 'Historical',
  '运动': 'Sports', '体育': 'Sports', '校园': 'School', '机甲': 'Mecha', '音乐': 'Music',
  '怪谈': 'Supernatural', '灵异': 'Supernatural', '无限流': 'Adventure', '穿越': 'Adventure',
  '重生': 'Drama', '偶像': 'Music', '娱乐圈': 'Drama', '战斗': 'Action', '魔法': 'Fantasy',
};
/** 把用户传入的标签（中文或英文枚举）归一化为 AniList genre 数组 */
function tagsToGenres(tags) {
  const out = [];
  for (const t of tags || []) {
    const s = String(t || '').trim();
    if (!s) continue;
    if (TAG_TO_GENRE[s]) out.push(TAG_TO_GENRE[s]);
    else if (UNI_GENRES.some((g) => g.key.toLowerCase() === s.toLowerCase())) out.push(UNI_GENRES.find((g) => g.key.toLowerCase() === s.toLowerCase()).key);
  }
  return [...new Set(out)];
}

/* 详细筛选选项：排序 / 状态 / 地区 / 格式。前端从 /filters 拉取渲染筛选面板。 */
export const UNI_FILTERS = {
  sort: [
    { key: '', label: '默认排序' },
    { key: 'POPULARITY_DESC', label: '人气最高' },
    { key: 'TRENDING_DESC', label: '正在热播' },
    { key: 'SCORE_DESC', label: '评分最高' },
    { key: 'FAVOURITES_DESC', label: '收藏最多' },
    { key: 'START_DATE_DESC', label: '最新发布' },
    { key: 'TITLE_ROMAJI', label: '标题 A-Z' },
  ],
  status: [
    { key: '', label: '全部状态' },
    { key: 'FINISHED', label: '已完结' },
    { key: 'RELEASING', label: '连载中' },
    { key: 'NOT_YET_RELEASED', label: '未发布' },
    { key: 'CANCELLED', label: '已取消' },
    { key: 'HIATUS', label: '休刊中' },
  ],
  country: [
    { key: '', label: '全部地区' },
    { key: 'JP', label: '日本' },
    { key: 'CN', label: '中国' },
    { key: 'KR', label: '韩国' },
    { key: 'TW', label: '中国台湾' },
    { key: 'HK', label: '中国香港' },
    { key: 'US', label: '美国' },
    { key: 'GB', label: '英国' },
    { key: 'FR', label: '法国' },
  ],
  format: [
    { key: '', label: '全部格式' },
    { key: 'TV', label: 'TV 动画' },
    { key: 'MOVIE', label: '剧场版 / 电影' },
    { key: 'OVA', label: 'OVA' },
    { key: 'ONA', label: '网络动画' },
    { key: 'SPECIAL', label: '特别篇' },
    { key: 'MANGA', label: '漫画' },
    { key: 'NOVEL', label: '轻小说' },
    { key: 'ONE_SHOT', label: '短篇' },
    { key: 'MUSIC', label: '音乐' },
  ],
};

/* 按题材浏览：无关键词，按人气排序（点击题材标签使用） */
const BROWSE_QUERY = `
  query($type: MediaType, $format: MediaFormat, $genre: [String], $page: Int, $perPage: Int) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { hasNextPage total }
      media(type: $type, format: $format, genre_in: $genre, sort: POPULARITY_DESC, isAdult: false) {
        ${MEDIA_FIELDS}
      }
    }
  }
`;

const DETAIL_QUERY = `
  query($id: Int) {
    Media(id: $id) {
      ${MEDIA_FIELDS}
      relations { edges { relationType node { id type format title { romaji native english } coverImage { large } siteUrl } } }
      characters(sort: [ROLE, RELEVANCE], perPage: 25) {
        edges {
          role
          node { name { full native } image { large } siteUrl dateOfBirth { year month day } bloodType age gender }
          voiceActors(language: JAPANESE, sort: [RELEVANCE]) { name { full native } image { large } }
        }
      }
      staff(sort: RELEVANCE, perPage: 8) { nodes { name { full native } image { large } siteUrl } }
      streamingEpisodes { site title url thumbnail }
    }
  }
`;

/* 中文常用译名 → AniList 可检索的罗马音/英文。
   AniList 对简中别名收录不全（如"芙莉莲"搜不到），这里补一层常见映射；
   未命中的中文词仍可用日文/英文/罗马音搜索。 */
const ZH_ALIAS = {
  '葬送的芙莉莲': 'Sousou no Frieren', '芙莉莲': 'Sousou no Frieren', '葬送的芙莉蓮': 'Sousou no Frieren',
  '进击的巨人': 'Shingeki no Kyojin', '攻击的巨人': 'Shingeki no Kyojin', '進撃の巨人': 'Shingeki no Kyojin',
  '海贼王': 'ONE PIECE', '航海王': 'ONE PIECE', 'ONE PIECE': 'ONE PIECE',
  '火影忍者': 'NARUTO', '咒术回战': 'Jujutsu Kaisen', '咒術迴戰': 'Jujutsu Kaisen',
  '鬼灭之刃': 'Kimetsu no Yaiba', '鬼滅之刃': 'Kimetsu no Yaiba', '电锯人': 'Chainsaw Man', '電鋸人': 'Chainsaw Man',
  '间谍过家家': 'SPY x FAMILY', '間諜家家酒': 'SPY x FAMILY', '藤本树': 'Chainsaw Man',
  '我的英雄学院': 'Boku no Hero Academia', '一拳超人': 'One-Punch Man',
  '排球少年': 'Haikyuu', '灌篮高手': 'Slam Dunk', '名侦探柯南': 'Detective Conan', '柯南': 'Detective Conan',
  '蜡笔小新': 'Crayon Shin-chan', '哆啦A梦': 'Doraemon', '龙珠': 'Dragon Ball', '七龙珠': 'Dragon Ball',
  '死神': 'BLEACH', '银魂': 'Gintama', '妖精的尾巴': 'Fairy Tail',
  '钢之炼金术师': 'Fullmetal Alchemist', '钢炼': 'Fullmetal Alchemist',
  '東京喰種': 'Tokyo Ghoul', '东京喰种': 'Tokyo Ghoul', '四月是你的谎言': 'Shigatsu wa Kimi no Uso',
  '你的名字': 'Kimi no Na wa', '铃芽之旅': 'Suzume', '鈴芽之旅': 'Suzume',
  '天气之子': 'Tenki no Ko', '千与千寻': 'Sen to Chihiro',
  '辉夜大小姐': 'Kaguya-sama', '辉夜大小姐想让我告白': 'Kaguya-sama',
  '蓝色监狱': 'Blue Lock', '蓝色时期': 'Blue Period', '药屋少女的呢喃': 'Kusuriya no Hitorigoto',
  '猫猫': 'Kusuriya no Hitorigoto', '迷宫饭': 'Dungeon Meshi', '迷宮飯': 'Dungeon Meshi',
  '坂本大佬': 'Sakamoto Days', '坂本': 'Sakamoto Days', '胆大党': 'Dandadan', '超自然武装': 'Dandadan',
  '无职转生': 'Mushoku Tensei', '無職轉生': 'Mushoku Tensei', 'Re:0': 'Re:Zero',
  '从零开始的异世界生活': 'Re:Zero', 'roland': 'Re:Zero',
  '原神': 'Genshin Impact', '崩坏星穹铁道': 'Honkai Star Rail', '崩壞星穹鐵道': 'Honkai Star Rail',
  // 轻小说 / 热门新番补充
  '葬送的芙莉莲': 'Sousou no Frieren',
  '关于我转生变成史莱姆这档事': 'Tensei Shitara Slime Datta Ken', '转生史莱姆': 'Tensei Shitara Slime Datta Ken',
  '史莱姆': 'Tensei Shitara Slime Datta Ken', 'overlord': 'Overlord', '不死者之王': 'Overlord',
  '樵夫之剑': 'Kikou Sennyo Rouran', '哥布林杀手': 'Goblin Slayer', '哥殺': 'Goblin Slayer',
  '为美好的世界献上祝福': 'KonoSuba', '素晴': 'KonoSuba', '这个美术社大有问题': 'Bijutsu Bukatsu no Yuucha wa Owaranai',
  '盾之勇者成名录': 'Tate no Yuusha no Nariagari', '盾勇': 'Tate no Yuusha no Nariagari',
  '回复术士的重启人生': 'Kaifuku Jutsushi no Yarinaoshi', '平凡职业造就世界最强': 'Hataraku Maou-sama',
  '青春猪头少年': 'Seishun Buta Yarou',
  '青春猪头少年不会梦到兔女郎学姐': 'Seishun Buta Yarou', '樱岛麻衣': 'Seishun Buta Yarou',
  '我的青春恋爱物语果然有问题': 'OreGairu', '春物': 'OreGairu', '比企谷八幡': 'OreGairu',
  '欢迎来到实力至上主义的教室': 'Youkoso Jitsuryoku Shijou Shugi no Kyoushitsu e', '实教': 'Youkoso Jitsuryoku Shijou Shugi no Kyoushitsu e',
  '龙王的工作': 'Ryuuou no Oshigoto', '幼女': 'Ryuuou no Oshigoto', '陨石': 'Ryuuou no Oshigoto',
  '三月的狮子': 'Sangatsu no Lion', '3月的狮子': 'Sangatsu no Lion', '狮子宫': 'Sangatsu no Lion',
  '紫罗兰永恒花园': 'Violet Evergarden', '薇尔莉特': 'Violet Evergarden', '京紫': 'Violet Evergarden',
  '少女终末旅行': 'Shoujo Shuumatsu Ryokou', '少女终末': 'Shoujo Shuumatsu Ryokou',
  '到 UFO 之丘': 'UFO ga Tobu Oka', '旋转少女': 'Roto', '水星领航员': 'ARIA',
  '狼与香辛料': 'Spice and Wolf', '狼辛': 'Spice and Wolf', '赫萝': 'Spice and Wolf',
  '灼眼的夏娜': 'Shakugan no Shana', '夏娜': 'Shakugan no Shana', '凉宫春日': 'Suzumiya Haruhi',
  '幸运星': 'Lucky Star', '幸运☆星': 'Lucky Star', '起司': 'Lucky Star', '美少女战士': 'Bishoujo Senshi Sailor Moon',
  '魔法少女小圆': 'Puella Magi Madoka Magica', '小圆': 'Puella Magi Madoka Magica', '圆神': 'Puella Magi Madoka Magica',
  'Fate/stay night': 'Fate stay night', 'fate': 'Fate', 'FGO': 'Fate Grand Order', ' Fate/Grand Order': 'Fate Grand Order',
  '命运之夜': 'Fate stay night', '魔法禁书目录': 'Toaru Majutsu no Index', '魔禁': 'Toaru Majutsu no Index',
  '某科学的超电磁炮': 'Toaru Kagaku no Railgun', '炮姐': 'Toaru Kagaku no Railgun', '御坂美琴': 'Toaru Kagaku no Railgun',
  '心理测量者': 'PSYCHO-PASS', '犯罪心理': 'PSYCHO-PASS', '通用': 'PSYCHO-PASS',
  '电锯人': 'Chainsaw Man', '链锯人': 'Chainsaw Man', '电次': 'Chainsaw Man',
  '炎炎消防队': 'Enen no Shouboutai', '消防队': 'Enen no Shouboutai',
  '一拳超人': 'One-Punch Man', '琦玉': 'One-Punch Man', '埼玉': 'One-Punch Man',
  '咒术回战': 'Jujutsu Kaisen', '五条悟': 'Jujutsu Kaisen', '虎杖悠仁': 'Jujutsu Kaisen',
  '鬼灭之刃': 'Kimetsu no Yaiba', '炭治郎': 'Kimetsu no Yaiba', '祢豆子': 'Kimetsu no Yaiba',
  '进击的巨人': 'Shingeki no Kyojin', '艾伦': 'Shingeki no Kyojin', '三笠': 'Shingeki no Kyojin',
  '海贼王': 'ONE PIECE', '路飞': 'ONE PIECE', '索隆': 'ONE PIECE', '娜美': 'ONE PIECE',
  '火影忍者': 'NARUTO', '鸣人': 'NARUTO', '佐助': 'NARUTO', '博人': 'BORUTO',
  '死神': 'BLEACH', '黑崎一护': 'BLEACH', '银魂': 'Gintama', '坂田银时': 'Gintama',
  '博多豚骨拉面团': 'Hakata Tonkotsu Ramens', '多田骏介': 'Hakata Tonkotsu Ramens',
  '黑执事': 'Kuroshitsuji', '夏尔': 'Kuroshitsuji', '赛巴斯': 'Kuroshitsuji',
  '文豪野犬': 'Bungou Stray Dogs', '太宰治': 'Bungou Stray Dogs', '中岛敦': 'Bungou Stray Dogs',
  '偶像梦幻祭': 'Ensemble Stars', 'es': 'Ensemble Stars', '合奏明星': 'Ensemble Stars',
  '刀剑乱舞': 'Touken Ranbu', '刀男': 'Touken Ranbu', '冲田组': 'Touken Ranbu',
  '偶像大师': 'THE IDOLM@STER', '灰姑娘': 'THE IDOLM@STER CINDERELLA GIRLS', 'mltd': 'THE IDOLM@STER Million Live',
  ' Love Live': 'Love Live', 'lovelive': 'Love Live', ' μ\'sic': 'Love Live', 'Aqours': 'Love Live Sunshine',
  'BanG Dream': 'BanG Dream', '少女乐团': 'BanG Dream', 'Roselia': 'BanG Dream', 'Poppin Party': 'BanG Dream',
  '赛马娘': 'Uma Musume Pretty Derby', '马娘': 'Uma Musume Pretty Derby', '特别周': 'Uma Musume Pretty Derby',
  '辉夜大小姐想让我告白': 'Kaguya-sama', '白银御行': 'Kaguya-sama', '四宫辉夜': 'Kaguya-sama',
  '五等分的新娘': '5-toubun no Hanayome', '五等分': '5-toubun no Hanayome', '中野三玖': '5-toubun no Hanayome',
  '租借女友': 'Rent-A-Girlfriend', '和也': 'Rent-A-Girlfriend', '水原千鹤': 'Rent-A-Girlfriend',
  '堀与宫村': 'Hori Miya', '宫村伊澄': 'Hori Miya', '堀京子': 'Hori Miya',
  '会长是女仆大人': 'Kaichou wa Maid-sama', '鲇泽美咲': 'Kaichou wa Maid-sama',
  '月刊少女野崎君': 'Gekkan Shoujo Nozaki-kun', '野崎梅太郎': 'Gekkan Shoujo Nozaki-kun',
  '元气少女缘结神': 'Kamichama Karin', '桃园奈奈生': 'Kamichama Karin', '巴卫': 'Kamichama Karin',
  '邻座的怪同学': 'Tonari no Kaibutsu-kun', '好想告诉你': 'Kimi ni Todoke', '爽子': 'Kimi ni Todoke',
  '交响情人梦': 'Nodame Cantabile', '野田妹': 'Nodame Cantabile', '千秋': 'Nodame Cantabile',
  '蜂蜜与四叶草': 'Honey and Clover', 'honey': 'Honey and Clover', '竹本': 'Honey and Clover',
  '穿越时空的少女': 'Toki wo Kakeru Shoujo', '秒速五厘米': '5cm per Second', '秒五': '5cm per Second',
  '叶绿体': 'Ryouhei', '言叶之庭': 'Koto no Ha no Niwa', '追逐繁星的孩子': 'Hoshi wo Ou Kodomo',
  '声之形': 'Koe no Katachi', '将也': 'Koe no Katachi', '西宫硝子': 'Koe no Katachi',
  '心灵奇旅': 'Soul', '天气之子': 'Tenki no Ko', '帆高': 'Tenki no Ko', '阳菜': 'Tenki no Ko',
  '铃芽户缔': 'Suzume', '铃芽之户': 'Suzume', '草太': 'Suzume',
  '灌篮高手': 'Slam Dunk', '樱木花道': 'Slam Dunk', '流川枫': 'Slam Dunk', '赤木': 'Slam Dunk',
  '排球少年': 'Haikyuu', '日向翔阳': 'Haikyuu', '影山飞雄': 'Haikyuu', '乌野': 'Haikyuu',
  '网球王子': 'Prince of Tennis', '越前龙马': 'Prince of Tennis', '迹部': 'Prince of Tennis',
  'free男子游泳部': 'Free', '男子游泳部': 'Free', '凛': 'Free', '遥': 'Free',
  '强风吹拂': 'Kaze ga Tsuyoku Fuiteiru', '藏原走': 'Kaze ga Tsuyoku Fuiteiru', '清濑灰二': 'Kaze ga Tsuyoku Fuiteiru',
  '蓝色监狱': 'Blue Lock', '洁世一': 'Blue Lock', '蜂乐回': 'Blue Lock',
  '黑色五叶草': 'Black Clover', '黑色四叶草': 'Black Clover', '黑草': 'Black Clover', '阿斯塔': 'Black Clover', '尤诺': 'Black Clover',
  '七大罪': 'Nanatsu no Taizai', '梅利奥达斯': 'Nanatsu no Taizai', '伊丽莎白': 'Nanatsu no Taizai',
  '妖精的尾巴': 'Fairy Tail', '纳兹': 'Fairy Tail', '露西': 'Fairy Tail', '哈比': 'Fairy Tail',
  '钢之炼金术师': 'Fullmetal Alchemist', '钢炼': 'Fullmetal Alchemist', '爱德华': 'Fullmetal Alchemist', '阿尔': 'Fullmetal Alchemist',
  '无职转生': 'Mushoku Tensei', '鲁迪': 'Mushoku Tensei', '洛琪希': 'Mushoku Tensei', '艾莉丝': 'Mushoku Tensei',
  'Re从零开始': 'Re:Zero', 're0': 'Re:Zero', '昴': 'Re:Zero', '爱蜜莉雅': 'Re:Zero', '雷姆': 'Re:Zero', '蕾姆': 'Re:Zero',
  '从零开始的异世界生活': 'Re:Zero', '罗兹瓦尔': 'Re:Zero', '碧翠丝': 'Re:Zero',
  '为美好的世界献上祝福': 'KonoSuba', '素晴': 'KonoSuba', '和真': 'KonoSuba', '阿库娅': 'KonoSuba', '惠惠': 'KonoSuba', '达克妮丝': 'KonoSuba',
  'OVERLORD': 'Overlord', '骨王': 'Overlord', '安兹': 'Overlord', '雅儿贝德': 'Overlord',
  '哥布林杀手': 'Goblin Slayer', '哥杀': 'Goblin Slayer', '女神官': 'Goblin Slayer',
  '剑风传奇': 'Berserk', '烙印勇士': 'Berserk', '格斯': 'Berserk', '格里菲斯': 'Berserk',
  '浪客剑心': 'Rurouni Kenshin', '剑心': 'Rurouni Kenshin', '薰': 'Rurouni Kenshin',
  '名侦探柯南': 'Detective Conan', '柯南': 'Detective Conan', '工藤新一': 'Detective Conan', '毛利小五郎': 'Detective Conan',
  '金田一': 'Kindaichi', '少年侦探团': 'Detective Conan', '怪盗基德': 'Detective Conan',
  '哆啦A梦': 'Doraemon', '机器猫': 'Doraemon', '叮当猫': 'Doraemon', '大雄': 'Doraemon',
  '蜡笔小新': 'Crayon Shin-chan', '野原新之助': 'Crayon Shin-chan', '小新': 'Crayon Shin-chan',
  '樱桃小丸子': 'Chibi Maruko-chan', '小丸子': 'Chibi Maruko-chan',
  '龙珠': 'Dragon Ball', '七龙珠': 'Dragon Ball', '悟空': 'Dragon Ball', '贝吉塔': 'Dragon Ball', '龟仙人': 'Dragon Ball',
  '一拳超人': 'One-Punch Man', '饿狼': 'One-Punch Man', '埼玉': 'One-Punch Man',
  '间谍过家家': 'SPY×FAMILY', '间谍家家酒': 'SPY×FAMILY', '黄昏': 'SPY×FAMILY', '阿尼亚': 'SPY×FAMILY', '约尔': 'SPY×FAMILY',
  '电锯人': 'Chainsaw Man', '帕瓦': 'Chainsaw Man', '早川秋': 'Chainsaw Man', '玛奇玛': 'Chainsaw Man',
  '胆大党': 'Dandadan', '超自然武装': 'Dandadan', '当哒当': 'Dandadan', '绫濑桃': 'Dandadan', '厄卡伦': 'Dandadan',
  '迷宫饭': 'Dungeon Meshi', '迷宮飯': 'Dungeon Meshi', '玛露希尔': 'Dungeon Meshi', '莱欧斯': 'Dungeon Meshi',
  '药屋少女的呢喃': 'Kusuriya no Hitorigoto', '猫猫': 'Kusuriya no Hitorigoto', '壬氏': 'Kusuriya no Hitorigoto', '药师少女': 'Kusuriya no Hitorigoto',
  '葬送的芙莉莲': 'Sousou no Frieren', '芙莉莲': 'Sousou no Frieren', '菲伦': 'Sousou no Frieren', '休塔尔克': 'Sousou no Frieren',
  '坂本大佬': 'Sakamoto Days', '坂本': 'Sakamoto Days', '坂本辰马': 'Sakamoto Days',
  '蓝色时期': 'Blue Period', '蓝青': 'Blue Period', '矢口八虎': 'Blue Period',
  '跃动青春': 'Skip and Loafer', '跳水男孩': 'Skip and Loafer',
  '葬送的芙莉莲': 'Sousou no Frieren',
  '我推的孩子': 'Oshi no Ko', '爱豆': 'Oshi no Ko', '星野爱': 'Oshi no Ko', '阿库亚': 'Oshi no Ko', '露比': 'Oshi no Ko',
  '【我推的孩子】': 'Oshi no Ko', '推子': 'Oshi no Ko',
  '咒术回战': 'Jujutsu Kaisen', '宿傩': 'Jujutsu Kaisen', '伏黑惠': 'Jujutsu Kaisen', '钉崎野蔷薇': 'Jujutsu Kaisen',
  '鬼灭之刃': 'Kimetsu no Yaiba', '善逸': 'Kimetsu no Yaiba', '伊之助': 'Kimetsu no Yaiba', '义勇': 'Kimetsu no Yaiba',
  '海贼王': 'ONE PIECE', '罗': 'ONE PIECE', '山治': 'ONE PIECE', '乔巴': 'ONE PIECE', '罗宾': 'ONE PIECE', '弗兰奇': 'ONE PIECE',
  '进击的巨人': 'Shingeki no Kyojin', '利威尔': 'Shingeki no Kyojin', '兵长': 'Shingeki no Kyojin', '阿尔敏': 'Shingeki no Kyojin',
  // 2025-2026 热门韩漫 / 国漫 / 新番（用户搜不到、简称召回差的高频作品）
  '怪谈上班': 'Goedame Tteoreojyeodo Chulgeuneul Haeya Haneunguna', '怪谈降临也要上班': 'Goedame Tteoreojyeodo Chulgeuneul Haeya Haneunguna',
  '即使怪谈降临也要上班': 'Goedame Tteoreojyeodo Chulgeuneul Haeya Haneunguna', '就算陷入怪谈也得去上班啊': 'Goedame Tteoreojyeodo Chulgeuneul Haeya Haneunguna',
  '怪谈出勤': 'Goedame Tteoreojyeodo Chulgeuneul Haeya Haneunguna', '掉进怪谈也要上班': 'Goedame Tteoreojyeodo Chulgeuneul Haeya Haneunguna',
  '出道死': 'Debut Mot Hamyeon Jungneun Byeong Geollim', '不出道就会死': 'Debut Mot Hamyeon Jungneun Byeong Geollim',
  '患上不出道就会死的病': 'Debut Mot Hamyeon Jungneun Byeong Geollim', '患上不出道就會死的病': 'Debut Mot Hamyeon Jungneun Byeong Geollim',
  '데뷔 못 하면 죽는 병 걸림': 'Debut Mot Hamyeon Jungneun Byeong Geollim',
  '我独自升级': 'Solo Leveling', '独自升级': 'Solo Leveling', '只有我升级': 'Solo Leveling',
  '全职猎人': 'Hunter x Hunter', '猎人': 'Hunter x Hunter', '小杰': 'Hunter x Hunter',
  ' begonia': 'Omniscient Reader', '全知读者视角': 'Omniscient Reader', '全知全能的读者': 'Omniscient Reader',
  'aphrodite': 'The Beginning After The End', '_END': 'The Beginning After The End',
  '一世之尊': 'The Beginning After The End', '大乘期才有逆袭系统': 'Invincible',
  '完美世界': 'Perfect World', '遮天': 'Shrouding the Heavens', '诡秘之主': 'Lord of the Mysteries',
  '斗破苍穹': 'Battle Through the Heavens', '斗罗大陆': 'Douluo Dalu', '天官赐福': 'Heaven Official Blessing',
  '魔道祖师': 'Mo Dao Zu Shi', '陈情令': 'Mo Dao Zu Shi', '魏无羡': 'Mo Dao Zu Shi',
  '时光代理人': 'Link Click', '天赐的声音': 'Link Click',
  '时光Agent': 'Link Click', '中国奇谭': 'Chinese Folktales',
  '葬送的芙莉莲': 'Sousou no Frieren', '鬼灭': 'Kimetsu no Yaiba',
};
function expandQuery(q) {
  const key = String(q || '').trim();
  if (ZH_ALIAS[key]) return ZH_ALIAS[key];
  // 容错：查询里包含某个中文别名（如"黑色四叶草 漫画"）时，替换为别名对应的罗马音并保留其余词
  if (/[\u4e00-\u9fff]/.test(key)) {
    let best = '';
    for (const alias of Object.keys(ZH_ALIAS)) {
      if (key.includes(alias) && alias.length > best.length) best = alias;
    }
    if (best) return key.replace(best, ZH_ALIAS[best]);
  }
  return key;
}

/* format → 品类 key（与 UNI_CATEGORIES 对应） */
function categoryOf(format, type) {
  const f = String(format || '');
  if (f === 'MANGA' || f === 'ONE_SHOT') return 'manga';
  if (f === 'NOVEL') return 'novel';
  if (f === 'MOVIE') return 'movie';
  if (f === 'MUSIC') return 'music';
  if (['TV', 'TV_SHORT', 'ONA', 'OVA', 'SPECIAL'].includes(f)) return 'anime';
  return String(type || '').toLowerCase() === 'manga' ? 'manga' : 'anime';
}

/* 品类 key → AniList type / format 约束 */
function anilistConstraint(catRaw) {
  const cat = String(catRaw || 'all').toLowerCase();
  switch (cat) {
    case 'manga': return { type: 'MANGA', format: 'MANGA' };
    case 'novel': return { type: 'MANGA', format: 'NOVEL' };
    case 'movie': return { type: 'ANIME', format: 'MOVIE' };
    case 'music': return { type: 'ANIME', format: 'MUSIC' };
    case 'anime': return { type: 'ANIME' };
    case 'game': return {}; // AniList 无游戏品类，留给未来接入 IGDB/RAWG
    default: return {};
  }
}

/* 平台中文名（把 AniList externalLinks 的英文 site 名映射成中文平台名 + 语言/地区标注）。
   作用于所有作品的全局映射，不是逐部手写。key 为 AniList 原始 site 名。
   值：[中文显示名, 语言标注] —— 语言标注用于前端「哪里能看」分组里的小字。 */
const WATCH_SITE_ZH = {
  // 动画综合
  'Crunchyroll': 'Crunchyroll（正版）', 'Netflix': 'Netflix（正版）', 'Bilibili TV': '哔哩哔哩（海外·正版）',
  'Bilibili': '哔哩哔哩（正版）', 'Hulu': 'Hulu（正版）', 'Amazon Prime Video': 'Amazon Prime（正版）',
  'Amazon': 'Amazon Prime（正版）', 'Disney+': 'Disney+（正版）', 'YouTube': 'YouTube',
  'Official Site': '官方网站', 'Amazon Prime': 'Amazon Prime（正版）',
  // 韩国漫画/小说正版
  'KakaoPage': 'KakaoPage（韩国·正版）', 'Kakao Webtoon': 'Kakao Webtoon（韩国·正版）',
  'Kakao Webtoon (Thai)': 'Kakao Webtoon（泰国·正版）', 'Daum Webtoon': 'Daum Webtoon（韩国·正版）',
  'RIDI': 'RIDI / 리디（韩国·正版）', 'ridibooks': 'RIDI / 리디북스（韩国·正版）',
  'NAVER Webtoon': 'NAVER Webtoon（韩国·正版）', 'Naver Webtoon': 'NAVER Webtoon（韩国·正版）',
  'NAVER Series': 'NAVER Series（韩国·正版）', 'Naver Series': 'NAVER Series（韩国·正版）',
  'Tistory': 'Tistory（韩国）', 'Lezhin Comics': 'Lezhin Comics（韩国·正版）',
  'Toomics': 'Toomics（韩国·正版）', 'Comico': 'Comico（韩国·正版）',
  'Bomtoon': 'Bomtoon（韩国·正版）', 'Mr. Blue': 'Mr.Blue（韩国·正版）',
  // 日本正版
  'Piccoma': 'Piccoma（日本·正版）', 'Shonen Jump+': '少年Jump+（日本·正版）',
  'Manga Plus': 'MANGA Plus（日本·正版）', 'Comic Shogakukan': '小学馆漫画（日本·正版）',
  'Comic Kodansha': '讲谈社漫画（日本·正版）', 'Cycomi': 'Cycomi（日本·正版）',
  'Ganma': 'Ganma（日本·正版）', 'Mecha Comic': 'Mecha Comic（日本·正版）',
  // 中文正版
  'WEBTOON': 'LINE WEBTOON（中文·正版）', 'Webtoon': 'LINE WEBTOON（中文·正版）',
  'LINE Webtoon': 'LINE WEBTOON（中文·正版）', 'Bilibili Comics': '哔哩哔哩漫画（中文·正版）',
  'QQ阅读': 'QQ阅读（中文·正版）', '起点中文网': '起点中文网（中文·正版）',
  // 欧美正版
  'Tapas': 'Tapas（英文·正版）', 'Webtoon (English)': 'WEBTOON（英文·正版）',
  'Viz': 'VIZ Media（英文·正版）', 'Manga Plus (English)': 'MANGA Plus（英文·正版）',
  // 免费/信息
  'MyAnimeList': 'MyAnimeList（资料）', 'AniList': 'AniList（资料）',
  'Wikipedia': '维基百科', 'Google Books': 'Google 图书',
};
/* 免费在线阅读源：所有漫画作品通用，按标题去 MangaDex 查直达作品页（免费正版聚合）。 */
function watchSiteName(site) {
  const v = WATCH_SITE_ZH[site];
  if (Array.isArray(v)) return v[0] || site || '观看平台';
  return v || site || '观看平台';
}
/* 把 AniList 的语言标注中文化（Korean→韩语 等） */
const LANG_ZH = {
  Korean: '韩语', Japanese: '日语', Chinese: '中文', English: '英语', Thai: '泰语',
  'zh-Hans': '简体中文', 'zh-Hant': '繁体中文', 'pt-BR': '葡萄牙语', Spanish: '西班牙语',
  French: '法语', German: '德语', Indonesian: '印尼语', Vietnamese: '越南语',
};
function langZh(s) { return LANG_ZH[s] || s || ''; }

/* v98 简中正版判定（用户要求三：✅有简中正版 / ❌无简中正版但有其他正版 / ⚠️未查到任何正版）。
   只依据已聚合的 links（站点名/语言标注）派生，不新增网络请求、不臆造。
   简中正版基准站：哔哩哔哩、哔哩漫画、快看、腾讯动漫、起点、QQ阅读、晋江，及明确标注简中的站点。 */
const SIMPLIFIED_SITES = /哔哩哔哩|哔哩漫画|快看|腾讯动漫|起点|QQ阅读|晋江|阅文|bilibili comics|webtoon（中文|中文·正版|简体中文|zh-hans/i;
function simplifiedStatusOf(item) {
  const links = (item && item.links) || [];
  const readable = links.filter((l) => /watch|read|zh/i.test(String(l.type || '')) && l.url);
  const simplified = readable.filter((l) =>
    SIMPLIFIED_SITES.test(String(l.site || '')) || /简体|zh-hans/i.test(String(l.language || '')),
  );
  const anyOfficial = readable.filter((l) => !/社区免费|MangaDex/i.test(String(l.site || '')));
  if (simplified.length) return { key: 'yes', label: '有简体正版', sites: [...new Set(simplified.map((l) => l.site))].slice(0, 6) };
  if (anyOfficial.length) return { key: 'other', label: '无简体正版，有其他正版', sites: [...new Set(anyOfficial.map((l) => l.site))].slice(0, 6) };
  return { key: 'unknown', label: '暂未查到正版链路', sites: [] };
}
/** 中文包平台语言如实标注：国内站=中文，海外站按地区标注，绝不给外网硬标“中文”。 */
function packLanguage(site) {
  const s = String(site || '');
  if (/中文|哔哩|网易云|QQ音乐|豆瓣|百科|哲学书|维基文库|TapTap|官网|作家|阅文|起点/.test(s)) return '中文';
  if (/韩国|Kakao|RIDI|NAVER|Lezhin|Toomics|Comico|Bomtoon/.test(s)) return '韩语';
  if (/日本|Piccoma|Jump|小学馆|讲谈社|Cycomi|Comic/.test(s)) return '日语';
  if (/英文|English|Steam|App Store|Apple/.test(s)) return '英语 / 多语言';
  return '多语言';
}

/* 中文网站入口：为详情补充中文权威站/百科/正版平台的「直接看介绍」搜索链接。
   之前外链几乎全是 AniList / Crunchyroll / Twitter 等英文站，用户点开跳英文。
   这里按品类给出中文站搜索链接（用中文名做关键词，命中率高、零成本、无需 API），
   让每个条目都能一键到中文站看剧情/角色/评分/正版观看信息。
   site 名带「（中文）」后缀便于前端识别与排序；rawSite 保留纯站名。 */
function zhSiteLinks(title, category) {
  const q = String(title || '').trim();
  if (!q) return [];
  const enc = encodeURIComponent(q);
  const out = [];
  const add = (site, url, color) => out.push({ site, rawSite: site.replace(/（中文）$/, ''), url, type: 'zh', language: 'zh', color });
  // 番组计划 Bangumi：中文 ACG 数据库，动画/漫画/小说/角色条目最全。
  // 本环境 api.bgm.tv 被 DNS 劫持不可达，但条目搜索页可直接打开，作为中文站入口最有价值。
  const bgmCat = category === 'manga' || category === 'novel' ? 2 : 1;
  add('番组计划Bangumi（中文）', `https://bgm.tv/subject_search/${enc}?cat=${bgmCat}`, '#2e5eaa');
  // 通用中文二次元百科：用站内搜索页而非直接拼条目路径（作品名无条目会 404）
  add('萌娘百科（中文）', `https://zh.moegirl.org.cn/Special:搜索/${enc}`, '#2b6cb0');
  add('百度百科（中文）', `https://baike.baidu.com/item/${enc}`, '#2932e1');
  add('哔哩哔哩（中文）', `https://search.bilibili.com/all?keyword=${enc}`, '#fb7299');
  if (category === 'movie') {
    add('豆瓣电影（中文）', `https://search.douban.com/movie/subject_search?search_text=${enc}`, '#2e963f');
    add('猫眼电影（中文）', `https://www.maoyan.com/query?keyword=${enc}`, '#f03d37');
  } else if (category === 'game') {
    add('TapTap（中文）', `https://www.taptap.cn/search?q=${enc}`, '#ff6500');
    add('App Store 中国（正版）', `https://apps.apple.com/cn/search?term=${enc}`, '#fa2d48');
  } else if (category === 'music') {
    add('网易云音乐（中文）', `https://music.163.com/#/search/m/?s=${enc}`, '#e60026');
    add('QQ音乐（中文）', `https://y.qq.com/n/ryqq/search?w=${enc}`, '#31c27c');
  } else if (category === 'novel') {
    add('豆瓣读书（中文）', `https://search.douban.com/book/subject_search?search_text=${enc}`, '#2e963f');
  } else {
    // 动画 / 漫画：正版观看与百科
    add('哔哩哔哩漫画（中文）', `https://manga.bilibili.com/search?keyword=${enc}`, '#fb7299');
    add('豆瓣（中文）', `https://search.douban.com/subject_search?search_text=${enc}`, '#2e963f');
  }
  return out.slice(0, 8);
}

/* ===== 免费在线源补全（全局，对所有漫画作品生效）=====
   MangaDex 是免费、多语言（含中文）的正版漫画聚合库，覆盖上万部作品。
   按 AniList 的英文/罗马音标题查 MangaDex，命中则给出 mangadex.org/title/{uuid} 直达作品页。
   带内存缓存避免重复请求；失败静默跳过，不影响主详情。 */
const MANGADEX_API = 'https://api.mangadex.org';
const mdCache = new Map();          // key -> { url, title } | null
const mdInFlight = new Map();
/* 归一化标题用于严格比对：去空白/标点、全角转半角、假名/汉字保留、英文小写。
   「进击的巨人」必须与 MangaDex altTitles 里的 zh 标题精确相等才算命中，
   否则「進撃のえろ子さん(进击的小色女)」这类同人作会因包含「进击」被误当成正作。 */
function normMdTitle(s) {
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[\s\u3000·:：・!！?？~～〜\-—_()（）\[\]【】《》「」『』,.，。]/g, '')
    .trim();
}
/* 收集 MangaDex 条目所有语言标题（main + altTitles 各语种）。 */
function mdAllTitles(attrs) {
  const out = [];
  const push = (v) => { if (typeof v === 'string' && v.trim()) out.push(v); };
  const main = attrs?.title || {};
  Object.values(main).forEach(push);
  for (const alt of (attrs?.altTitles || [])) {
    if (alt && typeof alt === 'object') Object.values(alt).forEach(push);
  }
  return out;
}
async function findFreeSource(titles) {
  const cand = [...new Set((titles || []).filter(Boolean).map((s) => String(s).trim()).filter((s) => s.length >= 3))].slice(0, 4);
  if (!cand.length) return null;
  const key = cand.join('|');
  if (mdCache.has(key)) return mdCache.get(key);
  if (mdInFlight.has(key)) return mdInFlight.get(key);
  const normCand = new Set(cand.map(normMdTitle).filter(Boolean));
  const task = (async () => {
    for (const t of cand) {
      try {
        const url = `${MANGADEX_API}/manga?title=${encodeURIComponent(t)}&limit=8`;
        const r = await fetch(url, { headers: { 'User-Agent': 'ComicVault/1.0' }, signal: AbortSignal.timeout(9000) });
        if (!r.ok) continue;
        const j = await r.json();
        // 严格校验：候选条目的任一语言标题与任一查询标题归一化后精确相等才接受。
        // 模糊/包含匹配一律拒绝——宁可不补免费源，也不跳到同人/无关作品。
        let matched = null;
        for (const hit of (j?.data || [])) {
          const allTitles = mdAllTitles(hit?.attributes);
          const normed = allTitles.map(normMdTitle);
          if (normed.some((n) => normCand.has(n))) { matched = hit; break; }
        }
        if (matched?.id) {
          const res = {
            url: `https://mangadex.org/title/${matched.id}`,
            title: matched.attributes?.title?.en || mdAllTitles(matched.attributes)[0] || t,
          };
          mdCache.set(key, res);
          return res;
        }
      } catch { /* 静默：免费源不可用不影响主流程 */ }
    }
    mdCache.set(key, null);
    return null;
  })().finally(() => mdInFlight.delete(key));
  mdInFlight.set(key, task);
  return task;
}

async function anilistRequest(query, variables) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 25000);
  try {
    const r = await fetch(ANILIST, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': UA_DEFAULT,
      },
      body: JSON.stringify({ query, variables }),
      signal: ac.signal,
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`AniList HTTP ${r.status}: ${text.slice(0, 200)}`);
    let j;
    try { j = JSON.parse(text); } catch { throw new Error('AniList 返回无法解析'); }
    if (j.errors && j.errors.length && !j.data) throw new Error(j.errors[0]?.message || 'AniList 错误');
    return j;
  } finally { clearTimeout(timer); }
}

function stripHtml(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
}

/* iTunes Search API：免费无 Key，补充「游戏」品类（正版 App Store 入口） */
async function itunesSearch(q, media, country = 'us', limit = 12) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=${media}&country=${country}&limit=${limit}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT }, signal: ac.signal });
    if (!r.ok) throw new Error(`iTunes HTTP ${r.status}`);
    const j = await r.json();
    return j.results || [];
  } finally { clearTimeout(timer); }
}

/** iTunes 条目 → 统一结构（正版入口指向 App Store / Apple Music）
    2026-11-29 增强：补齐评分 / 开发商 / 发行日期 / 时长 / 价格 / 类型等真实字段，
    此前这些字段被丢弃（score/studios 恒为 null/[]），详情显得"数据不准/不全"。 */
function normalizeItunes(x, category) {
  if (!x) return null;
  const cover = x.artworkUrl100 || x.artworkUrl512 || x.artworkUrl60 || '';
  const hiCover = cover.replace(/100x100bb/, '600x600bb').replace(/60x60bb/, '600x600bb');
  const url = x.trackViewUrl || x.collectionViewUrl || x.artistViewUrl || '';
  const title = x.trackName || x.collectionName || '';
  // iTunes 评分是 0-5，统一成 AniList 风格的 0-100，便于前端统一展示
  const rating = typeof x.averageUserRating === 'number' ? x.averageUserRating
    : (typeof x.averageUserRatingForCurrentVersion === 'number' ? x.averageUserRatingForCurrentVersion : null);
  const score100 = rating != null ? Math.round(rating * 20) : null;
  const ratingCount = x.userRatingCount || x.userRatingCountForCurrentVersion || 0;
  const developer = x.artistName || x.sellerName || '';
  const releaseDate = x.releaseDate ? String(x.releaseDate).slice(0, 10) : '';
  const genres = [x.primaryGenreName, ...(Array.isArray(x.genres) ? x.genres : [])].filter(Boolean);
  const durationMs = x.trackTimeMillis || 0;
  const durationMin = durationMs ? Math.round(durationMs / 60000) : null;
  const price = x.formattedPrice || (x.price == null ? '' : `¥${x.price}`);
  const descParts = [x.description, x.shortDescription].filter(Boolean);
  const extraBits = [
    developer ? `开发商 / 作者：${developer}` : '',
    releaseDate ? `发行日期：${releaseDate}` : '',
    durationMin ? `时长：${durationMin} 分钟` : '',
    price ? `价格：${price}` : '',
  ].filter(Boolean);
  const description = stripHtml(descParts.join('\n')) || extraBits.join('\n');
  return {
    id: `itunes:${x.trackId || x.collectionId || Math.random().toString(36).slice(2)}`,
    source: 'Apple',
    sourceUrl: url,
    title,
    titles: { native: title, romaji: '', english: title, chinese: '' },
    nativeTitle: title,
    englishTitle: title,
    chineseTitle: '',
    synonyms: [],
    cover: hiCover, banner: x.bannerUrl || '', color: '',
    description,
    kind: category === 'game' ? 'game' : 'music',
    category,
    format: category === 'game' ? 'GAME' : 'MUSIC',
    status: '',
    year: x.releaseDate ? new Date(x.releaseDate).getFullYear() : null,
    releaseDate,
    score: score100, meanScore: score100, ratingCount,
    popularity: x.trackCount || ratingCount || 0, favourites: 0,
    episodes: null, chapters: null, volumes: null, duration: durationMin,
    country: x.country || 'us',
    countryZh: x.country === 'cn' ? '中国' : x.country === 'jp' ? '日本' : '美国',
    origin: '', licensed: true,
    studios: developer ? [{ name: developer, siteUrl: x.artistViewUrl || x.sellerUrl || url }] : [],
    rankings: [],
    tags: localizedTags(genres.length ? genres : [x.primaryGenreName, x.genreName].filter(Boolean)),
    tagsOriginal: genres.length ? genres : [x.primaryGenreName, x.genreName].filter(Boolean),
    price,
    links: url ? [{
      site: category === 'game' ? 'App Store（正版下载）' : 'Apple Music（正版收听）',
      rawSite: 'Apple', url, type: category === 'game' ? 'official' : 'watch', language: packLanguage(category === 'game' ? 'App Store' : 'Apple Music'), color: '#fa2d48',
    }] : [],
    streamingEpisodes: [], relations: [],
  };
}

/* ============ 小说品类扩展：不再只有日系轻小说 ============
   1) AniList NOVEL        —— 日本轻小说（original 来源）
   2) Apple Books (iTunes）—— 正版电子书：中文小说《三体》、英文/日文小说，带中文简介与购买入口
   3) 豆瓣读书             —— 中文实体小说 / 网络小说（书名/作者/年份/封面/详情） */

/** Apple Books 电子书 → 统一结构（subCategory: ebook；中文书自动标 chinese） */
function normalizeItunesEbook(x, country) {
  if (!x) return null;
  const cover = x.artworkUrl100 || x.artworkUrl60 || '';
  const hiCover = cover.replace(/100x100bb/, '600x600bb').replace(/60x60bb/, '600x600bb');
  const url = x.trackViewUrl || x.collectionViewUrl || '';
  const title = x.trackName || x.trackCensoredName || x.collectionName || '';
  const author = x.artistName || '';
  const hasZh = /[\u4e00-\u9fff]/.test(title + (x.description || ''));
  const desc = stripHtml(x.description || '');
  const genres = [x.primaryGenreName, ...(x.genres || [])].filter(Boolean);
  return {
    id: `itunes-ebook:${x.trackId || x.collectionId || Math.random().toString(36).slice(2)}`,
    source: 'Apple Books',
    sourceUrl: url,
    title,
    titles: { native: title, romaji: '', english: hasZh ? '' : title, chinese: hasZh ? title : '' },
    nativeTitle: hasZh ? title : '',
    englishTitle: hasZh ? '' : title,
    chineseTitle: hasZh ? title : '',
    synonyms: [],
    cover: hiCover, banner: '', color: '',
    description: desc,
    descriptionOriginal: undefined,
    translated: false,                         // Apple Books 中文书自带中文简介，无需 GLM
    kind: 'novel',
    category: 'novel',
    subCategory: hasZh ? 'chinese' : 'ebook',  // chinese=中文小说 / ebook=外文正版电子书
    format: 'EBOOK',
    formatZh: '正版电子书',
    status: '', statusZh: '',
    year: x.releaseDate ? new Date(x.releaseDate).getFullYear() : null,
    score: x.averageUserRating != null ? Number(x.averageUserRating) : null,
    meanScore: x.averageUserRating != null ? Number(x.averageUserRating) : null,
    popularity: x.userRatingCount || 0,
    favourites: x.userRatingCount || 0,
    episodes: null, chapters: null, volumes: null, duration: null,
    country: country || 'us', countryZh: COUNTRY_ZH[String(country || 'us').toUpperCase()] || country || '',
    origin: 'EBOOK', originZh: '正版电子书',
    licensed: true,
    author,
    studios: author ? [{ name: author, siteUrl: x.artistViewUrl || '' }] : [],
    rankings: [],
    tags: localizedTags(genres.slice(0, 12)),
    tagsOriginal: genres.slice(0, 12),
    price: x.formattedPrice || '',
    currency: x.currency || '',
    links: url ? [{ site: 'Apple Books（正版购买）', rawSite: 'Apple Books', url, type: 'official', language: '', color: '#fa2d48' }] : [],
    streamingEpisodes: [], relations: [],
  };
}

/** 豆瓣读书搜索建议 → 统一结构（subCategory: book —— 中文实体小说/网文） */
async function doubanBookSearch(q, limit = 10) {
  // 搜索页 __DATA__ 为主：17 条左右，带评分/封面；suggest 兜底
  const pageItems = await doubanSearchPage(q, 'book', Math.max(30, limit * 2));
  const fromPage = pageItems.map((x) => {
    if (!x.title) return null; // 过滤掉搜索页里的 None 标题占位
    // 过滤无封面的聚合占位条目（[丛书]/[系列]/"搜索更多"等），它们没有 cover_url，
    // 混进结果只会显示字母占位块，用户体感就是"搬来的都没封面"。宁缺毋滥。
    if (x.tpl_name === 'search_more') return null;
    if (/^\[(丛书|系列|套装|全集)\]/.test(String(x.title))) return null;
    if (!x.cover_url && !x.cover) return null;
    const rating = x.rating && typeof x.rating === 'object' ? x.rating : null;
    return normalizeDoubanBook({
      id: x.id, title: x.title, url: x.url,
      pic: x.cover_url || x.cover,
      score: rating && rating.value > 0 ? rating.value : null,
      author_name: '',
    });
  }).filter(Boolean);
  let fromSuggest = [];
  try {
    const url = `https://book.douban.com/j/subject_suggest?q=${encodeURIComponent(q)}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT, Referer: 'https://book.douban.com/' }, signal: ac.signal });
      if (r.ok) {
        const rows = await r.json();
        fromSuggest = (Array.isArray(rows) ? rows : []).slice(0, limit).map(normalizeDoubanBook).filter(Boolean);
      }
    } finally { clearTimeout(timer); }
  } catch { /* ignore */ }
  const seen = new Set(fromPage.map((x) => String(x.id)));
  const merged = [...fromPage, ...fromSuggest.filter((x) => !seen.has(String(x.id)))];
  return merged.slice(0, Math.max(limit, 24));
}

function normalizeDoubanBook(x) {
  if (!x || !x.title) return null;
  // 幂等：doubanBookSearch 已返回归一化对象，下游多处又二次调用本函数。
  // 二次归一化时不再重新解析 pic（此时只剩 cover），直接原样返回，避免封面丢失。
  if (x.__normalized || (x.source === '豆瓣读书' && x.cover !== undefined)) return x;
  const id = String(x.id || '').match(/\d+/)?.[0] || '';
  const url = x.url || `https://book.douban.com/subject/${id}/`;
  const title = x.title || '';
  return {
    id: `douban:${id || Math.random().toString(36).slice(2)}`,
    source: '豆瓣读书',
    sourceUrl: url,
    title,
    titles: { native: title, romaji: '', english: '', chinese: title },
    nativeTitle: title, englishTitle: '', chineseTitle: title,
    synonyms: [],
    cover: doubanCover((x.pic || '').replace(/img\d+\.doubanio/, 'img9.doubanio').replace(/\/s\//, '/l/')),
    banner: '', color: '',
    description: '', descriptionOriginal: undefined, translated: false,
    kind: 'novel',
    category: 'novel',
    subCategory: 'book',
    format: 'BOOK', formatZh: '实体 / 网络小说',
    status: '', statusZh: '',
    year: x.year ? parseInt(x.year, 10) || null : null,
    score: null, meanScore: null, popularity: 0, favourites: 0,
    episodes: null, chapters: null, volumes: null, duration: null,
    country: 'cn', countryZh: '中国', origin: 'BOOK', originZh: '中文图书',
    licensed: true,
    author: x.author_name || '',
    studios: x.author_name ? [{ name: Array.isArray(x.author_name) ? x.author_name.join('、') : x.author_name, siteUrl: url }] : [],
    rankings: [],
    tags: ['中文小说'], tagsOriginal: ['中文小说'],
    price: '', currency: 'CNY',
    links: [{ site: '豆瓣读书（详情/出版信息）', rawSite: '豆瓣读书', url, type: 'official', language: 'zh', color: '#2e963f' }],
    streamingEpisodes: [], relations: [],
  };
}

/* ============ 豆瓣小说榜单（一般小说 / 网文 / 实体书，补轻小说之外的品类） ============
   豆瓣 tag 小说榜按 热度R / 评价S / 出版T 排序，可解析书名/封面/作者/评分/简介。
   豆瓣有反爬限流：做 30 分钟内存缓存 + 落盘缓存，单次抓取失败不影响整体榜单。 */
const BOOK_TREND_FILE = path.join(DATA_DIR, 'unisearch-booktrending.json');
let bookTrendCache = null;
function loadBookTrendCache() {
  if (bookTrendCache) return bookTrendCache;
  try { bookTrendCache = JSON.parse(fs.readFileSync(BOOK_TREND_FILE, 'utf8')); }
  catch { bookTrendCache = {}; }
  return bookTrendCache;
}
function saveBookTrendCache() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(BOOK_TREND_FILE, JSON.stringify(bookTrendCache || {}, null, 2), 'utf8');
  } catch { /* 忽略 */ }
}
function parseDoubanBookItems(html, limit) {
  if (!html || !html.includes('subject-list')) return [];
  const part = html.slice(html.indexOf('subject-list'));
  const blocks = part.split('<li').slice(1);
  const out = [];
  for (const b of blocks) {
    const id = (b.match(/subject\/(\d+)/) || [])[1];
    const title = (b.match(/title="([^"]+)"/) || [])[1];
    if (!id || !title) continue;
    const cover = (b.match(/<img[^>]*src="([^"]+)"/) || [])[1] || '';
    const rating = (b.match(/rating_nums">\s*([\d.]+)/) || [])[1] || '';
    const pub = stripHtml((b.match(/class="pub">\s*([\s\S]*?)<\/div>/) || [])[1] || '');
    const abstract = stripHtml((b.match(/<p class="subject-abstract[^"]*">\s*([\s\S]*?)<\/p>/) || [])[1] || '');
    // 出版信息格式：[作者] / 译者 / 出版社 / 年月 / 价格，取首位作者
    const author = pub.split('/')[0].replace(/^\[[^\]]+\]\s*/, '').trim();
    const yearM = pub.match(/(19|20)\d{2}/);
    out.push({
      id, title: title.trim(),
      cover: cover.replace(/img\d+\.doubanio/, 'img9.doubanio').replace(/\/s\//, '/l/'),
      score: rating ? Number(rating) : null,
      author, year: yearM ? parseInt(yearM[0], 10) : null,
      description: abstract, pub,
    });
    if (out.length >= limit) break;
  }
  return out;
}
/** 抓豆瓣小说榜（type: R=热度 S=评价 T=出版时间），带缓存 */
async function doubanBookTrending(type = 'R', limit = 12) {
  const cache = loadBookTrendCache();
  const key = 'tag-novel-' + type;
  const now = Date.now();
  const hit = cache[key];
  if (hit && now - (hit.ts || 0) < 30 * 60 * 1000 && hit.items?.length) return hit.items;
  try {
    const url = `https://book.douban.com/tag/${encodeURIComponent('小说')}?type=${type}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    let html = '';
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA_DEFAULT, 'Referer': 'https://book.douban.com/' },
        signal: ac.signal,
      });
      html = await r.text();
    } finally { clearTimeout(timer); }
    const items = parseDoubanBookItems(html, limit);
    if (items.length) {
      cache[key] = { ts: now, items };
      saveBookTrendCache();
      return items;
    }
  } catch { /* 失败走旧缓存或空 */ }
  return hit?.items || [];
}
/** 豆瓣榜单条目 → 统一结构（复用 normalizeDoubanBook 字段约定） */
/** 豆瓣封面加代理（浏览器直连会被防盗链 418） */
function doubanCover(cover) {
  if (!cover) return '';
  return `/api/unisearch/cover?u=${encodeURIComponent(cover)}`;
}
function normalizeDoubanTrendItem(x, rankLabel) {
  if (!x || !x.title) return null;
  const url = `https://book.douban.com/subject/${x.id}/`;
  return {
    id: `douban:${x.id}`,
    source: '豆瓣读书',
    sourceUrl: url,
    title: x.title,
    titles: { native: x.title, romaji: '', english: '', chinese: x.title },
    nativeTitle: x.title, englishTitle: '', chineseTitle: x.title,
    synonyms: [],
    cover: doubanCover(x.cover), banner: '', color: '',
    description: x.description || '', descriptionOriginal: undefined, translated: false,
    kind: 'novel', category: 'novel', subCategory: 'book',
    format: 'BOOK', formatZh: '实体 / 网络小说',
    status: '', statusZh: '',
    year: x.year || null,
    score: x.score || null, meanScore: x.score || null,
    popularity: 0, favourites: 0,
    episodes: null, chapters: null, volumes: null, duration: null,
    country: 'cn', countryZh: '中国', origin: 'BOOK', originZh: '中文图书',
    licensed: true,
    author: x.author || '',
    studios: x.author ? [{ name: x.author, siteUrl: url }] : [],
    rankings: rankLabel ? [{ name: rankLabel, rank: 0 }] : [],
    tags: ['中文小说', '网络小说'], tagsOriginal: ['中文小说', '网络小说'],
    price: '', currency: 'CNY',
    links: [{ site: '豆瓣读书（详情/正版出版）', rawSite: '豆瓣读书', url, type: 'official', language: 'zh', color: '#2e963f' }],
    streamingEpisodes: [], relations: [],
  };
}

/* ============ 影视 / 游戏 / 音乐 真实品类 ============
   影视：豆瓣电影 suggest 搜索（中文/日文命中好）+ 豆瓣电影/电视剧榜（带评分）
   游戏 / 音乐：iTunes Search（关键词）+ iTunes RSS 榜单（无关键词时浏览） */

/** 豆瓣电影/电视剧条目 → 统一结构（category: movie；subCategory: movie/tv） */
function normalizeDoubanMovie(x, rankLabel) {
  if (!x) return null;
  const id = String(x.id || (x.url || '').match(/subject\/(\d+)/)?.[1] || '').replace(/\D/g, '');
  if (!id) return null;
  const title = String(x.title || '').trim();
  if (!title) return null;
  const url = x.url || `https://movie.douban.com/subject/${id}/`;
  const isTv = x.type === 'tv' || /\/tv\//.test(url);
  const cover = doubanCover(String(x.cover || x.img || '').replace(/\/s\//, '/l/').replace(/s_ratio/, 'l_ratio'));
  const score = x.rate ? Number(x.rate) : null;
  const year = x.year ? parseInt(String(x.year).match(/(19|20)\d{2}/)?.[0] || '', 10) || null : null;
  return {
    id: `douban-movie:${id}`,
    source: '豆瓣电影',
    sourceUrl: url,
    title,
    titles: { native: title, romaji: '', english: '', chinese: title },
    nativeTitle: title, englishTitle: '', chineseTitle: title,
    synonyms: x.sub_title ? [x.sub_title] : [],
    cover, banner: '', color: '',
    description: x.episode ? `更新：${x.episode}` : '', descriptionOriginal: undefined, translated: false,
    kind: 'movie', category: 'movie', subCategory: isTv ? 'tv' : 'movie',
    format: isTv ? 'TV' : 'MOVIE', formatZh: isTv ? '电视剧 / 剧集' : '电影 / 剧场版',
    status: '', statusZh: '',
    year, score, meanScore: score,
    popularity: 0, favourites: 0,
    episodes: null, chapters: null, volumes: null, duration: null,
    country: 'cn', countryZh: '中国', origin: '', originZh: '',
    licensed: true,
    studios: [],
    rankings: rankLabel ? [{ name: rankLabel, rank: 0 }] : [],
    tags: isTv ? ['电视剧', '剧集'] : ['电影'], tagsOriginal: isTv ? ['电视剧'] : ['电影'],
    links: [{ site: '豆瓣电影（详情/评分）', rawSite: '豆瓣电影', url, type: 'official', language: 'zh', color: '#2e963f' }],
    streamingEpisodes: [], relations: [],
  };
}

/** 豆瓣搜索页 window.__DATA__ 内嵌结果：比 suggest 接口返回多得多（电影 7-15 条、图书 17 条，
    suggest 往往只有 1-4 条）。解析失败返回空数组，由调用方回退到 suggest。 */
async function doubanSearchPage(q, kind, limit = 30) {
  const isMovie = kind === 'movie';
  const base = isMovie ? 'https://movie.douban.com/' : 'https://book.douban.com/';
  const url = `${base}subject_search?search_text=${encodeURIComponent(q)}&cat=${isMovie ? 1002 : 1001}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 14000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT, Referer: base }, signal: ac.signal });
    if (!r.ok) return [];
    const html = await r.text();
    const m = html.match(/window\.__DATA__\s*=\s*(\{[\s\S]*?\});/);
    if (!m) return [];
    const data = JSON.parse(m[1]);
    return (Array.isArray(data.items) ? data.items : []).slice(0, limit);
  } catch { return []; } finally { clearTimeout(timer); }
}

/** 豆瓣电影搜索：搜索页 __DATA__ 为主（召回多），suggest 接口兜底/补充 */
async function doubanMovieSearch(q, limit = 14) {
  const pageItems = await doubanSearchPage(q, 'movie', Math.max(30, limit * 2));
  const fromPage = pageItems.map((x) => {
    const rating = x.rating && typeof x.rating === 'object' ? x.rating : null;
    // abstract 形如「美国 / 犯罪 / 剧情 / … / 142分钟」，年份在 title 末尾的 (YYYY)
    const year = String(x.title || '').match(/\((\d{4})\)/)?.[1] || null;
    return normalizeDoubanMovie({
      id: x.id, title: x.title, url: x.url,
      cover: x.cover_url || x.cover,
      rate: rating && rating.value > 0 ? rating.value : null,
      year, type: /\/tv\//.test(x.url || '') ? 'tv' : 'movie',
    }, '搜索');
  }).filter(Boolean);
  // suggest 补充：搜索页没有、但 suggest 命中的条目
  let fromSuggest = [];
  try {
    const url = `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(q)}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT, 'Referer': 'https://movie.douban.com/' }, signal: ac.signal });
      if (r.ok) {
        const j = await r.json();
        fromSuggest = (Array.isArray(j) ? j : []).slice(0, limit)
          .filter((x) => ['movie', 'tv'].includes(String(x.type)))
          .map((x) => normalizeDoubanMovie(x, '搜索'));
      }
    } finally { clearTimeout(timer); }
  } catch { /* 搜索页结果已够，suggest 失败不影响 */ }
  const seen = new Set(fromPage.map((x) => String(x.id)));
  const merged = [...fromPage, ...fromSuggest.filter((x) => !seen.has(String(x.id)))];
  return merged.slice(0, Math.max(limit, 24));
}

/** 豆瓣电影/电视剧榜：type=movie|tv，sort=recommend|time，带缓存 */
async function doubanMovieTrending(kind = 'movie', sort = 'recommend', limit = 14, tag = '热门') {
  const cache = loadBookTrendCache();
  const key = `movie-trend-${kind}-${sort}-${tag}`;
  const now = Date.now();
  const hit = cache[key];
  if (hit && now - (hit.ts || 0) < 30 * 60 * 1000 && hit.items?.length) return hit.items;
  try {
    const url = `https://movie.douban.com/j/search_subjects?type=${kind}&tag=${encodeURIComponent(tag)}&sort=${sort}&page_limit=${limit}&page_start=0`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    let j;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT, 'Referer': 'https://movie.douban.com/' }, signal: ac.signal });
      j = await r.json();
    } finally { clearTimeout(timer); }
    const items = (j.subjects || []).map((x) => normalizeDoubanMovie({ ...x, type: kind }, '热门')).filter(Boolean).slice(0, limit);
    // 只有拿到足够多的结果才写缓存：豆瓣偶发返回残缺列表（如 movie+热门 只回 3 条），
    // 若把残缺结果缓存 30 分钟，首页「正在热播」会长时间只有 3 部。残缺时复用旧缓存或不缓存。
    if (items.length >= Math.min(limit, 8)) { cache[key] = { ts: now, items }; saveBookTrendCache(); return items; }
    if (hit?.items?.length >= (items.length || 0)) return hit.items;
    return items;
  } catch { /* 失败走旧缓存 */ }
  return hit?.items || [];
}

/** iTunes RSS 榜单条目 → 统一结构（游戏 / 音乐，无关键词浏览用） */
function normalizeItunesRss(entry, category, opts = {}) {
  if (!entry) return null;
  const label = (o) => String(o?.label || '');
  const title = label(entry['im:name']);
  if (!title) return null;
  const imgs = entry['im:image'] || [];
  const cover = label(imgs[imgs.length - 1]?.label ? imgs[imgs.length - 1] : imgs[0]).replace(/100x100bb/, '600x600bb');
  const url = label(entry.link?.attributes?.href);
  const rssId = label(entry.id?.attributes?.['im:id']);
  const isGame = category === 'game';
  const country = opts.country || 'us';
  const countryZh = country === 'cn' ? '中国' : '美国';
  const chartName = isGame
    ? ({ topfreeapplications: 'App Store 免费榜', topgrossingapplications: 'App Store 畅销榜', toppaidapplications: 'App Store 付费榜', newapplications: 'App Store 新游榜' }[opts.chart] || 'App Store 游戏榜')
    : ({ topalbums: 'Apple Music 专辑榜', topsongs: 'Apple Music 热门单曲榜', newreleases: 'Apple Music 新歌榜', topmusicvideos: 'Apple Music MV 榜' }[opts.chart] || 'Apple Music 专辑榜');
  // 中文标题即主标题（中国区 App Store 榜单本身是中文），无需再翻译
  const zhTitle = /[\u4e00-\u9fff]/.test(title) ? title : '';
  return {
    id: `itunes:${isGame ? 'app' : 'album'}:${rssId || Math.random().toString(36).slice(2)}`,
    source: 'Apple', sourceUrl: url,
    title, titles: { native: title, romaji: '', english: title, chinese: zhTitle },
    nativeTitle: title, englishTitle: title, chineseTitle: zhTitle, synonyms: [],
    translated: !!zhTitle,
    cover, banner: '', color: '',
    description: label(entry.summary), descriptionOriginal: undefined,
    kind: category, category, subCategory: isGame ? 'app' : 'album',
    format: isGame ? 'GAME' : 'MUSIC', formatZh: isGame ? 'App Store 游戏' : '专辑 / 音乐',
    status: '', statusZh: '',
    year: label(entry['im:releaseDate']?.attributes?.label).match(/(19|20)\d{2}/)?.[0] ? parseInt(label(entry['im:releaseDate']?.attributes?.label), 10) : null,
    score: null, meanScore: null,
    popularity: Number(label(entry['im:itemCount'])?.replace(/,/g, '')) || 0, favourites: 0,
    episodes: null, chapters: null, volumes: null, duration: null,
    country, countryZh, origin: '', originZh: '',
    licensed: true, studios: isGame ? [{ name: label(entry['im:artist']), siteUrl: '' }] : [],
    rankings: [{ name: chartName, rank: 0 }],
    tags: localizedTags([label(entry.category?.attributes?.label)].filter(Boolean)),
    tagsOriginal: [label(entry.category?.attributes?.label)].filter(Boolean),
    links: url ? [{
      site: isGame ? 'App Store（正版下载）' : 'Apple Music（正版收听）',
      rawSite: 'Apple', url, type: isGame ? 'official' : 'watch', language: packLanguage(isGame ? 'App Store' : 'Apple Music'), color: '#fa2d48',
    }] : [],
    streamingEpisodes: [], relations: [],
  };
}

/** iTunes RSS 榜单：game=App Store 中国区榜单(6014 游戏) / music=专辑榜；chart 可指定免费/畅销/付费/新游 */
async function itunesRssTrending(category, limit = 14, opts = {}) {
  const country = opts.country || 'cn';
  // 游戏用 App Store 各榜单；音乐用 Apple Music 的专辑/单曲/MV/新歌榜，四个 section 不再同一批
  const chart = opts.chart || (category === 'game' ? 'topfreeapplications' : 'topalbums');
  const genre = category === 'game' ? 'genre=6014/' : (opts.genre ? `genre=${opts.genre}/` : '');
  const url = `https://itunes.apple.com/${country}/rss/${chart}/limit=${limit}/${genre}json`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT }, signal: ac.signal });
    if (!r.ok) return [];
    const j = await r.json();
    return ((j?.feed?.entry) || []).map((x) => normalizeItunesRss(x, category, { chart, country })).filter(Boolean).slice(0, limit);
  } catch { return []; } finally { clearTimeout(timer); }
}

/* ============ 哔哩哔哩中文番剧源 ============
   番组计划(bgm.tv) 在部分服务器网络不可达，B站 API 是可达的中文二次元条目库：
   中文标题、中文标签(styles)、地区/年份/评分、正版观看入口齐全，作为中文源补充。 */

const BILI_HEADERS = {
  'User-Agent': UA_DEFAULT,
  'Referer': 'https://www.bilibili.com/',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  'Cookie': 'buvid3=comicvault;',
};

/** 去掉 B站搜索标题里的 <em class="keyword">高亮标签 */
function biliCleanTitle(s) {
  return String(s || '')
    .replace(/<em[^>]*>/gi, '').replace(/<\/em>/gi, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .trim();
}

/** B站条目 → 统一结构（category: anime；中文标题 + 中文标签 + B站观看入口） */
function normalizeBili(x, rankLabel) {
  if (!x) return null;
  const sid = String(x.season_id || x.seasonId || x.media_id || x.id || '').replace(/\D/g, '');
  const title = biliCleanTitle(x.title || x.season_title || '');
  if (!sid || !title) return null;
  const score = x.score ? Number(x.score) : (x.rating ? Number(x.rating.score) : null);
  const cover = String(x.cover || x.pic || '').replace(/^http:/, 'https:');
  const areas = Array.isArray(x.areas) ? x.areas.map((a) => (typeof a === 'string' ? a : a.name)).filter(Boolean) : [];
  const styles = Array.isArray(x.styles) ? x.styles.filter(Boolean) : [];
  const year = x.year ? parseInt(String(x.year), 10) || null
    : (x.pub_time || x.publish?.pub_time || '').match(/(19|20)\d{2}/)?.[0]
      ? parseInt(String(x.pub_time || x.publish?.pub_time).match(/(19|20)\d{2}/)[0], 10) : null;
  const isFinish = x.is_finish === 1 || x.publish?.is_finish === 1;
  const url = `https://www.bilibili.com/anime/${sid}/`;
  return {
    id: `bili:${sid}`,
    source: '哔哩哔哩',
    sourceUrl: url,
    title,
    titles: { native: title, romaji: '', english: '', chinese: title },
    nativeTitle: title, englishTitle: '', chineseTitle: title,
    synonyms: x.subtitle ? [String(x.subtitle)] : [],
    cover, banner: '', color: '',
    description: biliCleanTitle(x.desc || ''), descriptionOriginal: undefined, translated: false,
    kind: 'anime', category: 'anime', subCategory: 'anime',
    format: 'TV', formatZh: '番剧 / 动画',
    status: isFinish ? 'FINISHED' : 'RELEASING', statusZh: isFinish ? '已完结' : '连载中',
    year, score: Number.isFinite(score) ? score : null, meanScore: Number.isFinite(score) ? score : null,
    popularity: x.stat?.view ? Number(x.stat.view) : 0, favourites: 0,
    episodes: x.total ? Number(x.total) : null, chapters: null, volumes: null, duration: null,
    country: areas.includes('日本') ? 'jp' : areas.includes('中国') ? 'cn' : 'other',
    countryZh: areas[0] || '', origin: '', originZh: areas[0] || '',
    licensed: true,
    studios: [],
    rankings: rankLabel ? [{ name: rankLabel, rank: 0 }] : [],
    tags: styles.length ? styles : ['动画'], tagsOriginal: styles,
    links: [{ site: '哔哩哔哩（正版观看）', rawSite: 'bilibili', url, type: 'watch', language: 'zh', color: '#fb7299' }],
    streamingEpisodes: [], relations: [],
  };
}

/** B站中文搜索：双接口兜底 + 严格相关性校验。
   B站对服务端请求有风控，搜索接口可能返回空/412/串词结果；
   因此只保留标题真正命中查询词的条目，绝不拿无关内容污染搜索结果。 */
function biliRelevance(title, q) {
  const clean = (s) => String(s || '').toLowerCase().replace(/[\s·・:：\-—_()（）!！?？~〜.,'"“”《》]/g, '');
  const t = clean(title);
  const k = clean(q);
  if (!t || !k) return false;
  if (t.includes(k)) return true;
  // 查询词较长时，允许任一连续汉字片段(≥2字)命中，兼容"进击的巨人"↔"进击的巨人 最终季"
  const han = String(q).match(/[\u4e00-\u9fff]{2,}/g) || [];
  return han.some((seg) => t.includes(seg) && seg.length >= 2);
}

async function biliSearch(q, limit = 12) {
  if (!q) return [];
  const urls = [
    `https://api.bilibili.com/x/web-interface/search/type?search_type=media_bangumi&keyword=${encodeURIComponent(q)}&page=1`,
    `https://api.bilibili.com/pgc/season/index/result?keyword=${encodeURIComponent(q)}&season_type=1&page=1&pagesize=${limit}&type=1`,
  ];
  const out = [];
  for (const url of urls) {
    if (out.length >= limit) break;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 9000);
    try {
      const r = await fetch(url, { headers: BILI_HEADERS, signal: ac.signal });
      if (!r.ok) continue;
      const j = await r.json();
      if (j?.code !== 0) continue;
      const list = j?.data?.result || j?.data?.list || [];
      for (const x of list) {
        const item = normalizeBili(x);
        if (item && biliRelevance(item.title, q)) out.push(item);
        if (out.length >= limit) break;
      }
    } catch { /* 换下一个接口 */ } finally { clearTimeout(timer); }
  }
  return out.slice(0, limit);
}

/** B站中文榜单：pgc 索引，支持 order(热度/评分/最新)、地区、年份、页码筛选 */
async function biliTrending(order = 3, area = -1, year = -1, limit = 14, page = 1) {
  const url = `https://api.bilibili.com/pgc/season/index/result?season_version=-1&spoken_language_type=-1&area=${area}&is_finish=-1&copyright=-1&season_status=-1&season_month=-1&year=${year}&style_id=-1&order=${order}&st=1&sort=0&page=${page}&season_type=1&pagesize=${limit}&type=1`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12000);
  try {
    const r = await fetch(url, { headers: BILI_HEADERS, signal: ac.signal });
    if (!r.ok) return [];
    const j = await r.json();
    if (j?.code !== 0) return [];
    return ((j?.data?.list) || []).map((x) => normalizeBili(x, '哔哩哔哩')).filter(Boolean).slice(0, limit);
  } catch { return []; } finally { clearTimeout(timer); }
}

/** 中文查询时按标题汉字命中率给电子书排序、剔除完全不相关的外文噪声 */
function rankEbooksByQuery(ebooks, q) {
  const zh = String(q || '').match(/[\u4e00-\u9fff]/g) || [];
  if (!zh.length) return ebooks;
  const score = (it) => {
    const t = (it.titles?.chinese || it.title || '') + (it.author || '');
    const unique = [...new Set(zh)];
    const hitCount = unique.filter((c) => t.includes(c)).length;
    // 完整查询串命中（如"哈利波特"在"哈利·波特"里去掉标点后命中）权重最高
    const compact = (s) => String(s || '').replace(/[\s·・\-—_:：]/g, '');
    const fullHit = compact(q).length >= 2 && compact(t).includes(compact(q)) ? 100 : 0;
    return hitCount + fullHit;
  };
  const withScore = ebooks.map((it) => ({ it, s: score(it) }));
  // 中文查询要求至少命中 2/3 的查询汉字（剔除只蹭到 1 个字的"金瓶梅/朝花夕拾"类噪声）
  const need = Math.max(2, Math.ceil(zh.length * 0.66));
  const strict = withScore.filter((x) => x.s >= need || x.s >= 100).sort((a, b) => b.s - a.s);
  if (strict.length) return strict.map((x) => x.it);
  // 无强命中时退一步：只保留命中至少 1 个汉字的结果，绝不返回全部（会引入大量误召回噪声）
  const loose = withScore.filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  return loose.map((x) => x.it);
}

/** 跨源按标准化标题去重（书名相同视为同一本，保留信息更丰富的一条） */
function dedupeByTitle(items) {
  const seen = new Map();
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s:：·・\-—_()（）\[\]【】!！?？.,'"“”]/g, '').trim();
  for (const it of items) {
    if (!it) continue;
    const key = norm(it.title) || String(it.id);
    const prev = seen.get(key);
    if (!prev || ((it.description || '').length > (prev.description || '').length)) seen.set(key, it);
  }
  return [...seen.values()];
}

/** 豆瓣图书详情：抓取简介/作者/出版信息，补全搜索结果缺失字段 */
async function doubanBookDetail(id) {
  const url = `https://book.douban.com/subject/${id}/`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT, 'Referer': 'https://book.douban.com/' }, signal: ac.signal });
    if (!r.ok) throw new Error(`豆瓣 HTTP ${r.status}`);
    let html = await r.text();
    // 去掉内联样式/脚本，避免简介里混入 CSS 文本
    html = html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
    const intro = html.match(/<div class="intro"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '';
    // 优先取所有 <p> 文字，兼顾 span.all hidden 的折叠简介
    const paragraphs = [...intro.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((x) => stripHtml(x[1])).filter(Boolean);
    const spanAll = intro.match(/<span class="all hidden">([\s\S]*?)<\/span>/)?.[1] || '';
    const desc = (paragraphs.length ? paragraphs.join('\n') : stripHtml(spanAll || intro)).slice(0, 3000);
    const authorMatch = html.match(/<span class="pl">\s*作者<\/span>:\s*([\s\S]*?)<br\/>/);
    const pubMatch = html.match(/<span class="pl">\s*出版社<\/span>:\s*([\s\S]*?)<br\/>/);
    const yearMatch = html.match(/<span class="pl">\s*出版年<\/span>:\s*(\d{4})/);
    const scoreMatch = html.match(/property="v:average">\s*([\d.]+)\s*<\/strong>/);
    const coverMatch = html.match(/<a class="nbg"[\s\S]*?<img src="([^"]+)"/)
      || html.match(/property="og:image"\s+content="([^"]+)"/);
    const titleMatch = html.match(/<span property="v:itemreviewed">([\s\S]*?)<\/span>/);
    return {
      description: desc,
      author: authorMatch ? stripHtml(authorMatch[1]) : '',
      publisher: pubMatch ? stripHtml(pubMatch[1]) : '',
      year: yearMatch ? Number(yearMatch[1]) : null,
      score: scoreMatch ? Number(scoreMatch[1]) : null,
      cover: coverMatch ? coverMatch[1] : '',
      title: titleMatch ? stripHtml(titleMatch[1]) : '',
    };
  } finally { clearTimeout(timer); }
}

/* 豆瓣电影/剧集详情：桌面版详情页有反爬（302→sec.douban.com 403），改用移动版 m.douban.com，
   其 og:description 里含「片名豆瓣评分：X.X 简介：……」，一次请求即可拿到评分+中文简介。 */
async function doubanMovieDetail(id) {
  const url = `https://m.douban.com/movie/subject/${id}/`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' },
      signal: ac.signal,
    });
    if (!r.ok) return {};
    const h = await r.text();
    const og = h.match(/property="og:description"\s+content="([^"]+)"/)?.[1] || '';
    const text = og.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    const scoreMatch = text.match(/豆瓣评分[：:]\s*([\d.]+)/);
    const descMatch = text.match(/简介[：:]\s*([\s\S]+)$/);
    const ogTitle = h.match(/property="og:title"\s+content="([^"]+)"/)?.[1]
      || h.match(/<title>\s*([\s\S]*?)<\/title>/)?.[1] || '';
    const title = stripHtml(ogTitle).replace(/\s*[-–—]\s*(电影|电视剧|剧集|豆瓣).*$/, '').trim();
    return {
      score: scoreMatch ? Number(scoreMatch[1]) : null,
      description: descMatch ? descMatch[1].trim() : text.trim(),
      title,
      // 年份不强抓：移动版页面里的年份常是页脚其它内容（误抓成 2031），宁缺勿错
      year: null,
    };
  } finally { clearTimeout(timer); }
}

/* 从多语言标题与同义词中挑出中文名（含简/繁），供中文界面优先显示。
   注意：日文标题里的汉字（如"進撃の巨人""無職転生"）不是中文名，必须排除假名；
   同时用一批已知日式汉字词做黑名单，避免把纯汉字的日文原名误当中文。 */
/* ============================ 内置中文内容数据包（本地离线，不翻译/不跳外链） ============================
   data/unisearch-zh-pack.json 由公开中文资料（Bangumi 条目内容 / 萌娘百科 / 百科）整理而成，随应用发布。
   运行时直接读本地：标题 / 简介 / 角色名+角色介绍 / 声优 / 相关作品 / 原作小说 / 观看平台 / 免费网址
   全部中文，不依赖 GLM 现翻译、不跳转英文站。按别名匹配任意来源（AniList/豆瓣/B站）条目。 */
const ZH_PACK_FILE = path.join(DATA_DIR, 'unisearch-zh-pack.json');
// 内置副本：桌面/安卓首次运行时 DATA_DIR 为空，数据包随代码发布在模块同目录。
// 优先读 DATA_DIR（可热更新），找不到再回退到内置副本，保证三端开箱即用有中文内容。
const ZH_PACK_BUILTIN = path.join(path.dirname(new URL(import.meta.url).pathname), 'unisearch-zh-pack.json');
let zhPackCache = null;
let zhPackIndex = null;
function loadZhPack() {
  if (zhPackCache) return zhPackCache;
  zhPackCache = []; zhPackIndex = new Map();
  for (const file of [ZH_PACK_FILE, ZH_PACK_BUILTIN]) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!raw.entries?.length) continue;
      zhPackCache = raw.entries;
      zhPackIndex = new Map();
      for (const e of zhPackCache) {
        for (const k of (e.keys || [])) zhPackIndex.set(normKey(k), e);
      }
      break;
    } catch { /* 尝试下一个路径 */ }
  }
  return zhPackCache;
}
export function normKey(s) {
  return String(s || '').trim().toLowerCase().replace(/[\s:：·・!！?？~〜\-—_.,，。()（）\[\]【】/／\\|｜]/g, '');
}
/** 图片识别搜索复用：按规范化别名查内置中文包，得到中文译名与品类 */
export function zhPackLookup(raw) {
  const k = normKey(raw);
  if (!k) return null;
  loadZhPack();
  return zhPackIndex.get(k) || null;
}
/** 图片识别搜索复用：中文包全部条目（用于模糊包含匹配） */
export function zhPackEntries() {
  return loadZhPack();
}
/** 图片识别搜索复用：中文别名 → 可检索词 */
export function zhAliasMap() {
  return ZH_ALIAS;
}
/* 用一组候选标题匹配本地数据包，返回命中的条目（中文内容） */
function matchZhPack(...titles) {
  loadZhPack();
  for (const t of titles) {
    if (!t) continue;
    const nk = normKey(t);
    if (!nk) continue;
    if (zhPackIndex.has(nk)) return zhPackIndex.get(nk);
    // 包含匹配：候选标题含完整别名（>=3 字），或别名含完整候选标题
    for (const [k, v] of zhPackIndex) {
      if (k.length >= 3 && (nk.includes(k) || k.includes(nk))) return v;
    }
  }
  return null;
}
/* 把数据包条目的中文内容应用到归一化后的媒体对象上。
   覆盖：中文标题/副标题、简介、角色（中文名+介绍+声优）、相关作品、观看平台、标签、作者。 */
function applyZhPack(item, pack) {
  if (!item || !pack) return item;
  item.zhPack = true;
  item.zhPackSource = pack.source || '内置中文数据包';
  // 作品意象/专属配色/氛围特效：让角色介绍弹窗的视觉真正贴合作品内容，而非按名字 hash 随机取色
  if (pack.motif) item.motif = pack.motif;
  if (pack.fx) item.fx = pack.fx;
  if (pack.vibe) item.vibe = pack.vibe;
  if (pack.palette) item.palette = pack.palette;
  // 内容导览：章节/篇章/曲目结构也是本地中文，不跳外链、不现翻译
  if (pack.contentGuide?.length) item.contentGuide = pack.contentGuide;
  if (pack.category) {
    item.category = pack.category;
    item.kind = pack.category === 'classic' ? 'novel' : pack.category;
    item.formatZh = pack.subCategory === 'song' ? '歌曲' : pack.subCategory === 'album' ? '专辑'
      : pack.category === 'classic' ? '中国古典小说' : pack.category === 'game' ? '游戏'
      : pack.category === 'movie' ? '影视' : pack.category === 'music' ? '音乐' : '漫画';
  }
  // 数据包自带真实封面（内嵌 base64）：命中包时直接替换，确保「怪谈上班/出道死」有封面不破图
  if (pack.cover) item.cover = pack.cover;
  if (pack.titleZh) {
    item.title = pack.titleZh;
    item.chineseTitle = pack.titleZh;
    item.titles = { ...(item.titles || {}), chinese: pack.titleZh };
  }
  if (pack.subtitle) item.subtitleZh = pack.subtitle;
  if (pack.description) {
    item.descriptionOriginal = item.descriptionOriginal || item.description || '';
    item.description = pack.description;
    item.translated = true;
  }
  if (pack.author) item.authorZh = pack.author;
  if (pack.artist) item.artistZh = pack.artist;
  if (pack.publisher) item.publisherZh = pack.publisher;
  if (pack.year) item.yearTextZh = pack.year;
  if (pack.status) item.statusTextZh = pack.status;
  // 命中中文包即「本地数据完全接管」：清空 AniList 原始的评分/人气/制作/国别/年份等，
  // 防止 AniList 缓存串台把这些字段串成别的作品（如 1997/Toei Animation/海贼王人气）。
  item.banner = '';
  item.score = null;
  item.meanScore = null;
  item.popularity = 0;
  item.favourites = 0;
  item.studios = [];
  item.country = '';
  item.countryZh = '';
  item.year = null;
  item.seasonYear = null;
  item.episodes = null;
  item.chapters = null;
  item.volumes = null;
  item.duration = null;
  item.origin = '';
  item.originZh = '';
  item.rankings = [];
  if (pack.tags?.length) {
    item.tagsOriginal = item.tagsOriginal || item.tags;
    item.tags = pack.tags;
  }
  // 角色：数据包提供完整中文名 + 角色介绍 + 声优，替换 AniList 的英文角色
  if (pack.characters?.length) {
    item.characters = pack.characters.map((c) => ({
      name: c.name,
      nameOriginal: c.original || '',
      alias: c.alias || '',
      short: c.short || '', aliasStd: c.aliasStd || '', birthday: c.birthday || '',
      bloodType: c.bloodType || '', age: c.age || '', animal: c.animal || '',
      group: c.group || '', roleDetail: c.roleDetail || '', followUp: c.followUp || '',
      role: c.role || '',
      cv: c.cv || '',
      description: c.desc || '',
      traits: c.traits || [],
      image: c.image || '',
      voiceActors: c.cv && !/暂无/.test(c.cv) ? [{ name: c.cv, nameOriginal: '', image: '' }] : [],
    }));
  }
  // 相关作品（含原作小说 / 同作者作品）
  if (pack.relations?.length) {
    const rels = pack.relations.map((r) => ({
      id: `zhpack:${normKey(r.title)}`,
      title: r.displayTitle || r.title,
      titleOriginal: '',
      relation: r.relation || '',
      kind: r.kind || '',
              note: r.note || '',
              cover: r.cover || '',
              sourceUrl: r.url || '',
              fromZhPack: true,
    }));
    item.relations = [...(item.relations || []), ...rels];
  }
  // 角色关系图：取自角色描述中真实写明的关系（师徒/室友/搭档/亲属等），不编造。
  if (pack.charRelations?.length) {
    item.charRelations = pack.charRelations.map((r) => ({
      a: r.a || '', b: r.b || '', label: r.label || '', type: r.type || 'other',
    }));
  }
  // 观看平台：数据包的中文正版 + 免费网址，置顶到 links
  if (pack.platforms?.length) {
    const plinks = pack.platforms.map((p) => ({
      site: p.site,
      rawSite: p.site,
      url: p.url,
      type: p.type === 'zh' ? 'zh' : 'watch',
      note: p.note || '',
      language: p.language || packLanguage(p.site),
      fromZhPack: true,
    }));
    const seen = new Set((item.links || []).map((l) => l.url));
    item.links = [...plinks.filter((l) => !seen.has(l.url)), ...(item.links || [])];
  }
  return item;
}

/* 收集一个中文包条目的所有可检索别名：作品标题 + keys + 角色名 + 角色别名(CV)。
   角色别名串形如「车唯辰（차유진，Bangumi官方译名）/ 车有珍 / Eugene Cha」，
   需拆出斜杠/括号/顿号分隔的各段，让「车唯辰」「车尤金」「Eugene」都能命中。 */
function zhPackSearchKeys(e) {
  const out = new Set();
  const add = (s) => { const n = normKey(s); if (n && n.length >= 2) out.add(n); };
  add(e.titleZh);
  for (const k of (e.keys || [])) add(k);
  for (const c of (e.characters || [])) {
    add(c.name);
    add(c.alias);
    // 拆分别名串里的多个译名
    for (const part of String(c.alias || '').split(/[\/、,，（）()]/)) add(part);
    for (const va of (c.voiceActors || [])) add(va.name);
    add(c.cv);
  }
  return [...out];
}
/* 通用中文包查询：既匹配作品名/别名，也匹配角色名/角色别名。
   返回 { entry, byRole, roleName, matchedKey } 或 null。
   - 精确优先；否则用包含匹配（命中词 ≥2 字，避免单字误匹配）。 */
function findZhPackByQuery(q) {
  if (!q) return null;
  loadZhPack();
  const qk = normKey(q);
  if (!qk) return null;
  // ① 作品名/别名精确 & 包含匹配（沿用原 matchZhPack 规则，保证兼容）
  const work = matchZhPack(q, expandQuery(q));
  if (work) return { entry: work, byRole: false, matchedKey: qk };
  // ② 角色名/别名匹配：搜角色也能定位到作品
  let best = null;
  for (const e of zhPackCache) {
    for (const k of zhPackSearchKeys(e)) {
      if (k === qk) return { entry: e, byRole: true, matchedKey: k };
      if (k.length >= 2 && (qk.includes(k) || (qk.length >= 2 && k.includes(qk)))) {
        if (!best || k.length > best.matchedKey.length) best = { entry: e, byRole: true, matchedKey: k };
      }
    }
  }
  return best;
}
/* 查询是否命中内置中文包（供各品类独立分支复用，避免 novel/game/movie/music 漏掉中文包） */
function zhPackHitForQuery(q) {
  if (!q) return null;
  const hit = findZhPackByQuery(q);
  return hit ? hit.entry : null;
}

/* 把内置中文包条目转成搜索结果对象（按品类）。
   - cat=novel：产出原作小说（relations 里 kind=novel 的），并附主条目小说版
   - cat=manga/anime/all：产出主条目（漫画）
   返回 [] 表示该品类该作品确实没有内容，不硬塞。 */
function zhPackSearchItems(hit, cat) {
  if (!hit) return [];
  const out = [];
  const mainKey = normKey(hit.titleZh);
  const mkBase = {
    source: '内置中文数据包', zhPack: true, score: null,
    subtitleZh: hit.subtitle || '', description: hit.description || '',
    formatZh: '网络小说', statusZh: hit.status || '',
    yearTextZh: hit.year || '', authorZh: hit.author || '',
    tags: hit.tags || [], cover: hit.cover || '',
    motif: hit.motif || '', palette: hit.palette || null, vibe: hit.vibe || '', fx: hit.fx || '',
  };
  // 影视 / 游戏 / 音乐 / 中国古典小说：站内直接产出完整中文条目，不再只跳外链。
  const extraCat = ['movie', 'game', 'music', 'classic'].includes(hit.category) ? hit.category : '';
  if (extraCat && (cat === extraCat || cat === 'all')) {
    out.push({
      ...mkBase, id: `zhpack:${mainKey}`, title: hit.titleZh, chineseTitle: hit.titleZh,
      titles: { native: '', romaji: '', english: '', chinese: hit.titleZh },
      kind: extraCat === 'classic' ? 'novel' : extraCat, category: extraCat,
      subCategory: hit.subCategory || '', formatZh: hit.subCategory === 'song' ? '歌曲'
        : hit.subCategory === 'album' ? '专辑' : extraCat === 'classic' ? '中国古典小说'
        : extraCat === 'game' ? '游戏' : extraCat === 'movie' ? '影视' : '音乐',
      contentGuide: hit.contentGuide || [],
    });
    return out;
  }
  if (cat === 'novel') {
    // 原作小说主条目：标题用完整书名（displayTitle），封面用真实小说封面，
    // 不再用漫画简称/漫画封面（否则看起来和漫画完全一样，用户误以为「没有小说」）。
    const novelRels = (hit.relations || []).filter((r) => String(r.kind || '') === 'novel');
    const mainNovel = novelRels[0] || null;
    const mainTitle = mainNovel ? (mainNovel.displayTitle || mainNovel.title) : hit.titleZh;
    const mainDesc = mainNovel
      ? `《${hit.titleZh}》的原作小说。${mainNovel.note || ''}`
      : hit.description || '';
    out.push({
      ...mkBase, id: `zhpack:novel:${mainKey}`, title: mainTitle, chineseTitle: mainTitle,
      titles: { native: '', romaji: '', english: '', chinese: mainTitle },
      description: mainDesc,
      cover: mainNovel ? (mainNovel.cover || hit.cover) : hit.cover,
      kind: 'novel', category: 'novel', subCategory: 'webnovel', fromRelation: true,
    });
    // 其它小说关联作品（主条目已占用第一个，这里从第二个开始，避免重复）
    for (const r of novelRels.slice(1)) {
      const rk = normKey(r.title);
      const disp = r.displayTitle || r.title;
      if (out.some((x) => normKey(x.title) === rk)) continue;
      out.push({
        ...mkBase, id: `zhpack:novel:${rk}`, title: disp, chineseTitle: disp,
        titles: { native: '', romaji: '', english: '', chinese: disp },
        description: `《${hit.titleZh}》的${r.relation}。${r.note || ''}`,
        cover: r.cover || hit.cover || '', fromRelation: true,
        kind: 'novel', category: 'novel', subCategory: 'webnovel',
      });
    }
  } else if (cat === 'manga' || cat === 'anime' || cat === 'all') {
    // 漫画主条目（all/anime 也允许露出，前端按 category 归类）
    out.push({
      ...mkBase, id: `zhpack:${mainKey}`, title: hit.titleZh, chineseTitle: hit.titleZh,
      titles: { native: '', romaji: '', english: '', chinese: hit.titleZh },
      kind: 'manga', category: 'manga', formatZh: '漫画 / 原作小说',
    });
    // 同作者的其它漫画作品
    for (const r of (hit.relations || [])) {
      if (String(r.kind || '') === 'novel') continue;
      const rk = normKey(r.title);
      const disp = r.displayTitle || r.title;
      if (out.some((x) => normKey(x.title) === rk)) continue;
      out.push({
        ...mkBase, id: `zhpack:${rk}`, title: disp, chineseTitle: disp,
        titles: { native: '', romaji: '', english: '', chinese: disp },
        description: `《${hit.titleZh}》的${r.relation}：${r.note || ''}`,
        cover: r.cover || hit.cover || '', fromRelation: true,
        kind: 'manga', category: 'manga',
      });
    }
  }
  return out;
}

/** 按品类列出内置中文内容包条目（影视/游戏/音乐/中国古典小说）。
 *  有关键词时按标题/别名筛选；无关键词时给出该品类全部本地条目，保证页面不空白。 */
function zhPackCategoryItems(cat, q = '') {
  loadZhPack();
  const key = String(q || '').trim().toLowerCase();
  return zhPackCache
    .filter((e) => e && e.category === cat)
    .filter((e) => !key || [e.titleZh, e.subtitle, ...(e.keys || [])]
      .some((s) => String(s || '').toLowerCase().includes(key)))
    .map((e) => zhPackSearchItems(e, cat)[0])
    .filter(Boolean);
}

/* 中文查询命中内置包时，过滤掉仅撞个别字的弱相关条目（如「怪兽上班」撞「怪谈上班」）。
   命中包：保留标题与查询词高度相关者；未命中包：原样返回，不影响其它查询。 */
function filterWeakMatchesWhenZhHit(items, q, hit) {
  if (!hit || !q || !Array.isArray(items)) return items || [];
  const qn = normKey(q);
  // 弱相关过滤：标题含完整查询 → 真相关；标题只是查询的一小段子串（如「十八岁」撞
  // 「十八岁的床」）→ 剔除。子串匹配要求标题长度接近查询长度（≥查询-1），宁缺毋滥。
  const strong = (t) => {
    const n = normKey(t);
    if (!n) return false;
    if (n === qn || n.includes(qn)) return true;
    return qn.includes(n) && n.length >= Math.max(3, qn.length - 1);
  };
  return items.filter((it) => strong(it?.title) || strong(it?.chineseTitle) || it?.zhPack);
}

/* 中文查询 → 多语言别名（Kototoro 式跨库反查）：
   内置中文包的 keys 存了同一作品的中文/日文/罗马音/英文/韩文全语言别名。
   AniList/Shikimori/Kitsu/MAL 都认罗马音或原名、不认中文译名，
   所以用中文查这些库会 0 命中。这里把中文查询映射到包的罗马音/英文/日文别名，
   供搜索入口做二次查询，真正实现「中文优先 + 多源补全」。 */
function queryAliasesFromZhPack(q) {
  loadZhPack();
  const qk = normKey(q);
  const hit = zhPackIndex.get(qk) || zhPackCache.find((e) => normKey(e.titleZh) === qk);
  if (!hit) return [];
  const out = [];
  for (const k of (hit.keys || [])) {
    if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(k)) continue; // 跳过中日韩文字，只要罗马音/英文
    if (k.length < 3 || out.includes(k)) continue;
    out.push(k);
    if (out.length >= 4) break;
  }
  return out;
}

const JP_KANA = /[\u3040-\u30ff]/;                       // 平假名 / 片假名
const JP_ONLY_HANZI = /^(進撃の巨人|無職転生|鬼滅の刃|呪術廻戦|葬送のフリーレン|薬屋のひとりごと|銀魂|鋼の錬金術師|名探偵コナン|ワンピース|ONE PIECE|魔法少女まどか|異世界|転生|異世界行ったら本気だす|Re:ゼロから始める異世界生活|小林さんちのメイドラゴン|ぼっち・ざ・ろっく| SPY×FAMILY)$/;
const isChineseTitle = (s) => !!s && /[\u4e00-\u9fff]/.test(s) && !JP_KANA.test(s) && !JP_ONLY_HANZI.test(s);
function pickChineseTitle(title, synonyms) {
  const all = [title?.english, ...(synonyms || []), title?.native, title?.romaji].filter(Boolean);
  const zh = all.find(isChineseTitle);
  return zh || '';
}

/** 把 AniList media 归一化成统一结构（保留全部多语言 / 正版信息） */
function normalizeMedia(m) {
  if (!m) return null;
  const title = m.title || {};
  const cover = m.coverImage || {};
  const synonyms = Array.isArray(m.synonyms) ? m.synonyms.filter(Boolean) : [];

  /* 外链分类：观看(STREAMING) / 官方(INFO) / 社交(SOCIAL) */
  const links = [];
  for (const l of (m.externalLinks || [])) {
    if (!l.url) continue;
    const t = String(l.type || '');
    const kind = t === 'STREAMING' ? 'watch' : t === 'INFO' ? 'official' : t === 'SOCIAL' ? 'social' : 'info';
    links.push({
      site: watchSiteName(l.site),
      rawSite: l.site || '',
      url: l.url,
      type: kind,
      language: langZh(l.language),
      color: l.color || '',
    });
  }
  const rawTags = (m.genres || []).concat((m.tags || []).filter((t) => !t.isMediaSpoiler).map((t) => t.name));
  const tags = [...new Set(rawTags)].slice(0, 24);
  const studios = ((m.studios?.nodes) || []).map((s) => ({ name: s.name, siteUrl: s.siteUrl || '' }));
  const rankings = (m.rankings || []).slice(0, 6).map((r) => ({
    rank: r.rank,
    context: zhName(r.context) || r.context,   // 榜单语境本地中文（highest rated→评分最高）
    contextOriginal: zhName(r.context) ? r.context : undefined,
    year: r.year || null,
  }));
  const id = `anilist:${m.id}`;
  const cached = getI18n(id);                         // GLM 翻译缓存（标题/简介）
  // 中文标题兜底链：GLM 缓存 → AniList 中文别名 → 本地词典(romaji/english/native) → 纯汉字 native。
  // 榜单/列表首次加载不再清一色日文英文，热门作品直接命中本地词典零延迟显示中文。
  const zhFromAlias = cached?.title || pickChineseTitle(title, synonyms)
    || zhName(String(title.romaji || '')) || zhName(String(title.english || ''))
    || zhName(String(title.native || ''))
    || (isChineseNative(title.native) ? String(title.native) : '');
  const format = String(m.format || '');
  const status = String(m.status || '');
  const origin = String(m.source || '');
  const country = m.countryOfOrigin || '';
  const desc = stripHtml(m.description);

  /* 内置中文数据包命中：用本地离线中文内容覆盖标题/简介/角色/相关/平台（不依赖 GLM 现翻译）。
     匹配候选：native / romaji / english / 所有同义词 / 本地词典译名。 */
  const zhPackHit = matchZhPack(title.native, title.romaji, title.english, ...synonyms,
    zhName(String(title.romaji || '')), zhName(String(title.english || '')), zhName(String(title.native || '')));

  const item = {
    id,
    source: 'AniList',
    sourceUrl: m.siteUrl || `https://anilist.co/${String(m.type || '').toLowerCase()}/${m.id}`,
    // 多语言标题：title 默认显示名改为中文优先（兜底链命中即中文），另给完整集合供前端切换
    title: zhFromAlias || title.native || title.romaji || title.english || '',
    titles: {
      native: title.native || '',
      romaji: title.romaji || '',
      english: title.english || '',
      chinese: zhFromAlias || '',
    },
    nativeTitle: title.native || '',
    englishTitle: title.english || '',
    chineseTitle: zhFromAlias || '',
    synonyms,
    cover: cover.extraLarge || cover.large || cover.medium || '',
    banner: m.bannerImage || '',
    color: cover.color || '',
    description: cached?.desc || desc,
    descriptionOriginal: cached?.desc ? desc : undefined,
    translated: !!(cached?.title || cached?.desc),
    kind: String(m.type || '').toLowerCase(),          // manga / anime
    category: categoryOf(m.format, m.type),            // manga/novel/anime/movie/music
    format,
    formatZh: FORMAT_ZH[format] || format,
    status,
    statusZh: STATUS_ZH[status] || status,
    year: m.seasonYear || (m.startDate && m.startDate.year) || null,
    score: m.averageScore != null ? Number(m.averageScore) / 10 : null, // 0-10
    meanScore: m.meanScore != null ? Number(m.meanScore) / 10 : null,
    popularity: m.popularity || 0,
    favourites: m.favourites || 0,
    episodes: m.episodes || null,
    chapters: m.chapters || null,
    volumes: m.volumes || null,
    duration: m.duration || null,
    country,
    countryZh: COUNTRY_ZH[country] || country,
    origin,                                           // 原作来源：MANGA / LIGHT_NOVEL / NOVEL ...
    originZh: ORIGIN_ZH[origin] || origin,
    licensed: !!m.isLicensed,                         // 是否有正版授权
    studios,                                          // 制作公司
    rankings,                                         // 排名（如"highest rated"）
    tags: cached?.tags?.length ? cached.tags : localizedTags(tags),
    tagsOriginal: tags,
    links,
    streamingEpisodes: [],                            // 仅详情填充
    relations: [],
  };
  if (zhPackHit) applyZhPack(item, zhPackHit);
  return item;
}

/* 解析前端传来的详细筛选参数 → AniList FILTER_QUERY 变量。
   返回 { vars, active }：active 表示是否启用了任一非默认筛选。 */
function buildFilterVars(req, base = {}) {
  const q = base.q;
  const get = (k) => {
    const v = req.query[k];
    return v == null || v === '' ? undefined : String(v).trim();
  };
  const sortRaw = get('sort');
  const statusRaw = get('status');
  const countryRaw = get('country');
  const formatRaw = get('format');
  const yearRaw = get('year');
  const minScoreRaw = get('minScore');
  const genreRaw = get('genre');
  const tagsRaw = get('tags');

  const vars = {
    q: q || undefined,
    type: base.type,
    format: base.format,
    page: base.page || 1,
    perPage: base.perPage || 20,
  };
  // 格式筛选：可多选（逗号分隔）；用户显式选格式时覆盖品类自带的 format
  if (formatRaw) {
    vars.format = undefined;
    vars.format_in = formatRaw.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  }
  // 标签筛选（点详情标签搜同类）：中文标签映射到 AniList genre，与已有 genre 合并去重
  const tagGenres = tagsToGenres(tagsRaw ? tagsRaw.split(/[,，]/).map((x) => x.trim()).filter(Boolean) : []);
  const genreList = [
    ...(genreRaw ? genreRaw.split(/[,，]/).map((x) => x.trim()).filter(Boolean) : []),
    ...tagGenres,
  ];
  if (genreList.length) vars.genre = [...new Set(genreList)];
  // 排序：用户选排序时用之；未选且有 q 用 SEARCH_MATCH（相关度），无 q 用 POPULARITY_DESC
  vars.sort = sortRaw ? [sortRaw] : (q ? ['SEARCH_MATCH'] : ['POPULARITY_DESC']);
  if (statusRaw) vars.status = statusRaw;
  if (countryRaw) vars.country = countryRaw;
  if (yearRaw) {
    const y = parseInt(yearRaw, 10);
    if (y >= 1900 && y <= 2100) {
      vars.year = y * 10000;          // FuzzyDateInt: YYYY0000 = 该年 1 月起
      vars.yearEnd = (y + 1) * 10000; // 次年 1 月前 = 仅该年
    }
  }
  if (minScoreRaw) {
    const s = Number(minScoreRaw);
    if (!Number.isNaN(s)) vars.minScore = Math.round(s * 10); // 前端 0-10 → AniList 0-100
  }
  // 注意：tags 不进 active——纯标签浏览应走 genreList+browsing 的多路查询，
  // 有关键词+标签时 baseVars.genre 已生效；否则会错误地把标签浏览挤进单路 FILTER_QUERY。
  return { vars, active: !!(sortRaw || statusRaw || countryRaw || formatRaw || yearRaw || minScoreRaw) };
}

/** 用 FILTER_QUERY 跑 AniList 详细筛选，返回 { results, pageInfo } */
async function anilistFiltered(cat, vars, req) {
  const j = await anilistRequest(FILTER_QUERY, vars);
  const pg = j?.data?.Page || {};
  const media = pg.media || [];
  const results = media.map((m) => {
    const it = normalizeMedia(m);
    if (it && (cat === 'novel' || (cat === 'all' && it.category === 'novel'))) it.subCategory = 'lightnovel';
    return it;
  }).filter(Boolean);
  // 品类本地兜底过滤：用户选了具体 format 时只保留该格式（AniList format_in 已过滤，这里再兜底）
  return { results, pageInfo: pg.pageInfo || {} };
}

export function registerUniversalSearch(app) {
  const router = express.Router();

  // 品类清单
  router.get('/categories', (_req, res) => res.json({ categories: UNI_CATEGORIES, source: '聚合公开元数据库' }));

  /* 搜索联想：按输入前缀/包含匹配本地中文包的作品名 + 别名 + 角色名，返回去重建议。
     零延迟、零外部请求——输入时实时提示「可能想找的作品/角色」。
     返回项：{ text, type:'work'|'role', title, category, roleName?, cover? } */
  router.get('/suggest', (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const qk = normKey(q);
      if (!qk) return res.json({ suggestions: [] });
      loadZhPack();
      const out = [];
      const seen = new Set();
      const push = (text, item) => {
        const k = normKey(text) + '|' + item.type + '|' + item.title;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({ text, ...item });
      };
      // 内置中文包条目：作品名 + 别名 + 角色名
      for (const e of zhPackCache) {
        const cat = e.category || 'manga';
        const workBase = { type: 'work', title: e.titleZh, category: cat, cover: e.cover || '' };
        // 作品名 + 别名：前缀优先
        const names = [e.titleZh, ...(e.keys || [])];
        let workMatched = false;
        for (const n of names) {
          const nk = normKey(n);
          if (!nk || nk.length < 2) continue;
          if (nk === qk || nk.startsWith(qk) || (qk.length >= 2 && nk.includes(qk))) {
            push(e.titleZh, workBase);
            workMatched = true;
            break;
          }
        }
        // 角色名/别名命中：提示「角色 → 所属作品」
        for (const c of (e.characters || [])) {
          const rnames = [c.name, ...String(c.alias || '').split(/[\/、,，（）()]/)];
          for (const rn of rnames) {
            const rk = normKey(rn);
            if (!rk || rk.length < 2) continue;
            if (rk === qk || rk.startsWith(qk) || (qk.length >= 2 && rk.includes(qk))) {
              push(`${c.name} · ${e.titleZh}`, { type: 'role', title: e.titleZh, category: cat, roleName: c.name, cover: e.cover || '' });
              break;
            }
          }
        }
      }
      // 中文常用译名 / 角色名映射表（ZH_ALIAS）：覆盖内置包以外的海量译名与角色名。
      // 这些词没有对应中文包条目，点击后直接用该词搜索（expandQuery 会展开成罗马音召回 AniList）。
      for (const alias of Object.keys(ZH_ALIAS)) {
        const ak = normKey(alias);
        if (!ak || ak.length < 2) continue;
        if (ak === qk || ak.startsWith(qk) || (qk.length >= 2 && ak.includes(qk))) {
          // 跳过已在中文包里出现过的同名建议，避免重复
          if (out.some((x) => normKey(x.text) === ak)) continue;
          push(alias, { type: 'work', title: alias, category: '', cover: '' });
        }
      }
      // 前缀匹配排前、按长度短者优先（更贴近输入词），限 12 条
      out.sort((a, b) => {
        const ak = normKey(a.text), bk = normKey(b.text);
        const ap = ak.startsWith(qk) ? 0 : 1, bp = bk.startsWith(qk) ? 0 : 1;
        return ap - bp || ak.length - bk.length;
      });
      res.json({ suggestions: out.slice(0, 12), source: '内置中文数据包' });
    } catch (err) {
      res.json({ suggestions: [] });
    }
  });
  /* 内容源清单（Kototoro 式）：前端「内容源管理」页读取，展示每个元数据源及其状态。 */
  router.get('/sources', (_req, res) => res.json({ sources: META_SOURCES, updatedAt: new Date().toISOString() }));

  /* 批量中文本地化：前端把未翻译的条目一次性送来，用 GLM 翻译标题/简介/标签后落盘缓存。
     只在用户主动搜索/打开详情时触发，已缓存条目直接跳过，避免重复消耗 token。 */
  router.post('/localize', async (req, res) => {
    try {
      const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 12) : [];
      const out = {};
      const pending = items.filter((it) => it && it.id && !getI18n(it.id));
      // 先返回已缓存的
      for (const it of items) {
        const c = it?.id ? getI18n(it.id) : null;
        if (c) out[it.id] = { title: c.title || '', desc: c.desc || '', tags: c.tags || [] };
      }
      if (!pending.length) return res.json({ localized: out, source: 'cache' });
      // 一次 GLM 调用批量翻译全部待翻条目（最多 12 条），结果逐条落盘缓存
      const batch = pending.slice(0, 12);
      const zhMap = await glmTranslateBatch(batch.map((it) => ({
        id: it.id, title: it.title || '', desc: it.desc || '', tags: (it.tags || []).slice(0, 8),
      })));
      for (const [id, zh] of Object.entries(zhMap)) {
        if (zh && (zh.title || zh.desc)) { putI18n(id, zh); out[id] = zh; }
      }
      res.json({ localized: out, source: 'glm' });
    } catch (err) {
      res.status(502).json({ error: err?.message || '本地化失败' });
    }
  });

  // 题材清单（供前端标签筛选 chips）
  router.get('/genres', (_req, res) => res.json({ genres: UNI_GENRES, source: 'AniList genres' }));
  // 详细筛选选项：排序 / 状态 / 地区 / 格式 / 年份范围
  router.get('/filters', (_req, res) => res.json({
    ...UNI_FILTERS,
    years: (() => { const y = []; for (let n = new Date().getFullYear() + 1; n >= 1960; n -= 1) y.push(n); return y; })(),
    source: 'AniList GraphQL 原生筛选字段',
  }));

  // 全品类检索：?q=关键词&type=manga|novel|anime|movie|game|music|all&genre=Action&page=1
  // 允许仅传 genre 无关键词 → 按题材浏览（点击标签直接看该题材作品）
  router.get('/search', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const cat = String(req.query.type || 'all').toLowerCase();
      const genreRaw = String(req.query.genre || '').trim();
      const tagsRaw = String(req.query.tags || '').trim();
      const tagGenres = tagsToGenres(tagsRaw ? tagsRaw.split(/[,，]/).map((g) => g.trim()).filter(Boolean) : []);
      const genreList = [...new Set([
        ...(genreRaw ? genreRaw.split(/[,，]/).map((g) => g.trim()).filter(Boolean) : []),
        ...tagGenres,
      ])];
      const filter = buildFilterVars(req, { q, page, perPage: 20 });
      const customFilter = filter.active || !!filter.vars.format_in; // 用户启用详细筛选
      // 影视 / 游戏 / 音乐 / 古典小说有本地榜单与内容包，无关键词也应正常返回。
      if (!q && !genreList.length && !customFilter && !['classic', 'movie', 'game', 'music'].includes(cat)) {
        return res.json({ results: [], page: 1, hasNextPage: false, query: q });
      }
      const constraint = anilistConstraint(cat);

      /* 中国古典小说：独立本地中文内容包，站内提供简介/角色/内容导览/正版古籍入口，不跳站。 */
      if (cat === 'classic') {
        const results = zhPackCategoryItems('classic', q).slice(0, 30);
        return res.json({
          results, page: 1, hasNextPage: false, total: results.length, query: q, category: cat,
          source: '内置中文内容包 · 中国古典小说',
        });
      }

      /* 游戏 / 音乐品类：先补入本地中文条目，再用 iTunes 正版榜单/搜索扩充，
         不再把 game/music 当 anime 处理，也不把海外平台硬标为中文。 */
      if (cat === 'game' || cat === 'music') {
        const media = cat === 'game' ? 'software' : 'music';
        // 中国区优先（中文名/国产游戏召回好），美国区补充（英文名游戏），去重合并
        const [cnRows, usRows] = await Promise.all([
          q ? itunesSearch(q, media, 'cn', 24).catch(() => []) : Promise.resolve([]),
          q ? itunesSearch(q, media, 'us', 24).catch(() => []) : Promise.resolve([]),
        ]);
        const seen = new Set();
        const rows = [...cnRows.map((x) => ({ ...x, _country: 'cn' })), ...usRows.map((x) => ({ ...x, _country: 'us' }))].filter((x) => {
          const k = x.trackId || x.collectionId || x.trackName;
          if (!k || seen.has(k)) return false;
          seen.add(k); return true;
        });
        let results = rows.map((x) => {
          const m = normalizeItunes(x, cat);
          if (m) { m.country = x._country || x.country || 'us'; m.countryZh = m.country === 'cn' ? '中国' : '美国'; }
          return m;
        }).filter(Boolean);
        if (!results.length) results = await itunesRssTrending(cat, 24, { country: 'cn' });
        // 本地关键词过滤（iTunes 对部分中文词召回差）：标题/标签含查询词才保留
        if (q && results.length && !rows.length) {
          const kws = q.toLowerCase().split(/\s+/).filter(Boolean);
          results = results.filter((it) => kws.some((k) => `${it.title} ${(it.tags || []).join(' ')}`.toLowerCase().includes(k)));
        }
        // 命中内置中文包时过滤弱相关游戏/音乐（如「怪兽上班」撞「怪谈上班」）
        results = filterWeakMatchesWhenZhHit(results, q, zhPackHitForQuery(q));
        // 本地中文条目排在前面：站内已有完整内容，iTunes 结果作为正版入口补充。
        const local = zhPackCategoryItems(cat, q);
        results = dedupeByTitle([...local, ...results]).slice(0, 30);
        return res.json({ results, page: 1, hasNextPage: false, total: results.length, query: q, category: cat, source: '内置中文内容包 + App Store 中国区 / 美国区（正版）' });
      }

      /* 影视品类：豆瓣电影/电视剧（真人影视，中文/日文/英文命中好）+ AniList 剧场版（动画电影）补充。
         不再只有动画剧场版。 */
      if (cat === 'movie') {
        const sources = [];
        if (q) {
          const [dbMovies, anmMovies] = await Promise.allSettled([
            doubanMovieSearch(q, 14),
            anilistFiltered('movie', buildFilterVars(req, { q: expandQuery(q), type: 'ANIME', format: 'MOVIE', page, perPage: 10 }).vars, req).then((r) => r.results).catch(() => []),
          ]);
          if (dbMovies.status === 'fulfilled') sources.push(...dbMovies.value);
          if (anmMovies.status === 'fulfilled') sources.push(...anmMovies.value.map((m) => ({ ...m, subCategory: 'anime-movie' })));
        } else {
          // 无关键词：豆瓣电影榜 + 电视剧榜 + AniList 剧场版榜，交错混合
          const [films, tvs, anm] = await Promise.allSettled([
            doubanMovieTrending('movie', 'recommend', 10),
            doubanMovieTrending('tv', 'recommend', 6),
            anilistFiltered('movie', buildFilterVars(req, { type: 'ANIME', format: 'MOVIE', page, perPage: 8 }).vars, req).then((r) => r.results).catch(() => []),
          ]);
          if (films.status === 'fulfilled') sources.push(...films.value);
          if (tvs.status === 'fulfilled') sources.push(...tvs.value);
          if (anm.status === 'fulfilled') sources.push(...anm.value.map((m) => ({ ...m, subCategory: 'anime-movie' })));
        }
        let results = dedupeByTitle(sources).slice(0, 24);
        const zhHitMovie = zhPackHitForQuery(q);
        results = filterWeakMatchesWhenZhHit(results, q, zhHitMovie);
        // 兜底：通用词/冷门词两源都无结果时，回退豆瓣真实榜单，避免影视页空白。
        // 但若命中内置中文包（如「怪谈上班」本无真人影视），不要回退热门榜，否则混入「怪兽上班」等无关条目。
        if (!results.length && q && !zhHitMovie) {
          const fallback = await Promise.allSettled([
            doubanMovieTrending('movie', 'recommend', 12),
            doubanMovieTrending('tv', 'recommend', 6),
          ]);
          for (const f of fallback) if (f.status === 'fulfilled') sources.push(...f.value);
          results = dedupeByTitle(sources).slice(0, 24);
        }
        // 本地中文影视条目优先：站内剧情/角色/内容导览完整，外站只作正版入口补充。
        const localMovies = zhPackCategoryItems('movie', q);
        results = dedupeByTitle([...localMovies, ...results]).slice(0, 30);
        return res.json({ results, page: 1, hasNextPage: false, total: results.length, query: q, category: cat, source: '内置中文内容包 + 豆瓣电影 + AniList 剧场版' });
      }

      /* 小说品类：聚合三源（日系轻小说 AniList + 正版电子书 Apple Books + 中文图书豆瓣）
         不再只返回轻小说；各源并行，单源失败不影响其余。 */
      if (cat === 'novel') {
        const searchQ = expandQuery(q);
        const lnVars = customFilter
          ? buildFilterVars(req, { q: searchQ, type: 'MANGA', format: 'NOVEL', page, perPage: 14 }).vars
          : { q: searchQ || undefined, genre: genreList.length ? genreList : undefined, page, perPage: 14, type: 'MANGA', format: 'NOVEL' };
        const [lnRes, ebRes, dbRes] = await Promise.allSettled([
          anilistRequest(customFilter ? FILTER_QUERY : SEARCH_QUERY, lnVars),
          q ? itunesSearch(q, 'ebook', 'us', 14).catch(() => []) : Promise.resolve([]),
          q ? doubanBookSearch(q, 10).catch(() => []) : Promise.resolve([]),
        ]);
        const lightNovels = lnRes.status === 'fulfilled'
          ? ((lnRes.value?.data?.Page?.media) || []).map((m) => {
              const it = normalizeMedia(m);
              if (it) it.subCategory = 'lightnovel';   // 日系轻小说
              return it;
            }).filter(Boolean) : [];
        const ebooks = ebRes.status === 'fulfilled'
          ? rankEbooksByQuery((ebRes.value || []).map((x) => normalizeItunesEbook(x, 'us')).filter(Boolean), q) : [];
        const books = dbRes.status === 'fulfilled'
          ? (dbRes.value || []).map(normalizeDoubanBook).filter(Boolean) : [];
        // 内置中文包：小说品类命中时补入原作小说（此前该分支早返回，完全漏掉中文包）
        const zhHitNovel = zhPackHitForQuery(q);
        const zhNovelItems = zhPackSearchItems(zhHitNovel, 'novel');
        // 中文查询时豆瓣精确匹配优先，其次轻小说，最后电子书
        const zhQuery = /[\u4e00-\u9fff]/.test(q);
        const mergedRaw = dedupeByTitle(zhQuery
          ? [...books, ...lightNovels, ...ebooks]
          : [...lightNovels, ...ebooks, ...books]);
        // 命中中文包时，过滤仅撞个别字的弱相关小说条目（如「怪兽上班」撞「怪谈上班」）
        let merged = [...zhNovelItems, ...filterWeakMatchesWhenZhHit(mergedRaw, q, zhHitNovel)];
        // VNDB 视觉小说：标题精确匹配时补入（CLANNAD/命运石之门等，原本完全搜不到）
        if (q && !customFilter) {
          try {
            const vrows = await vndbSearch(q, 5);
            // 同名去重只挡 VNDB 自己；豆瓣书/画册/iTunes 与视觉小说是不同媒介，不能挡掉原作
            const vndbHits = vrows.filter((v) => vndbTitleMatch(q, v)
              && !merged.some((it) => it.vndb && normKey(it.title || '') === normKey(v.title || '')));
            if (vndbHits.length) merged = [...vndbHits, ...merged];  // 视觉小说前置
          } catch { /* VNDB 失败不影响主检索 */ }
        }
        return res.json({
          results: merged, page: 1, hasNextPage: false, total: merged.length,
          query: q, category: cat,
          source: 'AniList 轻小说 + Apple Books + 豆瓣读书',
          sources: { lightnovel: lightNovels.length, ebook: ebooks.length, book: books.length },
        });
      }

      /* 多语言搜索：中文查询先按别名展开成罗马音；无关键词时按题材浏览 */
      const searchQ = expandQuery(q);
      const baseVars = { q: searchQ || undefined, genre: genreList.length ? genreList : undefined, page, perPage: 20, ...constraint };
      const browsing = !q && genreList.length > 0;
      let j;
      if (customFilter) {
        // 详细筛选排序 / 年份 / 状态 / 地区 / 格式 / 评分 全维度生效
        const fv = buildFilterVars(req, { q: searchQ, ...constraint, page, perPage: 20 }).vars;
        j = await anilistRequest(FILTER_QUERY, fv);
      } else if (browsing && cat === 'all') {
        // 「全部」按题材浏览：动画 / 漫画 / 轻小说 / 剧场版 多路并行，不再清一色动画
        const groups = await Promise.all([
          anilistRequest(BROWSE_QUERY, { type: 'ANIME', genre: genreList, page, perPage: 10 }).catch(() => null),
          anilistRequest(BROWSE_QUERY, { type: 'MANGA', format: 'MANGA', genre: genreList, page, perPage: 10 }).catch(() => null),
          anilistRequest(BROWSE_QUERY, { type: 'MANGA', format: 'NOVEL', genre: genreList, page, perPage: 8 }).catch(() => null),
          anilistRequest(BROWSE_QUERY, { type: 'ANIME', format: 'MOVIE', genre: genreList, page, perPage: 6 }).catch(() => null),
        ]);
        const interleaved = [];
        const norm = groups.map((g) => ((g?.data?.Page?.media) || []).map(normalizeMedia).filter(Boolean));
        const maxLen = Math.max(0, ...norm.map((g) => g.length));
        for (let i = 0; i < maxLen; i += 1) for (const g of norm) if (g[i]) interleaved.push({ __normalized: g[i] });
        j = { data: { Page: { media: interleaved, pageInfo: { hasNextPage: false, total: interleaved.length } } } };
      } else if (browsing) {
        j = await anilistRequest(BROWSE_QUERY, { type: constraint.type || 'ANIME', format: constraint.format || undefined, genre: genreList, page, perPage: 20 });
      } else {
        j = await anilistRequest(SEARCH_QUERY, baseVars);
      }
      let pg = j?.data?.Page || {};
      let media = pg.media || [];
      // 别名展开后为空则尝试原词（部分中文别名 AniList 直接收录）
      if (!media.length && searchQ !== q) {
        try {
          const j2 = await anilistRequest(SEARCH_QUERY, { ...baseVars, q });
          const pg2 = j2?.data?.Page || {};
          if ((pg2.media || []).length) { j = j2; pg = pg2; media = pg2.media; }
        } catch { /* 保留首次结果 */ }
      }
      // 漫画品类命中低兜底：放宽 format 约束，用 type=MANGA 全格式搜，再本地过滤出该品类
      if (!media.length && q && cat === 'manga' && !genreList.length) {
        try {
          const jm = await anilistRequest(SEARCH_QUERY, { q: searchQ, page, perPage: 30, type: 'MANGA' });
          const fallback = ((jm?.data?.Page?.media) || []).filter((m) => ['MANGA', 'ONE_SHOT'].includes(String(m.format)));
          if (fallback.length) { media = fallback; pg = jm.data.Page; }
        } catch { /* 保留首次结果 */ }
      }
      // 全部品类补充：有关键词时补小说三源 + 真人影视；无关键词（题材/格式浏览）时补豆瓣小说榜与影视榜
      if (cat === 'all' && q) {
        try {
          const j3 = await anilistRequest(SEARCH_QUERY, { q: searchQ, page, perPage: 10, type: 'MANGA', format: 'NOVEL' });
          const extra = ((j3?.data?.Page?.media) || []).map((m) => {
            const it = normalizeMedia(m); if (it) it.subCategory = 'lightnovel'; return it;
          }).filter(Boolean);
          const seen = new Set(media.map((m) => Number(String(m?.id || '').split(':')[1])).filter(Boolean));
          for (const e of extra) {
            const anilistId = Number(String(e.id).split(':')[1]);
            if (!seen.has(anilistId)) media.push({ __normalized: e });
          }
        } catch { /* ignore */ }
        const [ebAll, dbAll, mvAll] = await Promise.allSettled([
          itunesSearch(q, 'ebook', 'us', 8).catch(() => []),
          doubanBookSearch(q, 6).catch(() => []),
          doubanMovieSearch(q, 8).catch(() => []),
        ]);
        if (ebAll.status === 'fulfilled') for (const it of rankEbooksByQuery((ebAll.value || []).map((x) => normalizeItunesEbook(x, 'us')).filter(Boolean), q)) media.push({ __normalized: it });
        if (dbAll.status === 'fulfilled') for (const x of (dbAll.value || [])) { const it = normalizeDoubanBook(x); if (it) media.push({ __normalized: it }); }
        if (mvAll.status === 'fulfilled') for (const it of (mvAll.value || [])) media.push({ __normalized: it });
      } else if (cat === 'all' && !q) {
        // 浏览态补豆瓣中文小说 / 真人影视榜，保证「全部」确实各品类都有
        const [dbBooks, dbFilms] = await Promise.allSettled([
          doubanBookTrending('R', 6),
          doubanMovieTrending('movie', 'recommend', 6),
        ]);
        if (dbBooks.status === 'fulfilled') for (const x of (dbBooks.value || [])) { const it = normalizeDoubanTrendItem(x, '全部'); if (it) media.push({ __normalized: it }); }
        if (dbFilms.status === 'fulfilled') for (const it of (dbFilms.value || [])) media.push({ __normalized: it });
      }
      /* 哔哩哔哩中文番剧源：有关键词时补中文搜索结果，无关键词浏览时补中文榜单。
         中文查询时 B站条目优先靠前（中文名/中文标签命中好），跨源重名在下方统一去重。 */
      if (q && (cat === 'anime' || cat === 'all')) {
        try {
          const bili = await biliSearch(q, 14);
          for (const it of bili) media.push({ __normalized: it });
        } catch { /* 中文源失败不影响 AniList */ }
      } else if (!q && cat === 'all') {
        try {
          const bili = await biliTrending(3, -1, -1, 8);
          for (const it of bili) media.push({ __normalized: it });
        } catch { /* ignore */ }
      }
      /* 「全部」补入本地影视 / 游戏 / 音乐 / 中国古典小说中文条目，
         保证综合页真正各品类都有站内内容，而不是只有动画和漫画。 */
      if (cat === 'all') {
        for (const localCat of ['classic', 'movie', 'game', 'music']) {
          const limit = localCat === 'classic' ? 6 : 4;
          for (const it of zhPackCategoryItems(localCat, q).slice(0, limit)) media.push({ __normalized: it });
        }
      }
      /* 漫画品类中文单行本补充：AniList 对韩漫/国漫收录少（如「怪谈上班」只有 1 条），
         豆瓣读书搜索页有原作单行本中文条目。仅在 AniList 命中 ≤2 条时用原词补入，
         标记为 book 子类并与入口去重，避免污染日漫正常结果。 */
      if (q && cat === 'manga' && media.length <= 2 && !customFilter) {
        try {
          const dBooks = await doubanBookSearch(q, 12);
          // 相关性过滤：豆瓣搜索页按字匹配会混入无关书（搜「怪谈上班」返回「七夜怪谈」），
          // 只保留标题含查询词 2 字以上连续片段的条目；韩文原生标题若已由 AniList 覆盖则跳过。
          const zhRun = (String(q).match(/[\u4e00-\u9fff]{2,}/g) || []).filter((s) => s.length >= 2);
          const hasHan = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));
          for (const b of dBooks) {
            const rawTitle = String(b?.title || '');
            const hit = zhRun.some((seg) => rawTitle.includes(seg) || rawTitle.includes(seg[0] + seg[1]));
            if (!hasHan(rawTitle) || !hit) continue; // 纯韩/日文书名或无关书不要
            const it = normalizeDoubanBook(b);
            if (it) {
              // 「韩文原名 : 中文译名」→ 用中文译名做显示标题，避免书架/结果全是韩文
              const cnAfter = rawTitle.split(/[:：]/).map((s) => s.trim()).find((s) => /[\u4e00-\u9fff]/.test(s));
              if (cnAfter && /[\u4e00-\u9fff]{3,}/.test(cnAfter)) {
                it.title = cnAfter;
                it.chineseTitle = cnAfter;
                it.titles = { native: rawTitle, romaji: '', english: '', chinese: cnAfter };
              }
              it.subCategory = 'book'; it.kind = 'manga'; it.category = 'manga';
              media.push({ __normalized: it });
            }
          }
        } catch { /* 中文源失败不影响 AniList */ }
      }
      const normalizedResults = media.map((m) => (m && m.__normalized ? m.__normalized : normalizeMedia(m))).filter(Boolean);

      /* Kototoro 式多内容源：前端按 sources=shikimori,kitsu,myanimelist 显式启用。
         每个源独立异步抓取、失败优雅降级；结果与 AniList 按标题去重后追加在后面。
         只取元数据（标题/别名/封面/简介），不碰盗版章节。默认不启用，避免改变既有搜索观感。 */
      // 内容源启用：优先前端显式传入（Web 端 localStorage 偏好）；
      // 未传时默认启用三端共享的外部源，让桌面/安卓端无需改 UI 也能获得多源补全。
      // 前端传 sources= 空串可显式关闭（如用户手动全部关闭）。
      const hasSourcesParam = Object.prototype.hasOwnProperty.call(req.query, 'sources');
      const enabledSources = hasSourcesParam
        ? String(req.query.sources || '').split(',').map((s) => s.trim()).filter(Boolean)
        : ['shikimori', 'kitsu', 'myanimelist'];
      if (q && enabledSources.length) {
        // 中文查询在 Shikimori/Kitsu/MAL 上命中差（它们认罗马音/原名）。
        // 用已命中的 AniList 条目的 romaji/native/english 作为补充查询词，再查一轮外部源。
        const aliasQueries = [];
        if (/[\u4e00-\u9fff]/.test(q)) {
          // ① 内置中文包的多语言别名（中文→罗马音/英文/日文反查，即使 AniList 0 命中也能拿到）
          for (const a of queryAliasesFromZhPack(q)) if (!aliasQueries.includes(a)) aliasQueries.push(a);
          // ② 已命中 AniList 条目的 romaji/native/english
          for (const it of normalizedResults.slice(0, 3)) {
            const t = it.titles || {};
            for (const a of [t.romaji, t.native, t.english]) {
              if (a && !/[\u4e00-\u9fff]/.test(a) && a.length >= 3 && !aliasQueries.includes(a)) aliasQueries.push(a);
            }
          }
        }
        const queries = [q, ...aliasQueries.slice(0, 3)];
        // 相关性白名单：中文查询时，用内置包的全语言别名集合判断外部源结果是否真相关，
        // 避免「Frieren」这类宽泛词在 Shikimori 拉回一堆无关俄文条目。
        let aliasWhitelist = [];
        if (/[\u4e00-\u9fff]/.test(q)) {
          loadZhPack();
          const qk = normKey(q);
          const pack = zhPackIndex.get(qk) || zhPackCache.find((e) => normKey(e.titleZh) === qk);
          if (pack) aliasWhitelist = (pack.keys || []).map(normKey).filter((k) => k.length >= 3);
        }
        const ext = await Promise.allSettled(
          enabledSources.flatMap((sid) => queries.map((qq) => metaSearch(sid, qq, cat, 8).catch(() => [])))
        );
        const have = new Set(normalizedResults.map((it) => normKey(it?.title || '')).filter(Boolean));
        for (const r of ext) {
          if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
          for (const it of r.value) {
            const k = normKey(it.title || '');
            if (k && have.has(k)) continue; // 与已有结果同名，跳过
            // 中文查询下，纯俄文/西里尔标题（Shikimori 搜索接口只给俄文别名）对用户无用且无法本地校验相关性，跳过；
            // Shikimori 仍是可选内容源，搜俄文作品或用户明确需要时仍可在详情里看到日文原名。
            if (/[\u4e00-\u9fff]/.test(q) && /[\u0400-\u04ff]/.test(it.title || '') && !/[\u4e00-\u9fff\u3040-\u30ff]/.test(it.title || '')) continue;
            // 相关性判定：命中任一查询词，或（中文查询）命中内置包别名白名单
            const related = queries.some((qq) => {
              const qn = normKey(qq);
              return qn && k && (k === qn || k.includes(qn) || qn.includes(k));
            }) || (aliasWhitelist.length && [k, ...(it.synonyms || []).map(normKey)].some((x) => aliasWhitelist.some((a) => x && (x === a || (a.length >= 5 && (x.includes(a) || a.includes(x)))))));
            if (!related) continue;
            if (k) have.add(k);
            normalizedResults.push(it);
          }
        }
      }

      /* 内置中文数据包补充：查询命中本地包时，把其中 AniList 没有的关联条目（原作小说/同作者作品）
         作为可点开的独立结果补进搜索，解决「怪谈上班只有漫画没有原作小说」「相关作品没关联」。
         仅当搜索词与包别名/标题强相关时补入，避免污染无关查询。 */
      // 品类守卫：内置中文包补充只服务「全部 / 漫画 / 小说 / 古典小说」。
      // 动画(anime)/影视(movie)/游戏/音乐 分类绝不能补入漫画包条目——
      // 否则韩漫《怪谈上班》AniList 搜不到时，会被写死 kind:manga 的 zhpack 主条目
      // 硬塞进动画结果，用户切到「动画」就看到漫画（用户反馈「怪谈上班在动画分类」）。
      const ZH_SUPPLEMENT_CATS = new Set(['all', 'manga', 'novel', 'classic']);
      if (q && ZH_SUPPLEMENT_CATS.has(cat)) {
        loadZhPack();
        const qk = normKey(q);
        // 用统一匹配：作品名/别名 OR 角色名/角色别名，搜角色也能命中作品
        const packFind = findZhPackByQuery(q);
        const packHit = packFind ? packFind.entry : null;
        if (packHit) {
          // 先把数据包主条目本身补进搜索（韩漫《怪谈上班/出道死》AniList 常搜不到），带真实封面。
          // 若 AniList 已返回同名/同别名条目则不重复补。
          const pk = normKey(packHit.titleZh);
          const alreadyMain = normalizedResults.some((it) =>
            (packHit.keys || []).some((k) => { const nk = normKey(k); return nk && nk === normKey(it.title || ''); })
            || normKey(it.title || '') === pk
            || (it.chineseTitle && normKey(it.chineseTitle) === pk)
          );
          if (!alreadyMain) {
            normalizedResults.unshift({
              id: `zhpack:${pk}`,
              source: '内置中文数据包', title: packHit.titleZh, chineseTitle: packHit.titleZh,
              titles: { native: '', romaji: '', english: '', chinese: packHit.titleZh },
              subtitleZh: packHit.subtitle || '', description: packHit.description || '',
              kind: 'manga', category: 'manga',
              formatZh: '漫画 / 原作小说', statusZh: packHit.status || '',
              yearTextZh: packHit.year || '', authorZh: packHit.author || '',
              tags: packHit.tags || [], links: [], cover: packHit.cover || '', score: null,
              zhPack: true,
            });
          }
          for (const r of (packHit.relations || [])) {
            const rk = normKey(r.title);
            const disp = r.displayTitle || r.title; // 显示名去掉"（原作小说）"等后缀，与同名漫画一致
            if (normalizedResults.some((it) => normKey(it.title || '') === rk)) continue; // 已有同名条目不重复补
            normalizedResults.push({
              id: `zhpack:${r.kind === 'novel' ? 'novel:' : ''}${rk}`,
              source: '内置中文数据包', title: disp, chineseTitle: disp,
              titles: { native: '', romaji: '', english: '', chinese: disp },
              subtitleZh: r.note || '', description: `《${packHit.titleZh}》的${r.relation}。《${disp}》：${r.note || ''}`,
              kind: 'manga', category: r.kind === 'novel' ? 'novel' : 'manga',
              subCategory: r.kind === 'novel' ? 'webnovel' : '',
              formatZh: r.kind === 'novel' ? '网络小说' : '漫画', statusZh: packHit.status || '',
              // 关联作品没有自己的题材标签，绝不能继承主作标签——否则底部所有卡片标签完全相同。
              // 只在 r 显式提供 tags 时才用；否则留空，前端卡片不渲染标签行。
              yearTextZh: r.year || '', authorZh: r.author || '',
              tags: r.tags || [], links: [], cover: r.cover || packHit.cover || '', score: null,
              zhPack: true, fromRelation: true, _dedupeKey: rk, // 内部去重键保留原始全名，避免与同名漫画互相覆盖
            });
          }
        }
      }
      /* VNDB 视觉小说补入（真实源）：视觉小说在线上检索原本完全搜不到（CLANNAD/命运石之门等）。
         当查询与 VNDB 标题精确匹配时补入，归入 novel 品类。只服务 all/novel，避免污染其它分类。
         上游超时/失败静默跳过，绝不影响主检索。 */
      const VNDB_CATS = new Set(['all', 'novel']);
      if (q && VNDB_CATS.has(cat) && !customFilter) {
        try {
            const vrows = await vndbSearch(q, 5);
            for (const v of vrows) {
              if (!vndbTitleMatch(q, v)) continue;
              // 同名去重只挡 VNDB 自己；豆瓣书/画册/AniList动画与视觉小说是不同媒介，不能挡掉原作
              if (normalizedResults.some((it) => it.vndb && normKey(it.title || '') === normKey(v.title || ''))) continue;
              normalizedResults.push(v);
            }
        } catch { /* VNDB 失败不影响主检索 */ }
      }
      // 跨源聚合难免重名（如同一部剧场版同时来自 AniList 与豆瓣），按标题去重保证每部只出现一次
      const seenTitle = new Set();
      const deduped = normalizedResults.filter((it) => {
        // 数据包关联条目用 _dedupeKey（原始全名）去重，避免去掉"（原作小说）"后与同名漫画互相覆盖
        const raw = it._dedupeKey || it.title || '';
        const key = String(raw).trim().toLowerCase().replace(/[\s:：·・!！?？~〜\-—_]/g, '');
        if (!key || seenTitle.has(key)) return false;
        seenTitle.add(key);
        return true;
      });
      // 中文查询时把中文网站来源（B站/豆瓣）穿插到前排，让「从中文网站搬来的内容」明显可见；
      // 非中文查询或含详细筛选时保持原排序，不干扰排序字段的语义。
      // 改进：只有标题与查询词「高度相关」的中文来源才前排，避免"怪兽上班/Monsters at Work"
      // 这类只撞到个别字的弱相关条目被顶到前面，造成"乱七八糟"的观感。
      let results = deduped;
      if (q && /[\u4e00-\u9fff]/.test(q) && !customFilter) {
        const qn = String(q).trim().toLowerCase().replace(/[\s:：·・!！?？~〜\-—_()（）]/g, '');
        const relevance = (it) => {
          const t = String(it.title || '').toLowerCase().replace(/[\s:：·・!！?？~〜\-—_()（）]/g, '');
          const en = String(it.englishTitle || '').toLowerCase();
          if (t === qn) return 3;                       // 完全同名
          if (t.includes(qn) || qn.includes(t)) return 2; // 标题互含
          if (en && en.includes(String(q).toLowerCase())) return 1;
          const zhPackHit = it.zhPack || /^zhpack:/.test(String(it.id || ''));
          return zhPackHit ? 2 : 0;                     // 内置中文包条目视为高相关
        };
        const zhSrc = deduped.filter((it) => /哔哩哔哩|豆瓣/.test(String(it.source || '')) && relevance(it) >= 2);
        const weakZh = deduped.filter((it) => /哔哩哔哩|豆瓣/.test(String(it.source || '')) && relevance(it) < 2);
        const others = deduped.filter((it) => !/哔哩哔哩|豆瓣/.test(String(it.source || '')));
        const merged = [];
        let zi = 0;
        for (let i = 0; i < others.length; i += 1) {
          // 每 2 条其它来源插入 1 条中文来源，前排优先展示中文条目
          if (zi < zhSrc.length && i % 2 === 0) merged.push(zhSrc[zi++]);
          merged.push(others[i]);
        }
        while (zi < zhSrc.length) merged.push(zhSrc[zi++]);
        // 弱相关中文来源（如"怪兽上班"撞"怪谈上班"）沉到末尾，不再占据前排
        results = merged.concat(weakZh);
        // 命中内置中文包时，进一步剔除仅撞个别字的弱相关条目（含豆瓣读书/AniList 的"七夜怪談"等），
        // 让"怪谈上班"这类查询只留下真正相关的作品，避免"乱七八糟"的观感。
        const zhHit = zhPackHitForQuery(q);
        if (zhHit) {
          const qn = normKey(q);
          // 命中是否来自「角色名/角色别名」：搜「车唯辰」这类角色词时，
          // 不应把同作者作品（如怪谈上班）等无关关联条目一并带出。
          const packFind0 = findZhPackByQuery(q);
          const hitByRole = !!(packFind0 && packFind0.byRole);
          // 作品主标题/别名是否与查询「精确」相等（相对包含匹配更强）
          const exactWork = !!packFind0 && !packFind0.byRole
            && [...(zhHit.keys || []), zhHit.titleZh].some((k) => normKey(k) === qn);
          const relationKeys = new Set((zhHit.relations || []).map((r) => normKey(r.displayTitle || r.title)));
          const strong = (it) => {
            const n = normKey(it?.title || '');
            const c = normKey(it?.chineseTitle || '');
            const isPack = it?.zhPack || /^zhpack:/.test(String(it?.id || ''));
            // 内置包主条目（作品本体）永远保留
            if (isPack && (n === normKey(zhHit.titleZh) || c === normKey(zhHit.titleZh))) return true;
            // 用户主动启用的内容源条目豁免所有中文包相关性过滤（已由 queryAliasesFromZhPack 多语言别名命中）
            if (it?.sourceId) return true;
            // 角色命中：只保留主条目 + 标题确实含查询的条目，剔除同作者等无关关联作品
            if (hitByRole) {
              return !!(n && (n === qn || (n.length >= 3 && n.includes(qn))))
                || !!(c && (c === qn || (c.length >= 3 && c.includes(qn))));
            }
            // 作品精确命中：剔除「标题只是查询子串」的弱相关（如「十八岁」撞「十八岁的床」）。
            // 要求标题长度达到查询长度的合理比例，避免短标题抢占首位。
            if (exactWork) {
              const titleStrong = (s) => {
                const v = normKey(s || '');
                if (!v) return false;
                if (v === qn) return true;
                if (v.includes(qn)) return true;                    // 标题含完整查询：真相关
                if (qn.includes(v) && v.length >= Math.max(3, qn.length - 1)) return true; // 近似等长才保留
                return false;
              };
              return titleStrong(it?.title) || titleStrong(it?.chineseTitle)
                || (isPack && relationKeys.has(n));
            }
            return (n && (n === qn || (n.length >= 3 && (n.includes(qn) || qn.includes(n)))))
              || (c && (c === qn || (c.length >= 3 && (c.includes(qn) || qn.includes(c)))))
              || isPack
              || relationKeys.has(n)
              // 用户主动启用的内容源条目：已由 queryAliasesFromZhPack 用多语言别名命中，可信，豁免标题过滤
              || !!it?.sourceId;
          };
          results = results.filter(strong);
          // 作品/角色精确命中：把中文包主条目顶到第一位，不让豆瓣「十八岁」这类子串弱相关占位。
          if (exactWork || hitByRole) {
            const mainIdx = results.findIndex((it) => {
              const n = normKey(it?.title || '');
              const c = normKey(it?.chineseTitle || '');
              return (it?.zhPack || /^zhpack:/.test(String(it?.id || '')))
                && (n === normKey(zhHit.titleZh) || c === normKey(zhHit.titleZh));
            });
            if (mainIdx > 0) {
              const main = results.splice(mainIdx, 1)[0];
              results.unshift(main);
            }
          }
        }
      }
      // ★品类硬过滤（2026-12-12）：AniList 用中文别名/展开词搜索时，type=ANIME 也可能
      // 返回同名 MANGA 条目（实测「怪谈上班」在动画分类首条是 anilist:212562 category=manga
      // format=MANGA），导致用户看到「漫画变成 TV 动画」。各分类只保留自己的品类，
      // anime 保留动画+剧场版，manga 保留漫画+轻小说，novel 只要小说，movie 只要影视。
      // all 不过滤。这样即使上游数据源串品类，也不会污染界面分类。
      const CAT_ALLOW = {
        anime: ['anime', 'movie'],
        movie: ['movie'],
        manga: ['manga', 'novel'],
        novel: ['novel'],
        game: ['game'],
        music: ['music'],
        classic: ['classic', 'novel'],
      };
      const allow = CAT_ALLOW[cat];
      if (allow && results.length) {
        const before = results.length;
        results = results.filter((it) => {
          const c = String(it?.category || it?.kind || '').toLowerCase();
          // 无分类标记的条目（部分本地化兜底项）保留，避免误杀；只剔除明确属于别的大类的
          if (!c) return true;
          return allow.includes(c);
        });
        if (process.env.CV_DEBUG && before !== results.length) {
          console.log(`[cat-filter] ${cat}: ${before} -> ${results.length}`);
        }
      }
      // 后台预热未翻译条目的中文（不阻塞响应）
      warmTranslateBackground(results.map((m) => m?.__normalized || m));
      res.json({
        results,
        page,
        hasNextPage: !!(pg.pageInfo && pg.pageInfo.hasNextPage),
        // total 要包含中文数据包补入的条目（AniList 的 pageInfo.total 不含它们），
        // 否则搜「车唯辰/十八岁的床」这类命中包的结果会显示「共 0 条」。
        total: Math.max(pg.pageInfo?.total || 0, results.length),
        query: q,
        category: cat,
        source: 'AniList',
      });
    } catch (err) {
      res.status(502).json({ error: err?.message || '检索失败' });
    }
  });

  // 详情：?id=anilist:12345
  router.get('/detail', async (req, res) => {
    // v98 统一注入简中正版判定：包装 res.json，覆盖所有详情分支（zhpack/AniList/豆瓣/B站…）
    const _json = res.json.bind(res);
    res.json = (body) => {
      if (body && typeof body === 'object' && !Array.isArray(body) && body.links && !body.simplifiedStatus) {
        try { body.simplifiedStatus = simplifiedStatusOf(body); } catch { /* 忽略 */ }
      }
      return _json(body);
    };
    try {
      const id = String(req.query.id || '');

      /* VNDB 视觉小说详情：?id=vndb:v4 —— 独立源，角色+声优真实抓取 */
      if (id.startsWith('vndb:')) {
        const v = await vndbDetail(id);
        if (!v) return res.status(404).json({ error: 'VNDB 无此条目或暂不可达' });
        return res.json(v);
      }
      /* Kototoro 式外部内容源详情：shikimori:* / kitsu:* / mal:*
         直接拉对应站点的真实元数据 + 角色（Shikimori 日文原名、MAL 日配声优）。 */
      if (/^(shikimori|kitsu|mal):/.test(id)) {
        const d = await metaDetail(id).catch(() => null);
        if (!d) return res.status(404).json({ error: '该内容源暂无详情（站点不可达或条目已删除）' });
        return res.json(d);
      }

      /* 内置中文数据包条目详情：?id=zhpack:<归一化key> 或 zhpack:novel:<key>
         用于展示 AniList 没有的条目（如《怪谈上班》原作小说）。完全读本地，无网络无翻译。 */
      if (id.startsWith('zhpack:')) {
        loadZhPack();
        const parts = id.slice('zhpack:'.length).split(':');
        const isNovel = parts[0] === 'novel';
        const key = isNovel ? parts.slice(1).join(':') : parts.join(':');
        // 查找顺序：① 别名/标题索引；② 某条 relation 的标题（搜索补入的关联条目用此 id）；
        // ③ key 以「原作小说/同作者作品」等后缀结尾时去掉后缀再匹配主包。
        let pack = zhPackIndex.get(key) || zhPackCache.find((e) => normKey(e.titleZh) === key);
        let matchedRelation = null;
        if (!pack) {
          // 组合 key（如「出道死不出道就完蛋了」= 标题+副标题拼成）先按各条目的别名做包含匹配。
          // 必须排在 relation 匹配之前：否则会先命中「怪谈上班」的相关作品里叫「出道死」的那条，
          // 导致点开出道死却拿到怪谈上班的角色/意象（相关作品串台）。
          // 取「最长别名」命中的条目，避免短别名（如「怪谈」「出道」）抢先误匹配。
          let bestK = '';
          for (const [k, v] of zhPackIndex) {
            if (k.length >= 2 && (key.includes(k) || k.includes(key)) && k.length > bestK.length) {
              bestK = k; pack = v;
            }
          }
        }
        if (!pack) {
          for (const e of zhPackCache) {
            const r = (e.relations || []).find((x) => normKey(x.title) === key);
            if (r) { pack = e; matchedRelation = r; break; }
          }
        }
        if (!pack) {
          const stripped = key.replace(/(原作小说|原作|同作者作品|小说|漫画)$/, '');
          pack = zhPackIndex.get(stripped) || zhPackCache.find((e) => normKey(e.titleZh) === stripped || normKey(e.titleZh).includes(stripped));
          if (pack) matchedRelation = (pack.relations || []).find((x) => x.kind === 'novel') || null;
        }
        if (!pack) return res.status(404).json({ error: '未找到该内置条目' });
        // 小说详情（isNovel）若主条目直接命中、尚未锁定 relation，主动取小说关联项，
        // 以便用完整书名 + 真实小说封面，而不是漫画简称 + 漫画封面。
        if (isNovel && !matchedRelation) {
          matchedRelation = (pack.relations || []).find((x) => x.kind === 'novel') || null;
        }
        // 关联条目（原作小说）决定显示标题与类别：标题用 displayTitle（完整书名），
        // 类别角标 category=novel 与副标题 note 仍会标明这是小说版，不再在标题里重复后缀。
        const relIsNovel = matchedRelation && matchedRelation.kind === 'novel';
        const relTitle = matchedRelation ? (matchedRelation.displayTitle || matchedRelation.title) : '';
        const detailTitle = isNovel || relIsNovel
          ? (matchedRelation ? (matchedRelation.displayTitle || matchedRelation.title) : pack.titleZh)
          : (relTitle || pack.titleZh);
        const detailCategory = isNovel || relIsNovel ? 'novel' : (pack.category || 'manga');
        // 小说详情封面用真实小说封面（relation.cover），漫画详情用主封面。
        const detailCover = (isNovel || relIsNovel) && matchedRelation && matchedRelation.cover
          ? matchedRelation.cover : (pack.cover || '');
        const base = {
          id, source: '内置中文数据包', sourceUrl: '',
          title: detailTitle,
          chineseTitle: detailTitle,
          titles: { native: '', romaji: '', english: '', chinese: detailTitle },
          subtitleZh: pack.subtitle || (matchedRelation && matchedRelation.note) || '',
          description: pack.description || '', descriptionOriginal: '', translated: true,
          cover: detailCover, banner: '', color: '',
          kind: detailCategory === 'classic' ? 'novel' : detailCategory,
          category: detailCategory,
          subCategory: pack.subCategory || (detailCategory === 'novel' ? 'webnovel' : ''),
          format: detailCategory === 'novel' ? 'NOVEL' : detailCategory === 'classic' ? 'NOVEL'
            : detailCategory === 'game' ? 'GAME' : detailCategory === 'music' ? 'MUSIC' : 'MANGA',
          formatZh: pack.subCategory === 'song' ? '歌曲' : pack.subCategory === 'album' ? '专辑'
            : detailCategory === 'classic' ? '中国古典小说' : detailCategory === 'novel' ? '网络小说'
            : detailCategory === 'game' ? '游戏' : detailCategory === 'movie' ? '影视' : detailCategory === 'music' ? '音乐' : '漫画',
          status: pack.status || '', statusZh: pack.status || '',
          yearTextZh: pack.year || '',
          score: null, meanScore: null, popularity: 0, favourites: 0,
          authorZh: pack.author || '', artistZh: pack.artist || '', publisherZh: pack.publisher || '',
          tags: pack.tags || [], tagsOriginal: [],
          links: [], streamingEpisodes: [], relations: [], zhPack: true,
          zhPackSource: pack.source || '内置中文数据包',
          motif: pack.motif || '', fx: pack.fx || '', vibe: pack.vibe || '', palette: pack.palette || null,
          contentGuide: pack.contentGuide || [],
        };
        base.characters = (pack.characters || []).map((c) => ({
          name: c.name, nameOriginal: c.original || '', alias: c.alias || '', role: c.role || '',
          short: c.short || '', aliasStd: c.aliasStd || '', birthday: c.birthday || '',
          bloodType: c.bloodType || '', age: c.age || '', animal: c.animal || '',
          group: c.group || '', roleDetail: c.roleDetail || '', followUp: c.followUp || '',
          cv: c.cv || '', description: c.desc || '', traits: c.traits || [], image: c.image || '', voiceActors: [],
        }));
        base.relations = (pack.relations || []).map((r) => ({
          id: `zhpack:${normKey(r.title)}`, title: r.displayTitle || r.title, titleOriginal: '',
          relation: r.relation || '', kind: r.kind || '', note: r.note || '', cover: r.cover || '', sourceUrl: r.url || '', fromZhPack: true,
        }));
        // 角色关系图：作品详情同样带上，供角色弹窗渲染关系网
        base.charRelations = (pack.charRelations || []).map((r) => ({
          a: r.a || '', b: r.b || '', label: r.label || '', type: r.type || 'other',
        }));
        base.links = (pack.platforms || []).map((p) => ({
          site: p.site, rawSite: p.site, url: p.url, note: p.note || '',
          type: p.type === 'zh' ? 'zh' : 'watch', language: p.language || packLanguage(p.site), fromZhPack: true,
        }));
        return res.json(base);
      }

      /* App Store 游戏 / Apple Music 音乐详情（id 形如 itunes:123456）
         此前遗漏该分支，导致游戏/音乐条目点开详情直接 400「无效的条目 ID」。
         lookup 用国家先 cn 后 us 探测；根据 wrapperType/kind 判定品类。 */
      if (id.startsWith('itunes:')) {
        const tid = id.slice('itunes:'.length);
        try {
          let x = null, usedCountry = 'cn';
          for (const country of ['cn', 'us']) {
            const r = await fetch(`https://itunes.apple.com/lookup?id=${encodeURIComponent(tid)}&country=${country}`, {
              headers: { 'User-Agent': UA_DEFAULT }, signal: AbortSignal.timeout(15000),
            });
            const j = await r.json();
            if ((j.results || [])[0]) { x = j.results[0]; usedCountry = country; break; }
          }
          if (!x) return res.status(404).json({ error: '未找到该应用或音乐' });
          const wrapper = String(x.wrapperType || '');
          const kind = String(x.kind || '');
          const isGame = wrapper === 'software' || kind === 'software' || /software/i.test(kind);
          const cat = isGame ? 'game' : 'music';
          const item = normalizeItunes(x, cat);
          item.country = usedCountry;
          item.countryZh = usedCountry === 'cn' ? '中国' : '美国';
          return res.json(item);
        } catch (err) { return res.status(502).json({ error: err?.message || '获取详情失败' }); }
      }

      /* Apple Books 电子书详情 */
      if (id.startsWith('itunes-ebook:')) {
        const tid = id.slice('itunes-ebook:'.length);
        try {
          const r = await fetch(`https://itunes.apple.com/lookup?id=${encodeURIComponent(tid)}&country=us`, { headers: { 'User-Agent': UA_DEFAULT }, signal: AbortSignal.timeout(15000) });
          const j = await r.json();
          const x = (j.results || [])[0];
          if (!x) return res.status(404).json({ error: '未找到该电子书' });
          const item = normalizeItunesEbook(x, 'us');
          return res.json(item);
        } catch (err) { return res.status(502).json({ error: err?.message || '获取电子书详情失败' }); }
      }

      /* 豆瓣电影/剧集详情（影视品类搜索用的 douban-movie: 前缀）
         此前遗漏该分支，影视条目点开详情直接 400「无效的条目 ID」。 */
      if (id.startsWith('douban-movie:')) {
        const mid = id.slice('douban-movie:'.length);
        // 前端把列表项作为 hint 传来：云端环境抓豆瓣详情页常失败，用 hint 兜底，
        // 避免把列表里已有的正确标题/封面/评分覆盖成「豆瓣电影」占位符。
        let hint = {};
        try { hint = JSON.parse(String(req.query.hint || '{}')); } catch { /* 忽略 */ }
        try {
          const d = await doubanMovieDetail(mid);
          const title = d.title || hint.title || '豆瓣电影';
          const base = normalizeDoubanMovie({
            id: mid, title,
            url: `https://movie.douban.com/subject/${mid}/`,
            cover: hint.cover || '',
          }, '豆瓣电影');
          if (!base) return res.status(404).json({ error: '未找到该影视' });
          base.title = title; base.titles.native = title; base.titles.chinese = title; base.chineseTitle = title;
          if (d.description) base.description = d.description;
          const score = d.score != null ? d.score : (hint.score != null ? Number(hint.score) : null);
          if (score != null) { base.score = score; base.meanScore = score; }
          if (d.year || hint.year) base.year = d.year || hint.year;
          return res.json(base);
        } catch (err) { return res.status(502).json({ error: err?.message || '获取影视详情失败' }); }
      }

      /* 豆瓣图书详情：抓页面补简介/作者/出版社/评分 */
      if (id.startsWith('douban:')) {
        const did = id.slice('douban:'.length);
        try {
          const [detail] = await Promise.all([doubanBookDetail(did).catch(() => ({}))]);
          const base = normalizeDoubanBook({ id: did, title: detail.title || '豆瓣图书', url: `https://book.douban.com/subject/${did}/` });
          if (!base) return res.status(404).json({ error: '未找到该图书' });
          if (detail.title) { base.title = detail.title; base.titles.native = detail.title; base.chineseTitle = detail.title; }
          if (detail.author) { base.author = detail.author; base.studios = [{ name: detail.author, siteUrl: base.sourceUrl }]; }
          if (detail.description) base.description = detail.description;
          if (detail.year) base.year = detail.year;
          if (detail.score) { base.score = detail.score; base.meanScore = detail.score; }
          if (detail.cover) base.cover = doubanCover(detail.cover.replace(/\/s\//, '/l/'));
          if (detail.publisher) base.publisher = detail.publisher;
          return res.json(base);
        } catch (err) { return res.status(502).json({ error: err?.message || '获取图书详情失败' }); }
      }

      /* 哔哩哔哩番剧详情：抓 season 接口补中文简介/标签/评分/话数 */
      if (id.startsWith('bili:')) {
        const sid = id.slice('bili:'.length).replace(/\D/g, '');
        try {
          const r = await fetch(`https://api.bilibili.com/pgc/view/web/season?season_id=${encodeURIComponent(sid)}`, {
            headers: BILI_HEADERS, signal: AbortSignal.timeout(15000),
          });
          const j = await r.json();
          const d = j?.result;
          if (!d) return res.status(404).json({ error: '未找到该番剧' });
          const base = normalizeBili({
            season_id: sid, title: d.season_title || d.title,
            cover: d.cover, desc: d.evaluate || d.detail || d.desc || '',
            styles: d.styles, areas: d.areas, rating: d.rating,
            is_finish: d.is_finish, total: d.total,
            pub_time: d.publish?.pub_time_show || d.pub_time,
          });
          if (base) {
            base.description = stripHtml(String(d.evaluate || d.detail || d.desc || ''));
            if (d.actors) base.actors = String(d.actors);
            if (d.staff) base.staffText = String(d.staff);
            if (d.publish?.pub_time_show) base.releaseInfo = d.publish.pub_time_show;
            return res.json(base);
          }
          return res.status(404).json({ error: '未找到该番剧' });
        } catch (err) { return res.status(502).json({ error: err?.message || '获取番剧详情失败' }); }
      }

      const m = /^anilist:(\d+)$/.exec(id);
      if (!m) return res.status(400).json({ error: '无效的条目 ID' });
      const j = await anilistRequest(DETAIL_QUERY, { id: Number(m[1]) });
      const media = j?.data?.Media;
      if (!media) return res.status(404).json({ error: '未找到' });
      const item = normalizeMedia(media);
      if (item.category === 'novel') item.subCategory = 'lightnovel';
      // 内置中文数据包命中时：彻底以本地包数据接管，切断 AniList 原始数据污染。
      // 否则线上 AniList 若给同一 id 返回了其它作品的 banner/关系/分集（缓存串台），
      // 就会出现「怪谈上班详情里混进海贼王 banner + 死神角色 + ONE PIECE 分集」的脏数据。
      const packCharacters = item.zhPack ? (item.characters || []) : null;
      const packRelations = item.zhPack ? (item.relations || []) : [];
      if (item.zhPack) {
        item.banner = '';              // 丢弃 AniList 原始横幅（可能属于别的作品）
        item.streamingEpisodes = [];   // 丢弃 AniList 原始分集（如 ONE PIECE 69 集）
        item.staff = [];               // 丢弃 AniList 原始制作人员
      }
      const anilistRelations = ((media.relations?.edges || []).map((e) => {
        const t = e.node?.title || {};
        const p = pickName(t.romaji || t.english, t.native);
        const rid = `anilist:${e.node?.id}`;
        // 相关作品中文名三级命中（零延迟、不现翻译）：
        // ① 该 id 的 i18n 离线缓存标题；② 本地译名词典；③ native 纯汉字。
        // 三者都没有才保留罗马音，由 metaPending 后台兜底。
        const cachedTitle = getI18n(rid)?.title || '';
        const relTitle = cachedTitle || p.display;
        return {
          relation: e.relationType,
          id: rid,
          title: relTitle,
          titleOriginal: relTitle !== p.original ? p.original : '',
          cover: e.node?.coverImage?.large || '',
          format: e.node?.format || '',
          kind: String(e.node?.type || '').toLowerCase(),
          sourceUrl: e.node?.siteUrl || '',
        };
      }));
      // 关系合并：命中中文包时只用包内的真实关系（原作小说/同作者），
      // 绝不并入 AniList 原始 relations——后者在缓存串台时会塞进别的作品（如海贼王）。
      const relSeen = new Set();
      const mergedRelations = item.zhPack ? packRelations : [...anilistRelations, ...packRelations];
      item.relations = mergedRelations.filter((r) => {
        const k = normKey(r.title); if (!k || relSeen.has(k)) return false; relSeen.add(k); return true;
      });
      // 角色/声优/制作：native 纯汉字直接用；片假名/罗马音查本地词典（如 Denji→电次）；
      // 都没有则保留原文，交 GLM 后台兜底（本地环境能落盘）。附日文声优。
      const anilistChars = (media.characters?.edges || []).map((e) => {
        const c = e.node || {};
        const p = pickName(c.name?.full, c.name?.native);
        const vas = (e.voiceActors || []).map((v) => {
          const vp = pickName(v.name?.full, v.name?.native);
          return {
            name: vp.display,
            nameOriginal: vp.display !== vp.original ? vp.original : '',
            image: v.image?.large || '',
          };
        });
        // AniList 的 Character 类型不提供 description，普通作品角色介绍原本为空 → 点击弹窗只有名字。
        // 这里基于官方 role（MAIN/SUPPORTING）+ AniList 真实 birthday/bloodType/age/gender 字段
        // 给出如实的中文定位说明，不编造具体剧情。
        const roleRaw = String(e.role || '').toUpperCase();
        const roleZh = roleRaw === 'MAIN' ? '主要角色' : roleRaw === 'SUPPORTING' ? '重要配角' : '登场角色';
        const dob = c.dateOfBirth || {};
        const birthday = dob.year ? `${dob.year}年${dob.month || 1}月${dob.day || 1}日` : (dob.month ? `${dob.month}月${dob.day || 1}日` : '');
        const gender = c.gender === 'Male' ? '男' : c.gender === 'Female' ? '女' : '';
        const bioBits = [birthday ? `生日 ${birthday}` : '', c.bloodType ? `血型 ${c.bloodType}` : '', c.age ? `年龄 ${c.age}` : '', gender ? `性别 ${gender}` : ''].filter(Boolean);
        // 介绍里不写死名字（名字会被后续翻译替换，避免介绍与名字语种不一致）
        const desc = `本作${roleZh}之一。${bioBits.length ? bioBits.join(' · ') + '。' : ''}${vas.length ? `日语配音：${vas[0].name}。` : ''}角色资料来自 AniList 公开信息。`;
        return {
          name: p.display,
          nameOriginal: p.display !== p.original ? p.original : '',
          nativeName: c.name?.native || '',
          image: c.image?.large || '', sourceUrl: c.siteUrl || '',
          short: '', aliasStd: '', birthday, bloodType: c.bloodType || '', age: c.age || '',
          animal: '', group: '', roleDetail: roleZh, followUp: '',
          role: roleZh,
          description: desc,
          voiceActors: vas,
        };
      });
      if (packCharacters) {
        // 按名字片段给数据包角色补 AniList 图片（韩漫角色 AniList 常是 "Sol-Eum Kim"，数据包 "Kim Soleum"）
        const tokenize = (s) => normKey(String(s || '')).match(/[a-z]{3,}|[\uac00-\ud7af]{2,}/g) || [];
        item.characters = packCharacters.map((pc) => {
          const pk = tokenize(`${pc.nameOriginal} ${pc.alias} ${pc.name}`);
          const m = anilistChars.find((a) => {
            const ak = tokenize(`${a.name} ${a.nameOriginal} ${a.nativeName}`);
            return pk.some((t) => ak.some((x) => x === t || (t.length >= 4 && x.includes(t)) || (x.length >= 4 && t.includes(x))));
          });
          return { ...pc, image: pc.image || (m && m.image) || '', sourceUrl: (m && m.sourceUrl) || '' };
        });
      } else {
        item.characters = anilistChars;
      }
      if (!item.zhPack) {
        item.staff = (media.staff?.nodes || []).map((s) => {
          const p = pickName(s.name?.full, s.name?.native);
          return {
            name: p.display,
            nameOriginal: p.display !== p.original ? p.original : '',
            image: s.image?.large || '', sourceUrl: s.siteUrl || '',
          };
        });
      }
      // 命中中文包时保持为空（前面已清空），不再塞入 AniList 原始分集（可能属于别的作品）。
      if (!item.zhPack) {
        item.streamingEpisodes = (media.streamingEpisodes || []).map((e) => ({
          site: watchSiteName(e.site), title: e.title || '', url: e.url || '', thumbnail: e.thumbnail || '',
        }));
      }
      // 详情按需中文化：无缓存时翻译标题/简介/标签并落盘（一次性，后续命中缓存）
      // 内置中文数据包已提供完整中文时跳过 GLM，避免现翻译覆盖本地内容、也避免云端卡在英文。
      const cachedI18n = getI18n(id);
      if (!cachedI18n && !item.zhPack) {
        const zh = await glmTranslate({
          title: media.title?.native || media.title?.romaji || '',
          desc: item.descriptionOriginal || item.description || '',
          tags: (item.tagsOriginal || item.tags || []).slice(0, 10),
        });
        if (zh) {
          putI18n(id, zh);
          if (zh.title) { item.chineseTitle = zh.title; item.titles.chinese = zh.title; }
          if (zh.desc) { item.descriptionOriginal = item.description; item.description = zh.desc; }
          if (zh.tags?.length) item.tags = zh.tags;
          item.translated = true;
        }
      }
      // 杂项字段（角色名/制作/榜单/相关作品/分集）中文化：独立缓存键 metaMap。
      // GLM 思考模型翻译多条字符串要 20-35s，不能阻塞详情打开：
      //   命中缓存 → 立即套用中文；未命中 → 先返回原文（metaPending=true），后台翻译并落盘，
      //   前端收到 metaPending 后隔几秒重取一次即可拿到中文（后续打开直接命中缓存）。
      const metaMap = cachedI18n?.metaMap;
      if (item.zhPack) {
        // 内置中文数据包：角色/相关/平台已是本地完整中文，无需后台 GLM 翻译（也不标记 metaPending）
      } else if (metaMap) applyMetaZh(item, metaMap);
      else {
        // 注意：即使 cachedI18n 存在（标题/简介已翻译），只要没有 metaMap，角色/相关作品仍可能是外文，
        // 必须继续走下面的翻译分支，不能因为"有缓存"就跳过——否则这些作品永远卡在外文、内容不全。
        // 只把「展示名仍是外文」的条目送 GLM：词典/native 已中文化的不再触发翻译。
        // 这样热门作品（本地词典覆盖）无需 GLM、无 metaPending，云端不会因无法落盘而卡在英文。
        const isCjk = (s) => /[\u4e00-\u9fff\uf900-\ufaff]/.test(String(s || ''));
        const needZh = (s) => !!s && /[\u3040-\u30ff\u0400-\u04ffA-Za-z]/.test(s);
        const pendingOf = (display, original) => (display && !isCjk(display) && needZh(display)) ? (original || display) : null;
        const rawStrings = [
          ...(item.characters || []).map((c) => pendingOf(c.name, c.nameOriginal)),
          ...(item.characters || []).flatMap((c) => (c.voiceActors || []).map((v) => pendingOf(v.name, v.nameOriginal))),
          ...(item.relations || []).map((r) => pendingOf(r.title, r.titleOriginal)),
          // studios / rankings 已在本地词典处理或本就是通用公司名，不走 GLM（避免无意义的 80s 等待）
          // rankings 已在 normalizeMedia 用本地词典翻译
          ...(item.staff || []).map((s) => pendingOf(s.name, s.nameOriginal)),
          // 分集标题多为英文站点追番标题，翻译收益低且 GLM 云端无法落盘，不再触发后台翻译
        ].filter(Boolean);
        const uniq = [...new Set(rawStrings)].slice(0, 24);
        if (uniq.length) {
          // 详情打开即同步翻译（air 非思考模型实测 3-10s 完成），首次打开直接返回全中文，
          // 不再"先外文、后台翻译、前端轮询等十几秒"——用户看到的永远是成品。
          // metaInFlight 保证同一 id 并发只翻一次；并发进来但没抢到的请求短暂让出后读缓存。
          let map = {};
          if (!metaInFlight.has(id)) {
            metaInFlight.add(id);
            try {
              map = await glmTranslateMeta(uniq);
              // 大批量偶发超时返回空：降级只翻角色名（最重要），保证至少角色是中文。
              if (!Object.keys(map).length && (item.characters || []).length) {
                const names = [...new Set((item.characters || []).map((c) => pendingOf(c.name, c.nameOriginal)).filter(Boolean))].slice(0, 12);
                if (names.length) map = await glmTranslateMeta(names);
              }
              if (Object.keys(map).length) { putI18n(id, { metaMap: map }); applyMetaZh(item, map); }
            } catch { /* 翻译失败保留原文，不阻断详情 */ }
            finally { metaInFlight.delete(id); }
          }
          // 若本次没拿到译文（并发/失败），标记 metaPending 让前端稍后重取；否则不标记
          if (!Object.keys(map).length) item.metaPending = true;
        }
      }
      // 中文网站入口：用中文名（优先）构造搜索链接，放在外链最前面由前端展示。
      // 若本来源已有中文站链接（豆瓣/B站/App Store 中国），则不再重复注入。
      const hasZh = (item.links || []).some((l) => l.type === 'zh' || /豆瓣|哔哩|网易云|QQ音乐|TapTap|百度百科|萌娘/.test(l.site || ''));
      if (!hasZh) {
        const zhTitle = item.chineseTitle || item.titles?.chinese || item.title || '';
        const zh = zhSiteLinks(zhTitle, item.category);
        // 去重：与已有链接 URL 相同的丢弃
        const seen = new Set((item.links || []).map((l) => l.url));
        item.links = [...(item.links || []), ...zh.filter((l) => !seen.has(l.url))];
      }
      // 免费在线源：漫画/小说类按标题查 MangaDex，命中则补「免费在线（直达）」到观看组。
      // 对所有作品生效，不是逐部手写；中文标题命中率低时用英文/罗马音标题。
      if ((item.category === 'manga' || item.category === 'novel') && !(item.links || []).some((l) => l.fromFreeSource)) {
        try {
          const md = await findFreeSource([
            item.title, item.titles?.english, item.titles?.romaji, item.titles?.native,
          ]);
          if (md) {
            const seen = new Set((item.links || []).map((l) => l.url));
            if (!seen.has(md.url)) item.links.push({
              site: 'MangaDex（社区免费在线）', rawSite: 'MangaDex', url: md.url,
              type: 'watch', language: '多语言（含中文）', fromFreeSource: true,
            });
          }
        } catch { /* 免费源失败不影响详情 */ }
      }
      res.json(item);
    } catch (err) {
      res.status(502).json({ error: err?.message || '获取详情失败' });
    }
  });

  /* 首页推荐：多榜单聚合（热门 / 人气 / 高分 / 新作），不是单一网站热门榜 */
  router.get('/trending', async (req, res) => {
    try {
      const cat = String(req.query.type || 'anime').toLowerCase();
      const lists = [
        { key: 'trending', label: '正在热播', sort: 'TRENDING_DESC', douban: 'R' },
        { key: 'popular', label: '人气最高', sort: 'POPULARITY_DESC', douban: 'R' },
        { key: 'top', label: '评分最高', sort: 'SCORE_DESC', douban: 'S' },
        { key: 'new', label: '最新作品', sort: 'START_DATE_DESC', douban: 'T' },
      ];
      // 每个榜单的品类配比：各品类都有专属真实内容，「全部」混合动画/漫画/小说/影视/游戏/音乐
      const hasNovel = cat === 'all' || cat === 'novel';
      const mix = cat === 'all'
        ? [
            { type: 'ANIME', format: null, n: 4, label: '动画' },
            { type: 'MANGA', format: 'MANGA', n: 3, label: '漫画' },
            { type: 'MANGA', format: 'NOVEL', n: 3, label: '轻小说' },
            { type: 'ANIME', format: 'MOVIE', n: 2, label: '剧场版' },
          ]
        : cat === 'manga' ? [{ type: 'MANGA', format: 'MANGA', n: 14, label: '漫画' }]
        : cat === 'novel' ? [{ type: 'MANGA', format: 'NOVEL', n: 7, label: '轻小说' }]
        : cat === 'anime' ? [{ type: 'ANIME', format: null, n: 14, label: '动画' }]
        : cat === 'movie' ? [{ type: 'ANIME', format: 'MOVIE', n: 6, label: '剧场版' }]
        : []; // game / music 走 iTunes RSS，不查 AniList

      // 中国古典小说榜单：完全本地中文内容，四个 section 轮换不同起点，不跳外链。
      if (cat === 'classic') {
        const local = zhPackCategoryItems('classic', '');
        const sections = lists.map((lst, i) => {
          const rotated = [...local.slice(i % local.length), ...local.slice(0, i % local.length)];
          return { key: lst.key, label: lst.label, results: rotated.slice(0, 14) };
        });
        return res.json({ sections, results: sections[0]?.results || [], source: '内置中文内容包 · 中国古典小说', mixed: false });
      }

      // game / music 榜单：4 个榜单各用不同真实榜单，不再同一批数据重复。
      // 游戏＝免费/畅销/付费/新游；音乐＝专辑/热门单曲/MV/新歌。
      if (cat === 'game' || cat === 'music') {
        // 中国区 App Store 榜单可用；中国区 Apple Music RSS 无数据，音乐改美国区（专辑/单曲/MV 榜）
        const chartByKey = cat === 'game'
          ? { trending: 'topfreeapplications', popular: 'topgrossingapplications', top: 'toppaidapplications', new: 'newapplications' }
          : { trending: 'topalbums', popular: 'topsongs', top: 'topmusicvideos', new: 'topsongs' };
        const country = cat === 'game' ? 'cn' : 'us';
        const fetched = await Promise.all(lists.map((lst) =>
          itunesRssTrending(cat, 30, { chart: chartByKey[lst.key], country }).catch(() => [])));
        // 游戏「新游榜」中文质量差：另取一份免费榜，用靠后一段作为「最新作品」，保证中文 App 且与其他榜错开
        const gameFreeFallback = cat === 'game'
          ? await itunesRssTrending('game', 28, { chart: 'topfreeapplications', country: 'cn' }).catch(() => []) : [];
        const sections = lists.map((lst, i) => {
          let rows = fetched[i] || [];
          if (cat === 'game' && lst.key === 'new') rows = gameFreeFallback.slice(14, 28);
          else if (cat === 'music' && lst.key === 'new') rows = rows.slice(14, 28); // 共用单曲榜取靠后段错开
          const local = zhPackCategoryItems(cat, '');
          const offset = local.length ? i % local.length : 0;
          rows = dedupeByTitle([...local.slice(offset), ...local.slice(0, offset), ...rows]).slice(0, 14)
            .map((it, idx) => ({
              ...it,
              rankings: [{ name: it.rankings?.[0]?.name || (cat === 'game' ? 'App Store 游戏榜' : 'Apple Music 榜'), rank: idx + 1 }],
            }));
          return { key: lst.key, label: lst.label, results: rows };
        });
        return res.json({ sections, results: sections[0]?.results || [], source: cat === 'game' ? 'App Store 中国区正版榜单' : 'Apple Music 正版榜单', mixed: false });
      }
      // 影视榜单：四个 section 用各自不同的真实片单（正在热播=热门电影 / 人气最高=热门剧集 /
      // 评分最高=豆瓣高分电影 / 最新作品=最新电影）+ AniList 动画剧场版穿插，不再四个标签共用同一批数据。
      if (cat === 'movie') {
        const tagsByKey = { trending: '热门', popular: '热门', top: '豆瓣高分', new: '最新' };
        const kindsByKey = { trending: 'movie', popular: 'tv', top: 'movie', new: 'movie' };
        const animeSort = {
          trending: 'TRENDING_DESC', popular: 'POPULARITY_DESC', top: 'SCORE_DESC', new: 'START_DATE_DESC',
        };
        const sections = await Promise.all(lists.map(async (lst) => {
          const tag = tagsByKey[lst.key] || '热门';
          const kind = kindsByKey[lst.key] || 'movie';
          const [films, anm] = await Promise.allSettled([
            doubanMovieTrending(kind, 'recommend', 12, tag),
            anilistRequest(`query{Page(page:1,perPage:5){media(type:ANIME,format:MOVIE,sort:${animeSort[lst.key] || 'TRENDING_DESC'},isAdult:false){${MEDIA_FIELDS}}}}`, {})
              .then((j) => ((j?.data?.Page?.media) || []).map(normalizeMedia).filter(Boolean)).catch(() => []),
          ]);
          const f = films.status === 'fulfilled' ? films.value : [];
          const a = anm.status === 'fulfilled' ? anm.value : [];
          // 真人影视为主，剧场版动画穿插 1-2 部，保证各 section 题材不同
          const out = [];
          const maxLen = Math.max(f.length, a.length);
          for (let i = 0; i < maxLen; i += 1) {
            if (f[i]) out.push({ ...f[i], subCategory: f[i].subCategory || 'movie' });
            if ((lst.key === 'top' || lst.key === 'new') && i < 2 && a[i]) out.push({ ...a[i], subCategory: 'anime-movie' });
          }
          const local = zhPackCategoryItems('movie', '');
          const merged = dedupeByTitle([...local.slice(0, 4), ...out]).slice(0, 14);
          return { key: lst.key, label: lst.label, results: merged };
        }));
        return res.json({ sections, results: sections[0]?.results || [], source: '内置中文内容包 + 豆瓣电影（多榜单）+ AniList 剧场版', mixed: true });
      }

      const sections = await Promise.all(lists.map(async (lst) => {
        const groups = await Promise.all(mix.map(async (g) => {
          try {
            const formatClause = g.format ? `,format:${g.format}` : '';
            const query = `query($type: MediaType){Page(page:1,perPage:${g.n}){media(type:$type${formatClause},sort:${lst.sort},isAdult:false){${MEDIA_FIELDS}}}}`;
            const j = await anilistRequest(query, { type: g.type });
            return ((j?.data?.Page?.media) || []).map(normalizeMedia).filter(Boolean)
              .map((m) => ({ ...m, subCategory: m.category === 'novel' ? 'lightnovel' : m.subCategory || m.category }));
          } catch { return []; }
        }));
        // 小说品类/全部：加入豆瓣中文小说榜（一般小说 / 网文 / 实体书），不再只有日系轻小说
        if (hasNovel) {
          try {
            const rows = await doubanBookTrending(lst.douban, cat === 'novel' ? 7 : 3);
            const books = rows.map((x) => normalizeDoubanTrendItem(x, lst.label)).filter(Boolean);
            if (books.length) groups.push(books);
          } catch { /* 豆瓣失败不影响轻小说榜单 */ }
        }
        // 「全部」额外混入真人影视榜，确保影视品类真实出现
        if (cat === 'all') {
          try {
            const films = await doubanMovieTrending('movie', lst.key === 'top' ? 'recommend' : 'recommend', 3);
            const movieItems = films.map((x) => ({ ...x, subCategory: 'movie' }));
            if (movieItems.length) groups.push(movieItems);
          } catch { /* 影视失败不影响其它榜单 */ }
        }
        // 动画 / 全部：混入哔哩哔哩中文番剧榜（中文标题 + 中文标签），补上中文网站来源。
        // 各榜单用不同 order + page，避免四个 section 显示同一批条目。
        if (cat === 'anime' || cat === 'all') {
          try {
            // B站 order: 3=热度 2=评分 1=最新 0=综合 4=播放 5=追更
            const biliCfg = {
              trending: { order: 3, page: 1 }, popular: { order: 4, page: 2 },
              top: { order: 2, page: 1 }, new: { order: 1, page: 2 },
            }[lst.key] || { order: 3, page: 1 };
            const rows = await biliTrending(biliCfg.order, -1, -1, cat === 'all' ? 4 : 5, biliCfg.page);
            if (rows.length) groups.push(rows);
          } catch { /* 中文源失败不影响其它榜单 */ }
        }
        // 「全部」混入本地中文影视/游戏/音乐/古典小说，四个榜单各自错开，确保品类齐全
        if (cat === 'all') {
          for (const lc of ['classic', 'movie', 'game', 'music']) {
            const local = zhPackCategoryItems(lc, '');
            if (!local.length) continue;
            const idx = lists.findIndex((x) => x.key === lst.key);
            const offset = idx % local.length;
            groups.push([...local.slice(offset), ...local.slice(0, offset)].slice(0, 3));
          }
        }
        // 交错混合，避免同一品类扎堆
        const maxLen = Math.max(0, ...groups.map((g) => g.length));
        const out = [];
        for (let idx = 0; idx < maxLen; idx += 1) {
          for (const g of groups) if (g[idx]) out.push(g[idx]);
        }
        return { key: lst.key, label: lst.label, results: out.slice(0, 14) };
      }));
      // 后台预热未翻译条目的中文译名（不阻塞本次响应，缓存后前端即中文）
      warmTranslateBackground(sections.flatMap((s) => s.results || []));
      res.json({ sections, results: sections[0]?.results || [], source: hasNovel ? 'AniList + 豆瓣读书 + 豆瓣电影 多源聚合' : 'AniList 多品类多榜单聚合', mixed: cat === 'all' });
    } catch (err) {
      res.status(502).json({ error: err?.message || '获取排行失败' });
    }
  });

  /* ACGN 多源资料库查询：?category=视觉小说&q=关键词
     返回持久化资料库 data/acgn-library.json 的档案（已过滤合规正版链接）。 */
  router.get('/library', async (req, res) => {
    try {
      const category = String(req.query.category || '').trim();
      const q = String(req.query.q || '').trim();
      const lib = loadVndbCatalog();
      const rows = queryLibrary({ category, q });
      res.json({
        archives: rows,
        total: rows.length,
        stats: lib.stats,
        generatedAt: lib.generatedAt,
        categories: [...new Set(lib.archives.map((r) => r.品类))],
        source: 'ACGN 多源资料库（中文优先 · 可达源真实采集）',
      });
    } catch (err) {
      res.status(502).json({ error: err?.message || '资料库查询失败' });
    }
  });

  /* 封面代理：豆瓣图片有防盗链，浏览器直连会被 418。服务端带 Referer 转发。
     白名单只放行已知图片域名，避免被当成任意 URL 代理。 */
  router.get('/cover', async (req, res) => {
    const url = String(req.query.u || '');
    let u;
    try { u = new URL(url); } catch { return res.status(400).end('bad url'); }
    const host = u.hostname.toLowerCase();
    const allowed = /(\.doubanio\.com|\.douban\.com|s4-anilist-cdn\.com|anilist\.co|appleusercontent\.com|mzstatic\.com)$/.test(host);
    if (!allowed || !/^https:$/.test(u.protocol)) return res.status(403).end('host not allowed');
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 12000);
      const headers = { 'User-Agent': UA_DEFAULT };
      if (host.includes('douban')) headers.Referer = 'https://book.douban.com/';
      let r = await fetch(url, { headers, signal: ac.signal, redirect: 'follow' });
      clearTimeout(timer);
      if (!r.ok) return res.status(502).end('upstream ' + r.status);
      const ct = r.headers.get('content-type') || 'image/jpeg';
      const buf = Buffer.from(await r.arrayBuffer());
      res.setHeader('Content-Type', ct.startsWith('image/') ? ct : 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buf);
    } catch { return res.status(502).end('fetch failed'); }
  });

  app.use('/api/unisearch', router);
}
