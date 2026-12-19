/** 哔哩轻小说（linovelib）源。
 *  数据能力分两路，互补：
 *   1) 搜索 / 发现 / 分类：走 novrelay 中继（source=linovelib），提供真正的关键词搜索、
 *      首页 7 大板块、多榜单分页——解决「lnovel 只有榜单、搜不到冷门书」的问题。
 *   2) 详情 / 整本导入：继续走 lnovel 开放 API（lnovel.animes.garden）。
 *      两者的书籍 ID 都是 linovelib 的 novel id，完全通用（relay 搜到的 aid 直接给 lnovel 取详情）。
 *  relay 不可用时自动回落 lnovel 榜单，保证不比原来差。 */
class BiliNovel extends ComicSource {
    name = "哔哩轻小说";
    key = "bilinovel";
    version = "2.0.0";
    mediaType = "novel";
    baseUrl = "https://lnovel.animes.garden";
    relay = "https://novrelay.gal.icu";
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
        "Accept": "application/json"
    };
    textNovel = true; // 后端据此走「逐章正文 → EPUB」整本导入通道

    async getJson(path) {
        const r = await Network.get(this.baseUrl + path, this.headers);
        if (!r || r.status !== 200 || !r.body) throw new Error("哔哩轻小说请求失败：HTTP " + (r && r.status));
        const j = JSON.parse(r.body);
        if (j && j.ok === false) throw new Error(j.message || "哔哩轻小说接口错误");
        return j;
    }

    /** novrelay 中继：action=home/rank/search/detail/catalog/chapter。 */
    async relayApi(params) {
        const q = Object.keys(params).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(String(params[k]))).join("&");
        const r = await Network.get(this.relay + "/api?" + q, this.headers);
        if (!r || r.status !== 200 || !r.body) throw new Error("中继请求失败：HTTP " + (r && r.status));
        const j = JSON.parse(r.body);
        if (!j || j.ok !== true) throw new Error((j && j.message) || "中继接口错误");
        return j.data || {};
    }

    stripHtml(s) {
        return String(s || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim();
    }

    /** lnovel 榜单/详情书项 → Comic */
    bookOf(it) {
        return {
            id: String(it.nid || it.id || ""),
            title: String(it.title || it.name || "").trim(),
            cover: String(it.cover || ""),
            author: String(it.author || (Array.isArray(it.authors) ? (it.authors[0]?.name || "") : "") || ""),
            description: this.stripHtml(it.description || ""),
            tags: Array.isArray(it.labels) ? it.labels : (Array.isArray(it.tags) ? it.tags : []),
            latestChapter: it.latestChapter || null,
            kind: "novel",
            mediaType: "novel",
        };
    }

    /** relay 书项 → Comic（relay 的 aid/name/cover/author/intro/tags 字段） */
    relayBookOf(it) {
        const tags = String(it.tags || "").split(/[\s,，、]+/).map((t) => t.trim()).filter(Boolean);
        return {
            id: String(it.aid || it.id || ""),
            title: String(it.name || it.title || "").trim(),
            cover: String(it.cover || ""),
            author: String(it.author || it.author_raw || "").trim(),
            description: this.stripHtml(it.intro || it.description || ""),
            tags,
            latestChapter: it.update_time ? String(it.update_time).slice(0, 10) : null,
            kind: "novel",
            mediaType: "novel",
        };
    }

    /** 关键词拆词：中文长词（如"怪谈上班"）拆不出空格时，按 2 字切分做 OR 匹配，
     *  命中"怪谈降临也得上班"。英文/短词原样返回。 */
    kwTokens(kw) {
        const s = String(kw || "").trim().toLowerCase();
        if (!s) return [];
        if (/[\s]/.test(s)) return s.split(/\s+/).filter(Boolean);
        // 纯中文 ≥3 字：2 字滑窗在前 + 整词在后（"怪谈上班"→"怪谈","谈上","上班","怪谈上班"）
        // 2 字在前很关键：relay 用整词搜无精确匹配会返回默认热门列表，用 2 字词才搜得到真结果
        const toks = [];
        if (/[\u4e00-\u9fa5]/.test(s) && s.length >= 3) {
            for (let i = 0; i + 2 <= s.length; i++) toks.push(s.slice(i, i + 2));
        }
        toks.push(s);
        return [...new Set(toks)];
    }

    /** 相关性判定：书项（含标题/作者/tags）是否命中任一关键词 token。 */
    isRelevant(comic, tokens) {
        const hay = [comic.title, comic.author, ...(Array.isArray(comic.tags) ? comic.tags : [])].join(" ").toLowerCase();
        return tokens.some((t) => hay.includes(t));
    }

    /** 真搜索：novrelay 关键词搜索 + 本地相关性过滤；失败回落 lnovel 榜单过滤。 */
    search = { load: async (keyword, options, page) => {
        const kw = String(keyword || "").trim();
        if (!kw) return { comics: [], maxPage: 1 };
        const tokens = this.kwTokens(kw);
        try {
            // 先按整词搜 articlename，再按首个 token 搜（"怪谈上班"→"怪谈"），两路合并去重
            const keys = [...new Set([kw, tokens[0] || kw])];
            const all = [];
            for (const key of keys) {
                try {
                    const d = await this.relayApi({ source: "linovelib", action: "search", key, type: "articlename", page: page || 1 });
                    all.push(...(Array.isArray(d.items) ? d.items : []));
                } catch { /* 换下一个 key */ }
            }
            const seen = new Set();
            const comics = all.map((it) => this.relayBookOf(it)).filter((c) => {
                if (!c.id || !c.title || seen.has(c.id)) return false;
                // 关键：过滤掉 relay 无精确匹配时返回的默认热门列表（如恶魔高校DxD）
                if (!this.isRelevant(c, tokens)) return false;
                seen.add(c.id); return true;
            });
            if (comics.length) return { comics, maxPage: (page || 1) + 1 };
        } catch { /* 回落 lnovel 榜单 */ }
        // 兜底：lnovel 榜单过滤（覆盖热门书）
        const buckets = ["weekvisit", "monthvisit", "weekrecommend", "monthrecommend", "new"];
        const results = await Promise.all(buckets.map(async (b) => {
            try { return ((await this.getJson("/api/bili/top/" + b))?.data?.items) || []; }
            catch { return []; }
        }));
        const seen = new Set(); const out = [];
        for (const items of results) for (const it of items) {
            const book = this.bookOf(it);
            if (seen.has(book.id)) continue;
            seen.add(book.id);
            if (this.isRelevant(book, tokens)) out.push(book);
        }
        return { comics: out, maxPage: 1 };
    } };

    /** 发现：novrelay 的 13 个官方榜单全部做全（对齐 linovelib 官网 top.html），
     *  每个支持分页；不再是原来只有 4 个榜、且只取榜单前几本。 */
    RANK_TYPES = [
        ["monthvisit", "月点击榜"], ["weekvisit", "周点击榜"],
        ["monthvote", "月推荐榜"], ["weekvote", "周推荐榜"],
        ["monthflower", "月鲜花榜"], ["weekflower", "周鲜花榜"],
        ["lastupdate", "最近更新"], ["postdate", "最新入库"],
        ["goodnum", "收藏榜"], ["newhot", "新书榜"], ["done", "全本"],
    ];
    explore = this.RANK_TYPES.map(([type, title]) => ({
        title, type: "multiPageComicList",
        load: async (page) => this.relayRank(type, page || 1),
    }));

    /** 取 relay 首页某板块；找不到时用指定榜单兜底。 */
    async relaySection(title, fallbackRank) {
        try {
            const d = await this.relayApi({ source: "linovelib", action: "home" });
            const sec = (d.sections || []).find((s) => String(s.title || "").includes(title));
            if (sec && sec.items && sec.items.length) {
                return { comics: sec.items.map((it) => this.relayBookOf(it)).filter((c) => c.id), maxPage: 1 };
            }
        } catch { /* 用榜单兜底 */ }
        return this.relayRank(fallbackRank, 1);
    }

    /** relay 榜单分页：type + page。 */
    async relayRank(type, page) {
        try {
            const d = await this.relayApi({ source: "linovelib", action: "rank", type, page: page || 1 });
            const comics = (Array.isArray(d.items) ? d.items : []).map((it) => this.relayBookOf(it)).filter((c) => c.id);
            const maxPage = Number(d.max_page || d.pager_max || 0) || (comics.length ? (page || 1) + 1 : page || 1);
            return { comics, maxPage };
        } catch (e) {
            // 兜底 lnovel 同名榜单
            const j = await this.getJson("/api/bili/top/" + type);
            return { comics: ((j?.data?.items) || []).map((it) => this.bookOf(it)), maxPage: 1 };
        }
    }

    /* 分类：题材标签来自 relay 真实返回的 tags（动态聚合全站），点标签按 tags 过滤。
       "韩国轻小说"入口：relay 无国别标签，改用 relay 全站书 + 作者韩文字符识别韩国作品。 */
    STATIC_TAGS = ["韩国轻小说", "奇幻", "校园", "恋爱", "职场", "惊悚", "悬疑", "后宫", "战斗", "转生", "欢乐向", "冒险", "百合", "推理", "科幻", "完结"];
    category = {
        title: "哔哩轻小说分类",
        parts: [{
            name: "题材标签", type: "fixed",
            categories: this.STATIC_TAGS,
            itemType: "category",
            categoryParams: this.STATIC_TAGS,
        }],
    };

    /** 聚合 relay 全站书（首页板块 + 多个榜单），去重，带 10 分钟缓存。 */
    async allBooks() {
        if (this._allBooks && Date.now() - (this._allBooksAt || 0) < 600000) return this._allBooks;
        const seen = new Set(); const out = [];
        const collect = (items) => {
            for (const it of items || []) {
                const b = this.relayBookOf(it);
                if (b.id && !seen.has(b.id)) { seen.add(b.id); out.push(b); }
            }
        };
        try {
            const home = await this.relayApi({ source: "linovelib", action: "home" });
            for (const sec of (home.sections || [])) collect(sec.items);
        } catch { /* ignore */ }
        for (const t of this.RANK_TYPES.slice(0, 6).map((x) => x[0])) {
            try {
                const d = await this.relayApi({ source: "linovelib", action: "rank", type: t, page: 1 });
                collect(d.items);
            } catch { /* ignore */ }
        }
        this._allBooks = out; this._allBooksAt = Date.now();
        return out;
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const tag = String(param || (options && options[0]) || "").split("-").pop() || "";
            const books = await this.allBooks();
            // 韩国轻小说：按作者韩文字符识别（韩国作者）
            if (/韩国/.test(tag)) {
                const kr = books.filter((b) => /[\uac00-\ud7af]/.test(b.author || ""));
                return { comics: kr, maxPage: 1 };
            }
            // 完结：按 relay 书里的状态（若有）
            if (/完结|全本/.test(tag)) {
                const done = books.filter((b) => /完结|完本/.test(String(b.latestChapter || "")));
                if (done.length) return { comics: done, maxPage: 1 };
            }
            // 题材标签：按 tags 过滤
            const tokens = this.kwTokens(tag);
            const comics = books.filter((b) => {
                const tagStr = (Array.isArray(b.tags) ? b.tags.join(" ") : "").toLowerCase();
                return tokens.some((t) => tagStr.includes(t));
            });
            return { comics, maxPage: 1 };
        },
        optionList: [],
    };

    comic = {
        loadInfo: async (nid) => {
            // 详情继续走 lnovel（relay 的 aid 与 lnovel 的 nid 通用）
            const j = await this.getJson("/api/bili/novel/" + encodeURIComponent(nid));
            const d = j.data || {};
            const book = this.bookOf({ nid: d.nid, name: d.name, authors: d.authors, description: d.description, cover: d.cover, labels: d.labels });
            let tags = book.tags;
            // 补充 relay 的题材标签（更全，含"韩国轻小说"）
            try {
                const rd = await this.relayApi({ source: "linovelib", action: "detail", aid: nid });
                const rt = String(rd.tags || "").split(/[\s,，、]+/).filter(Boolean);
                if (rt.length) tags = [...new Set([...(Array.isArray(tags) ? tags : []), ...rt])];
            } catch { /* 忽略，用 lnovel 标签 */ }
            return {
                ...book,
                tags,
                url: this.baseUrl + "/bili/novel/" + nid,
                chapters: null, // 整本导入：后端按 textNovel 逐章抓正文生成 EPUB
            };
        },
        /** 整本导入：返回 nid，后端据此逐章抓正文（见 online.js 的 textNovel 分支） */
        downloadBook: async (nid) => {
            return {
                textNovel: true,
                sourceKey: "bilinovel",
                bookId: String(nid),
                filename: String(nid) + ".epub",
                headers: { "User-Agent": this.headers["User-Agent"] },
            };
        },
        onImageLoad: () => ({ headers: { "User-Agent": this.headers["User-Agent"] } }),
        onThumbnailLoad: () => ({ headers: { "User-Agent": this.headers["User-Agent"] } }),
    };
}
