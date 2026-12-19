
class Kagane extends ComicSource {
    // ------------------------------------------------------------------
    //  基础信息
    // ------------------------------------------------------------------

    name = "Kagane"

    key = "kagane"

    // ⚠️ 这个字符串是用户判断「到底导入了哪一版」的唯一依据，改代码必须同步改它。
    //    （harness 里有一条断言把 version 与头部文档声明的最高版本绑定，防止再漂移。）
    // v1.1.0：站点 2026-10 从 kagane.to 迁到 kagane.org（旧域已 NXDOMAIN）；
    //         同时移除「换后缀回退链」这条 404 生成器，改为同址重试一次。
    // v1.1.1：章节清单从 /series/{id} 的内嵌 series_books 拆到独立端点
    //         /series/{id}/books/index?fields=List（响应字段 books），双路兼容。
    // v1.1.2：books 是**列式数组**（行是 [book_id, sort_no, ...]，列名在 fields），
    //         不是对象数组；按 fields 映射成对象后才能取到 book_id。
    // v1.1.3：图片取流 404 —— cache_url 缺失时默认独立图床 kstatic.to（不再回落主域），
    //         路径改为站点 reader 当前使用的 /page/original/，并保留旧路径一次性回退。
    version = "1.1.3"

    minAppVersion = "1.6.0"

    // 本地源，无远端更新地址
    url = ""

    // ------------------------------------------------------------------
    //  常量
    // ------------------------------------------------------------------

    // ★ 2026-10 起站点主域迁到 kagane.org：
    //   kagane.to 在两家公共 DoH（Cloudflare / Google）均已 NXDOMAIN，
    //   Venera 日志里的 `tls handshake eof` 就是连这个死域的结果。
    //   MALSync issue #4286（2026-10-15）明确记录了这次迁移。
    static defaultBaseUrl = "kagane.org"

    // 老用户设置里残留的旧域，运行时自动映射到新域（不写回设置，避免解析期风险）
    static legacyHosts = ["kagane.to", "www.kagane.to"]

    // 图片是独立图床，不在主域上。清单没给 cache_url 时绝不能回落到主域
    // （那是技能文档里记过的「整章 404」坑），用这个已知图床域名兜底。
    static defaultCdnUrl = "https://kstatic.to"

    // 两条都是第三方实现里出现过的**真实**路径（不是猜后缀）：
    //   original/ = 站点 reader 当前使用；裸路径 = 旧实现，CDN 仍可能服务。
    // 只在下载失败时切换一次，且日志留痕。
    static imagePathVariants = [
        "/api/v2/books/page/original",
        "/api/v2/books/page",
    ]

    static pageSize = 35

    static missingCover = "https://kagane.org/image/none.webp"

    // 接口对大小写敏感："expected one of `Safe`, `Suggestive`, `Erotica`, `Pornographic`"
    static ratingOptions = [
        "Safe,Suggestive-普通（Safe + Suggestive）",
        "Safe,Suggestive,Erotica-含擦边（+Erotica）",
        "Safe,Suggestive,Erotica,Pornographic-全部（含成人）",
    ]

    // ⚠️ optionList 的选项串以 "-" 切分「值/显示文本」，因此值里不能出现 "-"。
    //    语言代码 zh-Hans / zh-Hant 含 "-"，故用无连字符的别名，再经 langMap 还原。
    static langOptions = [
        "all-全部语言",
        "en-英语",
        "zhHans-简体中文",
        "zhHant-繁體中文",
        "ja-日语",
        "ko-韩语",
        "es-西班牙语",
        "fr-法语",
        "de-德语",
        "pt-葡萄牙语",
        "ru-俄语",
        "id-印尼语",
        "vi-越南语",
        "th-泰语",
    ]

    static langMap = {
        all: null,
        en: "en",
        zhHans: "zh-Hans",
        zhHant: "zh-Hant",
        ja: "ja",
        ko: "ko",
        es: "es",
        fr: "fr",
        de: "de",
        pt: "pt",
        ru: "ru",
        id: "id",
        vi: "vi",
        th: "th",
    }

    static sortOptions = [
        "relevance-相关度",
        "avg_views_today,desc-今日热门",
        "avg_views_week,desc-本周热门",
        "avg_views_month,desc-本月热门",
        "total_views,desc-总人气",
        "updated_at,desc-最近更新",
        "created_at,desc-最新上架",
        "books_count,desc-章节最多",
        "series_name,asc-按名称",
    ]

    static formatOptions = [
        "Manga-Manga（日漫）",
        "Manhwa-Manhwa（韩漫）",
        "Manhua-Manhua（国漫）",
        "Comic-Comic（欧美）",
        "Other-Other（其他）",
    ]

    static statusOptions = [
        "Ongoing-连载中",
        "Completed-已完结",
        "Hiatus-休刊中",
        "Abandoned-已弃坑",
    ]

    // explore 首页分区（都是同一个搜索接口的不同排序）
    static homeSections = [
        { title: "今日热门", sort: "avg_views_today,desc" },
        { title: "本周热门", sort: "avg_views_week,desc" },
        { title: "最新更新", sort: "updated_at,desc" },
        { title: "新上架", sort: "created_at,desc" },
    ]

    /**
     * 省流模式的默认值。
     * ⚠️ 必须是 false：true 会让站点下发 JPEG XL（jxl），安卓端解码必失败。
     *    只有确认自己设备能解 jxl（部分桌面端）才值得打开。
     */
    static defaultDataSaver = false

    /** 本 App 可稳定解码的格式（只用于日志识别，不用于改写地址） */
    static safeFormats = ["webp", "jpg", "jpeg", "png", "gif", "bmp"]

    // ⚠️ v1.1.0 已删除 imageExtFallbacks / riskyFormats：
    //    「换后缀重试」本身就是 404 生成器 —— 站点按 page_id + 清单给的 ext 取文件，
    //    换个后缀就是请求一个不存在的对象，把「格式解不了」伪装成「地址 404」。
    //    现在唯一的回退是「同址重试一次」，地址一字不改。

    /**
     * 诊断类日志的条数上限（嗅探 / 回退各限 3 条）。
     * 图片是热路径：一话几十页，不设上限会把日志刷爆，反而看不到别的错误。
     * 3 条已经足够回答"到底收到了什么格式"。
     */
    static logLimit = 3

    /** 同址重试去重集合：同一地址最多重试一次，防止打转 */
    static retriedUrls = new Set()


    /**
     * 图片魔数表：命中即返回格式名。
     * 用于 onResponse 嗅探站点实际下发的字节格式，不信任 URL 后缀。
     */
    static imageMagics = [
        { ext: "jxl", hex: "ff0a" },
        { ext: "jxl", hex: "0000000c4a584c20" },
        { ext: "png", hex: "89504e47" },
        { ext: "jpg", hex: "ffd8ff" },
        { ext: "gif", hex: "47494638" },
        { ext: "bmp", hex: "424d" },
    ]

    // ------------------------------------------------------------------
    //  派生地址
    // ------------------------------------------------------------------

    get baseUrl() {
        let raw = this.loadSetting("base_url") || Kagane.defaultBaseUrl
        let host = String(raw)
            .trim()
            .replace(/^https?:\/\//i, "")
            .replace(/\/+$/, "")
        if (!host) host = Kagane.defaultBaseUrl
        // 老用户本地保存的 kagane.to 已 NXDOMAIN，自动迁移到新域。
        // 只在内存里映射，不 saveData —— getter 若被解析期意外读到，写回会触发
        // js_engine 的 load_setting 空断言（见 account 注释）。
        if (Kagane.legacyHosts.indexOf(host.toLowerCase()) !== -1) {
            host = Kagane.defaultBaseUrl
        }
        return `https://${host}`
    }

    get apiUrl() {
        return `${this.baseUrl}/api/v2`
    }

    // ------------------------------------------------------------------
    //  初始化
    // ------------------------------------------------------------------

    init() {
        this.logger = {
            error: (msg) => log("error", this.name, msg),
            info: (msg) => log("info", this.name, msg),
            warn: (msg) => log("warning", this.name, msg),
        }

        /**
         * 统一请求头。
         *
         * ⚠️ 三个"看起来多余其实要命"的点：
         *
         * 1) **绝不写 `user-agent`**。Venera 的 `js_engine.dart` 在缺省时会注入一个
         *    桌面版 `webUA`（Windows Chrome 119），而 `CloudflareInterceptor.onRequest`
         *    只有在「cookie 头里已含 cf_clearance」时才把它换成 WebView 的真实 UA
         *    （`appdata.implicitData['ua']`）。cf_clearance 是**绑定 UA** 的，所以
         *    UA 交给 Venera 管最稳，源里写死任何一个值都会让验证结果作废。
         *
         * 2) **`accept-encoding` 必须显式去掉 `br`**。同类 CF 站点（mycomic.com）实测：
         *    请求头带 `gzip, deflate, br` 且整体不够"浏览器化"时，CF 会直接回
         *    `403 + Cf-Mitigated: challenge`。只保留 `gzip, deflate` 即可放行。
         *
         * 3) **`sec-fetch-*` 要成套**。缺 `sec-fetch-site` 的 XHR 是天然的"非浏览器"信号；
         *    这里请求都是同源 XHR，所以给 `same-origin` + `cors` + `empty`。
         */
        this.jsonHeaders = () => {
            let h = {
                accept: "application/json, text/plain, */*",
                "accept-language": "en-US,en;q=0.9",
                "accept-encoding": "gzip, deflate",
                "content-type": "application/json",
                origin: this.baseUrl,
                referer: `${this.baseUrl}/`,
                "sec-fetch-site": "same-origin",
                "sec-fetch-mode": "cors",
                "sec-fetch-dest": "empty",
            }
            // 逃生舱：CF 即使拿到 cf_clearance 仍反复拦截时，多半是 rhttp(Rust) 的
            // TLS 指纹被判定为机器人。切到 dart:io 换一套 TLS 栈通常能过。
            // 该分支由 Venera 的 js_engine 特判（`headers['http_client'] == "dart:io"`）。
            if (this.loadSetting("use_dart_io")) h["http_client"] = "dart:io"
            return h
        }

        /**
         * 统一 JSON 请求：自动带同源 Origin/Referer；CF 拦截时把异常改写成
         * 「首页 + CloudflareException」再上抛，交给 Venera 自动过验证。
         */
        this.fetchJson = async (url, opts) => {
            let o = opts || {}
            let method = o.method || "GET"
            let headers = o.headers || this.jsonHeaders()
            let payload = o.payload

            let res
            try {
                res = await Network.sendRequest(method, url, headers, payload)
            } catch (e) {
                if (this.isCloudflareException(e)) {
                    this.logCloudflareFailure(url, e)
                    // 注意：这里必须改写后再抛，否则 Venera 会把 WebView 开到 API 地址上
                    throw this.redirectCloudflare(e)
                }
                // ★ v1.1.0：TLS 握手失败（tls handshake eof）绝不是 CF 拦截。
                //   旧版在 catch 里无条件打「CF 拦截」日志，把域名失效误报成人机验证，
                //   害得用户反复去点验证。这里按真实异常分诊，并给出可操作的中文提示。
                this.logNetworkFailure(url, e)
                throw (
                    `无法连接站点 ${this.baseUrl}（域名失效 / 网络不通 / TLS 握手失败）。` +
                    `若站点再次换域，请在设置里修改站点域名。原始错误：${String(e).slice(0, 240)}`
                )
            }
            this.assertNotBlocked(res, url)
            if (res.status !== 200) {
                throw `请求失败 [${res.status}] ${url}\n${await this.describeResponse(res)}`
            }
            try {
                return JSON.parse(res.body)
            } catch (e) {
                throw `响应不是合法 JSON：${url}\n${await this.describeResponse(res)}`
            }
        }

        /**
         * 把响应的关键信息压缩成一段文字，用于排障。
         * 真机上有问题时，用户截图里的这段文字就是唯一线索 —— 所以要带上
         * 状态码、cf-mitigated 头、cf_clearance 是否存在、以及响应体开头。
         */
        this.describeResponse = async (res) => {
            let bits = []
            bits.push(`状态 ${res && res.status}`)
            let mit = this.headerOf(res, "cf-mitigated")
            if (mit) bits.push(`cf-mitigated=${mit}`)
            let ct = this.headerOf(res, "content-type")
            if (ct) bits.push(`type=${ct}`)
            let body = res && res.body ? String(res.body) : ""
            bits.push(body.length === 0 ? "响应体为空" : `响应体「${body.slice(0, 120).replace(/\s+/g, " ")}」`)
            bits.push(await this.cfDiagnostics())
            return bits.join(" · ")
        }

        /**
         * Cloudflare 排障信息：cf_clearance 到底有没有被 App 收下。
         * 这是分辨两类失败的**关键分水岭**：
         *   - 「无 cf_clearance」→ 验证流程没把 cookie 存进来（去走一次验证）
         *   - 「有 cf_clearance 仍被拦」→ cookie 存住了但被判无效，
         *      几乎必然是 UA 与签发时不匹配（或 TLS 指纹被判为机器人）
         */
        this.cfDiagnostics = async () => {
            try {
                let cookies = Network.getCookies(this.baseUrl)
                // init.js 里 getCookies 是 sendMessage 包装，可能同步也可能返回 Promise
                if (cookies && typeof cookies.then === "function") cookies = await cookies
                cookies = cookies || []
                for (let i = 0; i < cookies.length; i++) {
                    if (String(cookies[i].name) === "cf_clearance") {
                        return `cf_clearance=有(${String(cookies[i].value || "").slice(0, 6)}…)`
                    }
                }
                return `cf_clearance=无(该域共 ${cookies.length} 个 cookie)`
            } catch (e) {
                return "cf_clearance=读取失败"
            }
        }
    }

    // ------------------------------------------------------------------
    //  Cloudflare 自动过验证：把 WebView 指向首页
    // ------------------------------------------------------------------

    /**
     * 把 Venera 的 CloudflareException 改写为「指向站点首页」的版本。
     *
     * 为什么必须改写（真机实测踩坑）：
     *   Venera 的 `lib/network/cloudflare.dart` 在捕获 403 + `cf-mitigated: challenge`
     *   后抛 `CloudflareException(url)`，而恢复流程是
     *       `AppWebview(initialUrl: url, ...)`   ← 直接开在**出错的那个 URL**
     *   本源首批请求全是 POST 的 API 地址；浏览器用 GET 打开它只会得到站点的
     *   「Content type error」，页面里既没有挑战标记（`challenge-platform` /
     *   `__cf_chl_opt`），CF 也不会因此下发 cf_clearance。于是 `check()` 走到
     *       if (cookies 里没有 cf_clearance) return;   // 静默返回
     *   WebView 就**永远停在那里**，用户看到的就是一个卡住的 API 错误页。
     *
     *   正确做法是让 WebView 打开站点**首页**（HTML 页面）：CF 会正常展示挑战、
     *   解决后写入 cf_clearance，`check()` 才会保存 Cookie 并自动关闭页面。
     *   第三方 Kagane 扩展的 `getCloudflareBypassRequestAsync()` 返回的也正是
     *   `BASE_URL` + GET，与此一致。
     *
     * 改写是无害的：即使原本失败的就是首页，结果字符串也完全一样。
     */
    redirectCloudflare(e) {
        if (String(e).indexOf("CloudflareException") === -1) return e
        return `CloudflareException: ${this.baseUrl}/`
    }

    /**
     * CF 拦截时记一笔日志（CF 路径的错误文案由 Venera 固定渲染成
     * "Cloudflare verification required"，看不到细节，所以只能靠日志）。
     * 用户可在错误页点「导出日志」把 log.txt 发出来。
     */
    logCloudflareFailure(url, e) {
        try {
            this.cfDiagnostics()
                .then((d) => {
                    try {
                        this.logger.warn(
                            `CF 拦截 ${url} · ${d} · 原始异常「${String(e).slice(0, 200)}」`
                        )
                    } catch (_) {}
                })
                .catch(() => {})
        } catch (_) {}
    }

    /** 非 CF 的网络层失败（DNS / TLS / 连接被重置）——与 CF 拦截严格区分 */
    logNetworkFailure(url, e) {
        try {
            this.logger.warn(
                `网络请求失败（非 CF）${url} · 域名 ${this.baseUrl} · ` +
                `原始异常「${String(e).slice(0, 240)}」`
            )
        } catch (_) {}
    }

    // ------------------------------------------------------------------
    //  工具
    // ------------------------------------------------------------------

    /** 响应头大小写不敏感读取（Venera 回传的是它自己的 Map，别假设大小写） */
    headerOf(res, name) {
        if (!res || !res.headers) return null
        let keys = Object.keys(res.headers)
        let want = String(name).toLowerCase()
        for (let i = 0; i < keys.length; i++) {
            if (keys[i].toLowerCase() === want) return res.headers[keys[i]]
        }
        return null
    }

    /**
     * ★ 权威判据：CF 托管挑战会把 `Cf-Mitigated: challenge` 写进响应头。
     *
     * 真机活体实测（2026-09，本机出口 IP 被挑战时）：
     *     GET https://kagane.to/api/v2/genres/list
     *     → 403 · server=cloudflare · cf-mitigated=challenge · **响应体为空**
     *
     * 「响应体为空」这一点极其关键：光靠扫 HTML 特征串（challenge-platform 等）
     * **永远命中不了**这个挑战页，于是会被误判成"说不清的 403"，把用户引去走
     * 手动验证 —— 而手动路径（`loginWithWebview`）不会写 `appdata.implicitData['ua']`，
     * cf_clearance 与 UA 对不上，验证完照样失败，形成死循环。
     *
     * 所以：只要看见这个头，就必须走**自动通道**（抛出机器可读的 CloudflareException）。
     */
    isCfMitigated(res) {
        let v = this.headerOf(res, "cf-mitigated")
        return v != null && String(v).toLowerCase().indexOf("challenge") !== -1
    }

    /**
     * 判断响应是否被 Cloudflare 拦截。
     * 先看 cf-mitigated 头（最权威），再看特征串（managed challenge 与硬封两种页面都覆盖），
     * 最后看「403/503 + 响应体是 HTML 或为空」——kagane 整站挂在 CF 后，
     * 站点自身不会返回 HTML 错误页，所以这两个启发式不会误伤正常接口。
     * 注意不要把所有 403 都当 CF：接口返回的 JSON 403（如 token 无效）必须
     * 原样暴露给上层，否则会把"令牌问题"伪装成"人机验证问题"。
     */
    isChallenge(res) {
        if (!res) return false
        if (this.isCfMitigated(res)) return true
        if (this.hasChallengeMarkers(res)) return true

        let status = res.status
        let body = res.body ? String(res.body) : ""
        if (status === 403 || status === 503) {
            // 空响应体的 403/503 = CF 挑战的实测形态，直接算拦截
            if (body.length === 0) return true
            let lower = body.toLowerCase()
            if (lower.indexOf("<!doctype") !== -1) return true
            if (lower.indexOf("<html") !== -1) return true
        }
        return false
    }

    /** 响应体里是否有 Cloudflare 挑战页的明确特征 */
    hasChallengeMarkers(res) {
        if (!res || !res.body) return false
        let lower = String(res.body).toLowerCase()
        if (lower.indexOf("challenge-platform") !== -1) return true
        if (lower.indexOf("cf-browser-verification") !== -1) return true
        if (lower.indexOf("__cf_chl_") !== -1) return true
        if (lower.indexOf("just a moment") !== -1) return true
        if (lower.indexOf("attention required") !== -1) return true
        return false
    }

    assertNotBlocked(res, url) {
        if (!this.isChallenge(res)) return

        // 明确是 CF（有 cf-mitigated 头 / 有挑战页特征 / 403-503 空体）
        // → 抛机器可读的 CloudflareException，让 Venera 自动弹 WebView 过一次验证。
        // URL 已改写为站点首页（§redirectCloudflare），否则 WebView 会开在 POST 接口上卡死。
        throw `CloudflareException: ${this.baseUrl}/`
    }

    /** 把 "a-b" 选项串解析为 [值, 文本] */
    splitOption(opt) {
        let s = String(opt == null ? "" : opt)
        let i = s.indexOf("-")
        if (i < 0) return [s, s]
        return [s.slice(0, i), s.slice(i + 1)]
    }

    /**
     * 从 Venera 传入的已选项数组里取第 idx 个的「值」。
     * Venera 传进来的每一项是原始的 "值-文本" 串；未选择时为空串，
     * 此时必须返回 fallback（=不过滤），绝不能用选项表里的第 N 项去顶替。
     */
    pickValue(selected, idx, fallback) {
        if (!selected) return fallback
        let raw = selected[idx]
        if (raw === undefined || raw === null || raw === "") return fallback
        let value = this.splitOption(raw)[0]
        return value === "" ? fallback : value
    }

    /** 读取设置里的内容分级数组 */
    ratings() {
        let raw = this.loadSetting("content_rating") || Kagane.ratingOptions[0]
        let def = this.splitOption(Kagane.ratingOptions[0])[0]
        let val = this.splitOption(raw)[0] || def
        return val.split(",").filter((x) => x)
    }

    /**
     * 是否向站点请求「省流」图片（is_datasaver=true）。
     *
     * ⚠️ 契约（实测 fixture 证实）：省流模式下站点下发 JPEG XL，而非省流下发 webp。
     *    安卓 Flutter 解不了 jxl → 界面报 `Could not decompress image`。
     *    故默认 false。
     *
     * ⚠️ 设置项用了**新的 key** `image_datasaver`：Venera 的 default 只在
     *    「从未保存过该 key」时生效，不会覆盖旧值。老版本把 `data_saver` 存成了
     *    true，若沿用旧 key，升级后依旧会拿到 jxl。换 key 等于自动迁移。
     */
    useDataSaver() {
        let v = this.loadSetting("image_datasaver")
        return v === undefined || v === null ? Kagane.defaultDataSaver : !!v
    }

    /** 站点封面地址；无封面时返回一个必定 404 的占位（App 会画自己的占位图） */
    coverUrl(imageId) {
        if (!imageId) return Kagane.missingCover
        return `${this.apiUrl}/image/${imageId}/compressed`
    }

    coverFromSeries(seriesCovers) {
        if (Array.isArray(seriesCovers) && seriesCovers.length > 0) {
            return this.coverUrl(seriesCovers[0].image_id)
        }
        return Kagane.missingCover
    }

    /**
     * 图片请求头：站点图片走 CDN，必须带同源 Referer。
     *
     * ⚠️ v1.1.0：Accept 里绝不声明 avif/apng，也绝不含图片通配或全通配（通配仍会匹配 avif）。
     *    站在 Cloudflare 后的图片 CDN 会按 Accept 做内容协商，同一个 .webp URL
     *    可能下发 AVIF 字节；安卓 Flutter 解码器不支持 AVIF → `Could not decompress image`。
     *    只声明设备确实能解的格式，从源头断掉这条路径。
     */
    imageHeaders() {
        return {
            accept: "image/webp,image/png,image/gif,image/jpeg,image/bmp",
            referer: `${this.baseUrl}/`,
            origin: this.baseUrl,
        }
    }

    /**
     * 章节展示名。
     * 站点标题常常自带话数（"Chapter 12"、"第 12 话 xxx"），直接拼前缀会变成
     * 「第 12 话 · 第 12 话 xxx」。这里把标题里重复的话数标记剥掉：
     *   - 剥完为空  → 只显示前缀（"第 12 话"）
     *   - 还有剩余  → 显示「前缀 · 剩余」（"第 1.5 话 · Extra"）
     */
    chapterTitle(book, index) {
        let no = book.chapter_no
        // 索引里的 chapter_no 可能是 "2.0"：只去掉纯 .0 尾巴（"2.5" 原样保留）
        if (no !== null && no !== undefined) {
            no = String(no).trim().replace(/\.0+$/, "")
        }
        let hasNo = no !== null && no !== undefined && String(no).trim() !== ""
        let vol = book.volume_no
        let hasVol = vol !== null && vol !== undefined && String(vol).trim() !== ""

        let prefix = ""
        if (hasVol) prefix += `Vol.${vol} `
        prefix += hasNo ? `第 ${no} 话` : `#${index + 1}`

        let title = book.title ? String(book.title).trim() : ""
        if (!title) return prefix

        let rest = title
        if (hasNo) {
            let n = String(no).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            // 匹配开头的话数标记：可选 Chapter/Ch./第 前缀 + 数字 + 可选「话/章/回/集」+ 可选分隔符
            // (?![\d.]) 保证 "1" 不会吃掉 "1.5"
            let re = new RegExp(
                "^\\s*(?:chapter|chap|ch\\.?|episode|ep\\.?|volume|vol\\.?|第)?\\s*" +
                n +
                "(?![\\d.])\\s*(?:话|話|章|回|集)?\\s*[.\\-–—:：·]?\\s*",
                "i"
            )
            rest = title.replace(re, "").trim()
            if (!rest) return prefix
        }
        return `${prefix} · ${rest}`
    }

    /** 把搜索结果条目转成 Comic */
    parseComic(item, sourceTitles) {
        let sub = []
        if (typeof item.current_books === "number") sub.push(`${item.current_books} 话`)
        if (item.start_year) sub.push(String(item.start_year))
        let title = item.title ? String(item.title).trim() : ""
        if (sourceTitles && item.source_id && sourceTitles[item.source_id]) {
            title = `${title} [${sourceTitles[item.source_id]}]`
        }
        let comic = new Comic({
            id: String(item.series_id),
            title: title,
            cover: this.coverUrl(item.cover_image_id),
        })
        if (sub.length > 0) comic.subTitle = sub.join(" · ")
        let alt = item.alternate_titles
        if (Array.isArray(alt) && alt.length > 0) {
            comic.description = alt.filter((x) => x).join(" / ")
        }
        return comic
    }

    // ------------------------------------------------------------------
    //  首页
    // ------------------------------------------------------------------

    explore = [
        {
            title: this.name,
            type: "multiPartPage",
            load: async () => {
                // 四个分区是同一个接口的不同排序，并发取回
                let tasks = Kagane.homeSections.map((section) =>
                    this.searchSeries(1, section.sort).then(
                        (r) => r,
                        (e) => {
                            this.logger.warn(`首页分区「${section.title}」加载失败：${e}`)
                            return { comics: [], error: e }
                        }
                    )
                )
                let results = await Promise.all(tasks)

                let parts = []
                let firstError = null
                results.forEach((r, i) => {
                    let section = Kagane.homeSections[i]
                    if (r.error && !firstError) firstError = r.error
                    if (!r.comics || r.comics.length === 0) return
                    parts.push({
                        title: section.title,
                        comics: r.comics,
                        // 「查看更多」跳到分类页对应排序
                        viewMore: {
                            page: "category",
                            attributes: { category: section.title, param: section.sort },
                        },
                    })
                })

                if (parts.length === 0) {
                    if (firstError) throw firstError
                    throw "首页没有返回任何作品。"
                }
                return parts
            },
        },
    ]

    // ------------------------------------------------------------------
    //  分类
    // ------------------------------------------------------------------

    category = {
        title: this.name,
        parts: [
            {
                name: "浏览",
                type: "fixed",
                categories: [
                    {
                        label: "全部",
                        target: { page: "category", attributes: { category: "全部", param: "relevance" } },
                    },
                    {
                        label: "今日热门",
                        target: { page: "category", attributes: { category: "今日热门", param: "avg_views_today,desc" } },
                    },
                    {
                        label: "本周热门",
                        target: { page: "category", attributes: { category: "本周热门", param: "avg_views_week,desc" } },
                    },
                    {
                        label: "最新更新",
                        target: { page: "category", attributes: { category: "最新更新", param: "updated_at,desc" } },
                    },
                    {
                        label: "新上架",
                        target: { page: "category", attributes: { category: "新上架", param: "created_at,desc" } },
                    },
                ],
            },
            {
                name: "类型",
                type: "dynamic",
                loader: async () => {
                    // 类型列表依赖网络（且需通过 CF），失败时只让这一栏为空，
                    // 不影响上面「浏览」栏的使用。
                    try {
                        let genres = await this.loadGenres()
                        return genres.map((g) => ({
                            label: g.genre_name,
                            target: {
                                page: "category",
                                attributes: { category: g.genre_name, param: `g:${g.id}` },
                            },
                        }))
                    } catch (e) {
                        this.logger.warn(`类型列表加载失败：${e}`)
                        return []
                    }
                },
            },
        ],
        enableRankingPage: true,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            let body = await this.buildSearchBody()

            // param：浏览栏是排序值，类型栏是 "g:<genreId>"
            let sort = "relevance"
            if (param && String(param).indexOf("g:") === 0) {
                body.genres = { values: [String(param).slice(2)] }
            } else if (param) {
                sort = String(param)
            }

            let format = this.pickValue(options, 1, "")
            if (format) body.format = [format]

            let status = this.pickValue(options, 2, "")
            if (status) body.upload_status = [status]

            let lang = this.pickValue(options, 3, "all")
            let langCode = Kagane.langMap[lang]
            if (langCode) body.content_lang = [langCode]

            let sortOverride = this.pickValue(options, 0, "")
            if (sortOverride) sort = sortOverride

            return await this.searchSeries(page, sort, body)
        },

        optionList: [
            { label: "排序", options: Kagane.sortOptions },
            { label: "格式", options: Kagane.formatOptions },
            { label: "状态", options: Kagane.statusOptions },
            { label: "语言", options: Kagane.langOptions },
        ],

        ranking: {
            options: [
                "avg_views_today,desc-今日热门",
                "avg_views_week,desc-本周热门",
                "avg_views_month,desc-本月热门",
                "total_views,desc-总人气",
                "created_at,desc-最新上架",
                "updated_at,desc-最近更新",
            ],
            load: async (option, page) => {
                let sort = this.splitOption(option)[0]
                return await this.searchSeries(page, sort)
            },
        },
    }

    // ------------------------------------------------------------------
    //  搜索
    // ------------------------------------------------------------------

    search = {
        load: async (keyword, options, page) => {
            let body = await this.buildSearchBody()
            let kw = String(keyword || "").trim()
            if (kw) body.title = kw

            let lang = this.pickValue(options, 0, "all")
            let langCode = Kagane.langMap[lang]
            if (langCode) body.content_lang = [langCode]

            return await this.searchSeries(page, "relevance", body)
        },

        optionList: [{ label: "语言", options: Kagane.langOptions }],
    }

    // ------------------------------------------------------------------
    //  单部漫画
    // ------------------------------------------------------------------

    comic = {
        loadInfo: async (id) => {
            let data = await this.fetchJson(`${this.apiUrl}/series/${id}`)

            let tags = {}
            let genres = (data.genres || []).map((g) => g.genre_name).filter(Boolean)
            if (genres.length > 0) tags["类型"] = genres

            let tagNames = (data.tags || []).map((t) => t.tag_name).filter(Boolean)
            if (tagNames.length > 0) tags["标签"] = tagNames.slice(0, 40)

            let staff = (data.series_staff || []).filter((s) => s && s.name)
            if (staff.length > 0) {
                tags["作者"] = staff.map((s) => (s.role ? `${s.name}（${s.role}）` : s.name))
            }

            let alt = (data.series_alternate_titles || []).map((t) => t.title).filter(Boolean)
            if (alt.length > 0) tags["别名"] = alt.slice(0, 6)

            if (data.upload_status) tags["状态"] = [String(data.upload_status)]
            if (data.format) tags["形式"] = [String(data.format)]
            if (data.content_rating) tags["分级"] = [String(data.content_rating)]

            // ★ 2026-10 契约变化：章节不再内嵌在 /series/{id} 的 series_books 里，
            //   改由独立端点 /series/{id}/books/index?fields=List 返回 {books:[...]}。
            //   旧域/老镜像仍可能只有内嵌字段，所以两条路都走，新端点优先。
            let books = []
            let chapterSource = "无"
            try {
                let rows = await this.fetchChapterIndex(id)
                if (rows.length > 0) {
                    books = rows
                    chapterSource = "books/index"
                }
            } catch (e) {
                this.logger.warn(
                    `章节索引端点不可用，尝试内嵌字段 series_books：${String(e).slice(0, 200)}`
                )
            }
            if (books.length === 0 && Array.isArray(data.series_books)) {
                books = data.series_books.slice()
                chapterSource = "series_books（内嵌回落）"
            }
            if (books.length === 0) {
                // 把「空」这个事实连同响应字段名固定下来——下一次契约再变时，
                // 不用猜站点到底下发了什么。真机日志里这一行是唯一的诊断入口。
                this.logger.warn(
                    `章节清单为空（来源 ${chapterSource}）· series 响应字段=[` +
                    `${Object.keys(data || {}).join(", ")}]`
                )
            }

            // 章节按 sort_no 升序（最旧在前）——与 Venera「正序浏览」的约定一致
            books.sort((a, b) => Number(a.sort_no || 0) - Number(b.sort_no || 0))

            // 「从某一话开始断」的故障在真机上只有一句 404，连话数都没有。
            // 这里只打印、不校验、不修改，让日志能带回放证据。
            this.logChapterSnapshot(books, chapterSource)

            let chapters = new Map()
            let skipped = 0
            books.forEach((book, index) => {
                if (!book || !book.book_id) { skipped++; return }
                chapters.set(String(book.book_id), this.chapterTitle(book, index))
            })
            if (skipped > 0) {
                this.logger.warn(
                    `章节索引有 ${skipped}/${books.length} 行缺少 book_id（已跳过）；` +
                    `若全部跳过，检查 fields 与 books 列的对应关系`
                )
            }

            let updateTime = ""
            if (books.length > 0) {
                let last = books[books.length - 1]
                // 新索引端点用 released_at（Unix 秒级时间戳），老内嵌字段用 created_at
                let ts = last.created_at || last.released_at
                if (ts) {
                    let s = String(ts)
                    if (/^\d{10}$/.test(s)) {
                        try { updateTime = new Date(Number(s) * 1000).toISOString().slice(0, 10) }
                        catch (e) { updateTime = s.slice(0, 10) }
                    } else {
                        updateTime = s.slice(0, 10)
                    }
                }
            }

            let subTitle = ""
            if (staff.length > 0) subTitle = staff[0].name

            return new ComicDetails({
                title: data.title ? String(data.title) : String(id),
                subTitle: subTitle,
                cover: this.coverFromSeries(data.series_covers),
                tags: tags,
                chapters: chapters,
                description: data.description ? String(data.description).trim() : "",
                updateTime: updateTime,
                maxPage: books.length,
            })
        },

        loadEp: async (comicId, epId) => {
            // 详情页没拿到章节时 Venera 会用 null 当 epId 去点「阅读」，
            // 结果是 /books/null 404（UUID 解析失败）——一条毫无诊断价值的日志。
            // 在这里就地拦下并说明原因：真正的故障在章节索引，不在这一话。
            if (epId === null || epId === undefined || String(epId).trim() === "" ||
                String(epId) === "null") {
                throw "章节 ID 为空：详情页未拿到章节清单。请导出日志查看「章节清单为空」一行。"
            }
            let manifest = await this.chapterManifest(epId)
            let pages = (manifest.manifest && manifest.manifest.pages) || []
            if (!Array.isArray(pages) || pages.length === 0) {
                throw `该章节没有可用页面（book_id=${epId}）。`
            }

            let hasCacheUrl = !!manifest.cache_url
            let cacheUrl = hasCacheUrl
                ? String(manifest.cache_url).replace(/\/+$/, "")
                : Kagane.defaultCdnUrl
            let token = manifest.access_token ? String(manifest.access_token) : ""

            if (!hasCacheUrl) {
                // ★ 图床是独立域名 kstatic.to，图片不在主域上。
                //   旧版回落到 this.baseUrl ⇒ 整章 404（技能文档里记过的坑）。
                this.logger.warn(
                    `清单未给 cache_url，已按已知图床兜底为 ${cacheUrl}` +
                    `（没有回落主域名 ${this.baseUrl}）`
                )
            }
            if (!token) {
                throw `章节访问令牌为空（book_id=${epId}）：图床会以 400 拒绝图片请求。`
            }

            let sorted = pages.slice()
            sorted.sort((a, b) => Number(a.page_no || 0) - Number(b.page_no || 0))

            // ⚠️ 图片地址 = {cache_url}/api/v2/books/page/original/{bookId}/{page_id}.{ext}?token=…
            //    original/ 是站点 reader 当前使用的路径；备用裸路径见 onImageLoad 的一次性切换。
            //
            // 两个**刻意不做**的事，都是为了不制造 404：
            //   ① 不改写 manifest 给的 ext。三份独立实现的 PAGE_URLS 都是
            //      `…/{page_id}.{manifest.ext}` —— 后缀就是站点给的那个，站点只存这一份。
            //      把它"猜"成 webp（jxl→webp）会把唯一存在的地址改成不存在的地址 ⇒ 404。
            //      格式只由 imageFormatGuard 观测并写日志；补救只有同址重试一次。
            //   ② 不在图片地址上带 is_datasaver。该参数**只属于清单请求**
            //      （`POST /api/v2/books/{id}?is_datasaver=…`，清单里的 ext 就是它的结果），
            //      没有任何一份实现把它放在图片地址上 —— 那是我们上一版自己加的。
            let images = sorted.map((p) => {
                let ext = p.ext ? String(p.ext).trim() : "webp"
                return (
                    `${cacheUrl}${Kagane.imagePathVariants[0]}/${epId}/${p.page_id}.${ext}` +
                    `?token=${encodeURIComponent(token)}`
                )
            })

            if (images.length === 0) throw `该章节没有可用页面（book_id=${epId}）。`

            this.logChapterPlan(sorted, cacheUrl, hasCacheUrl, images[0])
            this.logger.info(
                `图片取流配置 · 图床 ${cacheUrl} · 路径 ${Kagane.imagePathVariants[0]} · ` +
                `token ${token.length > 8 ? "有" : "短"} · 示例 ${Kagane.tail(images[0])}`
            )
            return { images: images }
        },

        onImageLoad: (url, comicId, epId) => {
            let headers = this.imageHeaders()
            let make = (target, depth) => {
                let cfg = { url: target, headers: headers }
                // 守卫无条件挂在取图地址上，但**只观测不抛错**：
                // 读 16 字节 → 记录真实格式 → 原样回传同一对象。
                cfg.onResponse = this.imageFormatGuard()
                if (depth < 1 && !Kagane.retriedUrls.has(target)) {
                    cfg.onLoadFailed = () => {
                        Kagane.retriedUrls.add(target)   // 去重，防同一地址反复打转
                        let next = this.swapImagePath(target)
                        this.logImageRetry(target, next)
                        return make(next, depth + 1)   // 只切一次真实路径，不碰后缀/token
                    }
                }
                return cfg
            }
            return make(url, 0)
        },

        onThumbnailLoad: (url) => {
            // 缩略图链路没有 try/catch、不认 onLoadFailed；
            // 提前改写地址与失败后换后缀是同一个错的两种时机 —— 都会 404。
            return { headers: this.imageHeaders() }
        },
    }

    // ⚠️ v1.1.0 起不存在 imageExtAlts / swapImageExt / decodableUrl / isDecodableExt。
    //    站点按 page_id + 清单给的 ext 取文件，任何"派生一个别的后缀"的动作都是
    //    请求一个不存在的对象 → 404。这是 v1.0.6「前几话能看、后几话 404」的真凶。
    //    地址只能原样来自 manifest；回退只允许同址重试一次。

    /**
     * 图片字节嗅探守卫 —— 挂到 ComicSource 的 `onResponse` 上。
     *
     * ## 为什么必须有它
     * Venera 的 `onLoadFailed` **只出现在 `lib/network/images.dart::_loadComicImage`
     * 的 `catch (e)` 里**，即只在「下载阶段抛异常」时被调用。而
     * `Could not decompress image` 是「字节已完整下载、写入缓存、交给 Widget 解码」
     * 之后才发生的 —— 那条路径不经过那个 catch。⇒ 任何为"格式解不了"写的
     * 「换后缀重试」回退链，**在真机上一次都不会执行**。
     *
     * `onResponse` 是唯一能在「落盘前」碰到原始字节的钩子。v1.1.0 起它**只观测**：
     * 读前 16 字节 → 写日志 → 原样回传，绝不抛错、绝不改字节。
     * 之所以不抛错：抛错会激活 onLoadFailed，而当时唯一能做的补救动作是"换后缀"，
     * 那等于请求一个不存在的对象 —— 把「格式问题」伪装成「404」，更难诊断。
     * 格式问题只能在源头解决（清单请求的 is_datasaver 参数）+ 修正 Accept 协商。
     *
     * ## 返回契约（v1.0.4 修正，上一版写错了）
     * 官方契约是 **ArrayBuffer 进 / ArrayBuffer 出**（见官方源
     * `comic_walker.js` 的 `onResponse(buffer) { ...; return buffer }`、`ccc.js`）。
     * Dart 侧要求返回值 `is List<int>`，**原样回传收到的那个 buffer 对象**即可
     * （flutter_qjs 会把 ArrayBuffer 映射成 Uint8List）。零拷贝。
     *
     * ⚠️ 上一版这里返回的是 `Array.from(...)` 造出来的**普通 JS 数组**，会被
     * flutter_qjs 映射成 `List<dynamic>`，`List<dynamic> is List<int>` 为 **false**
     * ⇒ Venera 抛 `Error: Invalid onResponse result.` ⇒ **连正常的图片都会被判失败**。
     * 这是 v1.0.3 的真实缺陷，已修。
     *
     * ## 开销
     * 只读前 16 字节 + 一次 ArrayBuffer→Uint8Array 视图，**不复制**字节。
     * 所以可以无条件挂在每一张图上，不必挑"可能出问题"的地址。
     */
    imageFormatGuard() {
        return (bytes) => {
            let view = Kagane.toBytesView(bytes)
            let head = view ? Kagane.readHeadHex(view, 16) : ""
            let fmt = Kagane.matchImageMagic(head)

            // 只观测、不抛错、不改写字节。真实格式留给可导出日志去说明。
            this.recordImageFormat(fmt, head)
            // ★ 必须原样回传收到的那个对象：转普通 JS 数组会被映射成 List<dynamic>，
            //   Dart 侧判定不是 List<int> → "Invalid onResponse result"，正常图也全挂。
            return bytes
        }
    }

    /**
     * 在两条真实图片路径间切换一次：original/ ↔ 裸路径。
     * ★ 与曾造成大量 404 的「换后缀」有本质区别：
     *   这两条路径都出现在第三方实现的真实代码里（一条是当前 reader 路径，
     *   一条是旧版仍被 CDN 服务的路径），不是按文件名猜出来的对象。
     *   后缀、token、图床域名一律不动。
     */
    swapImagePath(url) {
        let s = String(url)
        let preferred = Kagane.imagePathVariants[0]
        let fallback = Kagane.imagePathVariants[1]
        if (s.indexOf(preferred + "/") !== -1) return s.replace(preferred + "/", fallback + "/")
        if (s.indexOf(fallback + "/") !== -1) return s.replace(fallback + "/", preferred + "/")
        return s
    }

    /** 每次路径切换留一条日志（限量），token 由 tail() 打码 */
    logImageRetry(url, next) {
        if (this._imgRetryLogged === undefined) this._imgRetryLogged = 0
        if (this._imgRetryLogged >= Kagane.logLimit) return
        this._imgRetryLogged++
        try {
            this.logger.warn(
                `第 ${this._imgRetryLogged} 次图片重试（只切真实路径一次，不改后缀/token）：` +
                `${Kagane.tail(url)} → ${Kagane.tail(next)}`
            )
        } catch (e) {
            // 日志失败绝不能影响取图
        }
    }

    /**
     * 章节清单快照：只打印、不校验、不修改。
     * 「从第 N 话开始 404」在真机上只有一句错误、没有话数和 id，
     * 这是把 book_id / sort_no 带回日志的唯一入口。限量前 16 章且只打一次。
     */
    logChapterSnapshot(books, source) {
        if (this._snapshotLogged) return
        this._snapshotLogged = true
        if (!Array.isArray(books) || books.length === 0) return
        let n = Math.min(16, books.length)
        let lines = [`字段键=[${Object.keys(books[0] || {}).join(",")}]`]
        for (let i = 0; i < n; i++) {
            let b = books[i] || {}
            lines.push(
                `#${i + 1} no=${b.chapter_no} sort=${b.sort_no} id=${b.book_id} ${b.title || ""}`
            )
        }
        try {
            this.logger.info(
                `章节清单快照（来源 ${source || "未知"}，共 ${books.length} 章，仅列前 ${n} 章）：\n  ${lines.join("\n  ")}`
            )
        } catch (e) {}
    }

    /**
     * 章节取图的「作战计划」留痕：一话一行，说明清单给了什么 ext、图床是哪个、
     * 地址长什么样（token 已打码）。
     *
     * 为什么值得单独留一行：404 类故障在真机上只显示
     *   `DioException [bad response]: Invalid Status Code:404. Not found.`
     * —— 既没有地址也没有上下文，无法判断是"我们地址构造错了"还是"图真不在"。
     * 这一行把三个决定性事实固定下来：
     *   ① ext 分布（清单说的是什么格式；若全是 jxl 说明省流模式没关掉）
     *   ② 图床域名（`cache_url` 到底给没给，没给就会落到主域名上）
     *   ③ 地址形状（`{page_id}.{ext}?token=***`，可与我们构造逻辑逐字对照）
     */
    logChapterPlan(pages, cacheUrl, hasCacheUrl, sample) {
        if (this._planLogged === undefined) this._planLogged = 0
        if (this._planLogged >= Kagane.logLimit) return
        this._planLogged++

        let hist = {}
        pages.forEach((p) => {
            let k = p.ext ? String(p.ext).trim() : "(缺 ext→按 webp 构造)"
            hist[k] = (hist[k] || 0) + 1
        })
        let parts = []
        for (let k in hist) parts.push(`${k}×${hist[k]}`)

        try {
            this.logger.info(
                `本章 ${pages.length} 页 · ext 分布 ${parts.join(" ")} · 图床 ${cacheUrl}` +
                `${hasCacheUrl ? "" : "（⚠️ 清单未给 cache_url，已回落到主域名）"}` +
                ` · 示例 ${Kagane.tail(sample)}`
            )
        } catch (e) {
            // 日志失败绝不能影响取图
        }
    }

    /**
     * 只取 URL 尾部用于日志，并把 token 打码。
     * 图片地址里带 `token=<本章访问令牌>`，日志会被用户导出分享，
     * 没必要把令牌原样写进去 —— 但路径后缀这类**诊断有用**的部分要保留。
     */
    static tail(url) {
        let s = String(url || "")
        let q = s.indexOf("?")
        let head = q >= 0 ? s.slice(0, q) : s
        let query = q >= 0 ? s.slice(q) : ""
        let slash = head.lastIndexOf("/")
        let name = slash >= 0 ? head.slice(slash + 1) : head
        let safeQuery = query.replace(/([?&]token=)[^&]*/gi, "$1***")
        return name + safeQuery
    }

    /**
     * 把嗅探结果写进可导出日志，但**只记前几笔**，避免刷屏。
     * 这条日志是「真机到底收到了什么格式」唯一的证据来源 ——
     * 本机出口过不了 CF，拿不到真实图片字节，只能靠真机回报。
     */
    recordImageFormat(fmt, head) {
        if (this._imgFmtLogged === undefined) this._imgFmtLogged = 0
        if (this._imgFmtLogged >= Kagane.logLimit) return
        this._imgFmtLogged++
        try {
            this.logger.info(
                `图片字节嗅探 #${this._imgFmtLogged}: 格式=${fmt || "未知"} 前16字节=${head || "(空)"}`
            )
        } catch (e) {
            // 日志失败绝不能影响取图
        }
    }

    /** 把 ArrayBuffer / TypedArray 归一成可直接索引的视图；认不出返回 null */
    static toBytesView(src) {
        if (!src) return null
        if (typeof src.byteLength === "number") {
            // TypedArray 自带 BYTES_PER_ELEMENT；ArrayBuffer 没有
            if (typeof src.BYTES_PER_ELEMENT === "number") return src
            return new Uint8Array(src)
        }
        if (typeof src.length === "number") return src
        return null
    }

    /** 读前 n 个字节拼成小写 hex 串（只读头部，不做整段拷贝） */
    static readHeadHex(src, n) {
        let len = src && typeof src.length === "number" ? src.length : 0
        let head = ""
        let stop = Math.min(n, len)
        for (let i = 0; i < stop; i++) {
            let h = (src[i] & 0xff).toString(16)
            head += h.length < 2 ? "0" + h : h
        }
        return head
    }

    /** 用魔数前缀判断图片格式；认不出返回 "" */
    static matchImageMagic(hex) {
        let h = String(hex || "").toLowerCase()
        if (!h) return ""
        for (let i = 0; i < Kagane.imageMagics.length; i++) {
            let m = Kagane.imageMagics[i]
            if (h.indexOf(m.hex) === 0) return m.ext
        }
        // webp：RIFF????WEBP，魔数不连续，单独判
        if (h.indexOf("52494646") === 0 && h.slice(16, 24) === "57454250") return "webp"
        // avif / heic：????ftyp(...)，offset 4 起是 "ftyp"
        if (h.slice(8, 16) === "66747970") {
            let brand = h.slice(16, 24)
            if (brand === "61766966") return "avif"
            return "ftyp"
        }
        return ""
    }

    // ------------------------------------------------------------------
    //  接口封装
    // ------------------------------------------------------------------

    /** 搜索/浏览共用：把 body、page、sort 拼成请求 */
    async searchSeries(page, sort, body) {
        let p = Number(page || 1)
        if (!(p >= 1)) p = 1
        let apiPage = p - 1

        let params = [`page=${apiPage}`, `size=${Kagane.pageSize}`]
        if (sort && sort !== "relevance") params.push(`sort=${sort}`)

        let payload = body || (await this.buildSearchBody())
        let data = await this.fetchJson(`${this.apiUrl}/search/series?${params.join("&")}`, {
            method: "POST",
            payload: JSON.stringify(payload),
        })

        let sourceTitles = null
        if (this.loadSetting("show_source")) {
            let sources = await this.loadSources().catch(() => [])
            sourceTitles = {}
            sources.forEach((s) => {
                sourceTitles[s.source_id] = s.title
            })
        }

        let comics = (data.content || []).map((item) => this.parseComic(item, sourceTitles))

        let maxPage = apiPage + 1
        if (typeof data.total_elements === "number" && data.total_elements >= 0) {
            maxPage = Math.max(1, Math.ceil(data.total_elements / Kagane.pageSize))
        } else if (data.last === false && comics.length > 0) {
            maxPage = apiPage + 2
        }

        return { comics: comics, maxPage: maxPage }
    }

    /** 搜索/浏览的公共 body（内容分级来自设置） */
    async buildSearchBody() {
        return { content_rating: this.ratings() }
    }

    /** 类型列表，带内存 + 本地持久缓存 */
    async loadGenres() {
        if (this._genres) return this._genres
        try {
            let cached = this.loadData("genres")
            if (typeof cached === "string" && cached.length > 2) {
                let parsed = JSON.parse(cached)
                if (Array.isArray(parsed) && parsed.length > 0) {
                    this._genres = parsed
                    return parsed
                }
            }
        } catch (e) {
            this.logger.warn(`类型缓存解析失败：${e}`)
        }
        let list = await this.fetchJson(`${this.apiUrl}/genres/list`)
        if (!Array.isArray(list)) list = []
        list = list.filter((g) => g && g.id && g.genre_name)
        this._genres = list
        try {
            this.saveData("genres", JSON.stringify(list))
        } catch (e) {
            this.logger.warn(`类型缓存写入失败：${e}`)
        }
        return list
    }

    async loadSources() {
        if (this._sources) return this._sources
        let data = await this.fetchJson(`${this.apiUrl}/sources/list`, {
            method: "POST",
            payload: JSON.stringify({ source_types: null }),
        })
        let list = data && Array.isArray(data.sources) ? data.sources : []
        this._sources = list
        return list
    }

    /**
     * 取 integrity token（约 5 分钟有效），内存 → 本地缓存 → 重新申请。
     */
    async integrityToken(force) {
        let now = Date.now()
        if (!force && this._integrity && this._integrity.exp > now + 15000) {
            return this._integrity.token
        }
        if (!force) {
            try {
                let token = this.loadData("integrity_token")
                let exp = Number(this.loadData("integrity_exp") || 0)
                if (token && exp > now + 15000) {
                    this._integrity = { token: String(token), exp: exp }
                    return this._integrity.token
                }
            } catch (e) {
                this.logger.warn(`令牌缓存读取失败：${e}`)
            }
        }

        // 注意：这是 /api/integrity，不在 /api/v2 下
        let data = await this.fetchJson(`${this.baseUrl}/api/integrity`, {
            method: "POST",
            payload: "{}",
        })
        if (!data || !data.token) throw "无法获取 integrity token。"
        let exp = Number(data.exp || 0) * 1000
        this._integrity = { token: String(data.token), exp: exp }
        try {
            this.saveData("integrity_token", String(data.token))
            this.saveData("integrity_exp", exp)
        } catch (e) {
            this.logger.warn(`令牌缓存写入失败：${e}`)
        }
        return this._integrity.token
    }

    /**
     * 章节索引（2026-10 新契约）。
     *
     * GET /api/v2/series/{seriesId}/books/index?fields=List
     *   → { fields: [...], books: [{book_id, sort_no, chapter_no, volume_no, title, ...}] }
     *
     * 旧契约把同一份数据内嵌在 /series/{id} 的 series_books 里；
     * 站点拆分后 /series/{id} 仍返回元数据，但不再带章节 ⇒ 章节列表空白。
     * 这里只读 books，不依赖 fields 的列顺序（第三方实现用 fields 做列名映射，
     * 因为它们处理的是表格行；我们的 JSON 对象按字段名取即可）。
     */
    async fetchChapterIndex(seriesId) {
        let url = `${this.apiUrl}/series/${seriesId}/books/index?fields=List`
        let data = await this.fetchJson(url)
        let rows = Array.isArray(data && data.books) ? data.books : []
        if (rows.length === 0) return []

        // ★ 真实契约（第三方实现源码注释 + 真机「页数 64 但章节空」共同确认）：
        //   { count:N,
        //     fields:["book_id","sort_no","chapter_no","volume_no","group_ix",
        //             "released_at","title","page_count",...],
        //     groups:[...],
        //     books:[ ["<uuid>", 2, "2", "1", [0], 1792718279, "Title", 31, ...], ... ] }
        //   books 的每一行是**数组**，不是对象。v1.1.1 直接读 row.book_id ⇒ 全是 undefined
        //   ⇒ chapters 为空但 books.length=64（截图里「页数 64」就是这样来的）。
        if (!Array.isArray(rows[0])) {
            // 某些镜像可能下发对象行，保留兼容：只把单元素数组值拆成标量
            return rows.map((row) => this.flattenChapterRow(row))
        }
        let fields = Array.isArray(data.fields) ? data.fields.map((f) => String(f)) : []
        if (fields.length === 0) {
            this.logger.warn("章节索引缺少 fields 列名表，无法把列式行映射成章节对象")
            return []
        }
        return rows.map((row) => {
            let obj = {}
            for (let i = 0; i < fields.length && i < row.length; i++) {
                obj[fields[i]] = row[i]
            }
            return this.flattenChapterRow(obj)
        })
    }

    /** 把 [value] 这类单元素数组值拆成标量（如 group_ix: [0] → 0）；其余原样 */
    flattenChapterRow(obj) {
        let out = {}
        for (let k in obj) {
            let v = obj[k]
            out[k] = Array.isArray(v) ? (v.length > 0 ? v[0] : null) : v
        }
        return out
    }

    /**
     * 章节取流：token + 书页清单。
     * token 中途过期会表现为普通失败，用新 token 重试一次即可救回整个章节。
     */
    async chapterManifest(bookId) {
        let url = `${this.apiUrl}/books/${bookId}?is_datasaver=${this.useDataSaver() ? "true" : "false"}`

        let request = async (token) => {
            let headers = this.jsonHeaders()
            headers["x-integrity-token"] = token
            return await this.fetchJson(url, { method: "POST", headers: headers, payload: "{}" })
        }

        try {
            return await request(await this.integrityToken(false))
        } catch (e) {
            // CF 拦截必须原样上抛：Venera 的 loading 组件靠这个错误串
            // 识别出需要过验证并自动弹 WebView，重试只会白费一次请求。
            if (this.isCloudflareException(e)) throw e
            this.logger.warn(`章节 ${bookId} 首次取流失败，改用新令牌重试：${e}`)
            return await request(await this.integrityToken(true))
        }
    }

    /** Venera 内建 CF 通道回传的错误串，形如 "CloudflareException: <url>" */
    isCloudflareException(e) {
        return String(e).indexOf("CloudflareException") !== -1
    }

    // ------------------------------------------------------------------
    //  账号 / Cloudflare 验证
    // ------------------------------------------------------------------

    /*
     * ⚠️⚠️ 这里必须是「普通字段」，且字段求值期间**绝对不能**调用
     *      loadSetting() / loadData() / saveData() / Network.*。
     *
     * 根因（真机导入崩溃的成因，已对源码定位）：
     *   Venera 解析器 `lib/foundation/comic_source/parser.dart` 的 `parse()` 里，
     *   第 137 行 `_loadAccountConfig()` 会在**本源尚未注册进 Dart 侧
     *   ComicSourceManager** 时就读取 account：
     *       _checkExists("account")
     *       _getValue("account.loginWithWebview?.url")
     *       _getValue("account.registerWebsite")
     *       _getValue("account.loginWithCookies?.fields")
     *   如果 account 写成 `get account()` 并在求值时调用 loadSetting()，就会走
     *   `sendMessage({method:'load_setting'})` → `js_engine.dart` 的
     *       var source = ComicSource.find(key)!;      // ← find() 返回 null
     *       … source.settings?[settingKey]!['default']
     *   两个空断言直接把 `Null check operator used on a null value` 抛到
     *   `_messageReceiver`，导入当场失败。
     *   （同类空断言还有 'save_data' 与 'isLogged' 两个分支，同样不能在解析期触发。）
     *
     * 结论：account 里只允许出现**静态字面量**；任何需要 this.baseUrl 的逻辑
     *       一律放进闭包（闭包只在运行时、源已注册后才执行，安全）。
     */

    account = {
        /**
         * 手动重试通道：内置浏览器打开站点，挑战自动完成，
         * cf_clearance 会被 App 收下并用于后续 Network 请求。
         * 注意：Venera 自带 CloudflareInterceptor（lib/network/cloudflare.dart），
         * 遇到 `cf-mitigated: challenge` 会**自动**弹 WebView 过一次验证，
         * 所以这里只是后备手段，通常用户根本用不到。
         */
        loginWithWebview: {
            // 静态字面量：不能在解析期用 this.baseUrl 计算
            url: "https://kagane.org/",
            checkStatus: (url, title) => {
                if (!url || !title) return false
                let t = String(title)
                let lower = t.toLowerCase()
                if (lower.indexOf("just a moment") !== -1) return false
                if (lower.indexOf("attention required") !== -1) return false
                if (lower.indexOf("cloudflare") !== -1) return false
                if (lower.indexOf("moment") !== -1) return false
                if (lower.indexOf("loading http") !== -1) return false
                if (t.indexOf("验证") !== -1) return false
                // 域名用字面量判断，避免解析期碰 this.baseUrl
                return String(url).indexOf("kagane.org") !== -1
            },
            onLoginSuccess: () => {
                // ⚠️ Network.getCookies 是 sendMessage 包装，可能返回 Promise，必须 await，
                //    否则下面读 cookies.length 永远是 undefined（静默失效的日志）
                Promise.resolve()
                    .then(async () => {
                        let cookies = Network.getCookies(this.baseUrl)
                        if (cookies && typeof cookies.then === "function") cookies = await cookies
                        cookies = cookies || []
                        let hasCf = false
                        for (let i = 0; i < cookies.length; i++) {
                            if (String(cookies[i].name) === "cf_clearance") hasCf = true
                        }
                        this.logger.info(
                            `验证流程结束：本站 cookie ${cookies.length} 个，cf_clearance ${hasCf ? "已保存 ✅" : "未拿到 ⚠️"}`
                        )
                    })
                    .catch((e) => {
                        try { this.logger.warn(`读取 Cookie 失败：${e}`) } catch (_) {}
                    })
            },
        },

        /** 备用路径：手动粘贴浏览器里拿到的 cf_clearance */
        loginWithCookies: {
            fields: ["cf_clearance"],
            validate: async (values) => {
                if (!values || !values[0]) return false
                // 以下都在运行时求值，可以安全使用 this.baseUrl
                let base = this.baseUrl
                let host = base.replace(/^https?:\/\//i, "")
                Network.setCookies(base, [
                    new Cookie({
                        name: "cf_clearance",
                        value: String(values[0]).trim(),
                        domain: host,
                    }),
                ])
                try {
                    let res = await Network.sendRequest(
                        "GET",
                        `${this.apiUrl}/genres/list`,
                        this.jsonHeaders()
                    )
                    return res.status === 200 && !this.isChallenge(res)
                } catch (e) {
                    return false
                }
            },
        },

        logout: () => {
            Network.deleteCookies(this.baseUrl)
        },

        registerWebsite: null,
    }

    // ------------------------------------------------------------------
    //  设置
    // ------------------------------------------------------------------

    settings = {
        base_url: {
            title: "站点域名",
            type: "input",
            validator: "^(?!:\\/\\/)(?=.{1,253})([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\\.)+[a-zA-Z]{2,}$",
            default: Kagane.defaultBaseUrl,
        },
        content_rating: {
            title: "内容分级",
            type: "select",
            options: [
                { value: "Safe,Suggestive", text: "普通（Safe + Suggestive）" },
                { value: "Safe,Suggestive,Erotica", text: "含擦边（+Erotica）" },
                { value: "Safe,Suggestive,Erotica,Pornographic", text: "全部（含成人）" },
            ],
            default: "Safe,Suggestive",
        },
        // ⚠️ key 从旧的 data_saver 改成 image_datasaver，是为了让老安装里已保存的
        //    data_saver=true 失效 —— Venera 的 default 不会覆盖已保存的值。
        image_datasaver: {
            title: "省流模式 ⚠️（只影响清单请求；可能下发安卓解不了的 JPEG XL，建议保持关闭）",
            type: "switch",
            default: Kagane.defaultDataSaver,
        },
        quality_note: {
            title: "画质说明（本站没有 720p / 1080p 档位）",
            type: "callback",
            buttonText: "查看说明",
            callback: () => {
                this.logger.info(
                    "本站图片接口**没有**画质/分辨率参数：可以调的只有清单请求上的 " +
                    "is_datasaver（省流）开关，它决定站点下发哪种编码格式。" +
                    "清单本身已给出 width/height（实测 1080×900），尺寸由站点决定。" +
                    "若图片打不开，请导出日志看「本章 … ext 分布 …」「图片字节嗅探」「第 n 次图片重试（地址未改）」这几类行。"
                )
            },
        },
        show_source: {
            title: "在标题后显示来源站",
            type: "switch",
            default: false,
        },
        use_dart_io: {
            title: "换用 dart:io 网络栈（反复被人机验证挡住时再开）",
            type: "switch",
            default: false,
        },
        clear_integrity: {
            title: "清除访问令牌与类型缓存",
            type: "callback",
            buttonText: "点击清除",
            callback: () => {
                this.deleteData("integrity_token")
                this.deleteData("integrity_exp")
                this.deleteData("genres")
                this._integrity = null
                this._genres = null
                this._sources = null
                this.logger.info("已清除本地缓存")
            },
        },
        clear_cf: {
            title: "清除 Cloudflare 验证状态（重新过验证前用）",
            type: "callback",
            buttonText: "点击清除",
            callback: () => {
                try {
                    Network.deleteCookies(this.baseUrl)
                    this.logger.info("已清除本站 Cookie（含 cf_clearance），下次请求会重新触发验证")
                } catch (e) {
                    this.logger.warn(`清除 Cookie 失败：${e}`)
                }
            },
        },
    }
}
