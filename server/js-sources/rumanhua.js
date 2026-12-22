
// 新站（当前可用）站点根
const SITE = "http://www.rumanhua2.com";

// 旧站条目的手动桥接表：  "旧站数字 id": "书名"
// 旧 id 会在点开旧历史条目时的报错里显示出来，照抄过来即可。
const LEGACY_TITLE_MAP = {
    // "524238": "三眼哮天录",
};

// 已经解析过的旧 id -> 新站 token，避免每次点开都重新搜一遍
const BRIDGE_CACHE = {};

class RuManHua extends ComicSource {
    name = "如漫画"
    // ★ 继承的核心：与旧源完全一致的 key
    key = "rumanhua"
    version = "1.3.0"
    minAppVersion = "1.0.0"
    url = ""

    settings = {
        image_quality: {
            title: "图片质量",
            type: "select",
            options: [
                { value: "default", text: "默认" }
            ],
            default: "default",
        }
    }

    toFormData(obj) {
        return Object.keys(obj).map(key => encodeURIComponent(key) + '=' + encodeURIComponent(obj[key])).join('&');
    }

    headers() {
        return {
            "User-Agent": "Mozilla/5.0 (Linux; Android 11; RMX3161) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
            "Referer": SITE + "/",
            "Accept-Language": "zh-CN,zh;q=0.9",
        };
    }

    get(url) {
        return Network.get(url, this.headers());
    }

    post(url, form) {
        const h = this.headers();
        h["Content-Type"] = "application/x-www-form-urlencoded";
        return Network.post(url, h, Convert.encodeUtf8(this.toFormData(form)));
    }

    // --------------------------------------------------------------
    // id 规整
    // 兼容："/OjQucQi/"、"http://www.rumanhua2.com/OjQucQi/"、
    //       "news/524238"（旧站链接）、"524238"
    // --------------------------------------------------------------
    toId(raw) {
        let s = String(raw == null ? "" : raw).trim();
        if (!s) return "";
        s = s.replace(/&amp;/g, "&");
        const abs = s.match(/^https?:\/\/[^/]+(\/.*)$/i);
        if (abs) s = abs[1];
        s = s.split("#")[0].split("?")[0];
        const parts = s.split("/").filter(p => p.length > 0);
        if (parts.length === 0) return "";
        // 旧站链接 .../news/524238
        if (parts[0] === "news" && parts.length > 1) return parts[1];
        // 新站是单段 token，取最后一段最稳
        return parts[parts.length - 1].replace(/\.html$/i, "");
    }

    isLegacyId(id) {
        return /^\d+$/.test(String(id == null ? "" : id).trim());
    }

    // ==================================================
    // 章节顺序归一化（沿用原作者 v1.2.8 的修复，请勿删除）
    // 站点章节列表是倒序（最新话在前），而 Venera 的「下一章」= 下标 +1，
    // 不重排会跳到上一话。只在检测到主序列确实是倒序时才重排。
    // ==================================================
    parseChapterKey(title) {
        const text = String(title == null ? "" : title);

        const chapterMatch = text.match(
            /(?:第\s*)?(\d+(?:\.\d+)?)\s*(?:话|話|回|集|章|節|节)/
        );

        const volumeMatch = text.match(/第\s*(\d+(?:\.\d+)?)\s*(?:季|卷|冊|册)/);

        if (chapterMatch) {
            return {
                series: "chapter",
                volume: volumeMatch ? parseFloat(volumeMatch[1]) : 0,
                number: parseFloat(chapterMatch[1])
            };
        }

        const bareMatch = text.match(/^\s*(\d+(?:\.\d+)?)(?=[\s（(]|$)/);

        if (bareMatch) {
            return {
                series: "chapter",
                volume: 0,
                number: parseFloat(bareMatch[1])
            };
        }

        if (volumeMatch) {
            return {
                series: "volume",
                volume: 0,
                number: parseFloat(volumeMatch[1])
            };
        }

        return null;
    }

    normalizeChapterOrder(chapters) {
        const items = [];

        let position = 0;

        for (const entry of chapters.entries()) {
            items.push({
                href: entry[0],
                title: entry[1],
                position: position++,
                key: this.parseChapterKey(entry[1])
            });
        }

        const groups = {};

        for (const item of items) {
            if (!item.key) continue;
            if (!groups[item.key.series]) groups[item.key.series] = [];
            groups[item.key.series].push(item);
        }

        let mainSeries = null;

        for (const name of Object.keys(groups)) {
            if (!mainSeries || groups[name].length > groups[mainSeries].length) {
                mainSeries = name;
            }
        }

        if (!mainSeries || groups[mainSeries].length < 3) {
            return chapters;
        }

        const mainItems = groups[mainSeries];

        const first = mainItems[0].key;

        const last = mainItems[mainItems.length - 1].key;

        const descending =
            first.volume > last.volume ||
            (first.volume === last.volume && first.number > last.number);

        if (!descending) {
            return chapters;
        }

        const sorted = mainItems.slice().sort((a, b) => {
            if (a.key.volume !== b.key.volume) {
                return a.key.volume - b.key.volume;
            }
            if (a.key.number !== b.key.number) {
                return a.key.number - b.key.number;
            }
            return a.position - b.position;
        });

        const ordered = new Map();

        for (const item of sorted) {
            ordered.set(item.href, item.title);
        }

        for (const item of items) {
            if (item.key && item.key.series === mainSeries) continue;
            ordered.set(item.href, item.title);
        }

        return ordered;
    }

    // --------------------------------------------------------------
    // 列表解析（首页 / 分类 / 搜索 共用，卡片结构一致）
    // --------------------------------------------------------------
    parseCards(doc, selector) {
        const comics = [];
        const seen = {};
        for (const item of doc.querySelectorAll(selector)) {
            const a = item.querySelector("a");
            if (!a) continue;
            const href = a.attributes.href || "";
            const id = this.toId(href);
            if (!id || seen[id]) continue;
            const img = item.querySelector("img");
            const titleEl = item.querySelector(".e-title");
            const tip = item.querySelector(".tip");
            const title = titleEl ? titleEl.text.trim() : (a.attributes.title || "");
            if (!title) continue;
            seen[id] = true;
            comics.push(new Comic({
                id: id,
                title: title,
                cover: img ? (img.attributes["data-src"] || img.attributes["data-original"] || img.attributes.src || "") : "",
                subTitle: tip ? tip.text.trim() : ""
            }));
        }
        return comics;
    }

    explore = [
        {
            title: "如漫画",
            type: "singlePageWithMultiPart",
            load: async () => {
                try {
                    const res = await this.get(SITE + "/");
                    if (!res || !res.body) return {};
                    const doc = new HtmlDocument(res.body);
                    const result = {};
                    for (const section of doc.querySelectorAll(".view-item")) {
                        const head = section.querySelector(".item-title");
                        if (!head) continue;
                        const title = head.text.trim();
                        const comics = this.parseCards(section, ".col-auto");
                        if (comics.length > 0) {
                            result[title] = comics;
                        }
                    }
                    doc.dispose();
                    return result;
                } catch (e) {
                    return {};
                }
            }
        }
    ]

    category = {
        title: "如漫画",
        parts: [
            {
                name: "题材",
                type: "fixed",
                categories: ["冒险", "热血", "都市", "玄幻", "悬疑", "耽美", "恋爱", "生活", "搞笑", "穿越", "修真", "后宫", "女主", "古风", "连载", "完结"],
                categoryParams: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16"],
                itemType: "category"
            }
        ],
        enableRankingPage: false
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            // 实测：站点 /sort/{n} 只有单页，/sort/{n}/2 直接 404，
            // 原作者写的 maxPage: page 会让列表无限翻页（越翻越空），这里修正。
            if (page > 1) return { comics: [], maxPage: 1 };
            try {
                const res = await this.get(`http://www.rumanhua2.com/sort/${param}`);
                if (!res || !res.body) return { comics: [], maxPage: 1 };
                const doc = new HtmlDocument(res.body);
                const comics = this.parseCards(doc, ".likedata");
                doc.dispose();
                return { comics: comics, maxPage: 1 };
            } catch (e) { }
            return { comics: [], maxPage: 1 };
        }
    }

    search = {
        load: async (keyword, options, page) => {
            if (page > 1) return { comics: [], maxPage: 1 };
            try {
                const res = await this.post(SITE + "/s", { k: keyword });
                if (res && res.body) {
                    const doc = new HtmlDocument(res.body);
                    const comics = this.parseCards(doc, ".col-auto");
                    doc.dispose();
                    return { comics: comics, maxPage: 1 };
                }
            } catch (e) { }
            return { comics: [], maxPage: 1 };
        }
    }

    // --------------------------------------------------------------
    // 旧站条目桥接：按书名在新站找同一本漫画
    // --------------------------------------------------------------
    async resolveLegacyId(legacyId) {
        if (BRIDGE_CACHE[legacyId]) return BRIDGE_CACHE[legacyId];
        const title = LEGACY_TITLE_MAP[legacyId];
        if (!title) return null;
        try {
            const res = await this.post(SITE + "/s", { k: title });
            if (!res || !res.body) return null;
            const doc = new HtmlDocument(res.body);
            const comics = this.parseCards(doc, ".col-auto");
            doc.dispose();
            if (comics.length === 0) return null;
            let hit = null;
            for (const c of comics) {
                if (c.title === title) { hit = c; break; }
            }
            if (!hit) {
                for (const c of comics) {
                    if (c.title.indexOf(title) >= 0 || title.indexOf(c.title) >= 0) { hit = c; break; }
                }
            }
            if (!hit) hit = comics[0];
            BRIDGE_CACHE[legacyId] = hit.id;
            return hit.id;
        } catch (e) {
            return null;
        }
    }

    comic = {
        loadInfo: async (id) => {
            let code = this.toId(id);

            // ---- 旧站条目（纯数字 id）走桥接 ----
            if (this.isLegacyId(code)) {
                const bridged = await this.resolveLegacyId(code);
                if (bridged) {
                    return this.comic.loadInfoByCode(bridged);
                }
                const guess = LEGACY_TITLE_MAP[code] ? `（书名《${LEGACY_TITLE_MAP[code]}》未在新站搜到，可能已下架）` : "";
                throw `这条历史来自旧站 www.rumanhua.org（旧 id = ${code}）${guess}。\n旧站已关停，且新旧两站漫画 id 不互通，无法自动映射。\n处理：① 在「搜索」里按书名重新打开；② 或把 "${code}": "书名" 写进源文件顶部 LEGACY_TITLE_MAP，之后点它就能自动跳到新站同一本。`;
            }

            return this.comic.loadInfoByCode(code);
        },

        loadInfoByCode: async (code) => {
            try {
                const res = await this.get(`${SITE}/${code}/`);
                if (!res || !res.body) throw "Empty response";
                const doc = new HtmlDocument(res.body);

                // 标题：实测是 h1.name_mh（原作者的 h1.name 匹配不到）
                let title = "";
                const h1 = doc.querySelector("h1.name_mh") || doc.querySelector(".detinfo h1") || doc.querySelector("h1");
                if (h1) title = h1.text.trim();

                // 封面：.mhcover img 的 data-src，兜底 og:image
                let cover = "";
                const coverImg = doc.querySelector(".comicInfo .mhcover img") || doc.querySelector(".mhcover img");
                if (coverImg) {
                    cover = coverImg.attributes["data-src"] || coverImg.attributes["data-original"] || coverImg.attributes.src || "";
                }
                if (!cover) {
                    const og = doc.querySelector('meta[property="og:image"]');
                    if (og) cover = og.attributes.content || "";
                }

                // 简介：实测 .comicInfo .content
                let description = "";
                const descEl = doc.querySelector(".comicInfo .content") || doc.querySelector(".comic-intro") || doc.querySelector(".detail-desc");
                if (descEl) description = descEl.text.trim();

                // 作者 / 状态 / 标签：都在 .detinfo 的 span 里，形如「作  者：刘飒」
                const tags = {};
                let author = "";
                let status = "";
                let tagLine = "";
                for (const sp of doc.querySelectorAll(".comicInfo .detinfo span")) {
                    const t = sp.text.replace(/\s+/g, " ").trim();
                    if (/^作\s*者/.test(t)) author = t.replace(/^.*?[:：]/, "").trim();
                    else if (/^状\s*态/.test(t)) status = t.replace(/^.*?[:：]/, "").trim();
                    else if (/^标\s*签/.test(t)) tagLine = t.replace(/^.*?[:：]/, "").trim();
                }
                if (author) tags["作者"] = [author];
                if (status) tags["状态"] = [status];
                if (tagLine) {
                    const arr = tagLine.split(/[\s,，、]+/).filter(x => x.length > 0);
                    if (arr.length > 0) tags["标签"] = arr;
                }

                // 章节：实测 <a href="/{code}/{chapterid}.html"><li>标题</li></a>
                const chapters = new Map();
                let chapterEls = doc.querySelectorAll('.chapterlistload ul a');
                if (chapterEls.length === 0) chapterEls = doc.querySelectorAll('.chapterlistload a');
                if (chapterEls.length === 0) chapterEls = doc.querySelectorAll('.chapterList a[href*=".html"]');
                for (const el of chapterEls) {
                    const href = el.attributes.href || "";
                    const chapterTitle = el.text.trim();
                    if (href.indexOf(".html") > 0 && chapterTitle) {
                        chapters.set(href, chapterTitle);
                    }
                }

                // 「更多话」：详情页只给最后 ~22 话，全量走 morechapter 接口
                const moreBtn = doc.querySelector('.chaplist-more') || doc.querySelector('.chaplist-box button') || doc.querySelector('.chapterList button');
                if (moreBtn) {
                    try {
                        const moreRes = await this.post(SITE + "/morechapter", { id: code });
                        if (moreRes && moreRes.body) {
                            const moreRet = JSON.parse(moreRes.body);
                            if (moreRet && moreRet.code == "200" && moreRet.data) {
                                for (const item of moreRet.data) {
                                    chapters.set(`/${code}/${item.chapterid}.html`, item.chaptername);
                                }
                            }
                        }
                    } catch (e) { }
                }

                doc.dispose();

                return new ComicDetails({
                    title: title || code,
                    cover: cover,
                    description: description,
                    tags: tags,
                    chapters: this.normalizeChapterOrder(chapters)
                });
            } catch (e) {
                throw "加载失败: " + (e && e.message ? e.message : e);
            }
        },

        loadEp: async (comicId, epId) => {
            try {
                let rawEpId = String(epId == null ? "" : epId).trim();
                if (!rawEpId) return { images: [] };
                rawEpId = rawEpId.replace(/&amp;/g, "&");
                // 历史记录可能存的是完整 URL；只留路径，避免拼成 http://host/http://...
                const absolutePath = rawEpId.match(/^https?:\/\/[^/]+(\/.*)$/i);
                if (absolutePath) rawEpId = absolutePath[1];
                try { rawEpId = decodeURIComponent(rawEpId); } catch (e) { }
                rawEpId = rawEpId.split("#")[0].split("?")[0];
                rawEpId = rawEpId.replace(/^\/+/, "");

                // 历史数据只存了 xxxx.html 时，用 comicId 补回漫画目录
                if (rawEpId.indexOf("/") < 0 && comicId) {
                    let rawComicId = String(comicId).trim().replace(/^\/+|\/+$/g, "");
                    const comicPath = rawComicId.match(/^https?:\/\/[^/]+(\/.*)$/i);
                    if (comicPath) rawComicId = comicPath[1].replace(/^\/+|\/+$/g, "");
                    // 旧站数字 id 拼不出新站路径，直接放弃
                    if (/^\d+$/.test(rawComicId)) return { images: [] };
                    if (rawComicId && rawComicId.indexOf("/") < 0) rawEpId = `${rawComicId}/${rawEpId}`;
                }
                if (!rawEpId || rawEpId.indexOf("//") >= 0 || /^https?:/i.test(rawEpId)) return { images: [] };

                const res = await this.get(`${SITE}/${rawEpId}`);
                const body = String(res.body || "");
                if (!body) return { images: [] };

                let encodedData = "";
                let keyIndex = -1;

                const packedMatches = body.match(/eval\(function\(p,a,c,k,e,d\)[\s\S]+?\}\(([\s\S]+?)\)\)/g);
                if (packedMatches) {
                    for (const packed of packedMatches) {
                        try {
                            const unpacked = this.unpackJS(packed);
                            const dataMatch = unpacked.match(/__c0rst96\s*=\s*\\?["'](.*?)\\?["']/);
                            if (dataMatch && dataMatch[1].length > 500) {
                                encodedData = dataMatch[1].replace(/\\/g, '');
                            }
                            const keyMatch = unpacked.match(/_0x3d1d18\[(\d+)\]/);
                            if (keyMatch) {
                                keyIndex = parseInt(keyMatch[1]);
                            }
                        } catch (err) { }
                    }
                }

                if (!encodedData) {
                    const varMatch = body.match(/__c0rst96\s*=\s*["']([^"']+)["']/);
                    if (varMatch && varMatch[1].length > 500) {
                        encodedData = varMatch[1];
                    }
                }

                const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
                const decode = (str) => {
                    let output = [];
                    let i = 0;
                    while (i < str.length) {
                        let enc1 = alphabet.indexOf(str.charAt(i++));
                        let enc2 = alphabet.indexOf(str.charAt(i++));
                        let enc3 = alphabet.indexOf(str.charAt(i++));
                        let enc4 = alphabet.indexOf(str.charAt(i++));
                        let res = (enc1 << 18) | (enc2 << 12) | (enc3 << 6) | enc4;
                        output.push((res >> 16) & 0xff);
                        if (enc3 !== 64 && enc3 !== -1) {
                            output.push((res >> 8) & 0xff);
                            if (enc4 !== 64 && enc4 !== -1) {
                                output.push(res & 0xff);
                            }
                        }
                    }
                    return output;
                };

                const dataBytes = decode(encodedData);
                const keys = ["smkhy258", "smkd95fv", "md496952", "cdcsdwq", "vbfsa256", "cawf151c", "cd56cvda", "8kihnt9", "dso15tlo", "5ko6plhy"];

                let tryIndices = [];
                if (keyIndex !== -1) tryIndices.push(keyIndex);
                const idMatch = body.match(/data-id\s*=\s*["'](\d+)["']/);
                if (idMatch) tryIndices.push(parseInt(idMatch[1]));
                for (let i = 0; i < keys.length; i++) {
                    if (tryIndices.indexOf(i) < 0) tryIndices.push(i);
                }

                for (let idx of tryIndices) {
                    const keyStr = keys[idx] || keys[0];
                    let xored = new Uint8Array(dataBytes.length);
                    for (let i = 0; i < dataBytes.length; i++) {
                        xored[i] = dataBytes[i] ^ keyStr.charCodeAt(i % keyStr.length);
                    }

                    let xoredStr = "";
                    for (let i = 0; i < xored.length; i++) xoredStr += String.fromCharCode(xored[i]);

                    const jsonBytes = decode(xoredStr);
                    let jsonStr = "";
                    try {
                        const buffer = new Uint8Array(jsonBytes).buffer;
                        jsonStr = Convert.decodeUtf8(buffer);
                    } catch (e) {
                        for (let i = 0; i < jsonBytes.length; i++) jsonStr += String.fromCharCode(jsonBytes[i]);
                    }

                    if (jsonStr.indexOf("http") >= 0) {
                        try {
                            const images = JSON.parse(jsonStr);
                            if (Array.isArray(images) && images.length > 0) {
                                return { images: [...new Set(images)] };
                            }
                        } catch (e) { }
                    }
                }

                const doc = new HtmlDocument(body);
                const imgs = doc.querySelectorAll('.chapter-img-box img');
                const images = [];
                for (const img of imgs) {
                    const src = img.attributes['data-src'] || img.attributes['data-original'] || img.attributes.src;
                    if (src && src.indexOf('http') === 0) images.push(src);
                }
                doc.dispose();
                if (images.length > 0) return { images: [...new Set(images)] };

                return { images: [] };

            } catch (err) {
                return { images: [] };
            }
        },

        onImageLoad: (url) => {
            return {
                url: url,
                headers: {
                    Referer: SITE + "/",
                    "User-Agent": "Mozilla/5.0 (Linux; Android 11; RMX3161) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
                    Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                }
            };
        },

        unpackJS: (packed) => {
            try {
                const match = packed.match(/}\('([\s\S]+?)',\s*(\d+),\s*(\d+),\s*'([\s\S]+?)'\.split\('\|'\)/);
                if (!match) return packed;
                let [_, p, a, c, k] = match;
                a = parseInt(a); c = parseInt(c); k = k.split('|');
                const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
                const d = {};
                const e = (c) => (c < a ? '' : e(parseInt(c / a))) + ((c = c % a) > 35 ? String.fromCharCode(c + 29) : c.toString(36));
                while (c--) {
                    const key = e(c);
                    d[key] = k[c] || key;
                }
                return p.replace(/\b\w+\b/g, (w) => d[w] || w);
            } catch (err) { return packed; }
        },

        // 外部链接识别：新站 /xxxx/ 与旧站 /news/123 都认（旧 id 会走桥接）
        link: {
            domains: ["rumanhua2.com", "m.rumanhua2.com", "rumanhua.org"],
            linkToId: (url) => {
                let code = this.toId(url);
                return code ? code : null;
            },
        },
    }
}
