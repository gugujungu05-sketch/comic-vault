
class DingManhua extends ComicSource {
    // ── 源身份（顶层字段必须是 String，version 必须 semver 字符串）──────────
    name = "顶漫画"
    key = "dingmanhua"
    version = "1.0.4"
    minAppVersion = "1.6.0"
    url = "https://www.dingmanhua.com/"

    /// 站点唯一可用域名。裸域与 m. 子域实测均不存在（000），
    /// 因此这里只作常量兜底，用户可在设置里改 base_url。
    static defaultBaseUrl = "https://www.dingmanhua.com"

    // ── 取证得到的分类表 ────────────────────────────────────────────────
    // 🔴 optionList 的契约（查 lib/foundation/comic_source/parser.dart 确认）：
    //     optionList 是**对象数组**，每个对象必须有 `options: ["值-显示名", ...]`。
    //     parser 会 `for (var option in element["options"])` —— 若元素是字符串，
    //     `element["options"]` 为 null ⇒ 抛
    //     「type 'Null' is not a subtype of type 'Iterable<dynamic>'」⇒ **源加不进去**。
    //     切分规则：`split("-")` 后 `removeAt(0)` 取值、余下 join("-") 才是显示名
    //     ⇒ **值里绝不能含 `-`**（会被截断）。
    //     `categoryComics.load` 的 `category` 参数来自**跳转标签**（顶层 category.parts /
    //     onClickTag），不是 optionList；而 `options` 数组里放的是 optionList 各组选中的**值**
    //     （见 category_comics_page.dart:132 传 optionsValue）——所以 load 里按**值**判断，别用显示名。
    //
    // category：只保留实测有内容的（14 仅 1 条、15 为 0 条空壳，已剔除）
    // ⚠️ display 名是 load() 收到的 category，必须唯一且与站内中文名一致。
    static categoryMap = {
        "全部": "0",
        "日本漫画": "1",
        "大陆漫画": "3",
        "韩国漫画": "4",
    }

    /// 按 parser 契约构造 optionList 元素
    static _buildOption(label, pairs) {
        return {
            label: label,
            options: pairs,
            notShowWhen: null,
            showWhen: null,
        }
    }

    // tag：93 个逐个实测，剔除 6 个空壳后保留 87 个。
    // 站点存在简繁重复标签（欢乐/歡樂向、爱情/愛情…），繁体那几条多为空壳，
    // 这里只保留实测有内容且不重复的常用题材，避免下拉里出现「点进去 0 条」。
    static tagMap = {
    "悬疑": "1", "欢乐": "2", "搞笑": "3", "玄幻": "4",
    "冒险": "5", "爱情": "6", "百合": "7", "推理": "8",
    "热血": "9", "异界": "10", "轻改": "11", "奇幻": "12",
    "校园": "13", "妹控": "14", "生活": "15", "竞技": "16",
    "同人": "17", "伪娘": "18", "东方": "19", "美食": "20",
    "格斗": "21", "战争": "22", "舰娘": "23", "治愈": "24",
    "魔幻": "25", "职场": "26", "性转": "27", "萌系": "28",
    "后宫": "29", "节操": "30", "魔法": "31", "科幻": "32",
    "穿越": "33", "仙侠": "34", "都市": "35", "异能": "36",
    "网游": "37", "女主": "39", "恐怖": "40", "重生": "41",
    "日常": "42", "侦探": "43", "言情": "44", "生存": "45",
    "武侠": "46", "系统": "47", "励志": "48", "末世": "49",
    "转生": "50", "长篇": "51", "修仙": "52", "末日": "53",
    "灵异": "54", "游戏": "55", "病娇": "58", "音乐": "59",
    "爆笑": "60", "机战": "61", "复仇": "62", "舞蹈": "63",
    "战斗": "64", "逆袭": "65", "历史": "66", "恋爱": "67",
    "养成": "68", "四格": "69", "宫廷": "70", "诡异": "71",
    "惊悚": "72", "耽美": "73", "彩色": "74", "其他": "75",
    "宅系": "77", "神鬼": "84", "AA": "92",
    }

    // 榜单显示名 → 值（供顶层 category.parts 的「榜单」组与 categoryComics.load 共用）
    static rankMap = {
        "最近更新": "new",
        "全站排行榜": "allrank",
        "新作榜": "xinzuo",
        "周热榜": "zhou",
        "月热榜": "yue",
    }


    // ── 域名 ────────────────────────────────────────────────────────────
    // ⚠️ 站点实测只有一个可用域（裸域与 m. 子域都是 000），所以**不做**多域名下拉
    //    （塞一堆切过去就全挂的选项比不给选项更坑），降级为一个输入框。
    //    用户改这一行即可在站点换域名时续命，不必改源码。
    get baseUrl() {
        let raw = this.loadSetting("base_url")
        if (raw === undefined || raw === null) raw = ""
        raw = String(raw).trim()
        if (!raw) raw = DingManhua.defaultBaseUrl
        if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw
        return raw.replace(/\/+$/, "")
    }

    get absUrl() {
        return this.baseUrl
    }

    // ── 设置项 ──────────────────────────────────────────────────────────
    settings = {
        base_url: {
            title: "站点地址（域名失效时改这里）",
            type: "input",
            validator: null,
            default: DingManhua.defaultBaseUrl,
        },
    }

    // ── 请求头 ──────────────────────────────────────────────────────────
    // ⚠️ 不写死 user-agent 是 Cloudflare 站点的纪律；本站虽无 CF，
    //    但 Venera 的 images.dart 在源给了 headers 后不会再补默认 UA，
    //    所以取图时仍要自己带全 UA（见 imageHeaders）。
    get listHeaders() {
        return {
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            // ⚠️ 只保留 gzip/deflate，去掉 br（br 曾触发 CF 托管质询）
            "Accept-Encoding": "gzip, deflate",
            "Referer": this.baseUrl + "/",
            "Sec-Fetch-Site": "none",
            "Sec-Fetch-User": "?1",
            "Sec-Fetch-Mode": "navigate",
        }
    }

    get apiHeaders() {
        return {
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Accept-Encoding": "gzip, deflate",
            "Content-Type": "application/json",
            "Referer": this.baseUrl + "/",
            "Sec-Fetch-Site": "same-origin",
            "Sec-Fetch-Mode": "cors",
        }
    }

    /// 取图头：完整浏览器头。
    /// ⚠️ Accept 绝不含 image/avif，也绝不含通配 —— 通配会匹配到 avif，
    ///    而安卓端 Flutter 解不开 AVIF（会导致整章白屏 Could not decompress image）。
    ///    本站实测四格矩阵全 200，带头是稳妥的浏览器化写法。
    _imageHeaders() {
        return {
            "User-Agent": DingManhua.webUA,
            "Accept": "image/webp,image/png,image/gif,image/jpeg,image/bmp,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "Referer": this.baseUrl + "/",
        }
    }

    static webUA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    // ── HTTP 封装 ───────────────────────────────────────────────────────
    async _get(url) {
        let res
        try {
            res = await Network.get(url, this.listHeaders)
        } catch (e) {
            // 把底层异常翻成人话，不把裸错误丢给用户
            throw "顶漫画：请求失败（" + this.baseUrl + "）\n" + String(e).slice(0, 160)
        }
        if (!res || res.status !== 200) {
            let code = res ? res.status : "无响应"
            if (code === "无响应" || code === 0) {
                throw "顶漫画：无法连接站点 " + this.baseUrl + "，请在设置里检查站点地址是否已变更。"
            }
            throw "顶漫画：站点返回异常状态 " + code + "（" + url + "）"
        }
        return res
    }

    async _getDoc(url) {
        let res = await this._get(url)
        return new HtmlDocument(res.body)
    }

    /// POST /comic/{id} 取全量章节。
    /// ⚠️ 这是本源的命门：详情页 HTML 只渲染 24 章，全量必须走这个 POST。
    async _fetchAllChapters(comicId) {
        let url = this.baseUrl + "/comic/" + comicId
        let res
        try {
            res = await Network.post(url, this.apiHeaders, Convert.encodeUtf8("{}"))
        } catch (e) {
            throw "顶漫画：章节列表请求失败\n" + String(e).slice(0, 160)
        }
        if (!res || res.status !== 200) {
            let code = res ? res.status : "无响应"
            throw "顶漫画：章节列表接口返回异常状态 " + code + "（漫画 id=" + comicId + "）"
        }
        let json
        try {
            json = JSON.parse(res.body)
        } catch (e) {
            throw "顶漫画：章节列表返回的不是合法 JSON（漫画 id=" + comicId + "）"
        }
        if (!json || json.code !== 0) {
            let msg = json && json.message ? json.message : "未知错误"
            throw "顶漫画：章节接口返回 code=" + (json ? json.code : "null") + " " + msg
        }
        if (!json.data || !json.data.chapters || !json.data.chapters.length) {
            return []
        }
        return json.data.chapters
    }

    // ── 章节排序 ────────────────────────────────────────────────────────
    /**
     * 把接口返回的 chapters 规整成「id 升序」的条目数组。
     *
     * 🔴 为什么不能用 chapterNum：实测「第1话」的 chapterNum=44，
     *    而「序 诸天最强神祇」的 chapterNum=134 —— 该字段在本站是乱序的
     *    （疑似导入批次号），拿它排序会得到完全错误的阅读顺序。
     * 🔴 为什么用 id：章节页的「上一章/下一章」链接交叉验证了
     *    /chapter/8277-2332720 的 prev=2332719、next=2332721，
     *    即 id 严格升序 = 阅读顺序（序 → 第1话 → 第2话 …）。
     *
     * @returns {{id:number, title:string, num:number, path:string}[]}
     */
    _normalizeChapters(raw) {
        let entries = []
        for (let i = 0; i < raw.length; i++) {
            let c = raw[i]
            if (!c) continue
            let id = parseInt(c.id, 10)
            if (isNaN(id)) continue
            entries.push({
                id: id,
                title: String(c.chapterName || c.name || ("第" + (i + 1) + "话")).trim(),
                // chapterNum 仅作日志参考，不参与排序
                num: parseInt(c.chapterNum, 10),
                path: String(c.chapterPath || ""),
            })
        }
        // 升序：id 单调递增即阅读顺序
        entries.sort((a, b) => a.id - b.id)
        return entries
    }

    /**
     * 章节清单快照日志 —— 限量、只打一次、只打印不修改。
     * 用途：真机出现「前 N 话能看、后面某话起失败」时，
     * 这段日志是唯一能定位「第 N 话哪里不同」的入口。
     */
    _logChapterSnapshot(entries, comicId) {
        if (DingManhua._snapshotLogged) return
        DingManhua._snapshotLogged = true
        try {
            let lines = []
            let n = Math.min(entries.length, 16)
            for (let i = 0; i < n; i++) {
                lines.push(
                    "  #" + (i + 1) +
                    " id=" + entries[i].id +
                    " path=" + (entries[i].path || "(空)") +
                    " 标题=" + entries[i].title
                )
            }
            if (entries.length > n) {
                lines.push("  …（共 " + entries.length + " 章，仅列出前 " + n + " 章）")
            }
            this.logger.info(
                "顶漫画 章节清单快照（comic id=" + comicId + "，共 " + entries.length + " 章）\n" +
                lines.join("\n")
            )
        } catch (e) {
            // 写日志绝不能影响主流程
        }
    }

    // ── 列表解析 ────────────────────────────────────────────────────────
    /**
     * 解析 article.manga-card 卡片。
     * 结构（实测）：
     *   <article class="manga-card"><a href="/comic/6181.html">
     *     <div class="manga-image">
     *       <img class="lazy" data-src="…/cover.webp" alt="應天之門">
     *       <span class="cover-badge chapter-badge">第45话</span>
     *     <div class="manga-info"><div class="manga-title">應天之門</div>
     *   </a></article>
     */
    _parseCards(doc) {
        let comics = []
        let nodes = doc.querySelectorAll("article.manga-card")
        for (let i = 0; i < nodes.length; i++) {
            let card = nodes[i]
            let link = card.querySelector("a")
            if (!link) continue
            let href = link.attributes.href
            if (!href) continue
            let m = String(href).match(/\/comic\/(\d+)\.html/)
            if (!m) continue

            // 标题：优先 .manga-title，其次 img 的 alt
            let title = ""
            let tEl = card.querySelector(".manga-title")
            if (tEl) title = String(tEl.text || "").trim()
            if (!title) {
                let img = card.querySelector("img")
                if (img) title = String(img.attributes.alt || "").trim()
            }
            if (!title) continue

            // 封面：懒加载属性 data-src（src 是 loading.svg 占位）
            let cover = ""
            let img = card.querySelector("img")
            if (img) {
                cover = String(img.attributes["data-src"] || img.attributes.src || "").trim()
            }

            // 副标题：卡片上的最新话徽章
            let sub = ""
            let badge = card.querySelector(".chapter-badge")
            if (badge) sub = String(badge.text || "").trim()

            comics.push(new Comic({
                id: m[1],
                title: title,
                subtitle: sub,
                cover: cover,
            }))
        }
        return comics
    }

    /**
     * 解析 a.update-item（/new 页专用结构）。
     *   <a class="update-item" href="/comic/6181.html">
     *     <div class="update-thumb"><img class="lazy" data-src="…/cover.webp"></div>
     *     <div class="update-copy"><strong>應天之門</strong><span>灰原药</span></div>
     *     <time class="update-time">2026-10-03 11:47</time>
     */
    _parseUpdateItems(doc) {
        let comics = []
        let nodes = doc.querySelectorAll("a.update-item")
        for (let i = 0; i < nodes.length; i++) {
            let node = nodes[i]
            let href = node.attributes.href
            if (!href) continue
            let m = String(href).match(/\/comic\/(\d+)\.html/)
            if (!m) continue

            let strong = node.querySelector("strong")
            let title = strong ? String(strong.text || "").trim() : ""
            if (!title) {
                let img = node.querySelector("img")
                if (img) title = String(img.attributes.alt || "").trim()
            }
            if (!title) continue

            let cover = ""
            let img = node.querySelector("img")
            if (img) cover = String(img.attributes["data-src"] || img.attributes.src || "").trim()

            // 副标题用更新时间 + 作者
            let sub = ""
            let time = node.querySelector(".update-time")
            if (time) sub = String(time.text || "").trim()
            let author = node.querySelector(".update-copy span")
            if (author) {
                let a = String(author.text || "").trim()
                if (a) sub = sub ? a + " · " + sub : a
            }

            comics.push(new Comic({
                id: m[1],
                title: title,
                subtitle: sub,
                cover: cover,
            }))
        }
        return comics
    }

    /**
     * 解析 a.rank-row（/hot 的三个桌面榜单：新作榜 / 周热榜 / 月热榜，各 10 条）。
     *   <li><a class="rank-row" href="/comic/2405.html">
     *     <b class="rank-index">10</b>
     *     <img class="rank-cover lazy" data-src="…/cover.webp" alt="三流反派的学院生存记">
     *     <span class="rank-copy"><strong>三流反派的学院生存记</strong><span>第123话</span></span>
     *   </a></li>
     *
     * ⚠️ /hot 页同时存在**移动版** tab 面板（a.rank-card × 27），
     *    内容与桌面榜单重复。这里只取桌面版 rank-row，避免同一批漫画出现两遍。
     */
    _parseRankRows(doc) {
        let comics = []
        let nodes = doc.querySelectorAll("a.rank-row")
        for (let i = 0; i < nodes.length; i++) {
            let node = nodes[i]
            let href = node.attributes.href
            if (!href) continue
            let m = String(href).match(/\/comic\/(\d+)\.html/)
            if (!m) continue

            let strong = node.querySelector("strong")
            let title = strong ? String(strong.text || "").trim() : ""
            if (!title) {
                let img = node.querySelector("img")
                if (img) title = String(img.attributes.alt || "").trim()
            }
            if (!title) continue

            let cover = ""
            let img = node.querySelector("img")
            if (img) cover = String(img.attributes["data-src"] || img.attributes.src || "").trim()

            // 副标题：最新话（rank-copy 里的第二个 span）
            let sub = ""
            let copy = node.querySelector(".rank-copy")
            if (copy) {
                let spans = copy.querySelectorAll("span")
                if (spans.length > 0) sub = String(spans[spans.length - 1].text || "").trim()
            }
            if (!sub) {
                let b = node.querySelector("b")
                if (b) sub = "NO." + String(b.text || "").trim()
            }

            comics.push(new Comic({
                id: m[1],
                title: title,
                subtitle: sub,
                cover: cover,
            }))
        }
        return comics
    }

    /**
     * 解析 a.all-rank-row（全站排行榜，第 1 名是独立的冠军主推位，故本榜只有 9 条）。
     *   <a class="all-rank-row" href="/comic/11019.html">
     *     <b class="rank-hot">2</b>
     *     <span class="all-rank-work"><img class="lazy" data-src="…"><strong>顶级气运…</strong></span>
     *     <span class="all-rank-author">星空社</span><em>8203</em>
     */
    _parseAllRankRows(doc) {
        let comics = []
        let nodes = doc.querySelectorAll("a.all-rank-row")
        for (let i = 0; i < nodes.length; i++) {
            let node = nodes[i]
            let href = node.attributes.href
            if (!href) continue
            let m = String(href).match(/\/comic\/(\d+)\.html/)
            if (!m) continue

            let strong = node.querySelector("strong")
            let title = strong ? String(strong.text || "").trim() : ""
            if (!title) continue

            let cover = ""
            let img = node.querySelector("img")
            if (img) cover = String(img.attributes["data-src"] || img.attributes.src || "").trim()

            // 副标题：作者 + 热度
            let author = node.querySelector(".all-rank-author")
            let heat = node.querySelector("em")
            let parts = []
            if (author) { let a = String(author.text || "").trim(); if (a) parts.push(a); }
            if (heat) { let h = String(heat.text || "").trim(); if (h) parts.push("热度 " + h); }

            comics.push(new Comic({
                id: m[1],
                title: title,
                // ⚠️ Comic 用 `subtitle`（无 subTitle 回退）；只有 ComicDetails 才有回退
                subtitle: parts.join(" · "),
                cover: cover,
            }))
        }
        return comics
    }

    /**
     * 从 a[href^="/comic/"] 里兜底抓卡片。
     * 只在主选择器 0 命中时启用（防站点局部改版）。
     * ⚠️ 必须用卡片的**精确 class** 兜底，不能只匹配 href ——
     *    否则详情页底部的「相关推荐」会被混进列表。
     */
    _parseCardsLoose(doc) {
        let comics = []
        let seen = {}
        let links = doc.querySelectorAll('a[href*="/comic/"]')
        for (let i = 0; i < links.length; i++) {
            let a = links[i]
            let href = a.attributes.href
            if (!href) continue
            let m = String(href).match(/\/comic\/(\d+)\.html/)
            if (!m || seen[m[1]]) continue

            let img = a.querySelector("img")
            if (!img) continue
            let cover = String(img.attributes["data-src"] || "").trim()
            if (!cover) continue
            // 只接受真的像封面的地址（站点封面固定 …/cover.webp）
            if (cover.indexOf("/cover.") < 0) continue

            let title = String(img.attributes.alt || "").trim()
            if (!title) {
                let t = a.querySelector(".manga-title")
                if (t) title = String(t.text || "").trim()
            }
            if (!title) continue

            seen[m[1]] = true
            comics.push(new Comic({ id: m[1], title: title, cover: cover }))
        }
        return comics
    }

    /// 三层解析：主选择器 → 榜单/更新专用 → 宽松兜底
    _parseList(doc, kind) {
        let comics = []
        if (kind === "update") {
            comics = this._parseUpdateItems(doc)
        } else if (kind === "rank") {
            comics = this._parseRankRows(doc)
        } else if (kind === "allrank") {
            comics = this._parseAllRankRows(doc)
        } else {
            comics = this._parseCards(doc)
        }
        if (comics.length === 0) comics = this._parseCards(doc)
        if (comics.length === 0) comics = this._parseCardsLoose(doc)
        return comics
    }

    /**
     * 把「多个榜单各自带 <h2> 标题」的结构拆成分区。
     * /hot 的三个榜单是并列的 <section>：<h2>新作榜</h2><ol>…</ol>，
     * 站点没有给容器加可区分的 class，所以按 h2 文本 + 其后的 rank-row 归属切分。
     * @returns {{title:string, comics:Comic[]}[]}
     */
    _splitRankSections(doc, fallbackTitles) {
        // 按文档顺序收集 (h2 标题, 该标题之后、下一个 h2 之前的 rank-row 们)
        let out = []
        let nodes = doc.querySelectorAll("h2, a.rank-row")
        let current = null
        for (let i = 0; i < nodes.length; i++) {
            let el = nodes[i]
            let isHeading = String(el.attributes && el.attributes.tagName || "").toUpperCase() === "H2"
                || el.tagName === undefined
            // linkedom 不暴露 tagName 语义，这里改用元素是否含 href 判定
            let href = el.attributes ? el.attributes.href : undefined
            if (href === undefined) {
                // 没有 href → 是标题
                let t = String(el.text || "").trim()
                current = { title: t, comics: [] }
                out.push(current)
            } else {
                if (!current) continue
                let comic = this._parseOneRankRow(el)
                if (comic) current.comics.push(comic)
            }
        }
        // 丢掉没有条目的标题区，并给无标题的区一个兜底名
        let result = []
        let fi = 0
        for (let s of out) {
            if (s.comics.length === 0) continue
            let title = s.title
            if (!title) { title = (fallbackTitles && fallbackTitles[fi]) || "榜单"; fi++ }
            result.push({ title: title, comics: s.comics })
        }
        return result
    }

    /// 取 /hot 页面里某一个 h2 榜单分区的漫画列表（用于「排行榜」页的分榜）。
    _getRankSection(doc, title) {
        let sections = this._splitRankSections(doc, ["新作榜", "周热榜", "月热榜"])
        for (let s of sections) {
            if (s.title === title) return s.comics
        }
        return []
    }

    /// 解析单个 a.rank-row（供 _splitRankSections 复用）
    _parseOneRankRow(node) {
        let href = node.attributes ? node.attributes.href : undefined
        if (!href) return null
        let m = String(href).match(/\/comic\/(\d+)\.html/)
        if (!m) return null

        let strong = node.querySelector("strong")
        let title = strong ? String(strong.text || "").trim() : ""
        if (!title) {
            let img = node.querySelector("img")
            if (img) title = String(img.attributes.alt || "").trim()
        }
        if (!title) return null

        let cover = ""
        let img = node.querySelector("img")
        if (img) cover = String(img.attributes["data-src"] || img.attributes.src || "").trim()

        let sub = ""
        let copy = node.querySelector(".rank-copy")
        if (copy) {
            let spans = copy.querySelectorAll("span")
            if (spans.length > 0) sub = String(spans[spans.length - 1].text || "").trim()
        }

        return new Comic({ id: m[1], title: title, subtitle: sub, cover: cover })
    }

    /// 自限制分页：本页非空 → 还有下一页；本页空 → 已到尾页
    _resolveMaxPage(page, count) {
        return count > 0 ? page + 1 : page - 1
    }

    // ── 探索页 ──────────────────────────────────────────────────────────
    // 🔴🔴 每个分区**必须**声明 `type`，否则源导不进去。
    //    证据（Venera 客户端源码 lib/foundation/comic_source/parser.dart）：
    //      final String type = _getValue("explore[$i].type");   // 没写 → null
    //      if (type == "singlePageWithMultiPart") …            // 四个分支全不匹配
    //      else if (type == "multiPageComicList") …
//      else if (type == "multiPartPage") …
//      else if (type == 'mixed') …
//      switch (type) { … _ => throw ComicSourceParseException }   // ← 抛异常
    //    而 App 把它显示成 **`type 'Null' is not a subtype of type 'Iterable<dynamic>'`**
    //    （因为 loadMultiPart/loadPage/loadNext/loadMixed 全为 null，
    //      后续按 Iterable 读 null 就成了这句莫名其妙的话）。
    //    ⇒ type 合法值只有四个：singlePageWithMultiPart / multiPartPage /
    //      multiPageComicList / mixed。官方源无一例外都写了。
    // ── 导航首页（explore）──────────────────────────────────────────────
    // 只留「首页推荐」一块，导航页保持清爽。
    // 「最近更新 / 全站排行榜 / 榜单」已归入下方「分类页」（顶层 category + categoryComics）。
    explore = [
        {
            title: "顶漫画",
            type: "singlePageWithMultiPart",
            load: async () => {
                let doc = await this._getDoc(this.baseUrl + "/")
                return { comics: this._parseList(doc, "card") }
            },
        },
    ]

    // ════════════════════════════════════════════════════════════════════
    // 🔴🔴 头号坑（v1.0.4 根因，用户三次反馈「没有分类页」的真凶）：
    //     Venera 的「分类页」入口**只认顶层 `category`**，光有 categoryComics 不够！
    //
    //     查证 lib/foundation/comic_source/parser.dart:430 `_loadCategoryData()`：
    //         var doc = _getValue("category");
    //         if (doc?["title"] == null) return null;      // ← 无顶层 category ⇒ categoryData=null
    //     于是当一个源「有 categoryComics 但没有顶层 category」时：
    //       ① pages/settings/explore_settings.dart:217 `setCategoryPagesWidget()` 只收集
    //          `c.categoryData != null` 的源 ⇒ 本源**根本不出现在「添加分类页」列表里**；
    //       ② pages/categories_page.dart 的 tab 只保留 `categoryData?.key` 命中的源 ⇒ 无 tab；
    //       ③ foundation/comic_source/models.dart:547 `PageJumpTarget.jump` 里
    //          `ComicSource.find(sourceKey)!.categoryData!.key` —— categoryData 为 null 时
    //          **空断言直接崩** ⇒ 详情页点标签跳分类也一并废掉。
    //     ⇒ CategoryComicsPage（optionList 筛选页）**永远无法被打开** ⇒ 用户看到的「没有分类页」。
    //     官方源（copy_manga.js / baihehui.js …）统统 category + categoryComics 两个都写，缺一不可。
    //
    // parts 用旧式写法（itemType:"category"）：每个标签点击后
    //   → CategoryComicsPage(category = 标签名, param = categoryParams[i])
    //   → 再由下方 categoryComics.load(category, param, options, page) 加载。
    // 因此 categoryParams 用带前缀的值（c=地区 / t=题材 / 其余=榜单值），load 里可无歧义还原。
    // ⚠️ type 必须是 "fixed"：parser 旧式分支里 type 非 fixed/random 的 part 会被直接丢弃。
    // ════════════════════════════════════════════════════════════════════
    category = {
        title: "顶漫画",
        parts: [
            {
                name: "地区",
                type: "fixed",
                itemType: "category",
                categories: Object.keys(DingManhua.categoryMap),
                categoryParams: Object.keys(DingManhua.categoryMap).map(
                    (name) => "c" + DingManhua.categoryMap[name]
                ),
            },
            {
                name: "题材",
                type: "fixed",
                itemType: "category",
                categories: Object.keys(DingManhua.tagMap),
                categoryParams: Object.keys(DingManhua.tagMap).map(
                    (name) => "t" + DingManhua.tagMap[name]
                ),
            },
            {
                name: "榜单",
                type: "fixed",
                itemType: "category",
                categories: ["最近更新", "全站排行榜", "新作榜", "周热榜", "月热榜"],
                categoryParams: ["new", "allrank", "xinzuo", "zhou", "yue"],
            },
        ],
    }

    // ── 分类漫画（筛选页，由上面 category.parts 的标签点进来）─────────────
    // 🔴 optionList 契约（parser.dart:525-551）：必须是对象数组，每项含 `options:["值-显示名",...]`。
    //    切分：split("-") 后 removeAt(0) 取值、余下 join("-") 才是显示名 ⇒ **值里不能含 "-"**。
    //    每组首项用前导 "-"（如 "-全部"）⇒ key="" ⇒ 作「不筛选」的中性默认值，
    //    这样页面初始加载不会用默认值盖掉用户刚点的标签。
    // 🔴 options 数组的下标 = **可见的 optionList 组序号**（category_comics_page.dart:132
    //    传的 optionsValue 长度 = 过滤后的组数）。这里三组恒可见 ⇒
    //    options[0]=地区、options[1]=题材、options[2]=榜单。
    categoryComics = {
        optionList: [
            {
                label: "地区",
                options: ["-全部"].concat(
                    Object.keys(DingManhua.categoryMap)
                        .filter((name) => name !== "全部")
                        .map((name) => DingManhua.categoryMap[name] + "-" + name)
                ),
                notShowWhen: null,
                showWhen: null,
            },
            {
                label: "题材",
                options: ["-全部"].concat(
                    Object.keys(DingManhua.tagMap).map(
                        (name) => "t" + DingManhua.tagMap[name] + "-" + name
                    )
                ),
                notShowWhen: null,
                showWhen: null,
            },
            {
                label: "榜单",
                options: ["-默认", "new-最近更新", "allrank-全站排行榜",
                    "xinzuo-新作榜", "zhou-周热榜", "yue-月热榜"],
                notShowWhen: null,
                showWhen: null,
            },
        ],
        load: async (category, param, options, page) => {
            // 意图来源优先级：param（点的标签带的精确值）> category（标签显示名）> 页内 chips
            let cid = "0"
            let tid = "0"
            let rank = null

            let p = param === undefined || param === null ? "" : String(param).trim()
            if (p) {
                if (p.charAt(0) === "c") {
                    cid = p.slice(1)                    // 地区
                } else if (p.charAt(0) === "t") {
                    tid = p.slice(1)                    // 题材
                } else {
                    rank = p                            // 榜单：new/allrank/xinzuo/zhou/yue
                }
            } else {
                let name = category === undefined || category === null ? "" : String(category).trim()
                if (DingManhua.categoryMap[name] !== undefined) {
                    cid = DingManhua.categoryMap[name]
                } else if (DingManhua.tagMap[name] !== undefined) {
                    tid = DingManhua.tagMap[name]
                } else if (DingManhua.rankMap[name] !== undefined) {
                    rank = DingManhua.rankMap[name]
                } else if (/^\d+$/.test(name)) {
                    cid = name                          // 兼容旧式「查看更多」直接传纯数字 id
                }
            }

            // 页内筛选 chips 覆盖（空串 = 沿用上面的选择）
            let _s = (x) => (x === undefined || x === null) ? "" : String(x).trim()
            if (Array.isArray(options) && options.length > 0) {
                let v0 = _s(options[0])
                if (v0 !== "") cid = v0
                let v1 = _s(options[1])
                if (v1 !== "") tid = v1.charAt(0) === "t" ? v1.slice(1) : v1
                let v2 = _s(options[2])
                if (v2 !== "") rank = v2
            }

            // 选了榜单/更新 ⇒ 走固定榜单端点（榜单不接 category/tag，与地区/题材互斥）
            if (rank) {
                let comics = []
                try {
                    if (rank === "new") {
                        let doc = await this._getDoc(this.baseUrl + "/new")
                        comics = this._parseList(doc, "update")
                    } else if (rank === "allrank") {
                        let doc = await this._getDoc(this.baseUrl + "/hot")
                        comics = this._parseList(doc, "allrank")
                    } else {
                        // xinzuo/zhou/yue → /hot 里对应的 h2 榜单分区（值映射回显示名）
                        const sectionTitle = { xinzuo: "新作榜", zhou: "周热榜", yue: "月热榜" }[rank] || rank
                        let doc = await this._getDoc(this.baseUrl + "/hot")
                        comics = this._getRankSection(doc, sectionTitle)
                    }
                } catch (e) {
                    this.logger.warn("顶漫画 榜单加载失败(" + rank + "): " + String(e).slice(0, 120))
                    return { comics: [], maxPage: 1 }
                }
                // 榜单/更新是固定列表，没有服务端分页 ⇒ maxPage=1（避免无限「加载更多」）
                return { comics: comics, maxPage: 1 }
            }

            let url = this.baseUrl + "/sort?category=" + cid + "&tag=" + tid + "&page=" + page
            let doc = await this._getDoc(url)
            let comics = this._parseList(doc, "card")
            return { comics: comics, maxPage: this._resolveMaxPage(page, comics.length) }
        },
    }

    // ── 搜索 ────────────────────────────────────────────────────────────
    // 🔴 字段名必须是 `query`。实测 /search?q=xxx 会被忽略并返回全量 24 条（假命中），
    //    而 /search?query=zzzqqq999 正确返回 0 条 —— 用错字段名不报错，只会静默
    //    返回一堆无关漫画。
    search = {
        // 🔴 同 categoryComics：必须是 {options:[...]} 对象数组，
        //    否则 parser 的 `for (var option in element["options"])` 遍历 null 直接崩。
        optionList: [
            {
                label: "搜索范围",
                options: ["title-按标题搜索"],
                notShowWhen: null,
                showWhen: null,
            },
        ],
        load: async (keyword, options, page) => {
            let kw = String(keyword === undefined || keyword === null ? "" : keyword).trim()
            if (!kw) return { comics: [], maxPage: 1 }
            // 必须百分号编码：中文关键词未编码会被站点拒（400）
            let url = this.baseUrl + "/search?query=" + encodeURIComponent(kw) + "&page=" + page
            let doc = await this._getDoc(url)
            let comics = this._parseList(doc, "card")
            return { comics: comics, maxPage: this._resolveMaxPage(page, comics.length) }
        },
    }

    // ── 漫画详情 ────────────────────────────────────────────────────────
    comic = {
        // 🔴 loadInfo **不能**声明 async —— Venera 在解析期会对 comic 对象的
        //    某些字段求值。loadInfo 本身是运行期调用，async 是安全的；
        //    但 account 绝不能写成 getter（见文件头说明）。
        loadInfo: async (id) => {
            let comicId = String(id)
            let doc = await this._getDoc(this.baseUrl + "/comic/" + comicId + ".html")

            // 标题
            let title = ""
            let h1 = doc.querySelector("#mangaTitle")
            if (!h1) h1 = doc.querySelector("h1.manga-title")
            if (h1) title = String(h1.text || "").trim()

            // 封面
            let cover = ""
            let coverEl = doc.querySelector("#mangaCover")
            if (coverEl) cover = String(coverEl.attributes.src || "").trim()

            // 作者
            let author = ""
            let authorEl = doc.querySelector("#mangaAuthor")
            if (authorEl) author = String(authorEl.text || "").trim()

            // 状态（无 id，只能取 .meta-status 里的 span）
            let status = ""
            let statusEl = doc.querySelector(".meta-status span:not(.meta-label)")
            if (statusEl) status = String(statusEl.text || "").trim()

            // 简介
            let desc = ""
            let descEl = doc.querySelector("#mangaDescription")
            if (descEl) desc = String(descEl.text || "").trim()

            // 标签
            // 题材标签：站点是「题材链接」，用于拼接展示文案。
            // ⚠️ 不能作为 ComicDetails.tags 返回（那要求 Map<String, List<String>>），
            //    所以这里只用来丰富副标题/简介，信息不丢失。
            let tags = []
            let tagNodes = doc.querySelectorAll(".manga-tags a")
            for (let i = 0; i < tagNodes.length; i++) {
                let t = String(tagNodes[i].text || "").trim()
                if (t) tags.push(t)
            }

            // 章节：走 POST 接口拿全量（HTML 只有 24 章）
            let raw = await this._fetchAllChapters(comicId)
            let entries = this._normalizeChapters(raw)
            this._logChapterSnapshot(entries, comicId)

            if (entries.length === 0) {
                // 分诊文案：区分「源/请求问题」与「站点没数据」
                if (!title) {
                    throw "顶漫画：详情页解析失败（漫画 id=" + comicId + "），站点模板可能已改版。"
                }
                throw "顶漫画：《" + title + "》在站点上没有任何章节记录。" +
                    "这不是本源的问题——该作品条目已建但章节未上传，" +
                    "可到站点页面确认：" + this.baseUrl + "/comic/" + comicId + ".html"
            }

            // 建 chapters（保持 id 升序 = 阅读顺序）
            // 🔴 用**普通对象** {} 而非 new Map() —— flutter_qjs 把 JS 普通对象桥接成
            //    Dart 的 Map<String,dynamic>，而 new Map() 桥接后不一定能被
            //    `ComicChapters.fromJson` 当成 Map 收；普通对象最稳。
            let chapters = {}
            for (let i = 0; i < entries.length; i++) {
                chapters[String(entries[i].id)] = entries[i].title
            }

            // 副标题：作者 · 状态（题材不塞这里，避免副标题过长被截断）
            let subParts = []
            if (author) subParts.push(author)
            if (status) subParts.push(status)

            // 🔴🔴 头号坑（本版修复）：**必须**返回 `tags` 字段，且必须是
            //    Map<String, List<String>>（分组标签）。
            //    ComicDetails.fromJson 里 `tags = _generateMap(json["tags"])`，
            //    _generateMap 直接对入参做 `map.forEach` —— 不传 tags（即 null）会抛
            //    `type 'Null' is not a subtype of type 'Map<dynamic, dynamic>'`，
            //    整页（含章节）一起加载失败 ⇒ 用户看到「章节加载失败」。空站也至少给 {}。
            //    本站详情页的题材做成「题材」分组标签，详情页标签区即可正常展示。
            let tagsMap = {}
            if (tags.length) tagsMap["题材"] = tags

            return new ComicDetails({
                title: title,
                subTitle: subParts.join(" · "),
                cover: cover,
                description: desc,
                tags: tagsMap,
                chapters: chapters,
                // ⚠️ 站点没有评分数据 ⇒ **不返回 stars**。
                //    Dart: stars = (json["stars"] as num?)?.toDouble()
                //    写 0 会被 UI 当成真实评分渲染成「0 星」，不是「无评分」。
            })
        },

        loadEp: async (comicId, epId) => {
            let url = this.baseUrl + "/chapter/" + comicId + "-" + epId + ".html"
            let res = await this._get(url)
            let html = res.body

            // 🔴 图片地址三要素全部来自站点，源里只做拼接、绝不改写：
            //      var pasd = "https://image1.../mh/{bookHash}/{chapterPath}/"
            //      var num  = 44
            //      for (i=1..num) url = pasd + i + ".webp"
            //    ⚠️ 越界页返回 404（实测 num=44 时 p45 → 404），
            //       所以**绝不做**「多试一页」的探测式回退 —— 那是 404 生成器。
            let pasdMatch = html.match(/var\s+pasd\s*=\s*"([^"]+)"/)
            if (!pasdMatch) {
                throw "顶漫画：未能在章节页找到图片清单（chapter=" + epId + "）。" +
                    "若本话被站点下架或需要登录，请换个章节试试。"
            }
            let pasd = pasdMatch[1]
            // 站点可能忘记结尾斜杠，这里只补一个（不改动任何其他字符）
            if (pasd.charAt(pasd.length - 1) !== "/") pasd += "/"

            // num 的写法是 var num =eval("44") —— 兼容 eval 与普通数字两种形态
            let numMatch = html.match(/var\s+num\s*=\s*(?:eval\()?\s*"?(\d+)"?\s*\)?/)
            if (!numMatch) {
                throw "顶漫画：未能获取本章页数（chapter=" + epId + "）"
            }
            let count = parseInt(numMatch[1], 10)
            if (isNaN(count) || count <= 0) {
                throw "顶漫画：章节页数异常（chapter=" + epId + "，num=" + numMatch[1] + "）"
            }

            let images = []
            for (let i = 1; i <= count; i++) {
                images.push(pasd + i + ".webp")
            }

            // 一话一行的「作战计划」日志：真机 404/加载失败时，这一行是唯一线索。
            // token 脱敏（本站无 token，但保持留痕习惯）
            try {
                this.logger.info(
                    "顶漫画 本章 " + count + " 页 · 图床 " +
                    (pasd.split("/mh/")[0] || pasd) + " · 示例 " +
                    images[0].replace(/([a-f0-9]{8})[a-f0-9-]{20,}/g, "$1***")
                )
            } catch (e) {
                // 写日志绝不能影响取图
            }

            return { images: images }
        },

        // ── 标签点击跳分类 ──────────────────────────────────────────────
        // 🔴 签名是 (namespace, tag) 两个参数（见 parser.dart `_parseClickTagEvent`），
        //    单参数写法会拿到 undefined 的 tag。返回 {page, attributes:{category, param}}，
        //    param 必须是 optionList 里用过的**值**（不是显示名），否则筛选不生效。
        onClickTag: (namespace, name) => {
            let key = name ? String(name).trim() : ""
            if (!key) return {}
            let tagValue = DingManhua.tagMap[key]
            // 未收录的标签不跳（返回空对象 ⇒ parser 判定 res is! Map 而忽略）
            if (!tagValue) return {}
            // ⚠️ param 必须带 "t" 前缀：新 load 用前缀区分「地区(c)/题材(t)/榜单(值)」，
            //    裸数字 "4" 会被当成榜单值 ⇒ 跳到不存在的榜单。
            //    跳转要求源有顶层 category（否则 models.dart:547 的 categoryData! 空断言崩溃）。
            return { page: "category", attributes: { category: "全部", param: "t" + String(tagValue) } }
        },

        // ── 取图回调 ────────────────────────────────────────────────────
        // ⚠️ 官方源两种写法都有（挂在 comic 内 / 挂在 class 顶层），
        //    既然无法确认当前 Venera 版本读哪一处，两处都挂（零成本换确定性）。
        //    两处都指向同一个实现，headers 完全一致。
        onImageLoad: (url) => {
            return { url: url, method: "GET", headers: this._imageHeaders() }
        },
        onThumbnailLoad: (url) => {
            // ⚠️ 缩略图地址同样**原样使用**。loadThumbnail 没有 try/catch、
            //    也不认 onLoadFailed，但"提前改写地址"与"失败后换后缀"
            //    是同一个错的两种时机 —— 都会导致 404。
            return { headers: this._imageHeaders() }
        },
    }

    // ── 顶层也挂一份取图回调（见上方说明）────────────────────────────────
    onImageLoad(url, comicId, epId) {
        return { url: url, method: "GET", headers: this._imageHeaders() }
    }

    onThumbnailLoad(url) {
        return { headers: this._imageHeaders() }
    }
}
