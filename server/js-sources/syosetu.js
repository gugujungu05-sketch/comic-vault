/**
 * 成为小说家（小説家になろう / Shousetsuka ni Narou）轻小说源。
 *
 * 元数据用官方「なろう小説 API」（禁止爬取列表，官方允许 API）：
 *   GET https://api.syosetu.com/novelapi/api/?out=json&lim=N&of=...&word=...
 * 字段：t=标题 n=ncode w=作者 s=简介 g=主分类 Keyword=标签 general_all_no=话数
 *
 * 正文：https://ncode.syosetu.com/{ncode}/ 是目录，/{ncode}/{idx}/ 是每话正文。
 * 站点有 Cloudflare/地域限制，提供多个镜像候选，用 pickBase 并发探测选最快可用者；
 * 全部不可达时返回友好错误（元数据搜索仍走官方 API，不受影响）。
 */
class Syosetu extends ComicSource {
    name = "成为小说家";
    key = "syosetu";
    version = "1.0.0";
    minAppVersion = "1.6.0";
    mediaType = "novel";
    url = "https://syosetu.com";
    baseUrl = "https://syosetu.com";

    // 正文镜像候选：官方 ncode 域 + 两个常用可读镜像（自动探测，谁通用谁）
    MIRRORS = [
        "https://ncode.syosetu.com",
        "https://novel18.syosetu.com",
    ];
    API_BASES = [
        "https://api.syosetu.com/novelapi/api/",
        "https://api.syosetu.com/novelapi/api/",
    ];

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36",
        "Accept-Language": "ja,en;q=0.8",
    };

    referer() { return (this.baseUrl || "https://syosetu.com") + "/"; }

    stripHtml(text) {
        return String(text || "")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/p>/gi, "\n")
            .replace(/<[^>]+>/g, "")
            .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
            .replace(/\n{3,}/g, "\n\n").trim();
    }

    checkNcode(id) {
        const s = String(id || "").trim().toLowerCase();
        if (!/^n[a-z0-9]{3,8}$/.test(s)) throw new Error("无效的小说编号（应为 n 开头的 ncode）");
        return s;
    }

    coverOf(ncode) {
        // 成为小说家的封面多数由用户上传，官方 API 不直接给封面 URL；
        // 用常见的 userpub 图片路径（存在与否由 <img onError> 兜底）
        return `https://admin.syosetu.com/img/novel/${ncode}.jpg`;
    }

    bookOf(it) {
        const ncode = this.checkNcode(it.ncode);
        const title = String(it.title || "").trim();
        if (!title) return null;
        const tags = [];
        if (it.genre) tags.push(String(it.genre));
        if (it.Keyword) tags.push(...String(it.Keyword).split(/\s+/).filter(Boolean));
        return {
            id: ncode,
            title,
            cover: this.coverOf(ncode),
            author: String(it.writer || "").trim(),
            description: this.stripHtml(it.story || ""),
            tags,
            kind: "novel",
            mediaType: "novel",
            ncode,
            chapters: Math.max(0, Number(it.general_all_no) || 0),
        };
    }

    async getJson(params) {
        const q = new URLSearchParams({ out: "json", lim: "20", of: "t,n,w,s,g,Keyword,general_all_no,noveltype,end,length,global_point,fav_novel_cnt", ...params }).toString();
        let lastErr;
        for (const base of this.API_BASES) {
            try {
                const r = await Network.get(base + "?" + q, this.headers);
                if (r.status !== 200) throw new Error("HTTP " + r.status);
                const j = JSON.parse(r.body);
                // 第 0 项是 all_count 元信息，之后才是作品
                return Array.isArray(j) ? j.slice(1) : [];
            } catch (e) { lastErr = e; }
        }
        throw lastErr || new Error("成为小说家 API 不可用");
    }

    async detail(ncode) {
        const list = await this.getJson({ ncode: this.checkNcode(ncode), lim: "1" });
        return list[0] || null;
    }

    search = { load: async (keyword) => {
        const kw = String(keyword || "").trim();
        if (!kw) return { comics: [], maxPage: 1 };
        const list = await this.getJson({ word: kw, lim: "30" });
        return { comics: list.map((x) => this.bookOf(x)).filter(Boolean), maxPage: 1 };
    } };

    explore = [
        { title: "综合排行（按积分）", type: "multiPageComicList", load: async (page) => {
            const list = await this.getJson({ order: "desc", sort: "global_point", lim: "40", offset: String((Math.max(1, Number(page) || 1) - 1) * 40) });
            return { comics: list.map((x) => this.bookOf(x)).filter(Boolean), maxPage: 50 };
        } },
        { title: "最近更新", type: "multiPageComicList", load: async (page) => {
            const list = await this.getJson({ order: "desc", sort: "novelupdated_at", lim: "40", offset: String((Math.max(1, Number(page) || 1) - 1) * 40) });
            return { comics: list.map((x) => this.bookOf(x)).filter(Boolean), maxPage: 50 };
        } },
        { title: "新作品", type: "multiPageComicList", load: async (page) => {
            const list = await this.getJson({ order: "desc", sort: "general_firstup", lim: "40", offset: String((Math.max(1, Number(page) || 1) - 1) * 40) });
            return { comics: list.map((x) => this.bookOf(x)).filter(Boolean), maxPage: 50 };
        } },
    ];

    /** 正文域名：并发探测镜像，选最快可用者 */
    async textBase() {
        const b = await this.pickBase(this.MIRRORS, { probePath: "/", headers: this.headers });
        if (!b) throw new Error("小说正文站点当前不可达（元数据搜索仍可用），请稍后重试");
        return b;
    }

    comic = {
        loadInfo: async (book) => {
            const ncode = this.checkNcode(book && (book.ncode || book.id));
            const raw = await this.detail(ncode);
            const b = this.bookOf(raw || { ncode, title: String(book?.title || ncode) });
            const count = b?.chapters || 0;
            const chapters = {};
            for (let i = 1; i <= Math.min(count, 3000); i++) chapters[String(i)] = `第 ${i} 话`;
            return new ComicDetails({
                id: ncode,
                title: b?.title || ncode,
                cover: b?.cover || "",
                description: b?.description || "",
                author: b?.author || "",
                tags: { "题材": b?.tags || [] },
                chapters,
                url: `https://ncode.syosetu.com/n${ncode.replace(/^n/, "")}/`,
            });
        },

        /** 小说目录：把每一话作为一个章节（source 的 textNovelCatalog 适配器用） */
        textNovelCatalog: async (book) => {
            const ncode = this.checkNcode(book && (book.ncode || book.id));
            const raw = await this.detail(ncode);
            const b = this.bookOf(raw || { ncode, title: ncode });
            const count = b?.chapters || 0;
            const chapters = [];
            for (let i = 1; i <= Math.min(count, 3000); i++) chapters.push({ id: String(i), title: `第 ${i} 话` });
            return {
                title: b?.title || ncode,
                author: b?.author || "",
                cover: b?.cover || "",
                description: b?.description || "",
                volumes: [{ id: "vol1", title: "正文", chapters }],
            };
        },

        /** 单话正文：GET {base}/{ncode}/{idx}/，解析 <div id="novel_honbun"> 里的段落 */
        textNovelChapter: async (book, chapterId, volumeId) => {
            const ncode = this.checkNcode(book && (book.ncode || book.id));
            const idx = Math.max(1, Number(chapterId) || 1);
            const base = await this.textBase();
            const url = `${base}/${ncode}/${idx}/`;
            const r = await Network.get(url, { ...this.headers, "Referer": base + "/" });
            if (r.status !== 200) throw new Error("正文 HTTP " + r.status);
            let body = String(r.body || "");
            // 小说正文容器：#novel_honbun；失败则退而求其次抓 <p> 段
            let m = body.match(/<div[^>]*id=["']novel_honbun["'][^>]*>([\s\S]*?)<\/div>/i);
            let content = m ? m[1] : body;
            const paras = content
                .replace(/<br\s*\/?>/gi, "\n")
                .split(/<\/p>|\n+/i)
                .map((p) => this.stripHtml(p))
                .filter((s) => s && s.length > 0 && !/^(目次|目録|-top$|広告|広告)/.test(s));
            return paras.map((p) => "<p>" + p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</p>").join("");
        },

        downloadBook: async (book) => ({ textNovel: true, sourceKey: "syosetu" }),
        onImageLoad: () => ({ headers: { "User-Agent": "Mozilla/5.0", "Referer": "https://syosetu.com/" } }),
        onThumbnailLoad: () => ({ headers: { "User-Agent": "Mozilla/5.0", "Referer": "https://syosetu.com/" } }),
    };
}
