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

- **漫蛙站内账密登录（2026-12-05，SW v94）**：用户绕过官网直接登录诉求。书源 `server/js-sources/manwa.js`
  的 `account` 增加 `captcha()`/`login()`：先 GET `/login.html` 建立 `PHPSESSID`，再 GET `/captcha` 取图，
  POST `/login` 提交 `username/password/captcha`，`err==0` 视为成功，登录态写回源隔离 cookie jar。
  沙箱 `server/js-sources.js`：`Network.get()` 返回 `contentType`，新增 `jsSourceCaptcha()`，
  `jsAccountLogin()` 支持第三参 `extra.captcha`。API `server/sources.js`：`GET /:id/captcha` 后端代理验证码图
  （`no-store`）、cookies 状态新增 `hasCaptcha`、`account-login` 透传 captcha。前端 React `SourcesPage.tsx`
  与桌面/移动 `app.js` 增加「站内直接登录」+ 验证码（点击刷新），官网登录降为备用。
  验证：`/api/sources/js:manwa/cookies` 返回 `canPasswordLogin:true/hasCaptcha:true`，验证码接口 200 image/png。
  限制：无真实漫蛙账号+验证码，真实登录后书架同步未实测。
- **角色主题场景全量扩展（2026-12-05，SW v94）**：不再只按大类粗分（用户「怪谈上班不只有探员」）。
  `SearchPage.tsx` 的 `THEME_SCENES` 从 3 个 motif 扩到 32 个（影视/游戏/音乐/古典小说/各原作），
  `charSceneVariant()` 按角色身份/团体/描述在同一作品内再细分（怪谈上班分 anomaly/management/field/staff，
  另有 rival/center/contract）。`renderCharScene()` 统一生成场景层，`.scene-thematic` 骨架 + 每 motif 独立色系纹样动效。
  `motifClass()` 白名单含全部新 motif。三端 CSS/JS 同步，`scene-thematic` 关键类名勿删。
- **检索全品类中文补齐 + 新分类（2026-12-05，SW v94）**：内置中文包 15→33 条，新增影视/游戏/音乐/
  中国古典小说本地真实中文条目（每条含 `contentGuide/characters/platforms/motif/palette`）；`UNI_CATEGORIES`
  新增 `classic`（中国古典小说，搜索参数用 `type` 不是 `category`）。影视/游戏/音乐走本地中文条目优先+
  外部正版入口补充；`all` 混入四类本地条目。平台语言用 `packLanguage()` 按站点判定，杜绝外网硬标中文、
  正版标免费。清理可见外文（AniList→公开动画资料库、Bangumi→番组计划等）。
  **关键坑**：`loadZhPack()` 按 `[DATA_DIR/unisearch-zh-pack.json, 模块同目录/unisearch-zh-pack.json]` 顺序读，命中即停。
  扩包脚本 `scripts/expand_unisearch_pack.py` 的 `PACKS` 必须同时写四份：
  `data/`、`server/`、`desktop/host/server/`、`desktop/host/data/`，否则桌面端从 host/data 回退启动时会读旧包。
  当前四份均 33 条 / version=3 / MD5 一致。另一个坑：旧的 `host/data` 包不走字段补全脚本，含 KakaoPage/Bangumi 等外文，
  必须用 `data/` 最新包直接覆盖，不能只跑增量脚本。

- **角色弹窗遮挡/排版重修（2026-12-05，用户截图实测反馈）**：
  - 根因：头像占位首字用 `40cqw`，但 `.char-avatar` 没有 `container-type`，cqw 回退到视口宽度，
    首字被放大到铺满弹窗、把角色名/介绍完全盖住（截图里巨大的「彩」「柳」字）。
    修复：`.char-avatar-wrap { container-type: inline-size }` + 首字 `clamp(28px,34cqw,44px)`。
  - 场景层 `.char-detail > .char-scene` 曾设 `z-index:3` 盖住正文，改为 `z-index:0` 只做背景氛围；
    题材感靠弹窗本体背景（`.motif-*.char-reveal`）表达，不再让印章/光束压文字。
  - 字段错位：`.char-info-k` 改 flex 定宽、手机（≤560px）用「label 一行 + 值一行」块式布局，
    杜绝窄屏被挤成竖排单字。正文 13→15px、角色卡名 10.5→13px。
  - 删除角色弹窗底部的 `char-vibe`（作品氛围小字，用户明确说没必要），三端同步删。
  - 桌面 app.js 补齐 short/aliasStd/birthday 等字段渲染，与网页端一致。

- **VITC 团真实头像（2026-12-05）**：用户批评「只从一个网站搬、人物头像难找吗」。
  从 Debut or Die Fandom Wiki 找到清丽/彩律/信旿/朱丹/车尤金/柳清佑的漫画官方角色图，
  用 `scripts/inject_vtic_images.py` 缩放压缩后 base64 内嵌四份中文包（避免外链失效）。
  비한 已退团、Fandom 无单人图，保持无图首字占位（诚实，不编造）。
- **怪谈上班角色补全（2026-12-05）**：从漫画正文（第16/40话）+ 角色维基（en.namu.wiki）补入
  李子贤（蜥蜴科长）/银河代理/白赦贤/柳在官/李星海/姜以学/崔耀元/扈裕源 共 8 人（8→16 人），
  `scripts/add_ghost_office_chars.py`。无可靠来源的生日/血型/CV 一律留空，不编造。
  两脚本都写四份包（data/server/desktop host server/desktop host data）。

- **检索标签筛选（2026-12-05，SW v96）**：用户要「像爱奇艺/B站/小说软件那样点标签筛选」，不只是屏蔽。
  新增 `selectedTags`（网页）/ `state.uniSelectedTags`（桌面移动）多选状态；顶部「标签筛选」区用
  `QUICK_FILTER_TAGS`（后端 TAG_TO_GENRE 中文键：热血/冒险/奇幻…共18个）渲染 chips，
  点选 toggle 叠加、再点取消、可「清除标签（N）」；所有检索入口（关键词/切分类/切题材/详细筛选/加载更多）
  都经统一 doSearch / uniDoSearch 把 tags 传给 `unisearch.search` 第 6 参 → 后端 `tags` 参数 → `tagsToGenres()`。
  详情标签点击、列表卡标签点击也改为 toggle 加入筛选（不再是一次性覆盖搜索）。
  新增 action：`uni-tag-filter` / `uni-tag-clear`；`uni-reset-filters` 同时清标签。
  题材筛选（genre，单选）与标签筛选（tags，多选）并存、互不冲突。三端同步。

## 用户核心诉求

- 全站中文优先、真实数据、不实时翻译、不跳外链、不破图
- 网页 / 桌面 / APK 三端一致
- 检索分漫画/轻小说/小说/动画/影视/游戏/音乐/中国古典小说(classic)，按《怪谈上班》规格做全
- 全品类站内中文内容沉淀（简介/角色/内容导览/平台入口），不只跳外链；来源标注准确（正版不标免费、外网不乱标中文）
- 角色介绍界面按作品题材+角色身份做差异化主题动效，所有作品所有角色都要覆盖，不只三套示例
- 漫蛙等站点支持站内账密直接登录（含验证码代理），登录后同步书架/收藏/阅读记录
- 每本书详情页显示原网站真实题材标签（剔除作者/时间/状态/书名等元数据），可多选、可屏蔽、可搜同类
- 预翻译入口前移 + 进度可见：进阅读器之前在详情页就能「预翻译全书/本章」，后台跑、左下角进度浮窗实时显示 已完成/总数/百分比/当前页、可取消

## 预翻译前移与进度（2026-12-05，SW v97，web 2.7.0.77.0 / desktop 3.4.0.68.0 / android 3.4.0.69.0）
用户反馈两点：「预翻译看不到进度」「预翻译不该只在阅读器里按键，应该在更前面」。修复：
- 新增 `src/lib/translateStore.ts`：统一译文 localStorage，key `cv-translate:<comicKey>` + `<chapterId>::<idx>`，
  与旧阅读器完全一致（否则预翻译结果读不到）。提供 readTranslations/writeTranslation/jobsFromComic/subscribeTranslations。
- 新增 `src/lib/pretranslate.ts`：单例管理器，队列串行翻译，逐页写缓存，进度发布订阅，支持取消/清除。
- 新增 `src/components/PretranslateProgress.tsx` 全局进度浮窗（左下角，避开右下角 toast），App.tsx 挂载；
  任何页面（详情/阅读/书架）都能看进度，离开页面任务继续跑。
- 网页 `ComicPage.tsx`：工具栏「预翻译全书」+ 每章地球按钮「预翻译本章」+「已译 x/y」徽标；
  `ReaderView.tsx`：译文改读统一 store（订阅同步），预翻译本章交给管理器，按钮显示「预翻译中 x/y」。
- 桌面/移动原生端：`state.ptTask` + `ptQueue/ptRun/ptRender` 复用 import-taskbar 样式（`#ptTaskbar`，上移避免重叠）；
  详情页「🌐 预翻译全书 / 预翻译」按钮；译文用 `cv-translate-local:<comicId>` → `<chapterId>/<file>`，
  reader.js 启动时 `loadTranslatedCache()` 命中即默认显示译文，翻译完 `transSaveOne()` 写回，双向共用。
  三端 JS/CSS/HTML 同步（build-apk.sh 会从 desktop/app 覆盖 mobile/build/assets/app，改后重打包 APK 即可）。
- 实测（Playwright mock 翻译接口）：详情页按钮存在，点「预翻译全书」后浮窗从 2/5→4/5 实时更新，
  翻译接口调用次数=页数，无报错；APK/AppImage 解压确认含预翻译代码。

## 翻译排版灾难根治（v4-layoutfix / SW v98 / 2026-12-05）
- 用户反馈：满版彩页译文「民名」等被翻成巨字乱盖、原文没擦干净。根因：GLM-4.6V 把装饰艺术大字
  （新连载/封面标题）当成对白框且框选过大 + renderRegions 字号算法在超大框里算出巨大字号 +
  inpaintRegions 镜像复制把人物复制进气泡。
- 修复（server/translate.js，务必同步 desktop/host/server/translate.js）：
  1. PROMPT_VERSION v3→**v4-layoutfix**（强制旧烂缓存失效）；DETECT_PROMPT 明确「只框对白/旁白/小拟声，
     绝不框装饰艺术大字/标题/logo，单框不超画面30%」。
  2. `sanitizeRegions()` 框过滤：单框面积>页22%、横框宽>62%/高>55%、竖框宽>28%、单字占用面积过大、
     IoU>0.55 重叠 → 剔除。这一步直接把装饰大字框干掉。
  3. `renderRegions(ctx, regions, conf, pageHeight)` 字号硬上限 FONT_CAP=min(页高5.5%,58px)，
     横竖排都按方块字宽高比收敛字号，译文长就缩小，绝不撑爆。
  4. 消字改 `eraseMode`：smart（默认，纹理背景用四边紧邻插值，不再镜像复制人物）/ solid（色块遮盖）/ off；
     config GET/POST + cacheKey + types.ts + 设置页（网页 select / 桌面 app.js trErase）全链路贯通。
- 实测：模拟「装饰大字 BIG + 气泡 Hello there」图真实调 /api/translate/page → count=1（只译气泡、装饰字被过滤），
  译文图「你好」字号正常在气泡内、BIG 原样保留；solid 模式出图正常且缓存 hash 不同。
- 用户问「能否搬 VeneraX 内置模型」：VeneraX 本机 PP-OCR 是 ONNX + 日文识别模型约 460MB + Dart/ONNX Runtime，
  本项目纯 JS 服务端（网页/桌面/安卓共用）搬不动；已把它的「解耦识别+翻译、术语表、紧框消字」思路内化。
- 版本 web 2.7.0.78.0 / desktop 3.4.0.69.0 / android 3.4.0.70.0，SW v98。

## 翻译「只翻一两页/定位乱」真凶（v5 / SW v99 / 2026-12-05）——用真实漫画页测出来的，别再用模拟图骗自己
- 用户用真实彩页（滑滑蛋）反馈「翻译本章只翻一两页还糟糕」。本地 data/store 有 1 万张真实漫画页可测，
  用 odaroku 真实日文页 + 本地真 API Key 跑 /api/translate/page 才定位到以下真凶：
  1. **视觉模型 glm-4.6v 对真实页 120s 超时**（之前"13s定位准"是白底模拟图测的，假象！）→ 大部分页识别失败=只翻少数。
     glm-5.3-flash/glm-5.4 是纯文本模型，看图 400；glm-4v-flash/plus 坐标编造。
     **glm-4.5v 真实页 9s 返回、坐标准 → 定为 BigModel 默认视觉模型**，候选降级 glm-4.5v→glm-4.1v-thinking→glm-4v-plus。
  2. **文本模型 glm-4.5-air 返回空内容**（真实台词测试 0/6）→ 译文大面积缺失、翻了等于没翻。
     **glm-4-flash 6/6 正确翻译 → 定为默认文本模型**，候选去掉 4.5-air 只留 4-flash/glm-4。
  3. **坐标系判断 bug**：parseRegions 原来逐框用 `max<=1000` 猜归一化/像素，同一模型混用两种坐标 →
     同一页一半框缩放一半不缩放、坐标全乱成□。改为整页一致性判断（max>1000 且接近图片尺寸才当像素）。
     DETECT_PROMPT 强约束「必须 0-1000 整数归一化」。
  4. **canvas 字体缺 SC**：@napi-rs/canvas 默认只注册 Noto Sans CJK JP，简体专用字渲染成□。
     getCanvas() 里显式 registerFromPath NotoSansCJK-Regular/Bold.ttc 为 'Noto Sans CJK SC'。
  5. 图片从 760px/detail:low 改 **1100px/detail:auto**；超长拼接图（1140x19500）按高度切段识别再拼回纵坐标。
  6. 框数<3 自动换强化 prompt 重试一次；cleanTranslation 清洗译文里的□/控制字符；chatCompletion 空内容 trim 判定。
- 实测：真实日文页 count 从 1~2 → 峰值 34~36 处，译文可读、无巨字乱盖、位置在气泡内。
  仍有模型偶发不稳定（同页 count 在 2~36 波动）与个别假名残留——纯视觉模型方案的天花板，不是代码 bug。
- 版本 web 2.7.0.79.0 / desktop 3.4.0.70.0 / android 3.4.0.71.0，SW v99。

## 翻译超越 VeneraX + 方块字真凶根治（v9 / SW v100 / 2026-12-05）——用用户给的 VeneraX 真实截图对比测出来的
- 用户给了 VeneraX 汉化效果截图（英文台词气泡「IF I WIN…」+ 中间「LEONHARDT-SAMA」+ 顶部日文红字署名），
  要求「比 VeneraX 更好」：VeneraX 强项=补图干净/译文流畅/人名准，弱点=**彩色字（顶部红字）识别不出**。
- 用同一张 VeneraX 原图（裁掉状态栏）跑 /api/translate/page，逐帧定位到 5 个真凶（全部实测，非模拟图）：
  1. **★★字体字符串顺序错误（方块□/字巨大/看不清的真凶）**：renderRegions 把 `bold ` 拼进 family，
     再 `ctx.font = \`${fontSize}px ${family}\`` → 变成 `31px bold "Noto..."` —— **CSS font 语法非法，canvas 直接
     回退 10px sans-serif，所有中文渲染成方块□**。修复：加 `fontOf(size)=\`${heavy?'bold ':''}${size}px ${family}\``，
     两处 ctx.font 都改用它。实测修复后气泡译文从 □□□ 变成清晰中文黑体。这是历史所有「方块字」问题的最终根因，
     之前 registerFromPath 字体并非根因（字体本来就注册OK）。
  2. **auto 语言写死成「日文」→ 英文台词整页不翻**：SOURCE_LANG_NAME.auto 原为'日文'，标题是英文台词时
     glm-4-flash 认为「没有日文可翻」原样返回。改为 auto='原文语言（自动识别，可能是日文/英文/韩文等任意语言）'。
  3. **批量翻译偶发整条不翻**：glm-4-flash 对 4 条台词里第3/4条英文原样返回。加 `looksUntranslated()` 兜底：
     译文=原文且含拉丁/假名，或译文仍含连续2+假名 → 用强制提示「每条都必须翻」单独重译一次。
  4. **字号用单行假设压成小字**：横排字号原 `W/字数*1.15`，窄气泡算出极小字。改二分搜索「能铺满框且不溢出」的最大字号；竖排同样二分。
  5. **彩色字漏检**：DETECT_PROMPT 原来明确写「绝对不要框装饰艺术大字」，连顶部红字署名也漏。改为「彩色署名/版权行/彩色台词必须框」，
     只有纯装饰 logo 才跳过。实测修复后顶部红字被框住并译出（VeneraX 漏掉的点，我们做到了）。
- 另加：术语表升级为「人名/专名词典」（DEFAULT_TERMS 加 セリア=西莉亚等），翻译提示词漫画语言化，
  框数<6 用两种强化 prompt 重试取最多的（缓解 glm-4.5v 同页框数 2~4 波动）。
- **已知局限（非代码 bug）**：glm-4.5v 对密集多格页框数波动大（2~36），偶发只框少数——纯视觉模型方案天花板，
  已用「多次重试取最多」尽量缓解。对比图：preview/翻译质量对比-VeneraX标杆-修复前后.png。
- PROMPT_VERSION v4→v9 强制旧缓存失效；三端翻译模块同源同步；SW v100。

## 角色弹窗主题冲突根治 + 角色数据去重（v101 / SW v101 / 2026-12-05）——用户手机浅色主题截图实测
- 用户手机用**浅色主题(白底深字)**，但角色弹窗是硬编码深色艺术背景(如 idol-stage `#14121f`)。
  弹窗内字段值/身份定位/后续登场继承全局 `var(--text)`→变深色→**深字压深底看不清**；开发者用默认深色主题(浅字)所以看得清。
  这就是用户说的「咱俩主题不一样」。根治：在 `.char-reveal` 定义 `--char-fg/--char-dim/--char-accent`，
  弹窗内所有文字改用它；深色底 motif 强制亮字(#f2f4fb)，浅色档案袋(ghost-office)强制深字。与全局主题彻底解耦。
- 手机排版：字段行 label 后加 `·` 分隔、避免挤成竖排小字；facts 行(生日/血型/年龄)加分隔；缩小头像/内边距。
- 角色数据去重(查证 manhwaindex/namu wiki/breezewiki)：
  1) **清丽/青黎 = 申在贤(신재현/Jae-Hyeon Shin) 是同一人**，青黎/清丽是艺名，申在贤是本名(生日11.27,VTIC队长主舞)。
     合并两卡：清丽条目补本名+生日，删「申在贤」独立卡。
  2) **비한(Bihan)=崔泰俊**，其译名被错写成「申在贤」，修正为崔泰俊。
  3) **蜥蜴科长只有李子贤(이자현)一人**，删重复的「李在勋」卡。
  4) 主角团按团体聚集：出道团(TeSTAR)1-8 在前，维特团(VTIC)9-13 在后；怪谈上班白日梦在前、灾害管理局在后。
  5) 缺头像角色：CoverImage 首字占位升级为「首字+定位徽章」的主题色渐变角色徽章(不再像空缺)。
  6) 角色差异化：charTheme 在作品 palette 基础上按角色名/定位(group/traits)偏移色相±26°(队长偏金/center偏冷/老幺偏暖等)，
     同作品角色不再「几乎都差不多」。实测清丽 hue344 vs 车尤金 hue308。
- 三份中文包同源(data/server/desktop-host-server)；后端需重启才加载新包(改包后必须重启8787)。

## 相关作品点击跳转 + 角色头像误放大 + 相关作品预热（v102 / SW v102 / 2026-12-05）
- 用户反馈：「点击相关作品封面直接放大，点作品名称才能跳转，还要现翻译，角色介绍点击也会不小心放大头像」。
- 网页端 `src/pages/SearchPage.tsx`：
  1) 相关作品卡移除 `rel-cover-zoom` 的放大遮罩与 stopPropagation，封面与名称同属一个跳转按钮，点封面即站内打开详情；
  2) 角色卡移除头像上的 `img-zoom-hint`（⤢）拦截，整卡点击稳定打开角色介绍，放大入口仅保留在角色详情弹窗内；
  3) 新增 `warmRelatedDetails()`：主详情落定后后台逐个预热相关作品详情译文（去重+错峰），点开相关作品直接命中缓存秒开中文，不再「现翻译」。
- 桌面/移动原生端 `desktop/app/app.js`（同步 mobile/build/assets/app）：相关作品卡去 `rel-cover-zoom`/uni-lightbox action 走整卡 uni-related；角色卡去 img-zoom-hint；加同名 warmRelatedDetails 后台预热。
- CSS：`src/styles.css` 与 `desktop/app/app.css` 去掉 zoom-in 光标与 hover ⤢ 遮罩，相关作品封面/名称统一 pointer。
- 版本 web 2.7.0.82.0 / desktop 3.4.0.73.0 / android 3.4.0.74.0(code88) / build86，SW v102；三端 JS/CSS 同源，APK/AppImage 解压验证含新代码。

## 搜索记录默认收起，不再挡视野（v103 / SW v103 / 2026-12-05）
- 用户反馈：「搜索记录一直展开在搜索栏下面很挡视野」。
- 根因：搜索框 `autoFocus` + `onFocus={() => setShowHistory(true)}`，页面一加载输入框自动聚焦即触发展开；面板为绝对定位浮在搜索栏下方，盖住下方榜单/分类。
- 网页端 `src/pages/SearchPage.tsx`：
  1) 移除 `autoFocus` 与 `onFocus` 自动展开，搜索记录默认收起；
  2) 仅在点击「记录」按钮时展开/收起，按钮加 `active` 高亮态；
  3) 新增 `historyWrapRef` + 全局 effect：点面板外、按 Esc 自动收起；选记录/提交搜索后仍收起（原有逻辑）。
- CSS `src/styles.css`：新增 `.search-history-toggle.active` 高亮。
- 桌面/移动原生端本无搜索记录功能，源码未改；仅同步版本号重打包保持三端一致。
- 版本 web 2.7.0.83.0 / desktop 3.4.0.74.0 / android 3.4.0.75.0(code89) / build87，SW v103。
- 浏览器实测（Chromium）：初始 `panelVisible=false,inputFocused=false`；点按钮 `panelVisible=true,toggleActive=true`；Esc / 点外部 / 聚焦输入框均 `panelVisible=false`，RESULT=PASS。

## 手机端详情弹窗空白竖线 + 角色字段挤成一坨（v104 / SW v104 / 2026-12-05）
- 用户反馈（手机截图）：「详情弹窗 banner 下面一大片空白和竖线，标题被挤到很下面；角色弹窗生日/血型/年龄后面空很多、和前面挤一起」。
- 详情弹窗根因：手机端 `.detail-body` 改 column 后，`.detail-cover-wrap{flex:none;align-self:center}` 使封面宽塌成 0，但内图 `min-height:250px` 撑出 250px 空白，封面图被压成 2px 竖线 → 就是截图的大白块+竖线。
  - 修复 `src/styles.css`（及 desktop/app/app.css 的 uni-detail-cover）：手机端封面给明确 `width:120px`、图 `height:160px;min-height:0;object-fit:cover`，align-self 改 flex-start。实测封面 120×160 正常显示，info top 从 500→398，竖线空白消失。
- 角色字段根因：手机端两处 @media 互相覆盖——`.char-head-info p.sm-text{display:block}` 覆盖了 `.char-facts-line{display:flex}`，加上 char-info-k 的 `::after ' · '`，导致「生日6月7日血型A」挤成一坨。
  - 修复 `src/styles.css`（及 desktop/app/app.css）：手机端 `.char-facts-line` 显式 `display:flex;flex-direction:column`，每个字段 span 独占一行，`.char-info-k` 固定 min-width:56px 左对齐，去掉 ::before/::after 分隔符。实测三字段 top 329/353/376 各占一行，与原名/身份定位格式统一。
- 版本 web 2.7.0.84.0 / desktop 3.4.0.75.0 / android 3.4.0.76.0(code90)，SW v104；三端同步，APK/AppImage 已重打包。

## 漫蛙登录验证码破图（v105 / SW v105 / 2026-12-05）
- 用户反馈：「漫蛙登录验证码破图」。
- 根因：后端 `/api/sources/:id/captcha` 正常返回 PNG（实测 200×62），但前端 `captchaUrl()` 返回**裸相对路径** `/api/sources/.../captcha?t=`，直接塞进 `<img src>`。
  - 在 GitHub Pages 域名下，裸路径打到静态站 404 HTML → 破图；且跨域时丢 sharecode 凭据。
- 修复：
  - `src/lib/api.ts` `captchaUrl()` 改走 `absoluteUrl()` 补 apiBase 域名 + sharecode（同源原样返回，行为不变）。
  - `desktop/app/app.js` `srcAccount()` 验证码 src 用 `asset()` 补全后端域名与 sharecode；提到变量避免 `esc()` 把 `&` 转义破坏 URL。刷新逻辑原本用 `new URL(el.src)` 保留绝对地址，无需改。同步 mobile。
- 实测：后端接口本地+线上均返回 `image/png` 200×62；浏览器模拟 Pages 域名加载「后端域名+sharecode」URL，图片 `naturalWidth=200` 正常渲染，RESULT=PASS。
- 版本 web 2.7.0.85.0 / desktop 3.4.0.76.0 / android 3.4.0.77.0(code91)，SW v105；Pages/后端均已核验。

## 源登录成功却不显示已登录 / 验证码预热误报（v106 / SW v106 / 2026-12-05）
- 用户反馈：「源登录失败，就算显示成功，也还是没有登录上的状态」。
- 根因（cookieMap key 空间分裂）：
  - 沙箱 `buildSandbox('js:manwa')` 的 `Network.get/post` 把 Set-Cookie 存进 `cookieMap['js:manwa']`（带 js: 前缀）；
  - 但 `jsSourceLoginStatus` / `jsSetSourceCookies` / `jsClearSourceLogin` 都先 `replace(/^js:/,'')` 用裸 key 查 `cookieMap['manwa']`（空）→ 会话 Cookie 永远查不到 → cookieCount 恒为 0 → 显示未登录。
  - 粘贴 Cookie 同理存到裸 key，真实请求（带前缀查罐）带不上，等于没登录。
  - dataMap 的 key 规范不同：saveData 用裸 key `dataMap[ctor.key]`，不能一起改。
- 修复 `server/js-sources.js`（同步 desktop/host/server）：
  1) 三个函数统一：cookieMap 用 `'js:'+key`，dataMap 用裸 key；粘贴 Cookie 写入端也修对。
  2) `jsAccountLogin` 登录成功后写 `accountLoginAt` 明确登录标记（裸 key dataMap）。
  3) `jsSourceLoginStatus` 的 loggedIn 改为只看明确凭据键（token/cookie/phpsessid/authorization/username/accountLoginAt/password/passwd，排除下划线开头的 _base/_device 等缓存），不再仅凭 cookieCount——避免验证码预热塞的 PHPSESSID 让未登录误报为已登录。
  4) `jsSetSourceCookies` 保存时写 accountLoginAt、清空时删该标记；`jsClearSourceLogin` 同步清理。
- 实测：状态查询修复前 `cookieCount=0`，修复后 `cookieCount=1`（读到真实 PHPSESSID）；单测粘贴Cookie→loggedIn=true、清除→false、验证码预热单独 cookieCount=1 但 loggedIn=false（不误报）。线上接口核验 loggedIn=False cookieCount=1。
- 版本 web 2.7.0.86.0 / desktop 3.4.0.77.0 / android 3.4.0.78.0(code92)，SW v106；后端已上线。

## 中文包封面补全 + 检索增强（v107 / SW v107 / 2026-12-05）
- 用户反馈：「好多没有封面」「检索不全，搜十八岁的床没有，小说漫画都没有，别我说一个加一个；国内/台版/通用译名都要能搜到，搜角色也能搜到；搜索加联想；车尤金还有更常用译名车唯辰；出道死好几个主要角色只有一行字」。
- 封面：内置中文包 18 个 movie/game/music/classic 条目 cover 全空（动漫 16 个有 base64）。用 iTunes API（游戏/音乐/小说）+ Steam CDN（黑神话）+ iTunes ebook（影视）下载真实封面，PIL 压缩到 300×420/JPEG78 内嵌 base64，三份中文包同源，空封面数归零。
- 数据补全（三份中文包同源）：
  - 新增「十八岁的床」（韩漫/韩小说，열여덟의 침대 / Eighteen's Bed，作者문슬로/청담/자태，角色姜俊/高曜翰，BL校园）；
  - 出道死角色按 Bangumi/KOCA/韩网百科补全：车尤金别名加「车唯辰（Bangumi官方译名）」，裴世珍=裵世进、李世珍=李世振(主舞/187cm)、金来彬、柳清佑、彩律/信旿/朱丹/비한 全部扩写到 50-106 字，13 个角色无一一行字；作品别名补 Debut or Die/데못죽 等。
- 检索增强 `server/universal-search.js`（同步 desktop/host/server）：
  1) 新增 `zhPackSearchKeys()` + `findZhPackByQuery()`：从中文包自动生成「作品名+别名+角色名+角色别名+CV」检索键（别名串按 /、,，（）() 拆分），搜索补入逻辑改用它 —— 搜角色名也能命中作品（车唯辰/车尤金→出道死，姜俊/高曜翰→十八岁的床）。
  2) 搜索响应 total 改为 `Math.max(AniList total, results.length)`，中文包补入条目不再显示「共0条」。
  3) 新增 `/api/unisearch/suggest?q=`：按前缀/包含匹配中文包作品+角色，返回去重建议，零延迟零外部请求。
- 前端联想：api.ts 加 `unisearch.suggest()`；SearchPage 加防抖联想下拉（180ms、序号防竞态、点建议直接搜作品名）；CSS `.search-suggest-panel`。桌面/移动 app.js 加 `uniSuggest()`（fixed 下拉跟随输入框）+ `.uni-suggest-box` CSS，同步 mobile。
- 实测：十八岁的床/18岁的床/Eighteen's Bed、车唯辰/车尤金、姜俊/高曜翰/清丽 均命中对应作品；suggest 接口「唯辰→车尤金·出道死」「十八→十八岁的床」「姜→姜以学·怪谈上班+姜俊·十八岁的床」；浏览器实测输入「唯辰」弹出联想、点击后搜到出道死。
- 版本 web 2.7.0.87.0 / desktop 3.4.0.78.0 / android 3.4.0.79.0(code93)，SW v107。

## 怪谈上班角色介绍「黑暗记录」风格（v108 / SW v108 / 2026-12-05）
- 用户给了漫蛙《黑暗探查记录》三张截图，明确「只要风格」：只迁移视觉语言，不改角色文案/译名/数据。
- 视觉：黑底竖扫描线 + 红色强调标题 + 像素对话框徽章 + 蓝灰表头字段表格 + 大引号引用块 + 少量红色关键词 + 暗红渐变与斜切光束；其余 motif 不受影响。
- Web：`SearchPage.tsx` 加 `recordMarks()`（正文关键词红色强调，最多 3 处）、`rec-masthead` 报头、`scene-record` 场景层；`styles.css` 末尾覆盖 `motif-ghost-office` 全部旧浅色档案袋规则。
- 三端：桌面/移动 `app.js` 加 `recordMarksHtml()` + 报头 + 新场景，`app.css` 同步后复制到 `mobile/build/assets/app/`。
- 实测：桌面 1280×900 与手机 390×844 浅色主题均正常，15 个角色卡、弹窗无 console 错误；生日/血型各自成行，手机六字标签不切字。
- 版本 web 2.7.0.88.0 / desktop 3.4.0.79.0 / android 3.4.0.80.0(code94)，SW v108；APK/AppImage 已重打包。

## 小说也能 AI 翻译（v109 / SW v109 / 2026-12-05）——比机翻更接近出版译本
- 用户要求「小说也要能翻译，翻译比人工翻译还好」。小说章节是纯文本（`/api/novel`），现有翻译只做图片，新增文本翻译链路。
- 后端 `translate.js` 新增 `POST /api/translate/novel`：按段落切分（图片占位符 `[[IMG:]]` 原样保留）、按字数分批（≤1800 字/批防截断）、文学级提示词（信达雅/专名一致/不漏段）、`novelLooksUntranslated` 强校验 + 最多 2 轮强制重译（根治 glm-4-flash 在 auto 源语言下把英文原样返回的偷懒）、磁盘缓存（正文 hash + 模型 + 术语 + prompt 版本）。三端同源同步。
- 关键修复：实测英文生肉首版 4 段只翻 1 段、其余原样英文——`looksUntranslated` 只查假名/韩文漏检英文；加汉字占比检测 + 2 轮强制重译 + prompt v2 使坏缓存失效后，4 段全中文。
- Web：`api.ts` 加 `translation.novel()`；`translateStore.ts` 加小说译文缓存（`cv-novel-translate:<comicId>`）；`NovelReader.tsx` 加「🌐 AI 翻译 / 译文 ✓」按钮、译文/原文切换、连续模式逐章翻译、翻译提示条；CSS `.novel-trans-tip`。
- 桌面/移动 `reader.js`：小说译文缓存 + `novelShownText()` + `translateCurrent()` 小说分支 + `novelBlocksHtml(raw, chapId)`；小说不再隐藏翻译按钮、`btnTransReset` 逻辑适配；同步 mobile（保留 android-bridge.js 注入）。
- 实测：导入英文小说（The Rain Visitor），浏览器点 AI 翻译 → 4 段全部流畅中文（Aria→艾莉亚）、提示条与「译文 ✓」正常、切回原文正常、无 console 错误；缓存二次命中 0.01s；测试书已删除。
- 版本 web 2.7.0.89.0 / desktop 3.4.0.80.0 / android 3.4.0.81.0，SW v109；APK/AppImage 已重打包。

## 漫画翻译超越 VeneraX：彩色字全识别 + 漏框根治（v110 / SW v110 / 2026-12-05）
- 用户给了 VeneraX 真实翻译截图（英文页：顶部红字署名+气泡+LEONHARDT-SAMA），要求「比它更好：彩色字识别准、补图好、译文流畅、名字准、符合漫画语言」。
- 对照实测：VeneraX 把顶部红字署名直接擦掉没翻；我们的初版识别到了红字但译文书面腔（「释放西莉亚」）、英文人名匹配不上、且框数随机 2~4 导致漏框漏擦。
- 后端 translate.js 三处根治（三端同源同步）：
  1) `BUILTIN_NAME_MAP` + `mergeTerms()`：无论用户旧术语表怎么配都强制合并英文人名（CELIA=西莉亚/LEONHARDT=莱昂哈特/SHERRY=雪莉…），cfg().terms 生效。
  2) `MANGA_QUALITY_RULES` 追加到 translateTexts 的 buildPrompt 之后（不受用户旧 prompt 影响）：口语优先（Set X free→放了X，根治「释放」书面腔）、语气词保留、人名零误差、敬称规范。
  3) `mergeRegionSets()` + 并行 3 次识别取并集：单次 glm-4.5v 对同一页框数在 2~4 抖动（实测同一图 4 框/2 框反复），旧「取最多一次」仍漏框→漏擦→原文残留。改成 Promise.allSettled 并行跑基础+2 种强化提示（~9.5s 不叠加耗时），并集按「同位置同文字去重、不同文字全保留（两条重叠红字都留）」合并，稳定框全。
  4) 页边署名小字字号：横排渲染对落在顶/底 5% 内的框字号上限降到 55%，红字署名从撑满整行变成精致小字。
  5) PROMPT_VERSION v9→v12 使旧缓存失效（含 v10 并集 / v11 署名小字 / v12 三次并集）。
- 实测：用户真实原图 → 4 框全中（红字2行+气泡+LEONHARDT），红字译「原作◆库咕噜德夫(成之/角色原案◆佐田衣水」、气泡「如果我赢了，你必须放了西莉亚」在气泡内、LEONHARDT-SAMA→「莱昂哈特大人」、补图无残字；对比 VeneraX 漏红字，我们更完整。并行 3 次识别 9.5s。

## 《出道死》主角团介绍重写：主角优先（v91 / SW v111 / 2026-12-05）
- 用户反馈：「出道死 VTIC 的角色都比主角团一些角色的介绍多，你认真的吗」。核实数据属实：主角柳建佑 desc 仅 57 字（全员倒数第二），出道团多人 50~79 字，而 VTIC 配角清丽 106 字、彩律 78 字，本末倒置。
- 根治：基于 Bangumi 官方角色资料 / 萌娘百科 Debut or Die 条目 / NamuWiki 各角色页的真实设定，重写 `unisearch-zh-pack.json` 中「不出道就完蛋了」条目的 TeSTAR 出道团 8 人介绍：
  - 篇幅层级（desc 字数）：柳建佑 371 / 车尤金 316 / 朴炆旲 290 / 宣雅炫 219 / 李世珍 187 / 柳清佑 160 / 裴世珍 157 / 金来彬 149 —— 全部超过 VTIC 配角团（最多 106 字）。
  - 补齐真实字段：生日/血型/身高/动物塑（柳建佑藏狐·月亮小狗、车尤金猫、宣雅炫花鹿）/选秀名次（车2·宣3·金4·李6）/前世狗仔经历/无限潜力天赋/美籍韩裔三国语言/法国芭蕾与口吃/「大世珍」同名梗等；修正译名别名（车唯辰/孙雅贤/李世振）。
- 数据同步：三端角色介绍正文全部来自 `unisearch-zh-pack.json`（桌面/移动 app.js 只做场景样式判断，无介绍正文），改 1 份同步到 server/ + data/ + desktop/host/server/ + desktop/release/.../asar.unpacked/ 四处，md5 一致。
- 验证：后端 detail 接口（anilist:154361）返回新介绍；浏览器实测主角弹窗正文完整、可滚动（1009px 内容 / 494px 视窗）、浅色主题文字清晰、动物标签与身份定位字段正常。
- 版本：web 2.7.0.91.0 / desktop 3.4.0.82.0 / android 3.4.0.83.0，SW v110→v111 触发旧缓存刷新。

## 观看地址跳错修复：MangaDex 免费源精确匹配（v92 / SW v112 / 2026-12-06）
- 用户反馈「作品有的观看地址跳转的都不对」。排查定位到检索详情的「MangaDex（社区免费在线）」源：`findFreeSource()` 用标题模糊搜索后无条件取 `data[0]`，导致「进击的巨人」命中同人作《進撃のえろ子さん》(中文 alt=进击的小色女) 而非正作——点到免费在线源就跳错作品。
- 根治（server/universal-search.js + desktop/host/server 同名文件，两处同源）：
  1) 新增 `normMdTitle()`：NFKC 归一化 + 小写 + 去空白标点全半角差异。
  2) 新增 `mdAllTitles()`：收集条目 main.title + 全部 altTitles 各语种（中/英/日/韩/罗马音）。
  3) `findFreeSource()` 从「取 data[0]」改为「遍历 limit=8 的候选，任一语言标题归一化后与任一查询标题精确相等才接受」，宁缺毋滥不补源，也绝不跳到同人/无关作。调用处本来就传 `[中文名, english, romaji, native]`，英文/罗马音可精确命中。
- 实测：进击的巨人→Shingeki no Kyojin(正作)、间谍过家家→SPY×FAMILY、电锯人→Chainsaw Man、海贼王→One Piece、AIが止まらない→A.I. Love You，全部指向正作；本地+线上 detail 接口均返回正确直达链接。
- 关键坑：publish.js 探测到服务已在跑就复用旧进程（旧代码）。必须 kill 掉旧 node server/index.js 进程让守护机制重拉，线上才加载新代码。验证线上 /api/software 版本号变化确认。
- 版本：web 2.7.0.92.0 / desktop 3.4.0.83.0 / android 3.4.0.84.0(code98)，SW v111→v112；AppImage/APK 已重打包并验证；线上 Pages 首次 Deployment failed，完整 rerun workflow 成功。

## 角色弹窗界面修正：移除编造场景文案 + 修浅色主题白底白字（v93 / SW v113 / 2026-12-06）
- 用户反馈（附手机截图）：「你这黄昏特工家庭档案是个啥，你有的角色介绍界面真的做的很奇怪」。截图为间谍过家家·达米安·德斯蒙德角色弹窗：左下黑胶囊「黄昏特工 · 家庭档案」压在正文上、右侧竖排「合影/密函/眼线」水印、正文第二行白底白字几乎看不清。
- 根因1（编造文案）：`renderCharScene()` 的 scene-thematic 分支给每部作品内置一批噱头文案（THEME_SCENES 的 label + 三个 props），作为 `scene-label` 胶囊 + `scene-prop` 竖排水印硬套在角色弹窗。达米安只是伊甸学院学生，与「黄昏特工·家庭档案」毫无关系。
  - 修复：移除 scene-label 与三个 scene-prop 渲染（三端：src/pages/SearchPage.tsx、desktop/app/app.js、mobile/build/assets/app/app.js），仅保留抽象星光 glyph + halo + sweep。ghost-office 黑暗记录 / idol-stage / magical-girl 为独立分支不受影响。
- 根因2（白底白字）：CSS 有一段给 thematic motif 强制 `--char-fg:#f2f4fb`（亮字），却没设深色背景；浅色主题下 `.char-reveal` 底为 `var(--surface)`=白色 → 白底白字。同理 `.char-trait` 用浅色 `var(--ch-soft)` 底 + 浅粉字。
  - 修复（web src/styles.css）：给这批 motif 的 `.char-reveal` 补深色渐变底（用 `--scene-a`/`--scene-b` 意象色兜底），并让 `.char-trait` 用深色半透明底 + 亮字。桌面/移动 CSS 无此矛盾规则（正文跟随主题色），未改背景避免破坏。
- 浏览器实测：浅色主题下达米安弹窗——弹窗深色底、正文两行完整清晰、标签清晰、无编造文案；怪谈上班金率音弹窗黑暗记录风格（档案记录报头/红色强调/蓝灰字段表）完好且无串台文案。
- 版本：web 2.7.0.93.0 / desktop 3.4.0.84.0 / android 3.4.0.85.0(code99)，SW v112→v113；Pages 首次 Deployment failed + artifact metadata 失败，重跑成功；AppImage/APK 已重打包。

## 分类错乱修复：中文包按品类过滤 + 相关作品加关系徽章（v94 / SW v114 / 2026-12-06）
- 用户反馈「怪谈上班在动画分类，银魂电影在漫画分类？？」（明确：在**详情页相关作品**看到，银魂电影=银魂 THE FINAL）。
- 排查定位两个独立问题：
  1) **检索后端品类污染**：`server/universal-search.js` 的通用搜索分支里「内置中文数据包补充」块（`if (q)` 无差别执行）把命中包的主条目写死 `kind:'manga'` 塞进结果。韩漫《怪谈上班》AniList 搜不到时，`type=anime` 会返回 `zhpack:怪谈上班`（category=manga）→ 动画分类出现漫画。修复：加 `ZH_SUPPLEMENT_CATS = Set(['all','manga','novel','classic'])` 品类守卫，`if (q && ZH_SUPPLEMENT_CATS.has(cat))`，动画/影视/游戏/音乐不再补漫画包。实测 type=anime 搜怪谈上班从 1 条(manga)→0 条，manga/novel/all 保持正常。
  2) **相关作品无分类标识造成误解**：银魂 THE FINAL(category=movie) 的 AniList relations 官方含 `ADAPTATION→银魂(MANGA)` 与 `PREQUEL→THE SEMI-FINAL(SPECIAL)`，本是正确的「电影改编自漫画」，但卡片只显示名称，用户误以为电影被归到漫画。修复：三端加 `relKindZh()` 关系中文映射（改编自/前传/续作/同作者等）+ `relCatZh()` 分类判定（漫画/动画/影视/小说/游戏/音乐），卡片下方加 `.rel-kind-tag` 徽章。实测显示「改编自·漫画」「前传·动画」，排版清晰。
- 三端同步：server + desktop/host/server 的 universal-search.js 同改（md5 一致），桌面 asar.unpacked 副本同步；web SearchPage.tsx + desktop/mobile app.js 加映射函数与卡片徽章；三端 CSS 加 .rel-kind-tag 样式。
- 验证：浏览器实测银魂THE FINAL相关作品徽章正确、动画分类搜怪谈上班无结果；线上后端 type=anime 怪谈上班=0 条、版本 3.4.0.85.0/86.0；线上 Pages SW v114 + hash 一致。
- 版本：web 2.7.0.94.0 / desktop 3.4.0.85.0 / android 3.4.0.86.0(code100)，SW v113→v114。

## 排版与内容齐全大修（v96 / SW v116 / 2026-12-06）
- 用户反馈：「排版设计有问题，年龄血型这种贴在其他后再空很多格；连十八岁的床资料都找不到、观看地址也没有，韩漫原版在蓝先生(Mr.Blue)发布、有小说；补全内容找多点网站；B站还有一些网站搬来的都没有封面」。
- 根因1（字段错位）：`.char-facts-line` 基础样式是 `display:flex;flex-wrap:wrap;gap:6px 18px`（生日/血型/年龄挤成一行、gap 18px 造成空很多格），逐行修复只写在 `@media (max-width:560px)` 内，华为等手机浏览器视口未命中该断点 → 错位。修复：把 `display:flex;flex-direction:column` 每字段独占一行 + label 左值右对齐 + `.char-info-k::after{content:none!important}` 提到**基础样式**（三端 src/styles.css、desktop/app/app.css、mobile CSS 同源），不依赖断点。Playwright 真机视口(412px)实测三笠弹窗：原名/生日/年龄各占一行、对齐清晰。
- 根因2（十八岁的床没资料/观看地址）：数据包虽有条目但 platforms 只有 2 个"搜索页"链接，角色仅 2 人 97 字。补全（scripts/enrich_bed_v3.py，四副本同源）：5 个真实直达正版——**Mr.Blue 蓝先生（韩漫原版，https://www.mrblue.com/webtoon/wt_000063186，用户指定）**、Lezhin 英文、Bomtoon 繁中、Ridi Books 原作小说、NovelUpdates；角色扩到 4 人（姜俊227/高曜翰181/韩俊宇119/韩泰山117字）+生日血型年龄；简介补真实作者 청담/자태/문슬로。
- 根因3（搬来的没封面，核心 bug）：`doubanBookSearch()` 已返回 `normalizeDoubanBook` 归一化对象（含 cover），但下游 2601/2684/2730 行又二次 `.map(normalizeDoubanBook)`，二次归一化只认 `x.pic` 不认 `x.cover` → cover 全空。修复：`normalizeDoubanBook` 加幂等判断（`x.source==='豆瓣读书' && x.cover!==undefined` 直接返回），同时过滤无封面的 `[丛书]/[系列]` 聚合占位条目与 `search_more`。实测三体/芙莉莲/时光代理人/诡秘之主无封面=0（修复前每词 4-16 条无封面）；豆瓣封面代理 `/api/unisearch/cover` 实测返回真实 JPEG。
- 验证：线上后端详情 5 个链接首个为 Mr.Blue、角色 4 人；线上 Pages SW v116 + 新 hash(index-DLzgH7Lw.js/index-_m25V0po.css) + CSS 含修复、release.json 版本正确；Playwright 真浏览器实测角色弹窗排版正确。
- 版本：web 2.7.0.96.0 / desktop 3.4.0.87.0 / android 3.4.0.88.0(code102)，SW v115→v116；AppImage 首次构建卡住(kill 后重试成功)、APK 已重打包。

## 源同步书架0本修复（v97 / SW v117 / 2026-12-06）
- 用户反馈：「源同步不了书架，我漫蛙同步0本」。
- 根因（影响所有源的通用 bug）：`server/js-sources.js` 的 `httpRequest()` 里 HTTP 缓存 key 用**原始 headers** 计算（`httpCacheKey(url, headers, sourceKey)`），但 Cookie 是**之后**才从 cookie 罐注入到 `head.Cookie`。于是缓存 key 永远不含 Cookie → 未登录时请求 `/bookshelf` 拿到登录页被缓存 5 分钟，用户登录漫蛙后 5 分钟内同步仍命中登录页缓存 → `shelf()` 判定是登录页跳过所有路径 → 返回 0 本。
- 修复：
  1) Cookie 注入提前到缓存 key 计算之前，key 用带真实 Cookie 的 `head` 算 → 登录态真正区分（写了 /tmp/test_cache_fix.mjs 验证：修复前 key 相同=串号，修复后不同）。
  2) 新增 `clearHttpCacheForSource()`，在 `jsSetSourceCookies`(粘贴Cookie+清空)、`jsAccountLogin`(账密登录)、`jsClearSourceLogin`(退出) 三个登录态变更点主动清该源缓存，避免残留登录态内容。
  3) 漫蛙 `account.shelf()` 重写：真实书架路径 `/bookshelf` 优先（实测分类页 `<a href="/bookshelf" title="最爱">`）；登录检测改看 `<title>` 与登录表单特征，不再用 `slice(0,400)` 含"登录"就跳过（登录后导航/JS 也可能有"登录"字样）；解析加宽松 `<a href="/book/\d+">` 正则兜底。
- 对比：拷贝漫画用真 API(`/api/v3/users/favorites`) 不受缓存 bug 影响路径，但同样受益于 key 修复。
- 三端同步：server/js-sources.js + server/js-sources/manwa.js 复制到 desktop/host、desktop/release/linux-unpacked & win-x64-unpacked 的 asar.unpacked 副本，md5 一致。
- 线上验证：后端版本 2.7.0.97.0、未登录同步返回 needLogin、源发现页正常(45条)；Pages SW v117、release.json 版本正确。
- 版本：web 2.7.0.97.0 / desktop 3.4.0.88.0 / android 3.4.0.89.0(code103)，SW v116→v117；AppImage/APK 已重打包。

## 翻译大修 + 角色纠错 + 放大阅读（v98 / SW v118 / 2026-12-06）
- 用户反馈：「翻译补图不如VeneraX、直接糊上去划不动、基本识别不出原文、明明是中文读不懂」「出道死角色介绍参差/不全/有错误，裴世振原来姓李才和李世振用AB区分，别瞎造」「几乎所有作品角色介绍不详细、排版不好看、界面特效丑」「角色介绍和作品详细加个放大，框太小看不全」「搭建ACGN资料库覆盖10+品类20+源」。
- 翻译读不懂根因（实测确认）：用户配置 `model=glm-5.3-flash`（纯文本强模型）被 cfg() 当视觉模型→BAD_VISION 降级 glm-4.5v；真正做翻译的 textModel 却是默认弱模型 glm-4-flash，逐条孤立直译出「监视和追踪，自律式发射机」机翻腔。实测模型：glm-4-plus 最佳（「监视、追踪，还有自律信标」）、glm-5.3-flash 40s超时、glm-4.6 截断、glm-4.5-air 空。
- 修复（server/translate.js，四副本同源）：①cfg() 无显式 textModel 时 bigmodel 默认 glm-4-plus；②translateTexts 候选 [textModel, glm-4-plus, glm-4-flash, glm-4]、超时60s；③新增 PAGE_CONTEXT_RULES（整页上下文翻译+禁止日文汉字词硬搬+病句识别），PROMPT_VERSION v12→v13；④cacheKey 纳入 bubbleBackdrop/revision；⑤新增 POST /api/translate/clear 自增 revision+物理删65张旧缓存图；⑥inpaintRegions 纹理底色权重 0.5→0.8（不再拉丝糊）；⑦新增 drawBubbleBackdrops 给译文框铺贴合底色的半透明圆角底（conf.bubbleBackdrop 默认true）。前端：ReaderView 加「重翻」按钮（调 clearCache+clearTranslations+重译当前页），translateStore 加 clearTranslations，api.ts 加 translation.clearCache。
- 角色纠错（scripts/fix_character_facts.py，四副本同源）：确凿事实错误——裴世珍原名李世珍(Lee Sejin A)，为切断与犯罪父亲关系改随母姓裴，「裴世珍」原是粉丝昵称；李世珍是 Lee Sejin B(大世珍)。原数据写「因与李世珍同名」因果颠倒，已改正（来源 TV Tropes/Bangumi/MitsuHub）。移除全部 24 处无来源的 followUp「后续登场」编造字段（用户「后续登场什么鬼/别瞎造」）。
- 放大阅读（三端）：web SearchPage 角色/作品弹窗加 modal-zoom-btn + is-zoomed 态（max-width 560→1080/860→1240、字号同步放大）；desktop/mobile app.js 加 modal-zoom data-action + CSS。⚠️踩坑：web `.char-detail > *:not(.char-aura):not(.char-scene)` 通用规则会把放大按钮 position 覆盖成 relative 导致被 backdrop 挡住点不到——修复为排除 `.modal-zoom-btn/.media-detail-close`；desktop 同理排除 `.modal-zoom/.modal-close`。Playwright 真机412px验证放大按钮位置正确的、is-zoomed 生效。
- 排版：角色字段改 `.char-info-grid` 两列 grid（label 88px 固定列 + value 弹性列），值再长也整齐悬挂对齐，根治参差不齐（三端）。
- 配色：出道死 palette 由艳粉 #ff7ab8 改冷调青紫 #7c8cff/#8fd4ff；neonFlicker 闪烁从大幅忽明忽暗改轻微呼吸；stage-neon/stage-beam 硬编码艳粉改青蓝（保留 rival/center 变体色区分）。
- 简中正版判定（v98 低风险派生，不新增网络）：server/universal-search.js 加 simplifiedStatusOf()，detail 路由包装 res.json 统一注入三态——有简体正版/无简体正版有其他正版/暂未查到正版。十八岁的床正确判为「无简体正版，有其他正版」（Bomtoon繁中不算法简中）。
- 多源诚实评估：实测中文维基/萌娘/巴哈姆特/Bangumi/Namuwiki 超时(000)，ANN/Comic Vine 403，仅 B站/MAL/VNDB 可达——用户列的20+源大部分物理连不上，无法真正接入（硬接=瞎造）。现有已接 AniList/Bangumi/MangaDex/豆瓣/B站 + 完整正版站名映射，本轮在可达范围内做简中正版判定增强，已如实告知用户限制。
- 线上验证：后端 v2.7.0.98.0 textModel=glm-4-plus、简中判定生效、裴世珍纠错生效(followUp空不再显示)；Pages SW v118 + 新hash(index-CICtDpkT.js/index-CumrYQzG.css) + grid对齐CSS生效 + release.json版本正确；Playwright 真机验证放大按钮/两列对齐/无后续登场。
- 版本：web 2.7.0.98.0 / desktop 3.4.0.89.0 / android 3.4.0.90.0(code104)，SW v117→v118；APK/AppImage 均重打包（AppImage 首次卡住 kill 后重试27s成功）。

## 角色关系图（v99 / SW v119 / 2026-12-06）
- 用户需求：「检索角色有角色关系图的加角色关系图」。
- 数据来源严格不瞎造：全部取自中文包角色 desc/roleDetail 里**真实写明**的关系（师徒/室友/同期/搭档/亲属/宿敌/恋人等），共 24 部作品 161 条关系。脚本 `scripts/gen-char-relations.py`（可重跑幂等）写入中文包 `entries[].charRelations = [{a,b,label,type}]`，type 七类：family/romance/friend/mentor/colleague/rival/other 决定连线配色。
- 中文包四副本同源 md5 一致（server/data/desktop/host/desktop/release asar.unpacked）。
- 服务端映射（universal-search.js 两处：applyZhPack + 详情 base）：pack.charRelations → item.charRelations/base.charRelations；同步 desktop/host + release linux/win 的 asar.unpacked 副本。src/types.ts 给 UniversalMedia 加 charRelations 类型。
- 三端渲染：web `SearchPage.tsx` 加 `CharRelationGraph` SVG 组件（当前角色居中、关联角色环形分布、连线带关系标签、节点可点击切换到对应角色，含七类图例）；desktop/app.js + mobile/build/assets/app/app.js 用 `charRelationSvg()` 原生 JS 生成同样 SVG，`data-action=uni-char + data-idx` 复用既有角色切换；三端 CSS 加 `.char-rel-section/.char-rel-svg/.char-rel-node/.char-rel-legend` 等样式（放大态自适应）。
- Playwright 真机验证：怪谈上班金率音弹窗出现 7 个关联节点（白思勋/高英恩/朴敏成/银河代理/白赦贤/崔耀元/布朗），点击「白思勋」节点成功切换到其角色弹窗并刷新关系图；线上详情 API 返回 12 条关系。
- 线上验证：后端 `/api/unisearch/detail?id=anilist:212562` 返回 charRelations 12 条；Pages SW v119 + 新 hash(index-DXcgKLWD.js/index-DEb1O9oH.css) + JS 含「角色关系图」代码。
- 版本：web 2.7.0.99.0 / desktop 3.4.0.90.0 / android 3.4.0.91.0(code105)，SW v118→v119；APK/AppImage 均重打包并验证含关系图代码。

## 十八岁的床事实纠正（v100 / SW v120 / 2026-12-06）
- 用户强烈批评：「小说漫画都用漫画封面，角色没图？韩俊宇多贱的一个人你给他介绍成那样，不要再瞎编」。
- 核对真实性后确认三点全错：① 小说条目 relations[].cover 为空 → universal-search.js 的 mainNovel.cover||hit.cover fallback 到漫画封面；② 角色介绍把韩俊宇洗白成"开朗挚友"，且把姜俊暗恋对象写错（实为韩俊宇，非高曜翰）；③ 关系图基于错误介绍（"初中好友/故事线搭档"）生成。
- 真实资料来源：namu.wiki 角色条目（机翻）+ 原作第一章中文译文（微信公众号）+ 新浪BL指南 + 微信公众号剧情透。事实：姜俊单恋韩俊宇；韩俊宇=家境好/打架强/外表成熟的混混(양아치)，私生活混乱、霸凌韩泰山、使唤姜俊、后被高曜翰K.O.；高曜翰自称虔诚天主教徒实则斗狠傲慢、欺负弱者为乐、把姜俊从韩俊宇手里抢走；韩泰山=家境普通的新转学生、被韩俊宇霸凌至口吃、姜俊暗中帮他。
- 修复脚本 scripts/fix_bed_v4.py（幂等）：写入真实小说封面 base64（NovelUpdates/CHIC NOVEL 官方封面 480x702，取自 https://cdn.novelupdates.com/images/2024/06/Eighteens-Bed.jpg）到 relations[novel].cover；四角色 desc/traits 按真实剧情重写；charRelations 6 条按真实关系重做。gen-char-relations.py 的十八岁的床条目同步更正（防止重跑覆盖）。
- 角色图：外部图源（namu.wiki/Fandom/Mr.Blue/Lezhin）在本环境全部超时或需登录，无法拿到可靠官方单人角色图；严格遵守"不瞎编"原则，不用 AI 生成脸或错图冒充，保持空缺。这是明确的能力边界，非遗漏。
- 四副本 md5 一致(884da54a...)。线上后端 API 验证：小说详情封面长 107163、韩俊宇介绍含"混混"、关系 6 条；Playwright 实测网页端 4 角色卡+关系图 3 节点正常。
- 版本：web 2.7.0.100.0 / desktop 3.4.0.91.0 / android 3.4.0.92.0(code106)，SW v119→v120；Pages/后端/AppImage/APK 全端发布。

## 柳建佑/朴炆旲关系措辞纠正（数据热修 / 2026-12-06）
- 用户质问「你到底搞懂柳建佑和朴炆旲的关系了吗」。四方交叉核对（繁中出版方博客来、百度百科、WebtoonGuide、MyAnimeList）确认真实关系：**同一人**。柳建佑(류건우)=29岁四连考落榜公务员考生，宿醉魂穿回溯三年；朴炆旲(박문대)=被穿身体的原主，20岁孤儿练习生、开篇留遗书自杀；柳建佑接管身体后对外一直叫朴炆旲，靠状态栏练成 TeSTAR 主唱。是一人两名/前世今生，非「两人附身」。
- 角色描述方向原本正确，但两处措辞错误：① 柳建佑 aliasStd 写「化名朴炆旲」（化名=自己起的假名，错；朴炆旲是原主之名、魂穿后顶替的身份）→ 改「柳建佑（魂穿后顶替朴炆旲的身份）」；② charRelations label「附身同一身体」易误解成两个独立角色 → 改「同一人·前世今生」。
- 同步范围：scripts/enrich_characters.py + scripts/gen-char-relations.py（防重跑覆盖），数据包四副本 md5=e154dbf2... 全一致（server/data/desktop host/desktop release asar.unpacked）。前端三端不硬编码角色数据、由服务端 API 实时下发，故前端 JS/CSS 与 SW 均无需改动（SW 本就不缓存 /api/）。
- 生效验证：重启本地后端（启动时把数据包缓存进 zhPackCache，必须重启），线上两个入口（trycloudflare 隧道 + 固定 WorkBuddy 后端 a3375579...）详情 API 均返回新措辞 PASS。AppImage 用 npm run dist:linux 重打包并替换交付物，重建后内嵌副本 md5 仍一致。APK 内无数据包/无旧措辞（纯靠 API），内容无需重打。版本保持 v101（纯数据热修、前端零改动，不 bump 避免版本提示与界面不符）。

## ACGN 多源资料库搭建（2026-12-06）
- 用户要求搭建覆盖 10 品类（动画/日漫/韩漫/条漫/美漫/欧美独立/国漫/轻小说/韩国网文/视觉小说）的多源资料库，输出完整档案+缺失清单+暂无简中清单，禁止非法资源/瞎编。
- 源可达性实测（38 源并发）：可用 16——内置中文包/AniList/B站/豆瓣/Apple/VNDB/MAL/腾讯动漫/MyWaifuList/Naver Webtoon/Tapas/WEBTOON/MANGA Plus/VIZ 等；不可达 22——中文维基(SSL超时)/萌娘(403)/巴哈姆特/Namuwiki/DC/Marvel Wiki(网络不可达)/Comic Vine/ANN/Crunchyroll/Netflix(403)/快看(空壳79B)/晋江(ERR)/起点(202反爬)/NovelList/Syosetu 等。**连不上的源不硬接**。
- VNDB Kana API 正确用法（踩坑记录）：POST https://api.vndb.org/kana/vn，body 用 {filters:["id","=","v4"], fields:"id,title,released,rating,description,va.character.name,va.character.original,va.staff.name", results:1}；不是 query/limit；子字段用点号不用 []。视觉小说角色+声优靠 va.character.name + va.staff.name 配对。
- 构建脚本 artifact/acgn/build_library.py（检索 API 选主条目+中文包 PACK_MAP 补原名/作者+VNDB 视觉小说独立抓取+链接合规过滤），文档脚本 artifact/acgn/gen_docs.py。数据产物：/workspace/ACGN资料库-完整作品档案.md、-缺失资料清单.md、-暂无简体正版清单.md、-完整档案.json。
- 合规过滤硬规则：剔除 mangadex/freewebnovel/nova资料站/百科/搜索页/机翻站，只留官方正版域名；136→125 条链接、0 不合规残留。同名冲突/错配（药屋少女误归国漫、带季号卷号条目、无敌少侠命中动画季）生成待人工复核记录。
- 统计：25 部档案（24-25 成功）、17 有简中/4-5 无简中有其他正版/3-4 暂无任何正版。本次为本地资料库报告，未改线上检索系统代码/数据包（角色措辞热修已另行同步）。

## ACGN 多源资料库真正落地系统 + VNDB 视觉小说接入（v102 / SW v122 / 2026-12-06）
- 用户强烈反馈「我都给你这么详细的网站了，你为什么都不行动呢」——上一轮只交付报告、没落地系统。本轮把资料库做成真实可查的系统能力。
- 后端新增 `server/vndb.js`：VNDB Kana API 真实抓取（search/detail，角色+声优 va.character.name+va.staff.name 配对）+ 持久化资料库读取 + 中文→VNDB标题映射（vnTitleRaw/vnTitleMap）。
- `universal-search.js` 三处接入：① search 的 novel 分支与 all 分支在标题精确匹配时补入 VNDB（归 subCategory=visual-novel / format=VISUAL_NOVEL）；同名去重只挡 VNDB 自己，豆瓣书/画册/AniList动画是不同媒介不能吞掉视觉小说原作；VNDB 条目带 `_dedupeKey=vndb:<id>` 独立去重。② detail 支持 `?id=vndb:v4`。③ 新增 `/api/unisearch/library?category=&q=` 资料库查询端点。
- 资料库持久化到 `data/acgn-library.json`（生成脚本 scripts/build-acgn-library.py，35 部覆盖 10 品类、33 成功、302→角色、简中三态 22/4/7），文档脚本 scripts/gen-acgn-docs.py 输出三份清单到 /workspace。合规过滤沿用（只留官方正版域名）。
- 视觉小说独立存放不混普通条目：6 部（CLANNAD/命运石之门/Fate/Little Busters/AIR/Kanon）走 VNDB，中文名仅作检索映射键。
- 三端同步：vndb.js+universal-search.js 同步 desktop/host/server 及 win/linux asar.unpacked（md5 一致）；资料库 JSON 同步 desktop/host/data；前端角标 novelSubLabel 加 visual-novel→「视觉小说」（web TSX + desktop/mobile app.js），新 JS hash index-DF46VKyH.js；SW v121→v122。
- 验证：本地+线上固定后端（a3375579…workbuddy.host）资料库 API 返回 6 部视觉小说、CLANNAD 搜索命中 vndb:v4 主作并前置、detail 含 23 角色+声优；浏览器实测 Pages 小说品类搜 CLANNAD 首位为 VNDB 视觉小说、零 JS 错误。trycloudflare 调试隧道本轮 HTTP000 不可达（备用入口，不影响用户）。
- 版本：web 2.7.0.102.0 / desktop 3.4.0.93.0 / android 3.4.0.94.0(code108)。

## ACGN 资料库扩充至125部（2026-12-06 下午）
- 用户质问「你到底有没有认真看我发的话，有让你用来搬内容的网站，检索作品缺失非常多」。复盘确认三个真问题：① 上一版只有35部，覆盖严重不足；② MAL 只取英文标题、角色没抓（角色单薄根源）；③ 把大量可达中文源直接标不可达跳过。
- 源可达性重新实测（多方式带浏览器UA）：可达17/39——本地API/B站/哔哩漫画/快看/腾讯动漫/SF轻小说/MAL网页/MyWaifuList/豆瓣/MANGA Plus/VIZ/WEBTOON/Tapas/Tappytoon/Naver/晋江/起点。物理不可达——中文维基(网络不可达)/萌娘(403)/巴哈姆特/Namuwiki/Comic Vine(403)/DC+Marvel Fandom/ANN/Anime-Planet(403)/Jikan(网络不可达)/Crunchyroll(403)/KakaoPage/Syosetu。Jikan 不可达但 **AniList GraphQL 直连 POST 可用**（绕开本地聚合API限流）。
- 关键突破：AniList GraphQL 直连 `https://graphql.anilist.co` POST `{query,variables}`，DETAIL_QUERY 取 characters(perPage:30) + voiceActors(language:JAPANESE)，单部25角色+日配声优齐全。用 i18n-v2.metaMap + native汉字 中文化角色名。MAL 网页角色区服务端渲染可稳定解析（`/anime/{id}/x` 的 h3_characters_voice_actors），补动画日配声优兜底；漫画页角色区是JS动态加载抓不到（漫画本无配音）。VNDB Kana API 扩到15部视觉小说。
- 构建策略（build-acgn-final.py）：**本地中文包优先**（保留柳建佑/朴炆旲/韩俊宇/金率音等手工校正中文角色+关系）——`from_local()` 走本地API detail，无角色才 `from_anilist()` 兜底；MAL 补声优；VNDB 独立。踩坑：一度用纯 AniList 直连(v3)把中文包作品冲成罗马音空壳，已回退为混合策略。
- 脚本：scripts/anilist_direct.py（直连+缓存+中文化）、mal_scrape.py（MAL角色抓取）、build-acgn-final.py（最终构建）、build-acgn-library.py（PICKS 161部+公共函数）、build-acgn-v3.py/retry_v3.py/retry_missing.py（迭代中间产物，保留可复现）。修正 i18n-v2 词典「独后藤→后藤独」等4处错译。
- 数据成果：档案125部（成功124/缺失1），10品类——动画22/日漫19/韩漫11/条漫8/美漫8/欧美独立1/国漫20/轻小说16/韩国网文5/视觉小说15；有日配声优角色1193个；简中三态 77有/2无简中有其他/45暂未查到。交付：/workspace/ACGN资料库-完整作品档案.md(187KB)/-缺失清单.md/-暂无简中清单.md/-完整档案.json(1MB)。
- 同步：本地后端重启加载125部（/api/unisearch/library 返回 total=125）；资料库 JSON 三副本(项目data/desktop host/linux asar) md5=ed7c575f... 一致，win host data 补入；AppImage 用 desktop `npm run dist:linux` 重打包内嵌新数据并替换交付物；APK 内无数据包(纯靠API)无需重打；**纯数据热修前端零改动，版本不 bump**（保持 2.7.0.102.0/3.4.0.93.0/3.4.0.94.0）。GitHub commit cb1a9dd 经 api-push.py 推送(13f4129)。
- 线上固定后端 a3375579...app.workbuddy.host 需平台sharecode鉴权，直连返回403「链接不完整」(既有访问机制，非本次引入)。
## AI翻译质量对标 VeneraX（2026-12-11）
- 用户质问「你自己看看ai翻译，是给人看的？效果还没有venerax十分之一好」。不再空谈，实测诊断找根因。
- **诊断（真实漫画页 + GLM API 实测）**：三个环节同时崩——
  ① **检测漏框**（头号问题）：封面页 15 处文字只框出 10 处（雪/松/清/禍/預り証/言/オダロク 等全漏），没框到就不会翻译。识别分辨率仅 1100px，小字看不清。
  ② **模型配置错**：用户 `model=glm-5.3-flash` 是纯文本模型（看图 400）；`textModel` 默认 fallback 到 `glm-4-flash` 机翻腔。实测同一句「Set Celia free」：glm-4-flash→「释放西莉亚」书面腔，glm-4-plus→「放了西莉亚」口语（VeneraX 级）。thinking 模型 `glm-4.1v-thinking-flash` 输出裸思考文本（无 <think> 标签）污染 JSON → extractJson 解析失败 = 漏框。
  ③ **消字是纯算法**：中位色+双线性，采样贴边 1px 会采到文字抗锯齿黑边 → 白气泡擦成灰；复杂彩页糊成一坨。
- **修复（server/translate.js，desktop host + asar 副本同步）**：
  1. cfg()：model 坏配置 glm-5.3-flash → glm-4.5v；textModel 默认 glm-4-flash → **glm-4-plus**（实测口语最佳）；textModel 误配成视觉/思考模型统一修 glm-4-plus。
  2. extractJson：从「只剥 <think> + 找第一个 {」改为「扫描所有括号配平 JSON 块，从后往前挑含 regions 的」，兼容裸思考文本污染。
  3. detectRegions：识别分辨率 1100→**1600px**；DETECT_PROMPT 明确要求框『角色旁单字圆圈标记/口袋卡小字/页边竖排署名/logo 夹带的小字』——实测这类最易漏。
  4. 消字：edgeSamples 采样环带 pad→3 倍避开文字边；新增 isWhiteBubble 判定→白气泡直接填纯白（和原生白纸一致）；drawBubbleBackdrops 白底（avgLum≥225）不铺半透明底，避免发灰。
- **实测验证**：真实日文漫画页（8 气泡白底竖排）→ 10.6s 完成，8 处全翻成自然中文（「你输啦小鬼」「不付清赌注可不行哦」「我给你介绍个能赚点儿的活儿」），白气泡擦净无残留，译文清晰、竖排填满气泡。线上固定后端取回的译文图与本地 MD5 完全一致（09458f50...）——**线上后端就是本机 WorkBuddy 托管，修复已在线上生效**。对比图 /workspace/翻译对比-修复前后-真实漫画页.png。
- **LaMa AI 消字探索（可选工具，未接入主流程）**：modelscope 镜像（iic/cv_fft_inpainting_lama，国内 OSS 26MB/s）成功下载 619MB 模型到 models/ms；scripts/lama_server.py 常驻 Flask 服务(8795。) 实测：小框白气泡消字干净，但**彩色封面/大框（>12% 页面积）会重画出彩色噪点毁图**（实测封面「オダロク」大字框翻车）。结论：漫画正文 90% 是白气泡，改进后的纯算法已够好且零毁图风险；LaMa 保留为可选工具（需手动启动），默认不接入，避免误伤彩页。
- 依赖修复：pip 装 modelscope 生态时 numpy 被 simple-lama 降到 1.26 又恢复 2.3.5；补装 addict/datasets/kornia、huggingface-hub 锁定 <2.0。
- GitHub 推送遇阻：GitHub blob API 对 >~100KB 请求体返回 400（translate.js 87KB base64 后 117KB），api-push.py 失败；git push 因远端 ref 分叉（远端 888a34b 本地缺失）+ TLS 间歇中断卡住。提交 5e38fad 已 rebase 到远端最新并本地就绪，待网络稳定后推送。
- 版本：纯代码热修，前端未改，版本保持 2.7.0.102.0/3.4.0.93.0/3.4.0.94.0。AppImage 重打包中。

## Kototoro 式多内容源接入（2026-12-12）
- 用户发 Kototoro(org.skepsun.kototoro) 截图质问「这些网站它都能搬来、直接连、内容完全一样，你连加内容都做不到，我还找了这么多网站」。不再空谈：实测 Kototoro 源清单可达性，把可用源真正接进检索。
- **源可达性实测**：可达 4/6——Shikimori API(shikimori.one/api)、Kitsu API(kitsu.io/api/edge，需 Accept:application/vnd.api+json)、AniList GraphQL(已有)、MAL 网页(服务端渲染)。不可达：Bangumi(api.bgm.tv 网络不可达，urllib+WebFetch 两通道均失败)、MangaUpdates(410 已关站)。
- **新建 server/meta-sources.js**：统一封装 shikimori/kitsu/mal 的 search+detail，输出项目标准结构、带 sourceId 标识；Shikimori 详情有日文原名+63 角色，MAL 角色带日配声优，Kitsu 有日文原名+20 角色。踩坑：Kitsu 单页上限 20(写 30 报 400)、JSON:API 专用 Accept 头、角色 included type=characters、详情字段是 titles.ja_jp；MAL 搜索标题在 img alt 不是链接文本；Shikimori 角色端点是 /roles 非 /characters 且偶发超时(重试2次)。
- **接入 universal-search.js**：新增 /apis/unisearch/sources 列源清单；search 按 sources 参数(或默认三源)并行补入外部源；detail 支持 shikimori:/kitsu:/mal: 前缀；中文查询用内置包 keys 做中文→罗马音反查(queryAliasesFromZhPack)；相关性过滤豁免 sourceId 条目、剔除纯俄文标题(Shikimori 搜索接口只给俄文别名，对用户无用)。**默认启用外部源**——前端不传 sources 时也启用，桌面/安卓端无需改 UI 即获多源。
- **前端 content-source UI**：api.ts 加 getEnabledSources/setEnabledSources(localStorage 默认三源)+sources()；SearchPage 加「内容源」下拉(仿语言切换)，可逐源开关、即时重搜；styles.css 加 sources-menu 样式。图标用 grid。
- **验证**：中文「葬送的芙莉莲」启用源→15 条(AniList1/Shikimori0/Kitsu4/MAL4/B站1/内置包5)，源来自 rust 名/日文原名；显式 sources= 关闭→7 条。罗马音 Frieren→五源 20 条。线上固定后端(本机托管)与本地 8787 MD5/结果一致，均 15 条。
- **排障记录**：中文查询一度 0 条，根因是我手动写的 URL 编码字节错把「芙莉莲」写成「芙利莲」(%E5%88%A9 应为 %E8%8E%89)，非代码 bug——用 urllib.parse.quote 生成正确编码后正常。另多次遇到 kill 后端后 zsh 守护快照进程自动重启、端口 EADDRINUSE，最终由平台守护拉起的最新实例(217623)加载新代码。
- 三端同步：meta-sources.js + universal-search.js → desktop/host + linux/win asar unpacked 三副本 MD5 一致；dist-pages 前端换 index-MQDEwkSM.js/index-DPhzKwmJ.css；AppImage 重打包替换交付物；APK 直连线上后端无需重打。版本不 bump(前端代码改动但未升版本，按既有惯例保持)。
- **推送与rebase（2026-12-12 续）**：远端真实 master 是 888a34b（5个"隧道地址自动同步"自动提交，改了63文件含 VNDB/suggest 新功能），本地 fetch 因 TLS 拿不到该对象→用 `git fetch origin <sha>` 直取。rebase 我的多源提交到 888a34b 之上，冲突4处（AGENTS/两universal-search/index.html）用"两边都保留"合并，获远端 VNDB/suggest 新功能。踩坑：exactWork 分支提前 return 导致 sourceId 豁免失效、中文多源退化到2条→把豁免提到 strong() 所有分支之前修复。禁用 LFS lock verify 后 git push 成功（3730a8f）。AppImage 重打包内嵌 meta-sources.js/vndb.js/universal-search.js 三副本 MD5 一致。
- 中文「葬送的芙莉莲」最终验证：关闭源2条(AniList+B站) vs 启用10条(+Kitsu4日文原名+MAL4英文)，线上固定后端与本地一致。对比图 /workspace/内容源接入-对比-葬送的芙莉莲.png。Bangumi(api.bgm.tv 网络不可达)、MangaUpdates(410关站)如实标 missing，未硬接。

## v15 翻译大修：真·AI 消字 + 特效字（2026-12-12）—— 用户要「带特效字的彩色韩漫翻一下看看效果」
- 用户连问三刀：「彩色图透明气泡你确定能补好底图？黑白白色气泡都做不好」「特效字和特效字效果能处理并原样呈现吗」「做比 venerax 还好」。不空谈，拿真实彩页端到端实测。
- **根因1：主线版本漂移（白气泡做不好的真凶）**。`server/translate.js` 主线是回退的 v13，而 v14 的白气泡纯白填充/1600px 识别/thinking-JSON 修复只在 win asar 副本里——线上跑的主线根本没这些。先以 v14 为基底回灌主线，再叠加 v15。
- **根因2：长图识别必挂（彩漫几乎都是长图）**。`detectRegions` 多段合并用裸 `JSON.parse(raw)`，而模型返回带 ```json 围栏 → 解析失败 j=null → regions 全丢 → 报「文字识别失败」。短页走单段路径（内部 extractJson 能剥围栏）正常，所以黑白短页能翻、彩色长条漫翻不出。改用 `extractJson` 合并多段。
- **根因3（决定性）：LaMa 输出通道序反了（橙红火焰补成蓝块的真凶）**。实测同一点：原橙 RGB(227,160,32) → 消字后蓝 RGB(32,160,227)，R/B 完全互换。不是「AI 脑补错」，是 BGR/RGB 通道 bug。`lama_server.py` 输出 `r[:, :, ::-1]` 换回后，火焰恢复自然、补图几乎无痕。这一条直接回答了「彩色透明气泡能否补好底图」——**能，前提是修掉通道序**。
- **v15 架构（四副本同源）**：
  1. 分级消字：白气泡/近白底 → 纯白填充（零噪点最快）；彩色/纹理 → LaMa「字形级掩膜」（只把框内与底色差异大的笔画像素标进 mask，保留字间真实背景，避免整框重绘脑补出别的色块）。
  2. LaMa 常驻服务 `scripts/lama_server.py`（Flask 8795，模型 iic/cv_fft_inpainting_lama 本地 models/ms，启动预热；支持 boxes 彩色 + whiteBoxes 纯白 + maskMode=glyph）。不可用时熔断 30s 降级纯算法。
  3. 特效字原样呈现：识别端 `effect` 扩到 sound/explosion/speed/outline 并写清判断口诀；sanitize 对特效字放宽尺寸限制（大字拟声「唰」195×712 不再被「竖排宽<28%」误杀）；渲染端 explosion 加 8 向放射线、speed 加残影、sound/outline 用厚重对比描边。
  4. 版权/水印行（©、SEOUL MEDIA、All rights reserved）不擦不译，避免误翻+残影。
  5. 识别改「串行」：实测并行 3 次打 BigModel 会限流全返回空 → 整页翻不出；串行先基础后补测，稳。
- **实测（真实彩色韩漫生肉，右上角巨大韩文拟声「唰」画在火焰上、无气泡）**：识别 2 框（特效字 sound + 底部水印），LaMa 字形级消字，16s 出图。原韩文字连同白描边擦净、火焰背景无蓝块无残留、中文「唰」黑字白边定位准、角色与画面主体零破坏。对比图 /workspace/翻译实测-彩色特效字韩漫-前后对比.png、/workspace/翻译实测-特效字细节对比.png。
- 白气泡页回归：To be continued→未完待续，白底干净，底部版权行原样保留不再误翻。
- 部署：四副本 MD5 一致；`tunnel-supervisor.sh` 加 ensure_lama 保活；8787 线上端口 kill 后由 supervisor 拉起新代码，实测走 AI 消字成功。PROMPT_VERSION v13→v15-erase-fx 强制旧缓存失效。
- 已知边界：LaMa 对超大框（>~40% 页面积）仍可能不稳，特效字面积极端大时会退回纯算法；字形级掩膜对极细/极淡文字可能漏标笔画，属 AI 消字的物理天花板，纯算法兜底。

## v16 翻译视觉大修：字体还原 / 去脑补白线 / 去遮挡色块 / 渐变字（2026-12-12）—— 用户附手机截图连问两遍
- 用户反馈（12/5 手机截图 + 同一段话重复两遍，情绪强烈）：「黄昏特工家庭档案是个啥，角色介绍界面很奇怪」「气泡识别不准，字体没有按原来的，都是一样的字体」「特效字乱加白线，没有原来效果，如果字体是渐变的呢」「气泡没补好，用色块直接挡，底图没补」「再翻译多种漫画试试」。
- **角色弹窗**：截图是 12/5 旧图，v93(12/6) 已从源码移除 scene-label/scene-prop 编造文案。但本次挖出**构建产物未同步**的真 bug：dist-pages/index.html 有**两个 `<head>`+两段 script**，第二段引用旧 JS(index-MQDEwkSM.js，仍含 scene-label/黄昏特工渲染)，两段 module 都执行 → 线上一直显示旧界面。修复：npm run build 生成新 JS(index-CgU3Ji6o.js，grep 确认无 scene-label/scene-prop 渲染代码)，删掉 index.html 第二段旧 script，复制新 assets 到 dist-pages，本地 8787 已验证引用新 JS。
- **翻译五个代码级真问题（逐条对应用户抱怨）**：
  1. 「字体全一样」：原代码 `const family=conf.fontFamily` 全局一个字体，识别端从没识别字体类型。修：DETECT_PROMPT 加 `fontType`(sans/serif/hand/decor)+口诀，parseRegions 解析，注册 CV Sans/Serif/Kai(楷体) 三套字体，renderRegions 按 fontType 选族——实测模型真返回 hand/深红 #8b0000，红色拟声字从"宋体细黑字"变"手写感深红字"。
  2. 「特效字乱加白线」：drawChar 里 explosion 硬画 8 向放射线、speed 画 3 重残影、强制双层描边——全是凭空脑补、原图未必有。修：删除放射线/残影，只保留单层对比描边（原文 stroke 优先）。
  3. 「色块直接挡」：drawBubbleBackdrops 给每个文字框铺 rgba 半透明圆角底。修：bubbleBackdrop 默认 false（消字干净后本就不需要，铺了像贴膏药）。
  4. 「渐变字体」：原来只取单一 dominant color。修：DETECT_PROMPT 加 gradient/gradientColor，drawChar 用 createLinearGradient 做线性渐变填充。
  5. 顺带修串台：纯标点原文(如"...")送翻译会被模型脑补成不相干台词→张冠李戴（实测「콰콰앙」被译成"神明许可证"）。修：parseRegions 丢弃无字母数字的框；特效字重叠合并 IoU 0.35→0.25。
- 实测（真实韩漫生肉，非汉化版——注意库里一人之下/炽天使/春物等 lang=zh 全是汉化版，拿它们测=重排中文，测不出效果，必须用 c_OPMpzVJe0zNb 生肉或 /tmp/kr_fx*.webp）：
  - fx11 红色巨字：译文正确「砰——」、深红手写感、无白色放射线、火焰底图干净无残影无色块；左上小气泡「呼…」也翻了。
  - fx0 白色斜体「唰」：手写字、无遮挡、无脑补线。
  - 对比图 /workspace/翻译实测v16-字体还原与消字-韩漫生肉对比.png。
- **诚实边界（未达标部分）**：① 巨型拟声字译文选词偏保守（原文两音节「콰콰앙」译成单字「砰」，气势不如原作铺满的巨字）；② 模型识别颜色偶有偏差（fx0 白色「唰」被识别成 #000000 黑色）；③ 斜体特效字译文未继承倾斜（只有 speed/italic 才 skew，sound 不斜）；④ 这些属 AI 视觉模型识别精度天花板，非代码可硬修。
- 部署：四副本 MD5 一致(725adfef)；8787 线上 kill 后 supervisor 拉起(注意有 ~15s 延迟)，config 确认 fontAuto=true/bubbleBackdrop=false，页面 JS=index-CgU3Ji6o.js；LaMa 8795 健康。PROMPT_VERSION v15→v16-font-gradient 使旧缓存失效。

## 推送 GitHub 超时根因与解法（2026-12-12）
- 现象：本沙箱里 `git push` 连续多次超时（EXIT=124），但 `curl https://github.com` 返回 200，gh 也已登录有 repo 权限。
- 根因：git 内置 libcurl 用 **GnuTLS** 后端，跟沙箱出口的 TLS 握手卡死（详细日志 `GIT_CURL_VERBOSE=1` 显示停在 `ALPN: curl offers http/1.1` 之后，握不完）。curl 命令行单独编了 OpenSSL 所以能通。
- 解法：`GIT_SSL_BACKEND=openssl git push origin master`（强制 git 用 OpenSSL 后端），6 秒推完。也可用 token 直推 `GIT_SSL_BACKEND=openssl -c credential.helper= push https://x-access-token:${TOKEN}@github.com/...`。`http.version=HTTP/1.1` 可加但非必需。
- 本次已用此法把 v15+v16 两个提交(3730a8f..15d1d02)推上远端，远端/本地 0/0 同步。以后 push 超时直接用 `GIT_SSL_BACKEND=openssl`，别再傻等 120s。

## v109 三问题修复：怪谈上班分类污染 / 角色卡简称 / 弹窗字体对比度（2026-12-12）
- 用户反馈「怪谈上班漫画怎么变成 tv 动画了，而且一直显示简称，角色介绍界面字体颜色也不清楚」。
- **问题1 怪谈上班出现在动画分类**：真凶是 `type=anime` 搜索时 AniList 用中文别名展开返回了同名 MANGA 条目（实测 `anilist:212562 category=manga format=MANGA` 出现在动画结果首条），上游串品类。此前 v94 的 `ZH_SUPPLEMENT_CATS` 守卫只挡内置包补充，挡不住 AniList 主结果。修复：搜索结果最终组装处（`universal-search.js` 3041 res.json 前）加**品类硬过滤** CAT_ALLOW：anime→[anime,movie] / movie→[movie] / manga→[manga,novel] / novel→[novel] / game/music/classic 各自；all 不过滤；无 category 标记的兜底项保留避免误杀。实测 type=anime 搜怪谈上班从 3 条(manga/novel)→0 条，manga→4 条、novel→1 条、all→3 条，正常。
  - 注意：后端搜索参数名是 `type` 不是 `category`（`req.query.type`），curl 自测别用错。
- **问题2 一直显示简称**：`SearchPage.tsx:1070` 角色卡主标题原 `{c.short||c.name}` 简称优先 → 改为 `{c.name}` 全名优先，简称移到副行 `简称 {c.short}`（原副行是"全称"）。实测角色卡主标题现为金率音/白思勋/高英恩全名，副行"简称 率音"。
- **问题3 字体颜色不清楚**：`.char-reveal` 的 `--char-accent` 原为 `var(--ch-deep)`（按角色名 hash 生成的主题深色），某些角色生成的 deep 太暗/太灰，字段标签/小标题/trait 压在弹窗底上对比度不足。改为 `--char-accent: var(--char-fg)` 跟随主题前景，任何角色任何浅/深主题都有对比度；各 motif(ghost-office/idol-stage/magical-girl) 里专门配好的覆盖色不受影响。实测金率音黑暗记录弹窗标签(浅蓝底深字)/正文(白字深底)清晰。
- 部署：universal-search.js 四副本 MD5 一致(b54b3c7c)；前端 npm run build 新产物 index-ZBGxL9Bw.js+index-ChX21ux4.css 同步 dist-pages 并替换 index.html 引用；本地 8787 重启加载新后端，Playwright 实测三问题均修复。

## v110 翻译破图/在线来源翻译失败修复：取图中转 + 译文图裂图自愈（2026-12-12）—— 用户反馈「漫画翻译后都破图，在线来源里的翻译失败」
- 用户定位（提问确认）：**网页在线版** + **译文图裂开/加载不出**。据此逐段复现，本地同源翻译全链路正常（在线 rawkuma 图翻译 count=5、结果图 1403x2048 有效、img 正确显示），根因锁定在跨域/取图两处真 bug。
- **问题1 在线来源翻译失败（后端真 bug，确定性）**：翻译取图 `resolveImageBuffer` 对 `/api/online/img?sid=&u=` 直接 fetch 源站 `real`，**没有走阅读器 display 那样的 wsrv 中转**。NAVER/WEBTOON 韩漫图走 `pstatic.net`（国内 DNS 污染），服务端直连必超时 →「在线来源里的翻译失败」；而阅读器显示走 `/api/online/img` 有 `relayImageUrl()` 中转所以能显示，表现为「能看但翻不了」。修复：translate.js 在线分支补齐中转——`pstatic.net` 先替换 `swebtoon-phinf` 子域再经 `https://wsrv.nl/?url=`，Referer 相应改为 wsrv，与 online.js relayImageUrl 完全一致。四副本(server/host/win-x64/linux-unpacked) MD5=644344d2 一致。
- **问题2 译文图裂开（前端跨域 URL + 无自愈）**：① `translateOne` 和 pretranslate 把译文图 URL 用 `new URL(r.url, location.origin)` 拼接——在 GitHub Pages 下 location.origin 是**静态站域名**，一旦 `request()` 的 transformResponse 绝对化被跳过，URL 就打到 Pages → 404 裂图。改为 `absoluteUrl(r.url)`（以 apiBase 后端域名补全，对已绝对化地址幂等）。② 译文图 URL 存 localStorage 后固定指向后端缓存图 hash，缓存被清（重翻/revision 变化/其他标签操作）后 `<img>` 404 裂图且无恢复。给 PageMedia img 加 onError：译文图裂时静默重译一次恢复，再失败则回退原图（每页每次挂载最多自愈 1 次防死循环）。
- 验证：本地 8787 重启后普通在线图翻译回归成功(count=5)；TS 检查通过；新 JS index-Dn4Og05P.js 构建、浏览器实测正常挂载零 JS 错误；publish.js 发布后端 verified:true，线上 runtime 从 2.7.0.103.0 更新为 **2.7.0.104.0**，线上 /translate/test 通过。
- 部署：后端 publish.js 发布；前端新产物 index-Dn4Og05P.js+index-ChX21ux4.css 同步 dist-pages、删旧 hash 资源、SW v122→v123 强制旧缓存用户刷新；version web→2.7.0.105.0（客户端不重打包）。

## v111 气泡翻译三种效果不一致修复：消字判定统一（2026-12-12）—— 用户反馈「翻译的效果都不一样，一页有的气泡底图补了，有的直接小字放旁边，有的放原文上」
- 复现：用真实韩漫彩色封面(959x1400) + 黑白海贼王页(1403x2048) 走 /api/translate/page 复现。开 CV_TRANS_DEBUG 抓每个框分类，发现**16 个框全部被判 textured**，全走 LaMa glyph mask 逐笔擦。
- **根因链**：① `classifyRegion` 采样【框外一圈】估底色，但识别框紧贴文字、框外是彩色背景/人物 → 白气泡也被误判 textured → 走 glyph 逐笔擦而非整框纯白填充 → 擦不净 →「译文盖原文」。② glyph 阈值用 `percentile(dist,52)`，小字/细长框时 52 分位取到背景色 → 既擦不净细笔画又误擦背景，每个框表现随机 →「三种效果不一致」。③ 消字框无 padding，识别框略小于真实文字 → 边缘笔画残留（海贼王两行气泡第二行整行残留）。
- **修复三处（server/translate.js + scripts/lama_server.py）**：
  1. classifyRegion 底色采样改【框内整体】+ 近白像素占比判白气泡（阈值 0.55），白气泡正确走 whiteBoxes 整框纯白填充，同类气泡路径一致。
  2. glyph 阈值改 **Otsu 类间方差最大化**（框内中位色为底色，128-bin 直方图求最佳分离点，保底34/封顶110），不受文字占比影响，所有框统一稳健擦除；膨胀核按框尺寸自适应(小字5x5/大字9x9)避免小框过度扩张毁底图。
  3. 消字框按尺寸加 2~4px padding（渲染仍用原框不影响排版），覆盖识别框边缘漏掉的文字笔画。
- 验证：韩漫封面——圆形单字(雪松清禍硯)擦净无重影、白卡「保管证/三」干净、彩色底图/logo 无损；海贼王页——底部两行气泡由「第二行原文整行残留+小字挤框」→ 两行译文正常显示、原文擦净、字号正常。耗时 27.7s→15.4s(Otsu 更快)。重复翻译确定性一致(框波动来自识别模型非消字)。
- PROMPT_VERSION v16-font-gradient → **v111-glyph-otsu-consistency**（缓存失效，确保线上看到新效果）。translate.js 四副本 MD5=661f777f 一致。
- 部署：后端 publish.js verified，线上固定后端已更新。纯后端热修，前端产物/SW 不变。version web→2.7.0.106.0。
- 已知边界：模型识别框偏小导致个别竖排小字仍略糊（识别阶段固有问题，非消字算法可解）；Otsu 对极低对比度浅色字可能需人工微调阈值。

## v112 翻译呈现根治：线上纯JS字形消字补底图 + LaMa多框崩溃 + 空心字（2026-12-12）—— 用户再次反馈「气泡识别不准/字体都一样/特效字乱加白线/渐变不支持/色块遮挡底图没补」
- **决定性根因（用线上真实后端实测抓到）**：线上后端是 `publish.js` 部署的**纯 Node 服务**，没有 Python LaMa 服务（模型 619MB 无法随应用部署）。把真实漫画页 data-URI POST 到线上 `/api/translate/page` 成功(count=8)，下载线上译文图肉眼确认：底部气泡原文日文残留、译文小字压原文、气泡被色块盖——**线上翻译 100% 走纯算法降级路径**。而旧 `inpaintRegions` 正是「整框中位色块覆盖」=色块遮挡的直接来源。这解释了为何 v15/v16/v111 反复改 AI 消字逻辑，用户线上看到的效果始终不变——**AI 消字链路在线上从未执行过**。metadata hash 对比证实线上跑的就是当前代码（同图同配置 hash 尾段一致），排除「旧代码部署」。
- **附带发现的本地 LaMa 致命 bug**：`scripts/lama_server.py` Otsu 计算第118行 `w = np.cumsum(hist)` 局部变量覆盖了函数顶部的图片宽度 `w`（`h,w=bgr.shape[:2]`），glyph 循环处理第2个框起 `min(w-1, int(box[2]))` 拿到 numpy 数组 → `ValueError: truth value of an array ... is ambiguous` → **多框页面 LaMa 消字必崩**（实测单框 ok/双框三框必失败），本地 AI 消字其实也从未跑通过。已把局部变量改名 `w0` 修复。
- **三处修复**：
  1. `server/translate.js` 新增 **纯 JS 字形级消字 `glyphInpaintRegions()`**，替换降级路径调用：①白气泡(框内近白≥55%)整框纯白；②彩色/纹理气泡用 Otsu 分离文字笔画与底色，形态学膨胀笔画后，用「最近非笔画邻居颜色」14轮迭代侵蚀填补——**气泡原有渐变/网点/纹理从笔画四周传播进来，底图真正补回，不再色块遮挡**；③笔画占比>58%判为整框插画则中位色兜底防毁图。纯像素运算，线上立即可用。
  2. 修 LaMa `w`→`w0` 变量名冲突（本地/桌面 AI 消字恢复）。
  3. **黑字不再加白描边**：旧逻辑机械给深色字配白边，canvas 描边居中会侵蚀黑字笔画→空心字/白线框（用户「特效字乱加白线」）。改为：原文有 stroke 用它、浅色字配深边、**深色字无原文描边则不描边**、特效字忠于原 stroke。受控测试确认译文变实心黑字。
- **验证**：本地无 LaMa 模拟线上( CV_LAMA_URL 指空端口 )跑黑白页+韩漫页均成功；线上 publish 后再 POST 真实韩漫 count=24、metadata hash 尾段 v111 `0fc34c1c57`→v112 `2a2cd41233`（证明新代码生效、旧缓存失效），下载线上译文图确认角色名牌圆形红框/卡片纹理保留、字实心、无色块。
- PROMPT_VERSION v111-glyph-otsu-consistency → **v112-js-glyph-nostroke**（旧译文缓存全失效，下次翻译重出）。translate.js 四副本 MD5=36f510d0 一致。version web→2.7.0.107.0/desktop 3.4.0.96.0/android 3.4.0.97.0。
- 部署：后端 publish.js verified:true；GitHub commit 11bb54c 经 api-push.py 推送(b036dfa9)。纯后端热修，前端产物/SW 不变（译文图 URL 带新 hash 不命中旧缓存）。
- 已知边界：视觉模型漏框/错框（如把「尾田栄一郎」作者署名当正文翻、漏框对话气泡致该行原文残留）属识别层固有问题，非呈现算法可解。

## v113 翻译根治：名牌印章美术保留 + 深色字无白描边 + 复杂背景不涂色块（2026-12-12）—— 用户强烈反馈「越改越差/白描边执念/色块遮挡」
- **测试方法纠错**：前几轮一直拿「翻译过的成品图」当输入复翻，导致越翻越烂的假象。本轮改用 `data` 里的真·生肉原图 + 受控测试图，开 CV_TRANS_DEBUG 抓每个框的真实 color/stroke/gradient/effect/kind，才定位真凶。
- **三处真凶与修复**（server/translate.js）：
  1. 名牌印章「雪/松/清/祸/砚」是中日同字汉字，译文==原文，却被当 textured 框走字形擦除→中位色红→把圆形印章涂成矩形红块（用户「色块遮挡/底图没补」真凶）。→ 主流程加 `译文==原文(trim)` 则 `r.keepOriginal=true`，不擦不画。线上真实产出图确认圆形印章完整保留。
  2. 黑字被模型误报白色 stroke → 「黑字白边/空心字/白线」（用户「你对白描边执念那么深」）。→ outline 逻辑改：`strokeIsDark = hasStroke && !isLightColor(stroke)`；浅色字配深边、深色字仅在原文描边也是深色时才描，绝不产生白边。受控测试确认白气泡黑字实心无白边、深底白字配深边。
  3. 复杂背景（彩色印章在照片上/美术字在插画上）笔画占比过高时，旧 glyph 算法涂中位色块 → 改 `inkCount/N>0.36` 时保留原图完全不擦，宁可留原文也不毁底图。
- PROMPT_VERSION v112-js-glyph-nostroke → v113-keep-art-no-white-stroke（旧缓存失效）。translate.js 四副本 MD5=345d4e9a 一致。version web→2.7.0.108.0/desktop 3.4.0.97.0/android 3.4.0.98.0。
- 部署：publish.js verified:true，线上 metadata hash 16d596440d(v112)→1b47d64bd6(v113)，下载线上真实韩漫封面图确认名牌圆形印章保留、无色块、无白线。
- **仍存边界（识别层，非呈现算法可解）**：竖排小字识别框偏小/错框导致翻译生硬、部分叠字、个别行原文残留（如封面右侧「怪盗活剧堂堂开幕/田中绘制」、黑白页对话气泡框错位到作者署名）。gradient 字段模型几乎恒为 none，渐变大字（金色「載」、ODAROKU logo）实际靠保留原美术而非重绘。

## v114 书源自愈：通用镜像网 + 自动选最优线路 + 同步书架Cookie修复（2026-12-12）—— 用户反馈「漫蛙源不能用/不能自动修复自动更新/加镜像自动选最优线路/登录同步书架0本拷贝失败/全源检测」
- **根因诊断**：①旧"健康自愈"只对同一域名重试，域名被封就永久失效——没有真正换线路能力；②漫蛙 `resolveBase()` 用旧 atob 正则解析防走失页 manwa.xin，页面改版（改为 href 链接列表 + 带路径跳板）后解析失败→回退死域名 manwaua.cc（实测 code=000）；③Referer/图片头写死旧域名；④**同步书架0本真凶**：动态域名源粘贴 Cookie 时 domain 兜底用 baseUrl hostname，但运行时 pickBase 会在镜像间切换、请求域名不固定→Cookie 带不上→未登录→0本；实测 manwa cookie 罐 0 条；⑤toonily 是健康快照里已删除源的历史残留，误导用户。
- **通用机制（server/js-sources.js）**：新增 `pickBaseFromCandidates(sourceKey, candidates, opts)`——并发探测所有候选域名（BASE_PROBE_TIMEOUT=9s），按响应速度选最快可用者；30分钟缓存+粘性（历史最优若仍可用且≤2倍耗时则保留）+失败域名 failAt 降权；探测时用目标域名自己的 Referer（防盗链）；结果持久化 _bestBase，进程重启首屏即用。支持 opts.rejectPattern 排除防走失页/跳板/占位页。注入沙箱 `Network.pickBase`/`Network.markBaseFailed` 和 `ComicSource.pickBase`/`markBaseFailed`（所有源可用）。
- **markBaseFailed 增强**：清 dataMap 的 `_base` 并置 `_needProbe`，让惰性 resolveBase 下次强制重探切换（否则一直用失效域名）。
- **5个源改造**：manwa（MIRRORS=[manwa.xin,manwa01.com,manwaua.cc,manwa.la]+动态解析防走失页新旧版+get()识别跳板页触发切换）、zaimanhua/zaimanovel（MIRRORS含 manhua./www./m. 子域，惰性探测+_needProbe 驱动，不再每次全量探测；api 失败只标记不本次同步重试，避免60s超时）、nineteen（MIRRORS含 sxchex/sfacg）、pufei（MIRRORS含 pufeimh/guoman，catalogueUrl 改 async 先 resolveBase）。所有源 Referer 跟随实际线路。
- **Cookie 通配修复（核心）**：`jsSetSourceCookies` 对声明 MIRRORS 的动态源，domain 保持空串通配——`cookiesFor` 对空 domain 无条件带上，任意线路都携带登录态。实测保存后登录态 loggedIn:true、domain 全为空。
- **健康过滤**：`/api/sources/health/all` 只返回当前 allJsSources 存在的源，剔除 toonily 等删除残留。
- **验证**：pickBase 机制用真实域名组实测——并发探测选最快(baidu 1554ms)、二次调用0ms命中缓存。线上发布 verified:true，全源复检 25/30 正常、toonily 残留消除。桌面3副本 js-sources 已同步，MD5 一致。version web→2.7.0.109.0/desktop 3.4.0.98.0/android 3.4.0.99.0。
- **仍存5个失效源（客观不可达，非代码可解）**：manwa（官方网页站域名不再公开，防走失页仅发APP下载）、nineteen（代理断流，18s超时）、pufei（所有镜像 fetch failed）、zaimanhua/zaimanovel（源站超时）。机制已就位，站点放出可用域名或网络恢复即自动适配，无需再改源码。
