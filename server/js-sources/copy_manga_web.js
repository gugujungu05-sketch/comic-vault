class CopyMangaWeb extends ComicSource {
    name = "拷贝漫画（网页版）"
    key = "copy_manga_web"
    version = "2.2.0"
    minAppVersion = "1.6.0"

    url = null

    static siteHome = "https://www.copy4000.com"
    static defaultApiUrl = 'api.copy202601.com'
    static defaultImageQuality = '1500'

    static banCooldownMs = 65 * 60 * 1000

    static contentGapMs = 700

    static maxHostAttempts = 3

    static speedMetaTimeoutMs = 8000
    static speedContentTimeoutMs = 12000

    static apiDomainOptions = [
        'api.copy202601.com',
        'api.copy2000.online',
        'api.copy202602.com',
        'api.copy-manga.com',
        'api.copy3000.com',
        'api.mangacopy.com',
        'api.copy4000.com',
        'api.copy5000.com',
        'api.copy6000.com',
    ]

    static theme_dict = {
        "全部": "",
        "AA": "aa",
        "愛情": "aiqing",
        "百合": "baihe",
        "長條": "changtiao",
        "重生": "chongsheng",
        "穿越": "chuanyue",
        "耽美": "danmei",
        "東方": "dongfang",
        "都市": "dushi",
        "FATE": "fate",
        "搞笑": "gaoxiao",
        "格鬥": "gedou",
        "後宮": "hougong",
        "歡樂向": "huanlexiang",
        "舰娘": "jianniang",
        "节操": "jiecao",
        "竞技": "jingji",
        "惊悚": "jingsong",
        "机战": "jizhan",
        "科幻": "kehuan",
        "恐怖": "kongbu",
        "历史": "lishi",
        "励志": "lizhi",
        "冒險": "maoxian",
        "美食": "meishi",
        "萌系": "mengxi",
        "魔幻": "mohuan",
        "奇幻": "qihuan",
        "轻小说": "qingxiaoshuo",
        "其他": "qita",
        "热血": "rexue",
        "生存": "shengcun",
        "生活": "shenghuo",
        "神鬼": "shengui",
        "四格": "sige",
        "TL": "teenslove",
        "伪娘": "weiniang",
        "武侠": "wuxia",
        "仙侠": "xianxia",
        "校园": "xiaoyuan",
        "性转换": "xingzhuanhuan",
        "悬疑": "xuanyi",
        "音乐舞蹈": "yinyuewudao",
        "异世界": "yishijie",
        "雜誌附贈寫真集": "zazhifuzengxiezhenji",
        "宅系": "zhaixi",
        "战争": "zhanzheng",
        "侦探": "zhentan",
        "职场": "zhichang",
        "治愈": "zhiyu",
        "转生": "zhuansheng",
    }

    get headers() {
        let token = this.loadData("token")
        let h = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "application/json",
            "Accept-Language": "en-US,en;q=0.9,zh-TW;q=0.8,zh;q=0.7",
            "version": "2025.05.09",
            "platform": "1",
            "Origin": CopyMangaWeb.siteHome,
            "webp": "0",
            "region": "0",
        }
        if (token) {
            h["authorization"] = `Token ${token}`
        }
        return h
    }

    _hostState() {
        let raw = this.loadData("_host_state")
        return (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw : {}
    }

    _isBanned(host) {
        let until = this._hostState()[host]
        return typeof until === "number" && until > Date.now()
    }

    _markBad(host) {
        if (!host) return
        let st = this._hostState()
        st[host] = Date.now() + CopyMangaWeb.banCooldownMs
        this.saveData("_host_state", st)
    }

    _markGood(host) {
        if (!host) return
        let st = this._hostState()
        if (st[host] !== undefined) {
            delete st[host]
            this.saveData("_host_state", st)
        }
        this.saveData("_last_good_host", host)
    }

    _hostPool() {
        let pool = []
        const norm = (h) => {
            if (!h || typeof h !== "string") return ""
            return h.trim()
                .replace(/^https?:\/\//i, "")
                .replace(/\/.*$/, "")
                .toLowerCase()
        }
        const add = (h) => {
            let host = norm(h)
            if (host && !pool.includes(host)) pool.push(host)
        }
        const builtin = CopyMangaWeb.apiDomainOptions
        add(this.loadSetting('custom_base_url'))
        let settingHost = norm(this.loadSetting('base_url'))
        if (settingHost && builtin.includes(settingHost)) add(settingHost)
        add(this.loadData("_last_good_host"))
        for (let d of builtin) add(d)

        if (settingHost) add(settingHost)
        return pool
    }

    _hostCandidates() {
        let all = this._hostPool()
        if (all.length === 0) return [CopyMangaWeb.defaultApiUrl]
        let ok = []
        let cooling = []
        const st = this._hostState()
        for (let h of all) {
            if (this._isBanned(h)) cooling.push(h)
            else ok.push(h)
        }
        cooling.sort((a, b) => (st[a] || 0) - (st[b] || 0))
        return ok.concat(cooling)
    }

    get apiUrl() {
        return `https://${this._hostCandidates()[0]}`
    }

    get imageQuality() {
        let q = this.loadSetting('image_quality') || CopyMangaWeb.defaultImageQuality
        if (q !== '800' && q !== '1200' && q !== '1500') q = CopyMangaWeb.defaultImageQuality
        return q
    }

    _hostOf(url) {
        let m = String(url).match(/^https:\/\/([^/]+)/i)
        return m ? m[1].toLowerCase() : ""
    }

    _nextHost(tried) {
        for (let h of this._hostCandidates()) {
            if (!tried.includes(h)) return h
        }
        return null
    }

    _header(res, name) {
        if (!res || !res.headers) return null
        let keys = Object.keys(res.headers)
        let want = String(name).toLowerCase()
        for (let i = 0; i < keys.length; i++) {
            if (keys[i].toLowerCase() === want) return res.headers[keys[i]]
        }
        return null
    }

    _isCFChallenge(res) {
        let v = this._header(res, "cf-mitigated")
        if (v && String(v).toLowerCase().indexOf("challenge") !== -1) return true
        return false
    }

    _bodyOf(res) {
        if (!res || typeof res.body !== "string") return null
        try { return JSON.parse(res.body) } catch (e) { return null }
    }

    _isBanMessage(text) {
        return /破解|正版|下載|官網|官网|小時|小时/.test(String(text || ""))
    }

    _isHostFailure(res) {
        if (!res) return true
        if (res.status === 0) return true
        if (res.status === 210) return true
        if (res.status === 200) {
            let j = this._bodyOf(res)
            if (j && j.code === 210) return true
        }
        return false
    }

    async _throttle() {
        let last = this.loadData("_last_content_time")
        if (typeof last !== "number") last = 0
        let now = Date.now()
        let gap = CopyMangaWeb.contentGapMs
        let wait = gap - (now - last)
        if (wait < 0) wait = 0
        this.saveData("_last_content_time", now + wait)
        if (wait > 0) {
            await new Promise((resolve) => setTimeout(resolve, wait))
        }
    }

    async _rawGet(url) {
        try {
            let res = await Network.get(url, this.headers)
            if (!res) return { status: 0, headers: {}, body: "" }
            return res
        } catch (e) {
            return { status: 0, headers: {}, body: "", error: String((e && e.message) || e) }
        }
    }

    async getJson(url, isContent = false) {
        if (isContent) await this._throttle()

        let host = this._hostOf(url)
        let tried = []
        let res = null
        let banHit = false
        let deadHit = false
        let lastMsg = ""
        let attempts = isContent ? CopyMangaWeb.maxHostAttempts : 1

        for (let i = 0; i < attempts; i++) {
            if (host) tried.push(host)
            let realUrl = host ? String(url).replace(/^https:\/\/[^/]+/i, `https://${host}`) : url
            res = await this._rawGet(realUrl)

            if (this._isCFChallenge(res)) {
                throw `CloudflareException: ${CopyMangaWeb.siteHome}/`
            }
            if (res.status === 401) {
                throw "登录已失效，请重新登录"
            }
            if (!isContent) break
            if (!this._isHostFailure(res)) break

            if (res.status === 0) deadHit = true
            else banHit = true
            let j = this._bodyOf(res)
            if (j && j.message) lastMsg = String(j.message)
            else if (res.body) lastMsg = String(res.body).slice(0, 120)

            this._markBad(host)
            let next = this._nextHost(tried)
            if (!next) { res = res.status === 0 ? res : res; break }
            host = next
            res = null
        }

        if (res === null) {
            if (banHit) {
                throw `拷贝漫画内容接口触发了「破解版本」限制（候选域名全部命中：${tried.join(", ")}）。\n` +
                    `这是出口 IP 的行为式封禁，约 1 小时自动解除，与账号和客户端无关。\n` +
                    `可以：① 稍后再试；② 在源设置里换一个 API 域名；③ 降低连续翻章速度。` +
                    (lastMsg ? `\n站点原文：${lastMsg}` : "")
            }
            throw `拷贝漫画 API 域名全部无法连接（${tried.join(", ")}）。请检查网络，或在源设置里换一个 API 域名。`
        }
        if (res.status === 0) {
            throw `无法连接拷贝漫画 API 域名（${host || tried.join(", ")}）。请检查网络，或在源设置里换一个 API 域名。`
        }
        if (res.status !== 200) {
            if (res.status === 210) {
                throw `拷贝漫画内容接口触发了「破解版本」限制，约 1 小时自动解除，可在设置里换 API 域名或稍后再试。`
            }
            throw `Invalid status code: ${res.status}`
        }

        let data = this._bodyOf(res)
        if (!data) {
            throw "拷贝漫画接口返回的不是合法 JSON（域名可能被劫持），请在设置里换一个 API 域名。"
        }

        if (data.manga2025_data || data.enc_data) {
            throw "当前 API 域名返回加密数据，请在设置中更换 API 域名（如 api.copy202601.com）"
        }
        if (data.code !== 200) {
            if (data.code === 210) {
                if (this._isBanMessage(data.message)) {
                    throw `拷贝漫画内容接口触发了「破解版本」限制，约 1 小时自动解除，可在设置里换 API 域名或稍后再试。\n站点原文：${data.message || ""}`
                }
                throw `拷贝漫画接口拒绝了本次请求（code 210）：${data.message || "参数不被接受"}`
            }
            throw `Invalid code: ${data.code} - ${data.message || ""}`
        }
        if (isContent && host) this._markGood(host)
        return data.results
    }

    init() {

        try {
            let st = this._hostState()
            let changed = false
            let now = Date.now()
            for (let k of Object.keys(st)) {
                if (!(typeof st[k] === "number" && st[k] > now)) {
                    delete st[k]
                    changed = true
                }
            }
            if (changed) this.saveData("_host_state", st)
        } catch (e) {

        }
    }

    _raceTimeout(promise, ms, label) {
        return Promise.race([
            promise,
            new Promise((resolve, reject) => {
                setTimeout(() => reject(new Error(label)), ms)
            }),
        ])
    }

    async _speedProbeMeta(host) {
        const url = `https://${host}/api/v3/ranks?limit=1&offset=0&type=1&date_type=day`
        const t0 = Date.now()
        let res = null
        try {
            res = await this._raceTimeout(
                Network.get(url, this.headers),
                CopyMangaWeb.speedMetaTimeoutMs,
                "timeout"
            )
        } catch (e) {
            const isTimeout = String((e && e.message) || e) === "timeout"
            return { host: host, ok: false, ms: Date.now() - t0, state: isTimeout ? "超时" : "连接失败", pathWord: null }
        }
        const ms = Date.now() - t0
        if (this._isCFChallenge(res)) return { host: host, ok: false, ms: ms, state: "CF 验证", pathWord: null }
        if (!res || res.status === 0) return { host: host, ok: false, ms: ms, state: "连接失败", pathWord: null }
        if (res.status !== 200) return { host: host, ok: false, ms: ms, state: `HTTP ${res.status}`, pathWord: null }
        let j = this._bodyOf(res)
        if (!j) return { host: host, ok: false, ms: ms, state: "非 JSON", pathWord: null }
        if (j.code === 404) return { host: host, ok: false, ms: ms, state: "不是 API 域名", pathWord: null }
        if (j.code !== 200) return { host: host, ok: false, ms: ms, state: `code ${j.code}`, pathWord: null }

        let pw = null
        try {
            if (j.results && j.results.list && j.results.list[0] && j.results.list[0].comic) {
                pw = j.results.list[0].comic.path_word || null
            }
        } catch (e) { pw = null }
        return { host: host, ok: true, ms: ms, state: "可用", pathWord: pw }
    }

    async _speedProbeContent(host, pathWord) {
        const id = pathWord || "cwwdjrb"
        const url = `https://${host}/api/v3/comic2/${id}?platform=1`
        const t0 = Date.now()
        let res = null
        try {
            res = await this._raceTimeout(
                Network.get(url, this.headers),
                CopyMangaWeb.speedContentTimeoutMs,
                "timeout"
            )
        } catch (e) {
            const isTimeout = String((e && e.message) || e) === "timeout"
            return { ok: false, state: isTimeout ? "超时" : "连接失败", ms: Date.now() - t0, banMsg: "" }
        }
        const ms = Date.now() - t0
        if (this._isCFChallenge(res)) return { ok: false, state: "CF 验证", ms: ms, banMsg: "" }
        if (!res || res.status === 0) return { ok: false, state: "连接失败", ms: ms, banMsg: "" }
        let j = this._bodyOf(res)
        const msg = (j && j.message) ? String(j.message) : ""
        if (res.status === 210 || (j && j.code === 210)) {
            return { ok: false, state: "210 限流", ms: ms, banMsg: msg }
        }
        if (res.status !== 200) return { ok: false, state: `HTTP ${res.status}`, ms: ms, banMsg: msg }
        if (!j) return { ok: false, state: "非 JSON", ms: ms, banMsg: "" }
        if (j.code === 404) return { ok: false, state: "漫画不存在", ms: ms, banMsg: msg }
        if (j.code !== 200) return { ok: false, state: `code ${j.code}`, ms: ms, banMsg: msg }
        return { ok: true, state: "正常", ms: ms, banMsg: "" }
    }

    _speedReport(rows, content, fastest) {
        const lines = []
        lines.push(`1) 域名连通性（共 ${rows.length} 个，元数据接口，不会触发 210）`)
        lines.push("")
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i]
            const mark = (fastest && r.host === fastest.host) ? "   <-- 最快" : ""
            lines.push(`${i + 1}. ${r.host}`)
            lines.push(`   ${r.ok ? "OK" : "NG"}  ${r.ok ? r.ms + "ms" : r.state + "（" + r.ms + "ms）"}${mark}`)
        }
        const okCount = rows.filter(r => r.ok).length
        lines.push("")
        if (okCount === 0) {
            lines.push("结论：所有域名都连不上。")
            lines.push("请检查网络或代理，或在设置里换一个 API 域名。")
            return lines.join("\n")
        }
        if (!fastest || !content) {
            lines.push("结论：域名可连通，但没能选出最快域名做内容抽测。")
            return lines.join("\n")
        }
        lines.push(`2) 内容接口抽测（用最快的 ${fastest.host} 打 1 次 comic2）`)
        lines.push("")
        if (content.ok) {
            lines.push(`   OK  正常（${content.ms}ms）`)
            lines.push("")
            lines.push("结论：线路可用，直接看漫画即可。")
        } else if (content.state === "210 限流") {
            lines.push(`   NG  命中 210 限流（${content.ms}ms）`)
            lines.push("")
            lines.push("结论：这是当前「出口 IP」被内容接口限流，不是域名坏了。")
            lines.push("站点规则是约 1 小时自动解除；同一 IP 换哪个域名都会 210，换域名无效。")
            lines.push("可做的事：")
            lines.push("  1. 等 1 小时左右再试；")
            lines.push("  2. 换出口 IP（切换代理节点、或重拨宽带）；")
            lines.push("  3. 先看已缓存的章节。")
            if (content.banMsg) {
                lines.push("")
                lines.push(`站点原文：${content.banMsg}`)
            }
        } else {
            lines.push(`   NG  ${content.state}（${content.ms}ms）`)
            lines.push("")
            lines.push("结论：域名元数据能通但内容接口不通，可能是该域名内容接口单独异常。")
            lines.push("建议在设置里换一个 API 域名，或用上面的「重新测速」再试一次。")
            if (content.banMsg) lines.push(`站点原文：${content.banMsg}`)
        }
        return lines.join("\n")
    }

    async runSpeedTest() {
        const loading = UI.showLoading(null)
        let rows = []
        let content = null
        let fastest = null
        try {
            const hosts = this._hostPool()
            rows = await Promise.all(hosts.map(h => this._speedProbeMeta(h)))

            rows.sort((a, b) => {
                if (a.ok !== b.ok) return a.ok ? -1 : 1
                if (!a.ok) return 0
                return a.ms - b.ms
            })
            const good = rows.filter(r => r.ok)
            if (good.length > 0) {
                fastest = good[0]
                content = await this._speedProbeContent(fastest.host, fastest.pathWord)
            }
        } catch (e) {
            UI.cancelLoading(loading)
            UI.showMessage(`测速失败：${(e && e.message) || e}`)
            return
        }
        UI.cancelLoading(loading)
        UI.showDialog("拷贝漫画 · 域名测速", this._speedReport(rows, content, fastest), [
            { text: "关闭", callback: () => { } },
            { text: "重新测速", callback: () => this.runSpeedTest() },
        ])
    }

    _parseComic(comic) {
        if (comic["comic"] !== null && comic["comic"] !== undefined) {
            comic = comic["comic"]
        }
        let tags = []
        if (Array.isArray(comic["theme"])) {
            tags = comic["theme"].map(t => t && t["name"]).filter(n => n)
        }
        let author = null
        if (Array.isArray(comic["author"]) && comic["author"].length > 0 && comic["author"][0]) {
            author = comic["author"][0]["name"] || null
        }
        let sub = author

        if (!sub && comic["datetime_updated"]) sub = comic["datetime_updated"]
        return {
            id: comic["path_word"],
            title: comic["name"],

            subtitle: sub,
            cover: comic["cover"],
            tags: tags,
            description: comic["datetime_updated"] || null,
        }
    }

    _now() {
        let d = new Date()
        const p = (n) => (n < 10 ? "0" + n : "" + n)
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
    }

    _log(title, content) {
        try {
            console.log(`[拷贝漫画] ${title} · ${content}`)
        } catch (e) { }
    }

    explore = [
        {
            title: "拷贝漫画（网页版）",
            type: "singlePageWithMultiPart",
            load: async () => {
                const data = await this.getJson(`${this.apiUrl}/api/v3/h5/homeIndex`)
                const parse = this._parseComic.bind(this)
                const listOf = (v) => Array.isArray(v) ? v : ((v && v["list"]) || [])
                let res = {}
                let rec = listOf(data["recComics"]).map(parse)
                let hot = listOf(data["hotComics"]).map(parse)
                let fresh = listOf(data["newComics"]).map(parse)
                let done = listOf(data["finishComics"]).map(parse)
                let day = listOf(data["rankDayComics"]).map(parse)
                let week = listOf(data["rankWeekComics"]).map(parse)
                let month = listOf(data["rankMonthComics"]).map(parse)
                if (rec.length) res["推荐"] = rec
                if (hot.length) res["热门"] = hot
                if (fresh.length) res["最新"] = fresh
                if (done.length) res["完结"] = done
                if (day.length) res["今日排行"] = day
                if (week.length) res["本周排行"] = week
                if (month.length) res["本月排行"] = month
                if (Object.keys(res).length === 0) {
                    throw "拷贝漫画首页没有返回任何分区数据，可能是 API 域名被风控，请在设置里换一个域名。"
                }
                return res
            }
        }
    ]

    category = {
        title: "拷贝漫画（网页版）",
        parts: [
            {
                name: "排行",
                type: "fixed",
                categories: ["排行"],
                categoryParams: ["ranking"],
                itemType: "category"
            },
            {
                name: "主题",
                type: "fixed",
                categories: Object.keys(CopyMangaWeb.theme_dict),
                categoryParams: Object.values(CopyMangaWeb.theme_dict),
                itemType: "category"
            }
        ]
    }

    categoryComics = {
        load: async (category, param, options, page) => {

            if (category === "排行" || param === "ranking") {
                let audience = (options && options[0]) ? options[0] : ""
                let dateType = (options && options[1]) ? options[1] : "day"
                let url = `${this.apiUrl}/api/v3/ranks?limit=30&offset=${(page - 1) * 30}&type=1&date_type=${dateType}`
                if (audience) url += `&audience_type=${audience}`
                const data = await this.getJson(url)
                const parseRank = (item) => {
                    let base = this._parseComic(item)
                    let sort = item["sort"]
                    let rise = item["rise_sort"]
                    let popular = item["popular"]
                    let desc = sort ? `第${sort}名` : ""
                    if (popular) desc += ` · 人气${(popular / 10000).toFixed(1)}W`
                    if (rise !== undefined && rise !== null && rise !== 0) {
                        desc += ` ${rise > 0 ? "▲" : "▽"}${Math.abs(rise)}`
                    }
                    base.description = desc || base.description
                    return base
                }
                return {
                    comics: (data["list"] || []).map(parseRank),
                    maxPage: Math.ceil((data["total"] || 0) / 30)
                }
            }

            let theme = param
            if (theme === undefined || theme === null) {
                theme = CopyMangaWeb.theme_dict[category] || ""
            }

            let ordering = (options && options[0] ? options[0] : "*datetime_updated").replace("*", "-")
            let top = (options && options[1]) ? options[1] : ""

            let url = `${this.apiUrl}/api/v3/comics?limit=30&offset=${(page - 1) * 30}&ordering=${ordering}&theme=${theme}&top=${top}`
            const data = await this.getJson(url)
            const parse = this._parseComic.bind(this)
            return {
                comics: (data["list"] || []).map(parse),
                maxPage: Math.ceil((data["total"] || 0) / 30)
            }
        },
        optionList: [

            {
                label: "受众",
                options: [
                    "-全部",
                    "male-男生向"
                ],
                notShowWhen: null,
                showWhen: ["排行"]
            },

            {
                label: "榜单",
                options: [
                    "day-日榜",
                    "week-周榜",
                    "month-月榜"
                ],
                notShowWhen: null,
                showWhen: ["排行"]
            },

            {
                label: "排序",
                options: [
                    "*datetime_updated-最新更新",
                    "*popular-最热门"
                ],
                notShowWhen: null,
                showWhen: Object.keys(CopyMangaWeb.theme_dict)
            },

            {
                label: "地区",
                options: [
                    "-全部",
                    "korea-韩漫",
                    "west-美漫",
                    "finish-已完结"
                ],
                notShowWhen: null,
                showWhen: Object.keys(CopyMangaWeb.theme_dict)
            }
        ]
    }

    search = {
        load: async (keyword, options, page) => {
            let q_type = (options && options[0]) ? options[0] : ""
            let kw = encodeURIComponent(keyword)
            let url = `${this.apiUrl}/api/v3/search/comic?format=json&platform=1&q=${kw}&q_type=${q_type}&limit=30&offset=${(page - 1) * 30}`
            const data = await this.getJson(url)
            const parse = this._parseComic.bind(this)
            return {
                comics: (data["list"] || []).map(parse),
                maxPage: Math.ceil((data["total"] || 0) / 30)
            }
        },
        optionList: [
            {
                label: "搜索选项",
                options: [
                    "-全部",
                    "name-名称",
                    "author-作者"
                ],
                notShowWhen: null,
                showWhen: null
            }
        ]
    }

    _pickGroups(keys, groups) {
        if (keys.length <= 1) return keys.slice()
        let kept = []
        for (let k of keys) {
            let name = String((groups[k] && groups[k]["name"]) || "")
            if (k === "default" || /默認|默认/.test(name) || /^\s*[單单]行本\s*$/.test(name)) {
                kept.push(k)
            }
        }
        if (kept.length === 0) return [keys[0]]
        return keys.filter(k => kept.includes(k))
    }

    async _loadGroupChapters(comicId, path) {
        let eps = new Map()
        let offset = 0
        let total = Infinity
        for (let guard = 0; guard < 40; guard++) {
            const data = await this.getJson(
                `${this.apiUrl}/api/v3/comic/${comicId}/group/${path}/chapters?limit=500&offset=${offset}`,
                true
            )
            let list = data["list"] || []
            for (let e of list) {
                if (e && e["uuid"]) eps.set(e["uuid"], e["name"] || "")
            }
            let t = data["total"]
            total = (typeof t === "number") ? t : (offset + list.length)
            offset += list.length
            if (list.length === 0 || offset >= total) break
        }
        return eps
    }

    comic = {
        loadInfo: async (id) => {

            const detail = await this.getJson(`${this.apiUrl}/api/v3/comic2/${id}?platform=1`, true)
            const comicData = detail["comic"] || detail
            let title = comicData["name"]
            let cover = comicData["cover"]
            let authors = (comicData["author"] || []).map(e => e && e["name"]).filter(n => n)
            let tags = (comicData["theme"] || []).map(e => e && e["name"]).filter(n => n)
            let description = comicData["brief"] || ""
            let status = (comicData["status"] && comicData["status"]["display"]) || ""

            let groups = detail["groups"] || {}
            let keys = Object.keys(groups)
            let keepKeys = this._pickGroups(keys, groups)

            let chapterMap = {}
            for (let k of keepKeys) {
                let path = (groups[k] && groups[k]["path_word"]) || k
                chapterMap[k] = await this._loadGroupChapters(id, path)
            }

            let chapters
            if (keepKeys.length > 1) {
                chapters = new Map()
                let used = {}
                for (let k of keepKeys) {
                    let name = String((groups[k] && groups[k]["name"]) || k).trim() || k
                    if (used[name]) name = `${name} (${k})`
                    used[name] = true
                    chapters.set(name, chapterMap[k])
                }
            } else if (keepKeys.length === 1) {
                chapters = chapterMap[keepKeys[0]]
            } else {
                chapters = new Map()
            }

            let totalChapters = 0
            for (let k of Object.keys(chapterMap)) totalChapters += chapterMap[k].size
            if (totalChapters === 0) {
                throw "这部漫画没有取到任何章节（可能所有分组都被站点的内容接口风控了），请稍后重试或换一个 API 域名。"
            }

            try {
                let firstGroup = chapterMap[keepKeys[0]]
                let sample = []
                let n = 0
                for (let [uuid, name] of firstGroup) {
                    if (n >= 8) break
                    sample.push(`${name}(${uuid})`)
                    n++
                }
                this._log("章节快照", `分组 ${keepKeys.join("/")} · 合计 ${totalChapters} 章 · 示例 ${sample.join(" | ")}`)
            } catch (e) { }

            return {
                title: title,
                cover: cover,
                description: description,
                tags: {
                    "作者": authors,
                    "状态": [status],
                    "标签": tags,
                },
                chapters: chapters,
                subId: comicData["uuid"],
            }
        },

        loadEp: async (comicId, epId) => {
            const data = await this.getJson(
                `${this.apiUrl}/api/v3/comic/${comicId}/chapter2/${epId}?platform=1`,
                true
            )
            const chapter = data["chapter"] || {}
            const contents = chapter["contents"] || []
            const words = chapter["words"] || []
            const q = this.imageQuality

            let items = []
            for (let i = 0; i < contents.length; i++) {
                let e = contents[i]
                if (!e || !e["url"]) continue
                let idx = (words[i] !== undefined && words[i] !== null) ? words[i] : i
                items.push({ url: e["url"], idx: idx })
            }
            items.sort((a, b) => a.idx - b.idx)
            if (items.length === 0) {
                throw "本章没有图片地址（站点返回空内容），可能是该话被下架或内容接口被风控。"
            }

            let images = items.map(it => it.url.replace(/([./])c\d+x\.([a-zA-Z]+)$/, `$1c${q}x.$2`))

            try {
                let hostSet = {}
                for (let u of images) {
                    let h = this._hostOf(u.replace(/^http:/i, "https:"))
                    if (h) hostSet[h] = true
                }
                this._log("本章", `${images.length} 页 · 质量 c${q}x · 图床 ${Object.keys(hostSet).join(",")} · 示例 ${images[0]}`)
            } catch (e) { }

            return { images: images }
        },

        loadComments: async (comicId, subId, page, replyTo) => {
            let url = `${this.apiUrl}/api/v3/comments?comic_id=${subId}&limit=20&offset=${(page - 1) * 20}`
            if (replyTo) {
                url += `&reply_id=${replyTo}&_update=true`
            }
            const data = await this.getJson(url)
            let total = data["total"] || 0
            let list = data["list"] || []
            return {
                comments: list.map(e => ({
                    userName: replyTo ? `${e.user_name}  👉  ${e.parent_user_name}` : e.user_name,
                    avatar: e.user_avatar,
                    content: e.comment,
                    time: e.create_at,
                    replyCount: e.count,
                    id: e.id,
                })),
                maxPage: Math.ceil(total / 20),
            }
        },
        sendComment: async (comicId, subId, content, replyTo) => {
            let token = this.loadData("token")
            if (!token) throw "未登录"
            let res = await Network.post(
                `${this.apiUrl}/api/v3/member/comment`,
                {
                    ...this.headers,
                    "Content-Type": "application/x-www-form-urlencoded;charset=utf-8"
                },
                `comic_id=${subId}&comment=${encodeURIComponent(content)}&reply_id=${replyTo || ''}`
            )
            if (res.status === 401) throw "登录已失效，请重新登录"
            if (res.status === 210) throw "拷贝漫画限制了评论频率（注册用户每天 5 条），请明天再试"
            if (res.status !== 200) throw `Invalid status code: ${res.status}`
            return "ok"
        },
        loadChapterComments: async (comicId, epId, page, replyTo) => {
            let url = `${this.apiUrl}/api/v3/roasts?chapter_id=${epId}&limit=20&offset=${(page - 1) * 20}`
            const data = await this.getJson(url)
            let total = data["total"] || 0
            let list = data["list"] || []
            return {
                comments: list.map(e => ({
                    userName: e.user_name,
                    avatar: e.user_avatar,
                    content: e.comment,
                    time: e.create_at,
                    replyCount: null,
                    id: null,
                })),
                maxPage: Math.ceil(total / 20),
            }
        },
        sendChapterComment: async (comicId, epId, content, replyTo) => {
            let token = this.loadData("token")
            if (!token) throw "未登录"
            let res = await Network.post(
                `${this.apiUrl}/api/v3/member/roast`,
                {
                    ...this.headers,
                    "Content-Type": "application/x-www-form-urlencoded;charset=utf-8"
                },
                `chapter_id=${epId}&roast=${encodeURIComponent(content)}`
            )
            if (res.status === 401) throw "登录已失效，请重新登录"
            if (res.status === 210) throw "拷贝漫画限制了吐槽频率，请稍后再试"
            if (res.status !== 200) throw `Invalid status code: ${res.status}`
            return "ok"
        },

        onClickTag: (namespace, tag) => {
            if (namespace === "标签") {
                let slug = CopyMangaWeb.theme_dict[tag]
                if (slug === undefined) throw "该标签不在拷贝漫画的题材列表里，无法跳转"
                return { action: "category", keyword: tag, param: slug }
            }
            if (namespace === "作者") {
                return { action: "search", keyword: tag, param: "author" }
            }
            throw "未支持此类 Tag 检索"
        },

        onImageLoad: (url, comicId, epId) => this._imageConfig(url),
        onThumbnailLoad: (url) => this._imageConfig(url),
    }

    _imageConfig(url) {
        let headers = {
            "User-Agent": this.headers["User-Agent"],
            "Referer": CopyMangaWeb.siteHome + "/",
            "Accept": "image/jpeg,image/png,image/webp",
            "Accept-Encoding": "gzip, deflate",
        }
        return { url: url, method: "GET", headers: headers }
    }

    onImageLoad(url, comicId, epId) {
        return this._imageConfig(url)
    }
    onThumbnailLoad(url) {
        return this._imageConfig(url)
    }

    account = {
        login: async (account, pwd) => {
            let salt = Math.floor(1000 + Math.random() * 9000)
            let base64 = Convert.encodeBase64(Convert.encodeUtf8(`${pwd}-${salt}`))
            let res = await Network.post(
                `${this.apiUrl}/api/v3/login`,
                {
                    ...this.headers,
                    "Content-Type": "application/x-www-form-urlencoded;charset=utf-8"
                },
                `username=${account}&password=${base64}&salt=${salt}&authorization=Token+`
            )
            if (this._isCFChallenge(res)) {
                throw `CloudflareException: ${CopyMangaWeb.siteHome}/`
            }
            if (res.status === 200) {
                let data = this._bodyOf(res) || {}
                let token = data.results && data.results.token
                if (token) {
                    this.saveData('token', token)
                    return "ok"
                }
                throw `登录失败：${data.message || "未返回 token"}`
            }
            throw `登录失败（HTTP ${res.status}），请检查账号密码或用网页版登录`
        },
        logout: () => {
            this.deleteData('token')
        },
        registerWebsite: null
    }

    favorites = {
        multiFolder: false,
        addOrDelFavorite: async (comicId, folderId, isAdding) => {
            let token = this.loadData("token")
            if (!token) throw "未登录"
            let is_collect = isAdding ? 1 : 0

            const detail = await this.getJson(`${this.apiUrl}/api/v3/comic2/${comicId}?platform=1`, true)
            let comic_id = (detail["comic"] || detail)["uuid"]
            let res = await Network.post(
                `${this.apiUrl}/api/v3/member/collect/comic`,
                {
                    ...this.headers,
                    "Content-Type": "application/x-www-form-urlencoded;charset=utf-8"
                },
                `comic_id=${comic_id}&is_collect=${is_collect}&authorization=Token+${token}`
            )
            if (res.status === 401) throw "登录已失效，请重新登录"
            if (res.status !== 200) throw `Invalid status code: ${res.status}`
            return "ok"
        },
        loadComics: async (page, folder) => {
            let ordering = this.loadSetting('favorites_ordering') || '-datetime_updated'
            const data = await this.getJson(
                `${this.apiUrl}/api/v3/member/collect/comics?limit=30&offset=${(page - 1) * 30}&free_type=1&ordering=${ordering}`
            )
            const parse = this._parseComic.bind(this)
            return {
                comics: (data["list"] || []).map(parse),
                maxPage: Math.ceil((data["total"] || 0) / 30)
            }
        }
    }

    settings = {
        base_url: {
            title: "API域名",
            type: "select",
            options: CopyMangaWeb.apiDomainOptions.map(d => ({ value: d, text: d })),
            default: CopyMangaWeb.defaultApiUrl,
        },
        custom_base_url: {
            title: "自定义API域名(留空则用上方选项)",
            type: "input",
            validator: '^(?!:\\/\\/)(?=.{1,253})([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\\.)+[a-zA-Z]{2,}$',
            default: "",
        },
        favorites_ordering: {
            title: "收藏排序方式",
            type: "select",
            options: [
                { value: '-datetime_updated', text: '更新时间' },
                { value: '-datetime_modifier', text: '收藏时间' },
                { value: '-datetime_browse', text: '阅读时间' },
            ],
            default: '-datetime_updated',
        },
        image_quality: {
            title: "图片质量",
            type: "select",
            options: [
                { value: '800', text: '低 (800)' },
                { value: '1200', text: '中 (1200)' },
                { value: '1500', text: '高 (1500)' },
            ],
            default: CopyMangaWeb.defaultImageQuality,
        },
        speed_test: {
            title: "域名测速",
            type: "callback",
            buttonText: "开始测速",
            callback: () => this.runSpeedTest(),
        },
    }
}
