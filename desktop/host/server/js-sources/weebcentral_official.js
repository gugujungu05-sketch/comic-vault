
class WeebCentral extends ComicSource {
    name = "WeebCentral";
    key = "weebcentral_official";
    version = "1.0.2";
    minAppVersion = "1.0.0";
    url = "";

    settings = {
        base_url: {
            title: "访问地址（站点换域名时改这里）",
            type: "input",
            validator: "^https?://.+",
            default: "https://weebcentral.com",
        },
        cover_cdn: {
            title: "封面 CDN（默认 temp.compsci88.com）",
            type: "input",
            validator: "^https?://.+",
            default: "https://temp.compsci88.com",
        },
    };

    get baseUrl() {
        let u = this.loadSetting("base_url") || "https://weebcentral.com";
        u = String(u).trim();
        if (!/^https?:\/\//i.test(u)) u = "https://" + u;
        return u.replace(/\/+$/, "");
    }

    get coverCdn() {
        let c = this.loadSetting("cover_cdn") || "https://temp.compsci88.com";
        c = String(c).trim();
        if (!/^https?:\/\//i.test(c)) c = "https://" + c;
        return c.replace(/\/+$/, "");
    }

    // 完整浏览器头：绕过 Cloudflare 403（缺 Sec-Fetch / 带 br 均可能触发质询）
    _headers(extra) {
        const h = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
            "Accept-Encoding": "gzip, deflate",
            "Sec-Fetch-Dest": "document",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "none",
            "Sec-Fetch-User": "?1",
            "Upgrade-Insecure-Requests": "1",
            "Sec-Ch-Ua": "\"Chromium\";v=\"126\", \"Google Chrome\";v=\"126\", \"Not.A/Brand\";v=\"99\"",
            "Sec-Ch-Ua-Mobile": "?0",
            "Sec-Ch-Ua-Platform": "\"Windows\"",
        };
        if (extra) {
            for (const k in extra) h[k] = extra[k];
        }
        return h;
    }

    async _get(url, extraHeaders) {
        const res = await Network.get(url, this._headers(extraHeaders));
        if (res.status !== 200) {
            throw new Error("WeebCentral: HTTP " + res.status + " for " + url);
        }
        return res.body;
    }

    _absoluteUrl(u) {
        if (!u) return "";
        if (/^https?:\/\//i.test(u)) return u;
        return this.baseUrl + (u.startsWith("/") ? u : "/" + u);
    }

    // 从封面 URL / href 提取系列 ULID
    _idFromUrl(u) {
        const m = /([0-9A-Z]{26})/.exec(u || "");
        return m ? m[1] : "";
    }

    // 拼接封面 URL
    _coverUrl(ulid) {
        return this.coverCdn + "/cover/fallback/" + ulid + ".jpg";
    }

    _parseLinkList(html) {
        const doc = new HtmlDocument(html);
        try {
            const comics = [];
            const links = doc.querySelectorAll('a[href*="/series/"]');
            for (const a of links) {
                const href = a.attributes.href || "";
                if (href.indexOf("/series/") < 0) continue;
                const ulid = this._idFromUrl(href);
                if (!ulid) continue;
                const title = (a.text || "").replace(/&amp;/g, "&").trim();
                if (!title) continue;
                comics.push(new Comic({
                    id: ulid,
                    title: title,
                    cover: this._coverUrl(ulid),
                    subTitle: "",
                }));
            }
            return comics;
        } finally {
            doc.dispose();
        }
    }

    // 最新更新卡片: <article class="bg-base-100 ..." data-tip="标题"> 封面 a[href^="/series/"] + div.truncate.font-semibold.text-lg
    _parseUpdateCards(html) {
        const doc = new HtmlDocument(html);
        try {
            const comics = [];
            const arts = doc.querySelectorAll('article[data-tip]');
            for (const art of arts) {
                const tip = (art.attributes["data-tip"] || "");
                const coverA = art.querySelector('a[href*="/series/"]');
                if (!coverA) continue;
                const href = coverA.attributes.href || "";
                const ulid = this._idFromUrl(href);
                if (!ulid) continue;
                let title = tip ? tip.trim() : "";
                if (!title) {
                    const t = art.querySelector('div.truncate.font-semibold.text-lg');
                    if (t) title = (t.text || "").trim();
                }
                if (!title) continue;
                let sub = "";
                const imgs = art.querySelectorAll("img");
                let cover = "";
                for (const img of imgs) {
                    const src = img.attributes.src || img.attributes["data-src"] || "";
                    if (src.indexOf("cover/fallback") >= 0) { cover = src; break; }
                }
                if (!cover) cover = this._coverUrl(ulid);
                const sps = art.querySelectorAll("span");
                for (const sp of sps) {
                    const t = (sp.text || "").trim();
                    if (/^(Chapter|Episode|Day|Hunt)\s/i.test(t)) { sub = t; break; }
                }
                comics.push(new Comic({
                    id: ulid,
                    title: title,
                    cover: this._absoluteUrl(cover),
                    subTitle: sub,
                }));
            }
            return comics;
        } finally {
            doc.dispose();
        }
    }

    // 首页 Recommendations 轮播: li.glide__slide a[href^="/series/"] 内 img fallback + div.truncate.text-white
    _parseGlideCards(html) {
        const doc = new HtmlDocument(html);
        try {
            const comics = [];
            const items = doc.querySelectorAll('li.glide__slide a[href*="/series/"]');
            for (const a of items) {
                const href = a.attributes.href || "";
                const ulid = this._idFromUrl(href);
                if (!ulid) continue;
                let cover = "";
                const imgs = a.querySelectorAll("img");
                for (const img of imgs) {
                    const src = img.attributes.src || "";
                    if (src.indexOf("cover/fallback") >= 0) { cover = src; break; }
                }
                let title = "";
                const t = a.querySelector('div.truncate.text-white');
                if (t) title = (t.text || "").trim();
                if (!title) {
                    const alt = imgs.length ? (imgs[0].attributes.alt || "") : "";
                    title = alt.replace(/\s*cover\s*$/i, "").trim();
                }
                if (!title) continue;
                comics.push(new Comic({
                    id: ulid,
                    title: title,
                    cover: cover ? this._absoluteUrl(cover) : this._coverUrl(ulid),
                    subTitle: "",
                }));
            }
            return comics;
        } finally {
            doc.dispose();
        }
    }

    // 搜索/分类结果卡片: article.bg-base-300.flex.gap-4.p-4
    _parseSearchCards(html) {
        const doc = new HtmlDocument(html);
        try {
            const comics = [];
            const arts = doc.querySelectorAll('article.bg-base-300');
            for (const art of arts) {
                const a = art.querySelector('a[href*="/series/"]');
                if (!a) continue;
                const href = a.attributes.href || "";
                const ulid = this._idFromUrl(href);
                if (!ulid) continue;
                let cover = "";
                const imgs = art.querySelectorAll("img");
                for (const img of imgs) {
                    const src = img.attributes.src || img.attributes["data-src"] || "";
                    if (src.indexOf("cover/fallback") >= 0) { cover = src; break; }
                }
                let title = "";
                const t = art.querySelector('div.text-ellipsis.truncate.text-white');
                if (t) title = (t.text || "").trim();
                if (!title) {
                    const lk = art.querySelector("a.line-clamp-1");
                    if (lk) title = (lk.text || "").trim();
                }
                if (!title) continue;
                // subTitle: Status / Year
                let sub = "";
                const strongs = art.querySelectorAll("strong");
                for (const st of strongs) {
                    const label = (st.text || "").trim();
                    if (label === "Status:" || label === "Status") {
                        const parent = st.parentNode;
                        if (parent) {
                            const spans = parent.querySelectorAll("span");
                            if (spans.length) sub = (spans[0].text || "").trim();
                        }
                        break;
                    }
                }
                comics.push(new Comic({
                    id: ulid,
                    title: title,
                    cover: cover ? this._absoluteUrl(cover) : this._coverUrl(ulid),
                    subTitle: sub,
                }));
            }
            return comics;
        } finally {
            doc.dispose();
        }
    }

    // ---------------- explore ----------------
    // 注意: explore 必须是数组（Venera parser 按 Iterable 处理，写成对象会报
    // "type 'Null' is not a subtype of type 'Iterable<dynamic>'"）
    explore = [{
        title: "WeebCentral",
        type: "singlePageWithMultiPart",
        load: async () => {
            const result = {};
            const base = this.baseUrl;

            // 1) 最新更新（32 条/页，含封面）
            try {
                const html = await this._get(base + "/latest-updates/1");
                const comics = this._parseUpdateCards(html);
                if (comics.length) result["最新更新"] = comics;
            } catch (e) { /* 区块失败不阻塞探索页 */ }

            // 2) 为你推荐（首页轮播 16 条，含封面）
            try {
                const home = await this._get(base + "/");
                const recs = this._parseGlideCards(home);
                if (recs.length) result["为你推荐"] = recs;
            } catch (e) { /* ignore */ }

            // 3) 热门系列（无封面列表，拼封面）
            try {
                const hot = await this._get(base + "/hot-series?sort=monthly_views");
                const hots = this._parseLinkList(hot);
                if (hots.length) result["热门系列"] = hots;
            } catch (e) { /* ignore */ }

            // 4) 新增漫画（无封面列表，拼封面）
            try {
                const added = await this._get(base + "/recently-added/1");
                const adds = this._parseLinkList(added);
                if (adds.length) result["新增漫画"] = adds;
            } catch (e) { /* ignore */ }

            if (Object.keys(result).length === 0) {
                throw new Error("WeebCentral: 探索页无内容");
            }
            return result;
        },
    }];

    // ---------------- category ----------------
    // 官方结构: category.parts[] = {name, type:"fixed", categories:[], itemType:"category", categoryParams:[]}
    category = {
        title: "WeebCentral",
        parts: [
            {
                name: "类型",
                type: "fixed",
                categories: ["Manga", "Manhwa", "Manhua", "OEL"],
                itemType: "category",
                categoryParams: ["t_Manga", "t_Manhwa", "t_Manhua", "t_OEL"],
            },
            {
                name: "状态",
                type: "fixed",
                categories: ["连载中", "已完结", "休刊", "已取消"],
                itemType: "category",
                categoryParams: ["s_Ongoing", "s_Complete", "s_Hiatus", "s_Canceled"],
            },
            {
                name: "排序",
                type: "fixed",
                categories: ["人气", "最近新增", "最新更新", "字母序", "订阅数"],
                itemType: "category",
                categoryParams: ["o_Popularity", "o_Recently Added", "o_Latest Updates", "o_Alphabet", "o_Subscribers"],
            },
            {
                name: "题材",
                type: "fixed",
                categories: ["Action", "Adventure", "Comedy", "Drama", "Fantasy", "Romance", "School Life", "Shounen", "Seinen", "Slice of Life", "Horror", "Mystery"],
                itemType: "category",
                categoryParams: ["g_Action", "g_Adventure", "g_Comedy", "g_Drama", "g_Fantasy", "g_Romance", "g_School Life", "g_Shounen", "g_Seinen", "g_Slice of Life", "g_Horror", "g_Mystery"],
            },
        ],
        enableRankingPage: false,
    };

    // param 形如 t_Manga / s_Ongoing / o_Popularity / g_Action，映射到 search/data 查询参数
    _buildCategoryUrl(param, page) {
        const base = this.baseUrl;
        let q = "";
        if (param.startsWith("t_")) q = "included_type=" + encodeURIComponent(param.substring(2));
        else if (param.startsWith("s_")) q = "included_status=" + encodeURIComponent(param.substring(2));
        else if (param.startsWith("o_")) q = "sort=" + encodeURIComponent(param.substring(2));
        else if (param.startsWith("g_")) q = "included_tag=" + encodeURIComponent(param.substring(2));
        const offset = (page - 1) * 32;
        // text 留空 = 全站浏览；分类参数作为独立 query 追加
        return base + "/search/data?display_mode=Full+Display&text=&" + q + "&order=Descending&limit=32&offset=" + offset;
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const p = Math.max(1, page || 1);
            const url = this._buildCategoryUrl(param, p);
            const html = await this._get(url, { Referer: this.baseUrl + "/search" });
            const comics = this._parseSearchCards(html);
            const maxPage = comics.length >= 32 ? p + 1 : p;
            return { comics: comics, maxPage: maxPage };
        },
    };

    // ---------------- search ----------------
    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, page || 1);
            const kw = encodeURIComponent(keyword || "");
            const offset = (p - 1) * 32;
            const url = this.baseUrl + "/search/data?display_mode=Full+Display&text=" + kw + "&sort=Best+Match&order=Descending&limit=32&offset=" + offset;
            const html = await this._get(url, { Referer: this.baseUrl + "/search" });
            const comics = this._parseSearchCards(html);
            const maxPage = comics.length >= 32 ? p + 1 : p;
            return { comics: comics, maxPage: maxPage };
        },
    };

    // ---------------- 详情 ----------------
    comic = {
        loadInfo: async (comicId) => {
            const cid = this._idFromUrl(comicId) || comicId;
            const base = this.baseUrl;
            const detailUrl = base + "/series/" + cid;
            let html = "";
            try {
                html = await this._get(detailUrl);
            } catch (e) {
                // 允许带 slug 的完整 URL
                html = await this._get(base + "/series/" + comicId);
            }
            const doc = new HtmlDocument(html);
            let title = "", cover = "", author = "", type = "", status = "", released = "", desc = "";
            const tags = [];
            try {
                const h1s = doc.querySelectorAll("h1");
                if (h1s.length) title = (h1s[0].text || "").trim();

                const imgs = doc.querySelectorAll("img");
                for (const img of imgs) {
                    const src = img.attributes.src || img.attributes["data-src"] || "";
                    if (src.indexOf("cover/fallback") >= 0) { cover = src; break; }
                }
                if (!cover) {
                    const og = doc.querySelector('meta[property="og:image"]');
                    if (og && og.attributes.content) cover = og.attributes.content;
                }

                const lis = doc.querySelectorAll("li");
                for (const li of lis) {
                    const strong = li.querySelector("strong");
                    if (!strong) continue;
                    const label = (strong.text || "").replace(/\s+/g, " ").trim();
                    if (label.indexOf("Author") === 0) {
                        author = (li.text || "").replace(label, "").replace(/\s+/g, " ").trim();
                    } else if (label.indexOf("Tags") === 0 || label.indexOf("Tag") === 0) {
                        const as = li.querySelectorAll("a");
                        for (const a of as) {
                            const t = (a.text || "").trim();
                            if (t && t !== ",") tags.push(t);
                        }
                    } else if (label.indexOf("Type") === 0) {
                        type = (li.text || "").replace(label, "").replace(/\s+/g, " ").trim();
                    } else if (label.indexOf("Status") === 0) {
                        status = (li.text || "").replace(label, "").replace(/\s+/g, " ").trim();
                    } else if (label.indexOf("Released") === 0) {
                        released = (li.text || "").replace(label, "").replace(/\s+/g, " ").trim();
                    }
                }
            } finally {
                doc.dispose();
            }

            if (!title) title = cid;
            if (!cover) cover = this._coverUrl(cid);
            if (!desc) desc = "";

            // tags 必须为 Map（分组）形式: {"分组名": [值,...]}
            // 传数组会报 "type 'List<dynamic>' is not a subtype of type 'Map<dynamic, dynamic>'"
            const tagMap = {};
            if (type) tagMap["类型"] = [type];
            if (status) tagMap["状态"] = [status];
            if (tags.length) tagMap["标签"] = tags;

            // 完整章节列表
            const chapters = {};
            try {
                const chHtml = await this._get(base + "/series/" + cid + "/full-chapter-list", { Referer: detailUrl });
                const chDoc = new HtmlDocument(chHtml);
                try {
                    const entries = [];
                    const links = chDoc.querySelectorAll('a[href*="/chapters/"]');
                    for (const a of links) {
                        const href = a.attributes.href || "";
                        const m = /\/([0-9A-Z]{26})$/.exec(href);
                        if (!m) continue;
                        // 标题在 span.grow 的第一个直接子 span（避开 Last Read / 新章角标等嵌套文本）
                        let t = "";
                        const grow = a.querySelector("span.grow");
                        if (grow) {
                            const kids = grow.querySelectorAll("span");
                            if (kids.length) t = (kids[0].text || "").trim();
                        }
                        if (!t) t = (a.text || "").trim();
                        const numMatch = /(?:Chapter|Episode|Day|Hunt)\s*([0-9]+(?:\.[0-9]+)?)/i.exec(t);
                        entries.push({
                            token: m[1],
                            title: t,
                            num: numMatch ? parseFloat(numMatch[1]) : NaN,
                        });
                    }
                    // 倒序判定并反转: 站点 SSR 默认最新在前
                    if (entries.length > 1) {
                        const first = entries[0].num;
                        const last = entries[entries.length - 1].num;
                        let reverse = false;
                        if (!isNaN(first) && !isNaN(last)) {
                            reverse = first > last; // 首 > 末 = 倒序
                        } else {
                            reverse = true; // 取不到数字则按站点现状默认翻转
                        }
                        if (reverse) entries.reverse();
                    }
                    for (const e of entries) chapters[e.token] = e.title;
                } finally {
                    chDoc.dispose();
                }
            } catch (e) { /* 章节列表失败时返回空 Map */ }

            return new ComicDetails({
                title: title,
                subtitle: author,
                subTitle: author,
                cover: this._absoluteUrl(cover),
                description: desc,
                tags: tagMap,
                chapters: chapters,
                isFavorite: false,
                subId: cid,
                thumbnails: cover ? [this._absoluteUrl(cover)] : [],
                recommend: [],
                updateTime: "",
                url: detailUrl,
            });
        },

        loadEp: async (comicId, epId) => {
            // epId 历史输入标准化: 纯 ULID / 完整 URL / 组合串
            const m = /([0-9A-Z]{26})/.exec(String(epId || ""));
            if (!m) return { images: [] };
            const ep = m[1];
            const url = this.baseUrl + "/chapters/" + ep + "/images?is_prev=False";
            const html = await this._get(url, { Referer: this.baseUrl + "/chapters/" + ep });
            const doc = new HtmlDocument(html);
            try {
                const images = [];
                const imgs = doc.querySelectorAll("img");
                for (const img of imgs) {
                    const src = img.attributes.src || "";
                    if (!src) continue;
                    if (src.indexOf("/static/") === 0) continue; // 跳过站内静态图
                    if (src.indexOf("data:") === 0) continue;
                    images.push(this._absoluteUrl(src));
                }
                return { images: images };
            } finally {
                doc.dispose();
            }
        },
    };

    // ---------------- 图片回调 ----------------
    onImageLoad(url, comicId, epId) {
        return { headers: { Referer: this.baseUrl + "/" } };
    }

    onThumbnailLoad(url) {
        return { headers: { Referer: this.baseUrl + "/" } };
    }

    // ---------------- 历史链接解析 ----------------
    link = {
        domains: ["weebcentral.com"],
        linkToId(url) {
            const m = /\/series\/([0-9A-Z]{26})/.exec(url || "");
            if (m) return m[1];
            const m2 = /\/([0-9A-Z]{26})$/.exec(url || "");
            return m2 ? m2[1] : "";
        },
    };
}
