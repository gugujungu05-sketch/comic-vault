/**
 * 漫蛙漫画源（manwa，基于 manwaua.cc 服务端渲染页面解析）。
 * 漫蛙域名频繁迁移，主域名从"防走失页"动态获取并缓存；图片 CDN 独立域名。
 * 页面为 SSR HTML：首页/搜索/详情/章节都是 HTML 解析，图片在 data-r-src。
 */
class ManWa extends ComicSource {
    name = "漫蛙漫画";
    key = "manwa";
    version = "1.0.0";
    minAppVersion = "1.6.0";
    url = "https://manwa.xin";
    baseUrl = "https://manwa.xin";
    imgHost = "https://mwfimsvfast40.cc";
    mediaType = "comic";
    /* v114 镜像网：漫蛙域名频繁被封迁移。按优先级列候选；运行时并发探测选最快可用者，
       失效自动切换（由宿主 this.pickBase 提供，结果缓存 30 分钟）。防走失页 manwa.xin 也常驻候选。 */
    MIRRORS = [
        "https://manwa.xin",
        "https://manwa01.com",
        "https://manwaua.cc",
        "https://manwa.la",
    ];
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Referer": "https://manwa.xin/",
    };
    // 章节图（*_zb.webp）整段被 AES-128-CBC 加密，key=iv（16 字节，hex 形式）；
    // 浏览器端用 CryptoJS 解密后得到标准 WebP。后端图片代理据此还原。封面 cover_1.jpg 未加密，不受影响。
    imageDecode = { aes: { key: "6d793265637265743738326563726574", iv: "6d793265637265743738326563726574" } };

    abs(p, origin) {
        p = String(p || "").trim();
        if (/^https?:\/\//i.test(p)) return p;
        if (p.startsWith("//")) return "https:" + p;
        return (origin || this.baseUrl) + (p.startsWith("/") ? p : "/" + p);
    }

    async get(url) {
        const r = await Network.get(url, this.headers);
        if (!r || r.status !== 200 || !r.body) throw new Error("漫蛙请求失败：HTTP " + (r && r.status));
        // 返回的是防走失页/跳板页（非漫画站）→ 当前线路不对，标记失效并抛错让上层重选
        if (/防走失|功能展示页面|正在为你跳转/.test(String(r.body).slice(0, 4000))) {
            try { this.markBaseFailed(this.baseUrl); } catch { /* ignore */ }
            throw new Error("漫蛙线路已迁移，正在切换");
        }
        return String(r.body);
    }

    /** v114 自动选路：并发探测候选镜像，选真正能返回漫画站内容的最快域名。
     *  同时从官方防走失页动态提取新域名并入候选池——页面改版（新版链接列表/旧版 atob）都兼容。
     *  探测失败的域名自动降权、下次切换；结果缓存，失效自动重探 = 自动修复，无需手改源码。 */
    async resolveBase() {
        const candidates = [...this.MIRRORS];
        // 从防走失页动态发现新域名：兼容新版 href 链接列表与旧版 atob(base64(JSON数组))
        try {
            const html = await this.get("https://manwa.xin/");
            // 新版：页面直接列出 https://xxx 链接
            const links = html.match(/https?:\/\/[a-z0-9.-]+/gi) || [];
            for (const l of links) {
                const m = String(l).match(/^https?:\/\/([a-z0-9.-]*manwa[a-z0-9.-]*)$/i);
                if (m && !/\.apk|clickup|trello/i.test(m[1])) candidates.push("https://" + m[1]);
            }
            // 旧版：atob(base64) 解出 JSON 域名数组
            const b64 = (html.match(/atob\(['"]([A-Za-z0-9+/=]+)['"]\)/) || [])[1]
                     || (html.match(/"(aHR0[A-Za-z0-9+/=]+)"/) || [])[1];
            if (b64) {
                try {
                    const decoded = Convert.decodeUtf8(Convert.decodeBase64(b64));
                    const urls = decoded.match(/https?:\/\/[a-z0-9.-]+/gi) || [];
                    for (const u of urls) candidates.push(u.replace(/\/+$/, ""));
                } catch { /* 忽略解析失败 */ }
            }
        } catch { /* 防走失页不可达时用内置候选 */ }
        // 加历史上解析成功过的域名，避免防走失页偶发失败时丢线路
        const cached = this.loadData("_base");
        if (cached && cached.v) candidates.push(cached.v);
        // 排除防走失页/跳板/占位页——这些域名能访问但不是漫画站，不能当线路
        const best = await this.pickBase(candidates, {
            probePath: "/",
            headers: this.headers,
            rejectPattern: "防走失|功能展示页面|正在为你跳转|Site is created successfully|clickup",
        });
        const chosen = best || this.baseUrl;
        this.saveData("_base", { v: chosen, at: Date.now() });
        // Referer 跟随实际选中的线路（防盗链必须匹配域名）
        this.headers["Referer"] = chosen.replace(/\/$/, "") + "/";
        return chosen;
    }

    /** 通用卡片解析：从 <a href="/book/{id}"> 提取 id/标题/封面 */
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

    explore = [{
        title: "漫蛙漫画",
        type: "multiPageComicList",
        load: async (page) => {
            const base = await this.resolveBase();
            const html = await this.get(base + "/?page=" + page);
            const comics = this.parseCards(html, base);
            return { comics, maxPage: comics.length ? page + 1 : page };
        },
    }];

    search = {
        load: async (keyword, options, page) => {
            keyword = String(keyword || "").trim();
            if (!keyword) return { comics: [], maxPage: page };
            const base = await this.resolveBase();
            const url = base + "/search/" + encodeURIComponent(keyword) + (page > 1 ? `?page=${page}` : "");
            let html = "";
            try { html = await this.get(url); } catch (e) { return { comics: [], maxPage: page }; }
            const comics = this.parseCards(html, base);
            return { comics, maxPage: comics.length ? page + 1 : page };
        },
    };

    comic = {
        loadInfo: async (id) => {
            const base = await this.resolveBase();
            const html = await this.get(base + "/book/" + id);
            const doc = new HtmlDocument(html);
            try {
                let title = "", cover = "", description = "";
                const h1 = doc.querySelector("h1");
                if (h1) title = String(h1.text || "").trim();
                const desc = doc.querySelector("p.detail-desc");
                if (desc) description = String(desc.text || "").trim();
                const chapters = {};
                for (const a of doc.querySelectorAll('a[href]')) {
                    const href = String(a.attributes.href || "");
                    const m = href.match(/^\/chapter\/(\d+)/);
                    if (!m) continue;
                    // 跳过「开始阅读」等底部按钮（无 title、class=detail-bottom-btn）
                    const cls = String(a.attributes.class || "");
                    if (/detail-bottom-btn|bottom-btn/i.test(cls)) continue;
                    const chId = m[1];
                    let name = String(a.attributes.title || "").trim();
                    if (!name) name = String(a.text || "").trim();
                    if (!name || /^(开始阅读|阅读|立即阅读)$/.test(name)) {
                        if (chapters[chId]) continue; // 已有正确标题则不覆盖
                        name = "第 " + chId + " 话";
                    }
                    chapters[chId] = name;
                }
                const img = doc.querySelector("img[data-original]");
                if (img) cover = this.abs(img.attributes["data-original"] || "", base);
                // 题材：详情页 <span class="info-tag-span">标签</span>
                const tags = {};
                for (const n of doc.querySelectorAll('.info-tag-span')) {
                    const t = String(n.text || "").trim();
                    if (t && t.length <= 24) (tags["题材"] || (tags["题材"] = [])).push(t);
                }
                return new ComicDetails({
                    id: id, title: title.replace(/\s*\(完整版\)\s*/g, "").trim(), cover, description,
                    tags, chapters, url: base + "/book/" + id,
                });
            } finally { doc.dispose(); }
        },
        loadEp: async (comicId, epId) => {
            const base = await this.resolveBase();
            const html = await this.get(base + "/chapter/" + epId);
            const doc = new HtmlDocument(html);
            try {
                const imgs = [];
                const nodes = doc.querySelectorAll("img.content-img");
                for (const n of nodes) {
                    const u = String(n.attributes["data-r-src"] || "").trim();
                    if (u) imgs.push(this.abs(u, base));
                }
                if (!imgs.length) {
                    // 兜底：所有含 upload2 的 data-r-src
                    for (const n of doc.querySelectorAll("img[data-r-src]")) {
                        const u = String(n.attributes["data-r-src"] || "").trim();
                        if (u && /upload2/i.test(u)) imgs.push(this.abs(u, base));
                    }
                }
                return { images: imgs };
            } finally { doc.dispose(); }
        },
        onImageLoad: (url) => new ImageLoadingConfig({ url: url, headers: { "Referer": String(this.headers.Referer || "https://manwa.xin/"), "User-Agent": "Mozilla/5.0" } }),
    };

    /* 账号：站内直接账密登录。站点登录表单要求「用户名/邮箱 + 密码 + 图形验证码」，
       本项目用后端代理验证码图片并把验证码随账号密码一起提交，用户无需跳官网，
       Cookie 直接落在该源的隔离 cookie 罐，书架同步立即可用。 */
    account = {
        registerWebsite: "https://manwaua.cc/login.html",
        /** 代理登录页验证码：先访问登录页建立 PHPSESSID，再取 /captcha，二者同会话才校验通过。 */
        captcha: async () => {
            const base = await this.resolveBase();
            await Network.get(base + "/login.html", { ...this.headers, Referer: base + "/login.html" });
            const r = await Network.get(base + "/captcha?rnd=" + randomInt(1, 999999), {
                ...this.headers, Referer: base + "/login.html", Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            });
            if (!r || r.status !== 200 || !r.bytes) throw new Error("验证码获取失败：HTTP " + (r && r.status));
            return { bytes: r.bytes, contentType: r.contentType || "image/jpeg" };
        },
        /** 直接账密登录：POST /login，和官网表单字段完全一致。 */
        login: async (account, password, extra) => {
            const base = await this.resolveBase();
            // 复用 captcha() 的预热逻辑，确保 cookie 罐里有本次会话的 PHPSESSID
            await Network.get(base + "/login.html", { ...this.headers, Referer: base + "/login.html" });
            const code = String((extra && extra.captcha) || "").trim();
            if (!code) throw new Error("请输入图形验证码");
            const r = await Network.post(base + "/login", {
                ...this.headers,
                Referer: base + "/login.html",
                "X-Requested-With": "XMLHttpRequest",
                "Content-Type": "application/x-www-form-urlencoded",
            }, {
                username: String(account || "").trim(),
                password: String(password || ""),
                captcha: code,
            });
            let data;
            try { data = JSON.parse(String((r && r.body) || "")); }
            catch { throw new Error("漫蛙登录响应异常，请稍后重试"); }
            if (data && Number(data.err) === 0) {
                this.saveData("username", String(account || "").trim());
                return data.msg || "登录成功";
            }
            throw new Error((data && data.msg) || "账号或验证码不正确");
        },
        shelf: async () => {
            const base = await this.resolveBase();
            const out = [];
            const seen = new Set();
            // 漫蛙站内「最爱/书架」真实路径是 /bookshelf（分类页 <a href="/bookshelf" title="最爱"> 可见），
            // /ucenter 为登录后的用户中心（可能内嵌书架）。其余为历史/备用路径。
            const paths = ["/bookshelf", "/ucenter", "/favorite", "/mybooks", "/shelf", "/bookcase"];
            // 判断是否被重定向到登录页：看 <title> 与登录表单特征，不再用 slice(0,400)
            // 误伤（登录后的页面导航/JS 里也可能出现"登录"字样）。
            const isLoginPage = (html) => {
                const title = (html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "";
                return /登录|login/i.test(title) || /id=["']login-form|name=["']captcha|action=["'][^"']*\/login/i.test(html.slice(0, 8000));
            };
            // 兜底解析：匹配 /book/{id}（允许 .html / ? 后缀），比 parseCards 更宽松
            const collect = (html) => {
                const found = [];
                // 优先用通用 parseCards（能拿 title/cover）
                try {
                    for (const c of this.parseCards(html, base)) {
                        if (c && c.id) found.push({ id: String(c.id), title: String(c.title || ""), cover: String(c.cover || "") });
                    }
                } catch { /* ignore */ }
                // 兜底：直接正则扫 <a href="/book/123...">，从 title 属性或 img alt 取名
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
                    if (!html || isLoginPage(html)) continue; // 未登录/被跳登录页，换下一个
                    for (const c of collect(html)) {
                        const k = c.id || c.title;
                        if (!k || !c.title || seen.has(k)) continue;
                        seen.add(k);
                        out.push({ id: k, title: c.title, cover: c.cover, url: `${base}/book/${k}`, category: "comic", updatedAt: Date.now() });
                    }
                    if (out.length) break; // 拿到书就停，避免用分类页污染
                } catch { /* 换个路径再试 */ }
            }
            return out;
        },
    };
}
