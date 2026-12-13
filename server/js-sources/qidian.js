/**
 * 起点中文网（阅文集团）—— 从 IReader / inReader 书源生态里挑选添加的内容丰富中文小说源。
 *
 * 为什么选它：iReader/inReader 的源仓库里中文网文源多数已失效或需登录，起点 m 站
 * 在 SSR 页面的 <script id="vite-plugin-ssr_pageContext" type="application/json"> 里直接内嵌
 * 结构化数据（搜索/详情/目录/正文全都有），无需登录、无需 API Key，实测可解析、内容最丰富。
 *
 * 端点（移动端 m.qidian.com，Chrome UA 即可，全部从 SSR JSON 取数）：
 * - 搜索：/search?kw={关键词}          → pageProps.pageData.bookInfo.records[]
 * - 详情：/book/{bid}                  → pageProps.pageData（intro/bName/bAuth/cover 等）
 * - 目录：/book/{bid}/catalog          → 内嵌 [{cN, id, uuid}...] 章节列表
 * - 正文：/book/{bid}/{cid}            → pageProps.pageData.chapterInfo.content(\u003cp> 分段)
 *
 * 镜像池：m.qidian.com 主站 + 备用域名，失效时 pickBase 自动选路。
 */
class QidianNovel extends ComicSource {
    name = "起点中文网";
    key = "qidian";
    version = "1.0.0";
    mediaType = "novel";
    baseUrl = "https://m.qidian.com";
    MIRRORS = ["https://m.qidian.com"];
    headers = {
        "User-Agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
    };
    referer() { return this.baseUrl + "/"; }

    async base() {
        try { return await this.pickBase(this.MIRRORS, { probePath: "/", headers: this.headers }); }
        catch { /* 忽略 */ }
        return this.baseUrl;
    }

    /** 从 SSR 页面提取 pageContext JSON（起点所有数据都在里面） */
    pageContext(body) {
        const m = String(body || "").match(/<script[^>]*id=["']vite-plugin-ssr_pageContext["'][^>]*>([\s\S]*?)<\/script>/i);
        if (!m) return null;
        try { return JSON.parse(m[1]); } catch { return null; }
    }
    props(ctx) {
        return (ctx && ctx.pageContext && ctx.pageContext.pageProps) || {};
    }
    pageData(ctx) {
        const p = this.props(ctx);
        return p.pageData || p || {};
    }

    stripHtml(text) {
        return String(text || "")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;|&#160;/g, " ")
            .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
            .replace(/[ \t]+/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    }

    abs(raw) {
        const v = String(raw || "").trim();
        if (!v) return "";
        if (/^https?:/.test(v)) return v.replace(/^https?:/, "https:");
        if (v.startsWith("//")) return "https:" + v;
        return this.baseUrl + (v.startsWith("/") ? v : "/" + v);
    }

    getBid(x) {
        // 框架 loadInfo/textNovelCatalog 传入的是 bookId 字符串；也可能传 {id} 对象
        const b = String(
            (typeof x === "string" || typeof x === "number") ? x
            : (x && (x.bid || x.bookId || x.cbid || x.id)) || ""
        ).trim();
        if (!b) throw new Error("起点书籍标识为空");
        return b;
    }

    bookOf(r) {
        const bid = this.getBid(r);
        const title = String(r.bName || r.bookName || "").trim();
        if (!title) throw new Error("起点书名为空");
        const tags = [];
        if (r.cat) tags.push(String(r.cat));
        if (r.subCateName) tags.push(String(r.subCateName));
        if (r.signStatus) tags.push(String(r.signStatus));
        if (r.state) tags.push(String(r.state));
        return {
            id: bid,
            title,
            cover: this.abs(r.imgUrl || r.bookCover || ""),
            author: String(r.bAuth || r.author || r.authorName || "").trim(),
            description: this.stripHtml(r.desc || r.intro || r.description || ""),
            tags,
            kind: "novel",
            mediaType: "novel",
        };
    }

    async getHtml(path, referer) {
        const base = await this.base();
        const r = await Network.get(base + path, { ...this.headers, "Referer": referer || this.referer() });
        if (r.status !== 200) throw new Error("起点返回 HTTP " + r.status);
        return String(r.body || "");
    }

    search = { load: async (keyword) => {
        const kw = String(keyword || "").trim();
        if (!kw) return { comics: [], maxPage: 1 };
        const body = await this.getHtml("/search?kw=" + encodeURIComponent(kw));
        const ctx = this.pageContext(body);
        const data = this.pageData(ctx);
        const records = (data.bookInfo && data.bookInfo.records) || data.records || [];
        const comics = [];
        for (const r of records) {
            try { comics.push(this.bookOf(r)); } catch { /* 跳过无效条目 */ }
        }
        return { comics, maxPage: 1 };
    } };

    explore = [
        { title: "起点精选", type: "multiPageComicList", load: async (page) => {
            // 用热门关键词分页拉取，保证有内容且不依赖登录排行榜接口
            const kws = ["玄幻", "都市", "仙侠", "科幻", "历史", "游戏"];
            const kw = kws[(Math.max(1, Number(page) || 1) - 1) % kws.length];
            const body = await this.getHtml("/search?kw=" + encodeURIComponent(kw));
            const data = this.pageData(this.pageContext(body));
            const records = (data.bookInfo && data.bookInfo.records) || data.records || [];
            const comics = [];
            for (const r of records.slice(0, 30)) {
                try { comics.push(this.bookOf(r)); } catch { /* 跳过 */ }
            }
            return { comics, maxPage: kws.length };
        } },
    ];

    /** 目录：解析 /book/{bid}/catalog 内嵌的 [{cN,id,uuid}] */
    async catalog(bid) {
        const body = await this.getHtml("/book/" + encodeURIComponent(bid) + "/catalog", this.baseUrl + "/book/" + bid + "/");
        const chapters = [];
        // 起点目录对象形如 {"sS":1,"cU":"","cnt":3538,"cN":"第一章 相残","id":921568698,...}
        const re = /\{"sS":\d+,"cU":"[^"]*","cnt":\d+,"cN":"((?:\\.|[^"\\])*)","id":(\d+)[^}]*\}/g;
        let m;
        while ((m = re.exec(body)) !== null) {
            let title = m[1]
                .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
                .replace(/\\\//g, "/").replace(/\\"/g, '"');
            chapters.push({ id: String(m[2]), title });
        }
        return chapters;
    }

    comic = {
        loadInfo: async (book) => {
            const bid = this.getBid(book);
            const body = await this.getHtml("/book/" + encodeURIComponent(bid));
            const data = this.pageData(this.pageContext(body));
            const info = data.bookInfo || data;
            const b = this.bookOf({
                bid,
                bName: info.bName || info.bookName || book?.title || "起点小说",
                bAuth: info.bAuth || info.author || info.authorName || "",
                imgUrl: info.imgUrl || info.bookCover || "",
                desc: info.intro || info.description || "",
                cat: info.catName || info.cat || "",
            });
            const chapters = {};
            try {
                const list = await this.catalog(bid);
                for (const c of list) chapters[c.id] = c.title;
            } catch { /* 目录失败不影响详情展示 */ }
            return new ComicDetails({
                id: bid,
                title: b.title,
                cover: b.cover,
                description: b.description,
                author: b.author,
                tags: { "题材": b.tags },
                chapters,
                url: this.baseUrl + "/book/" + bid + "/",
            });
        },

        /** 小说目录（通用逐章适配器） */
        textNovelCatalog: async (book) => {
            const bid = this.getBid(book);
            const body = await this.getHtml("/book/" + encodeURIComponent(bid));
            const data = this.pageData(this.pageContext(body));
            const info = data.bookInfo || data;
            const chapters = await this.catalog(bid);
            return {
                title: info.bName || book?.title || bid,
                author: info.bAuth || info.author || "",
                cover: this.abs(info.imgUrl || info.bookCover || ""),
                description: this.stripHtml(info.intro || ""),
                volumes: [{ id: "vol1", title: "正文", chapters }],
            };
        },

        /** 单章正文：解析 chapterInfo.content 里的 \u003cp> 分段 */
        textNovelChapter: async (book, chapterId, volumeId) => {
            const bid = this.getBid(book);
            const cid = String(chapterId || "");
            if (!cid) return "";
            const body = await this.getHtml(
                "/book/" + encodeURIComponent(bid) + "/" + encodeURIComponent(cid),
                this.baseUrl + "/book/" + bid + "/"
            );
            const ctx = this.pageContext(body);
            const data = this.pageData(ctx);
            const info = data.chapterInfo || data;
            let content = String(info.content || info.text || "");
            // 起点把 <p> 转义成 \u003cp>，JSON.parse 后已是 <p>；这里兼容两种
            content = content.replace(/\\u003c/gi, "<").replace(/\\u003e/gi, ">");
            const paras = content
                .split(/<p>|<\/p>|\u003cp>|\n+/i)
                .map((p) => this.stripHtml(p))
                .filter((s) => s && s.length > 0);
            return paras.map((p) => "<p>" + p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</p>").join("");
        },

        downloadBook: async (book) => ({ textNovel: true, sourceKey: "qidian" }),
        onImageLoad: () => ({ headers: { "User-Agent": this.headers["User-Agent"], "Referer": this.referer() } }),
        onThumbnailLoad: () => ({ headers: { "User-Agent": this.headers["User-Agent"], "Referer": "https://bookcover.yuewen.com/" } }),
    };
}
