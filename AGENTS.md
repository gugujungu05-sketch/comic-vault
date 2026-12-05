# ComicVault 项目约定

## 线上发布（用户明确要求：以后每次修改都同步更新线上链接）

**用户已授权常规代码更新后自动同步线上，无需每次单独询问。** 每次改完代码、本地验证通过后，必须同步以下两个线上入口，缺一不可：

1. **后端应用（固定后端 + 网站同源入口）** —— 覆盖线上链接内容：
   ```bash
   node /root/.codebuddy/skills/sites/scripts/publish.js --dir /workspace/comic-vault --port 8787
   ```
   - 固定后端地址：<https://a3375579f1d0038dc.app.workbuddy.host/?sharecode=HDZTNNHTBW>
   - 发布后必须 curl 验证：接口 `HTTP 200` + 详情接口 `Cache-Control: no-store` 生效。

2. **GitHub Pages 前端** —— 改了前端或 SW 时必做：
   ```bash
   cd /workspace/comic-vault && git add -A && git commit -m "..."
   GH_TOKEN=$(gh auth token) python3 scripts/api-push.py
   # 等待 workflow 部署完成：gh run watch <id> --exit-status
   # 验证线上资源 hash 与 dist/index.html 一致
   ```
   - 网站地址：<https://gugujungu05-sketch.github.io/comic-vault/>
   - 若只改了前端资源，需把 `dist/assets` 同步到 `dist-pages/assets`、`dist/index.html`→`dist-pages/index.html`、`dist/sw.js`→`dist-pages/sw.js`，再推送。

**仍需单独确认的例外**（不属于"常规更新"）：下线应用、更换/删除线上链接、清理线上数据等破坏性操作。

## 三端一致性（每次同步前必查）

- 改 `server/*.js` → 同步到 `desktop/host/server/*.js`
- 改 `desktop/app/*` → 同步到 `mobile/build/assets/app/*`
- 前端 `npm run build` 后同步 `dist-pages/`
- SW 版本改动要同时更新 `public/sw.js` 与 `dist/`、`dist-pages/` 的 `sw.js`

## 关键修复（不要回退）

- **AI 翻译用 Venera 式「识别+翻译分离」架构（`server/translate.js`，2026-12-04 实测）**：
  旧版把整页丢给 thinking 模型 `glm-5.3-flash` 端到端看图翻译——真实漫画页思考链吃掉全部 max_tokens，
  `content` 为空、耗时 70~150s 超过 120s 超时 = 用户说的「AI 翻译不能用」。修复：
  1. 视觉识别用 `glm-4.6v` + `thinking:{type:'disabled'}` + `detail:'low'` + 图片缩到 760px/jpeg76
     （实测 13~16s，文字框定位准、竖排识别正确）；
  2. 原文批量交纯文本模型 `glm-4.5-air`（1~6s）翻译，术语表 `terms` + 可编辑 `translatePrompt` 保证名词一致；
  3. `extractJson` 只取括号配平的第一个 JSON 对象（模型偶尔把 JSON 输出两遍）；
  4. 非 thinking 的 glm-4v-flash/glm-4v-plus 坐标是编造的（挤角落/均匀网格），绝不能用作识别模型。
  配置字段：`decoupled`（默认 true）、`textModel`、`sourceLang`、`terms`、`translatePrompt`。
  实测：书架 odaroku 34s/18 框、在线生肉页 14 框，均 HTTP 200。

- **角色资料结构化补全（`scripts/enrich_characters.py`，2026-12-05）**：中文包角色新增字段
  `short`（常用简称，单独一栏显示）、`aliasStd`（圈内通用译名）、`birthday/bloodType/age`（AniList 真实字段，
  普通作品走 GraphQL `dateOfBirth/bloodType/age/gender`）、`animal`（动物塑）、`group`（团体如 VITC）、
  `roleDetail`、`followUp`（后续登场）。出道死补 VITC 团 5 人（清丽/彩律/信旿/朱丹/비한）。
  生日等无可靠来源时留空，绝不编造。改角色数据须同时跑 data/ 与 server/ 两份 json。
- **检索标签搜索/屏蔽修复（2026-12-05）**：`blockedTags.UNISEARCH_SCOPE` 统一检索屏蔽 scope；
  点详情中文标签搜同类走 `api.search(..., tags:[tag])`，后端 `tagsToGenres()` 把中文标签映射到 AniList genre；
  关联作品不再继承主作标签（`universal-search.js` 的 `tags: r.tags || []`）。
- **AI 翻译补全（2026-12-05）**：译文按 `章id::origIdx` 隔离并存 localStorage（切章不串台）；
  修复「只翻第一页」——连续跨章滚动模式用视口 `data-ci/data-pi` 定位当前页，不再恒取首页；
  阅读器加「翻本页 / 预翻译本章 / 原文-译文切换」；艺术字识别扩展 `DETECT_PROMPT`（stroke/italic/glow/effect），
  inpaint 区分纯色气泡与纹理背景（中位色 vs 镜像纹理），render 支持描边自适应/发光/倾斜/重描边特效字。
  `PROMPT_VERSION=v3-artstyle`（改渲染样式要升版本号让缓存失效）。
- **在线源账号书架同步 + 追更（2026-12-05）**：书源可选 `account.shelf()` 钩子（拷贝漫画/漫蛙已实现），
  后端 `jsSyncShelf()` + `GET /api/sources/:id/sync-shelf`；前端书架新增「站点同步」视图（remote_ 前缀隔离）。
  追更走已有 `/api/subscriptions` 后端（`server/updates.js`），React 详情页加「追更上新」按钮 + 订阅管理弹窗。
  客观限制：仅部分源开放书架接口，需真实第三方账号，cookie 失效/站点改版会失败。
- **角色动效主题化（2026-12-05）**：角色弹窗按作品 motif 切换完全不同的视觉语言与入场动画，不再是通用缩放：
  `ghost-office`=档案袋（撕封入场/横线纸/机密印章/CASE FILE/条形码）、`idol-stage`=舞台（幕布升起/聚光灯/荧光棒海/霓虹LIVE）、
  `magical-girl`=魔法结界（魔法阵/黄丝带/星光，巴麻美 `data-mami` 触发符号化"断"闪白，无血腥）。
  场景层 `.char-scene` 在 React 的 `SearchPage.tsx` 与桌面/移动 `app.js` 三端一致，CSS 在 `styles.css` 与 `app.css` 同步。
  关键坑：`.char-detail > *` 的 z-index/position 规则必须用 `:not(.char-scene)` 排除场景层，否则场景被压到内容下/定位错乱；
  档案纸是浅色，需强制 `.motif-ghost-office .char-desc-lines p` 等正文 `color:#23282c !important`，否则跟随浅色主题变量看不清。
  `motifClass()` 白名单需含 `magical-girl` 才会生效。
- **本地中文包（2026-12-05）**：新增《魔法少女小圆》（`scripts/add_madoka.py`，8 角色含巴麻美，AniList 真实图片 base64，
  motif=magical-girl）；`scripts/enrich_birthdays_from_anilist.py` 批量补真实生日/血型/年龄（补中 128 人，清理 13 条模糊误匹配）。
  译名纠偏：宣雅炫是圈内通用译名（manhwaindex 官方），主名必须是宣雅炫，孙雅贤只是又译；出道死角色补至 14 人（含车尤金/柳清佑/申在贤）。

- 所有 `/api/` 响应强制 `no-store, no-cache, must-revalidate` + `Pragma: no-cache` + `Expires: 0`，移除 ETag（`server/index.js` 全局中间件）。
  根因：详情接口曾只返回 ETag 无 Cache-Control，浏览器缓存了修复前《怪谈上班》串台海贼王的旧响应，后端改好后用户仍一直命中旧缓存。
- Service Worker 中 `/api/` 永不缓存（`public/sw.js`）。

## 用户核心诉求

- 全站中文优先、真实数据、不实时翻译、不跳外链、不破图
- 网页 / 桌面 / APK 三端一致
- 检索分漫画/轻小说/小说/动画/影视/游戏/音乐，按《怪谈上班》规格做全
- 每本书详情页显示原网站真实题材标签（剔除作者/时间/状态/书名等元数据），可多选、可屏蔽、可搜同类
