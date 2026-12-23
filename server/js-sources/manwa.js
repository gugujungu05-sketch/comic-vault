/**
 * 漫蛙漫画源（manwa）。
 * 漫蛙域名频繁被封迁移，采用多线池 + 防走失页动态发现，运行时并发探测选最快可用线路，
 * 失效自动切换。兼容两代站点程序：
 *  - 新版（2026，manwa.me / manwapm.cc 等）：/search?keyword= 真搜索、/getBooks 分类 JSON、
 *    HTML 类名 detail-main-info-title / book-list / chapteritem；
 *  - 旧版（manwa.xin 等）：SSR HTML、/search/{kw}、a[href^=/book/] 卡片。
 * 图片 CDN 独立域名，章节图 *_zb.webp 为 AES-128-CBC 加密（见 imageDecode）。
 */
class ManWa extends ComicSource {
    name = "漫蛙漫画";
    key = "manwa";
    version = "2.0.0";
    minAppVersion = "1.6.0";
    url = "https://manwapm.cc";
    baseUrl = "https://manwapm.cc";
    imgHost = "https://mwfimsvfast40.cc";
    mediaType = "comic";
    /* 2026 线路池：优先大陆可用域名（走失页 fuwbl.cc 会自动跳转最新域），海外 manwa.me 兜底，
       旧域名留作最后兜底。运行时 pickBase 并发探测，选真正返回漫画站内容的最快域名。 */
    MIRRORS = [
        "https://manwapm.cc",
        "https://manwapl.cc",
        "https://manwapk.cc",
        "https://fuwbl.cc",
        "https://manwa.me",
        "https://manwafw.cc",
        "https://manwaqp.cc",
        "https://manwara.cc",
        "https://manwa.xin",
        "https://manwaua.cc",
        "https://manwa01.com",
    ];
    // 防走失页：新版会列出当前可用域名，动态并入候选池
    MISSING_PAGES = [
        "https://fuwbl.cc/maKapG",
        "https://mwmissing7.cc",
        "https://manwa.xin",
    ];
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
        "Referer": "https://manwapm.cc/",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
    };
    // 章节图（*_zb.webp）整段被 AES-128-CBC 加密，key=iv（16 字节，hex 形式）；
    // 浏览器端用 CryptoJS 解密后得到标准 WebP。后端图片代理据此还原。封面 cover_1.jpg 未加密。
    imageDecode = { aes: { key: "6d793265637265743738326563726574", iv: "6d793265637265743738326563726574" } };

    abs(p, origin) {
        p = String(p || "").trim();
        if (/^https?:\/\//i.test(p)) return p;
        if (p.startsWith("//")) return "https:" + p;
        return (origin || this.baseUrl) + (p.startsWith("/") ? p : "/" + p);
    }

    /** 判断响应是否为「防走失页 / 跳板 / Cloudflare 挑战 / 占位页」——这些不是漫画站，不能当线路。 */
    isBlockPage(html, status) {
        if (status === 403 || status === 503) return true;
        return /防走失|功能展示页面|正在为你跳转|Site is created successfully|clickup|just a moment|challenge-platform|cf-browser-verification|__cf_chl_|江苏反诈网/i.test(String(html || "").slice(0, 6000));
    }

    async get(url, opts) {
        const headers = { ...this.headers, ...(opts && opts.headers) };
        const r = await Network.get(url, headers);
        if (!r || r.status !== 200 || !r.body) throw new Error("漫蛙请求失败：HTTP " + (r && r.status));
        const body = String(r.body);
        if (this.isBlockPage(body, r.status)) {
            try { this.markBaseFailed(this.baseUrl); } catch { /* ignore */ }
            throw new Error("漫蛙线路不可用（可能需过 Cloudflare 验证），正在切换");
        }
        return body;
    }

    /** JSON 接口（/getBooks 等）：带上 X-Requested-With。 */
    async getJson(url) {
        const body = await this.get(url, {
            headers: { Accept: "application/json, text/javascript, */*; q=0.01", "X-Requested-With": "XMLHttpRequest" },
        });
        let j;
        try { j = JSON.parse(body); } catch { throw new Error("漫蛙接口返回了无法解析的内容"); }
        if (j && j.err && Number(j.err) !== 0) throw new Error("漫蛙接口错误：" + j.err);
        return j;
    }

    /** 并发探测候选线路 + 从防走失页动态发现新域名，选最快可用者。结果缓存，失效自动重探。
     *  性能：走失页抓取每 1 小时才做一次（存 _discovered），线路由 pickBase 自身缓存 30 分钟；
     *  日常搜索直接命中缓存，不再每次都请求 3 个走失页。 */
    async resolveBase() {
        const candidates = [...this.MIRRORS];
        // 走失页动态发现：1 小时节流缓存，避免每次搜索都抓 3 个页面拖慢速度
        let discovered = null;
        try { discovered = this.loadData("_discovered"); } catch { /* ignore */ }
        if (discovered && Array.isArray(discovered.urls) && Date.now() - (discovered.at || 0) < 3600000) {
            candidates.push(...discovered.urls);
        } else {
            const found = [];
            for (const mp of this.MISSING_PAGES) {
                try {
                    const html = await this.get(mp);
                    // 新版：页面直接列出 https://xxx 链接
                    const links = html.match(/https?:\/\/[a-z0-9.-]+/gi) || [];
                    for (const l of links) {
                        const m = String(l).match(/^https?:\/\/([a-z0-9.-]*manwa[a-z0-9.-]*)$/i);
                        if (m && !/\.apk|clickup|trello/i.test(m[1])) found.push("https://" + m[1]);
                    }
                    // 旧版：atob(base64) 解出 JSON 域名数组
                    const b64 = (html.match(/atob\(['"]([A-Za-z0-9+/=]+)['"]\)/) || [])[1]
                             || (html.match(/"(aHR0[A-Za-z0-9+/=]+)"/) || [])[1];
                    if (b64) {
                        try {
                            const decoded = Convert.decodeUtf8(Convert.decodeBase64(b64));
                            const urls = decoded.match(/https?:\/\/[a-z0-9.-]+/gi) || [];
                            for (const u of urls) found.push(u.replace(/\/+$/, ""));
                        } catch { /* 忽略解析失败 */ }
                    }
                    if (found.length) break; // 一个走失页拿到域名就够了
                } catch { /* 该走失页不可达，试下一个 */ }
            }
            try { this.saveData("_discovered", { urls: found, at: Date.now() }); } catch { /* ignore */ }
            candidates.push(...found);
        }
        // 历史上解析成功过的域名，避免走失页偶发失败时丢线路
        const cached = this.loadData("_base");
        if (cached && cached.v) candidates.push(cached.v);
        const best = await this.pickBase(candidates, {
            probePath: "/",
            headers: this.headers,
            rejectPattern: "防走失|功能展示页面|正在为你跳转|Site is created successfully|clickup|just a moment|challenge-platform|cf-browser-verification|江苏反诈网",
        });
        const chosen = best || this.baseUrl;
        this.saveData("_base", { v: chosen, at: Date.now() });
        this.baseUrl = chosen;
        this.headers["Referer"] = chosen.replace(/\/$/, "") + "/";
        return chosen;
    }

    /** 通用卡片解析（旧版 SSR）：a[href^=/book/{id}] 提取 id/标题/封面。 */
    parseCards(html, base) {
        const doc = new HtmlDocument(html);
        const out = [], seen = new Set();
        try {
            for (const a of doc.querySelectorAll('a[href]')) {
                const href = String(a.attributes.href || "");
                const m = href.match(/^\/book\/(\d+)/);
                if (!m) continue;
                const id = m[1];
                if (seen.has(id)) continue;
                let cover = "", title = String(a.attributes.title || "");
                const img = a.querySelector("img");
                if (img) {
                    cover = this.abs(img.attributes["data-original"] || img.attributes["data-home-src"] || img.attributes.src || "", base);
                    if (!title) title = String(img.attributes.alt || "");
                }
                if (!title) continue;
                seen.add(id);
                out.push(new Comic({ id, title: title.replace(/\s*\(完整版\)\s*/g, "").trim(), cover, tags: [] }));
            }
        } finally { doc.dispose(); }
        return out;
    }

    /** 新版搜索结果解析：ul.book-list > li (.book-list-cover / .book-list-info-title)。 */
    parseSearchHtml(html, base) {
        const doc = new HtmlDocument(html);
        const out = [], seen = new Set();
        try {
            const lis = doc.querySelectorAll("ul.book-list > li");
            for (const li of lis) {
                const link = li.querySelector(".book-list-cover > a");
                const href = String((link && link.attributes.href) || "");
                const m = href.match(/\/book\/(\d+)/);
                if (!m) continue;
                const id = m[1];
                if (seen.has(id)) continue;
                const titleNode = li.querySelector(".book-list-info-title");
                const coverNode = li.querySelector(".book-list-cover-img");
                const authorNode = li.querySelector(".book-list-info-bottom-item");
                const statusNode = li.querySelector(".book-list-info-bottom-right-font");
                const descNode = li.querySelector(".book-list-info-desc");
                const title = String((titleNode && titleNode.text) || (link && link.attributes.title) || id).trim();
                if (!title) continue;
                seen.add(id);
                const cover = this.abs(String((coverNode && (coverNode.attributes["data-original"] || coverNode.attributes.src)) || ""), base);
                const author = String((authorNode && authorNode.text) || "").replace(/^作者[：:]\s*/, "").trim();
                const status = String((statusNode && statusNode.text) || "").trim();
                out.push(new Comic({
                    id, title: title.replace(/\s*\(完整版\)\s*/g, "").trim(), cover,
                    subTitle: [author, status].filter(Boolean).join(" · "),
                    tags: status ? [status] : [],
                    description: String((descNode && descNode.text) || "").trim(),
                }));
            }
        } finally { doc.dispose(); }
        return out;
    }

    /** 新版 /getBooks 分类接口：把 JSON 书项转成 Comic，并算出是否有下一页。 */
    parseBookListJson(j, base, page) {
        const books = Array.isArray(j.books) ? j.books : [];
        const comics = books.filter((it) => it && !it.blocked).map((it) => {
            const tags = String(it.tags || "").split("|").map((t) => t.trim()).filter(Boolean);
            const status = Number(it.end) === 1 ? "已完结" : "连载中";
            return new Comic({
                id: String(it.param || it.id),
                title: String(it.book_name || "").replace(/\s*\(完整版\)\s*/g, "").trim(),
                subTitle: [status, it.last_chapter || ""].filter(Boolean).join(" · "),
                cover: this.abs(String(it.cover_url || ""), base),
                tags: [status, ...tags],
                description: String(it.summary || ""),
            });
        });
        return { comics, maxPage: books.length < 12 ? page : null };
    }

    /** 统一走 /getBooks 分类/筛选：tag/gender/area/end/sort 全部可组合。 */
    async loadBookList(filters, page) {
        const base = await this.resolveBase();
        const values = {
            page: page || 1,
            tag: filters.tag || "",
            end: filters.end || "",
            gender: filters.gender === undefined || filters.gender === null ? "-1" : filters.gender,
            has_full: "-1",
            area: filters.area || "",
            sort: filters.sort === undefined || filters.sort === null ? "-1" : filters.sort,
            level: "-1",
        };
        const query = Object.keys(values).map((k) => k + "=" + encodeURIComponent(String(values[k]))).join("&");
        const j = await this.getJson(base + "/getBooks?" + query);
        return this.parseBookListJson(j, base, page || 1);
    }

    explore = [{
        title: "漫蛙漫画",
        type: "multiPageComicList",
        load: async (page) => {
            // 新版用 /getBooks 分类接口（数据全、可分页）；失败回落旧版首页 HTML 解析
            try {
                return await this.loadBookList({ tag: "", gender: "-1", area: "", end: "", sort: "-1" }, page);
            } catch {
                const base = await this.resolveBase();
                const html = await this.get(base + "/?page=" + page);
                const comics = this.parseCards(html, base);
                return { comics, maxPage: comics.length ? page + 1 : page };
            }
        },
    }];

    /* 分类：新版 /getBooks 支持地区（韩国=2/日本=3/大陆=4/台湾=5）、受众（一般/BL/禁漫/TL/GL）、
       状态、排序与标签，一次性把「韩国漫画 / 韩国 BL / 日漫 / 国漫」等入口全部做全。 */
    category = {
        title: "漫蛙漫画分类",
        parts: [
            { name: "地区", type: "fixed", categories: ["全部地区", "韩国", "日本", "中国大陆", "中国台湾", "其他"],
              itemType: "category", categoryParams: ["all", "kr", "jp", "cn", "tw", "other"] },
            { name: "受众", type: "fixed", categories: ["全部", "一般向", "BL向", "禁漫", "TL向", "GL向"],
              itemType: "category", categoryParams: ["all", "general", "bl", "adult", "tl", "gl"] },
            { name: "题材", type: "fixed", categories: ["全部", "韩漫", "日漫", "国漫", "完整版", "恋爱", "都市", "校园", "搞笑", "玄幻", "奇幻", "冒险"],
              itemType: "category", categoryParams: ["", "韩漫", "日漫", "国漫", "完整版", "恋爱", "都市", "校园", "搞笑", "玄幻", "奇幻", "冒险"] },
        ],
    };
    categoryComics = {
        load: async (category, param, options, page) => {
            const genderMap = { all: "-1", general: "2", bl: "0", adult: "1", tl: "3", gl: "4" };
            const areaMap = { all: "", kr: "2", jp: "3", cn: "4", tw: "5", other: "6" };
            const pick = (v, fallback) => String(v == null ? "" : v).split("-")[0] || fallback;
            const area = areaMap[pick(options[0], "all")] ?? "";
            const gender = genderMap[pick(options[1], "all")] ?? "-1";
            const tag = String(options[2] || param || "").split("-").pop() || "";
            return this.loadBookList({ tag, gender, area, end: "", sort: "-1" }, page);
        },
        optionList: [
            { options: ["all-全部地区", "kr-韩国", "jp-日本", "cn-中国大陆", "tw-台湾", "other-其他"] },
            { options: ["all-全部受众", "general-一般向", "bl-BL向", "adult-禁漫", "tl-TL向", "gl-GL向"] },
            { options: ["-全部题材", "韩漫-韩漫", "日漫-日漫", "国漫-国漫", "完整版-完整版", "恋爱-恋爱", "都市-都市", "校园-校园", "搞笑-搞笑", "玄幻-玄幻", "奇幻-奇幻", "冒险-冒险"] },
        ],
    };

    search = {
        load: async (keyword, options, page) => {
            keyword = String(keyword || "").trim();
            if (!keyword) return { comics: [], maxPage: page };
            const base = await this.resolveBase();
            // 新版真搜索：/search?keyword=
            try {
                const url = base + "/search?keyword=" + encodeURIComponent(keyword) + (page > 1 ? "&page=" + page : "");
                const html = await this.get(url);
                const comics = this.parseSearchHtml(html, base);
                if (comics.length) {
                    // 检测下一页：pagination2 a[data-page]
                    const doc = new HtmlDocument(html);
                    let hasNext = false;
                    try {
                        for (const a of doc.querySelectorAll(".pagination2 a[data-page]")) {
                            if (Number(a.attributes["data-page"] || 0) > page) { hasNext = true; break; }
                        }
                    } finally { doc.dispose(); }
                    return { comics, maxPage: hasNext ? page + 1 : page };
                }
            } catch { /* 落旧版搜索路径 */ }
            // 旧版：/search/{kw}
            try {
                const url = base + "/search/" + encodeURIComponent(keyword) + (page > 1 ? `?page=${page}` : "");
                const html = await this.get(url);
                const comics = this.parseCards(html, base);
                return { comics, maxPage: comics.length ? page + 1 : page };
            } catch { return { comics: [], maxPage: page }; }
        },
    };

    comic = {
        loadInfo: async (id) => {
            const base = await this.resolveBase();
            const html = await this.get(base + "/book/" + id);
            const doc = new HtmlDocument(html);
            try {
                let title = "", cover = "", description = "", author = "";
                // 新版选择器优先
                const titleNode = doc.querySelector(".detail-main-info-title");
                title = String((titleNode && titleNode.text) || (doc.querySelector("h1") && doc.querySelector("h1").text) || "").trim();
                const descNode = doc.querySelector(".detail-desc") || doc.querySelector("p.detail-desc");
                if (descNode) description = String(descNode.text || "").trim();
                // 作者
                for (const row of doc.querySelectorAll(".detail-main-info-author")) {
                    const f = row.querySelector(".detail-main-info-author-field");
                    const v = row.querySelector(".detail-main-info-value");
                    if (f && v && /作者/.test(String(f.text || ""))) author = String(v.text || "").trim();
                }
                // 标签：新版 .detail-main-info-class .info-tag-span，旧版 .info-tag-span
                const tags = {};
                for (const n of doc.querySelectorAll(".detail-main-info-class .info-tag-span, .info-tag-span")) {
                    const t = String(n.text || "").trim();
                    if (t && t.length <= 24) (tags["题材"] || (tags["题材"] = [])).push(t);
                }
                if (author) tags["作者"] = [author];
                const chapters = {};
                for (const a of doc.querySelectorAll('a[href]')) {
                    const href = String(a.attributes.href || "");
                    const m = href.match(/^\/chapter\/(\d+)/);
                    if (!m) continue;
                    const cls = String(a.attributes.class || "");
                    if (/detail-bottom-btn|bottom-btn/i.test(cls)) continue;
                    const chId = m[1];
                    let name = String(a.attributes.title || "").trim();
                    if (!name) name = String(a.text || "").trim();
                    if (!name || /^(开始阅读|阅读|立即阅读)$/.test(name)) {
                        if (chapters[chId]) continue;
                        name = "第 " + chId + " 话";
                    }
                    chapters[chId] = name;
                }
                const img = doc.querySelector(".detail-main-cover img") || doc.querySelector("img[data-original]");
                if (img) cover = this.abs(String(img.attributes["data-original"] || img.attributes.src || ""), base);
                return new ComicDetails({
                    id: id, title: title.replace(/\s*\(完整版\)\s*/g, "").trim(), cover, description,
                    tags, chapters, subTitle: author, url: base + "/book/" + id,
                });
            } finally { doc.dispose(); }
        },
        loadEp: async (comicId, epId) => {
            const base = await this.resolveBase();
            const html = await this.get(base + "/chapter/" + epId);
            const doc = new HtmlDocument(html);
            try {
                const imgs = [];
                const seen = new Set();
                // 新版：#cp_img .img-content img.content-img；旧版：img.content-img
                for (const n of doc.querySelectorAll("#cp_img img.content-img, img.content-img")) {
                    const u = String(n.attributes["data-r-src"] || n.attributes["data-original"] || n.attributes.src || "").trim();
                    if (!u || /imagecover|mwmissing/i.test(u)) continue;
                    const full = this.abs(u, base);
                    if (!seen.has(full)) { seen.add(full); imgs.push(full); }
                }
                if (!imgs.length) {
                    for (const n of doc.querySelectorAll("img[data-r-src]")) {
                        const u = String(n.attributes["data-r-src"] || "").trim();
                        if (u && /upload2|upload3/i.test(u)) imgs.push(this.abs(u, base));
                    }
                }
                return { images: imgs };
            } finally { doc.dispose(); }
        },
        onImageLoad: (url) => new ImageLoadingConfig({ url: url, headers: { "Referer": String(this.headers.Referer || "https://manwapm.cc/"), "User-Agent": String(this.headers["User-Agent"] || "Mozilla/5.0"), "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" } }),
    };

    /* 账号：站内直接账密登录（走当前选中线路）。 */
    account = {
        registerWebsite: "https://manwapm.cc/login.html",
        captcha: async () => {
            const base = await this.resolveBase();
            await Network.get(base + "/login.html", { ...this.headers, Referer: base + "/login.html" });
            const r = await Network.get(base + "/captcha?rnd=" + randomInt(1, 999999), {
                ...this.headers, Referer: base + "/login.html", Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            });
            if (!r || r.status !== 200 || !r.bytes) throw new Error("验证码获取失败：HTTP " + (r && r.status));
            return { bytes: r.bytes, contentType: r.contentType || "image/jpeg" };
        },
        login: async (account, password, extra) => {
            const base = await this.resolveBase();
            await Network.get(base + "/login.html", { ...this.headers, Referer: base + "/login.html" });
            const code = String((extra && extra.captcha) || "").trim();
            if (!code) throw new Error("请输入图形验证码");
            const r = await Network.post(base + "/login", {
                ...this.headers, Referer: base + "/login.html",
                "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/x-www-form-urlencoded",
            }, { username: String(account || "").trim(), password: String(password || ""), captcha: code });
            let data;
            try { data = JSON.parse(String((r && r.body) || "")); }
            catch { throw new Error("漫蛙登录响应异常，请稍后重试"); }
            if (data && Number(data.err) === 0) {
                this.saveData("username", String(account || "").trim());
                return data.msg || "登录成功";
            }
            throw new Error((data && data.msg) || "账号或验证码不正确");
        },
        /** 站点书架：新版漫蛙 /bookshelf 为 Vue SPA，真实数据来自 /getfavors 分页 JSON。
         *  返回字段含 book_name / cover_url / last_chapter / read_last_chapter / is_new，
         *  可据此恢复阅读进度与「有更新」标记。保留旧版 SSR 路径作为兜底。 */
        shelf: async () => {
            const preferred = await this.resolveBase();
            const out = [];
            const seen = new Set();
            let gotApi = false;
            // 登录 Cookie 是按域名存在 cookie 罐里的；resolveBase 可能选中另一条未登录线路，
            // 导致 /getfavors 返回登录页。逐个候选线路探测，取真正返回书架 JSON 的那条。
            const candidates = [preferred, ...this.MIRRORS].filter((v, i, a) => v && a.indexOf(v) === i);
            let base = preferred;
            for (const cand of candidates) {
                try {
                    const body = await this.get(
                        `${cand}/getfavors?page=0&showOnlyUpdated=-1&isEnd=-1&isFullVersion=-1&order=0&order_type=0&folder_id=0`
                    );
                    const j = JSON.parse(body);
                    if (j && Number(j.err) === 0 && Array.isArray(j.books) && j.books.length) { base = cand; break; }
                } catch { /* 换线路 */ }
            }
            for (let page = 0; page < 20; page++) {
                let j;
                try {
                    const body = await this.get(
                        `${base}/getfavors?page=${page}&showOnlyUpdated=-1&isEnd=-1&isFullVersion=-1&order=0&order_type=0&folder_id=0`
                    );
                    j = JSON.parse(body);
                } catch { break; }
                if (!j || Number(j.err) !== 0) break;
                const books = Array.isArray(j.books) ? j.books : [];
                if (!books.length) break;
                gotApi = true;
                for (const b of books) {
                    const id = String(b.id || b.param || "");
                    if (!id || seen.has(id)) continue;
                    const title = String(b.book_name || "").replace(/\s*\(完整版\)\s*/g, "").trim();
                    if (!title) continue;
                    seen.add(id);
                    const last = b.last_chapter || b.full_last_chapter || null;
                    const read = b.read_last_chapter || null;
                    out.push({
                        id,
                        title,
                        cover: b.cover_url ? this.abs(b.cover_url, base) : "",
                        url: `${base}/book/${id}`,
                        category: "comic",
                        // 阅读进度优先取读到哪一话，其次取最新话；供前端显示「上次读到」
                        progress: read ? String(read.chapter_name || read.id || "") : (last ? String(last.chapter_name || last.id || "") : ""),
                        lastChapter: last ? String(last.chapter_name || "") : "",
                        hasUpdate: !!(b.is_new || b.full_is_new),
                        updatedAt: Date.now(),
                    });
                }
                if (books.length < 15 || Number(j.err) === 1) break;
            }
            if (gotApi) return out;

            // 旧版 SSR 兜底
            const paths = ["/bookshelf", "/ucenter", "/favorite", "/mybooks", "/shelf", "/bookcase"];
            const isLoginPage = (html) => {
                const title = (html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "";
                return /登录|login/i.test(title) || /id=["']login-form|name=["']captcha|action=["'][^"']*\/login/i.test(html.slice(0, 8000));
            };
            const collect = (html) => {
                const found = [];
                try {
                    for (const c of this.parseCards(html, base)) {
                        if (c && c.id) found.push({ id: String(c.id), title: String(c.title || ""), cover: String(c.cover || "") });
                    }
                } catch { /* ignore */ }
                const re = /<a[^>]+href=["']\/?book\/(\d+)[^"']*["'][^>]*>([\s\S]{0,400}?)<\/a>/gi;
                let m;
                while ((m = re.exec(html)) !== null) {
                    const id = m[1];
                    const chunk = m[2] || "";
                    const titleAttr = (chunk.match(/title=["']([^"']+)["']/i) || [])[1]
                        || (chunk.match(/alt=["']([^"']+)["']/i) || [])[1]
                        || String(chunk.replace(/<[^>]+>/g, "")).trim();
                    const coverM = chunk.match(/(?:data-original|data-src|src)=["']([^"']+)["']/i);
                    found.push({ id, title: String(titleAttr || "").replace(/\s*\(完整版\)\s*/g, "").trim(), cover: coverM ? this.abs(coverM[1], base) : "" });
                }
                return found;
            };
            for (const path of paths) {
                try {
                    const html = await this.get(base + path);
                    if (!html || isLoginPage(html)) continue;
                    for (const c of collect(html)) {
                        const k = c.id || c.title;
                        if (!k || !c.title || seen.has(k)) continue;
                        seen.add(k);
                        out.push({ id: k, title: c.title, cover: c.cover, url: `${base}/book/${k}`, category: "comic", updatedAt: Date.now() });
                    }
                    if (out.length) break;
                } catch { /* 换路径 */ }
            }
            return out;
        },
    };
}
