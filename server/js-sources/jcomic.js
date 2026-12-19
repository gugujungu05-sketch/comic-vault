const JCOMIC_DEFAULT_BASE = "https://jcomic.net";

const JCOMIC_IMAGE_ACCEPT = "image/webp,image/png,image/gif,image/jpeg,image/bmp";
const JCOMIC_PAGE_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8";
const JCOMIC_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function jcTrimTitle(raw) {
  if (!raw) return "";
  const idx = raw.lastIndexOf(" (");
  if (idx > 0) return raw.slice(0, idx).trim();
  return String(raw).trim();
}

function jcSplitHref(href) {
  if (!href) return null;
  let u = String(href).split("?")[0].split("#")[0];
  u = u.replace(/^https?:\/\/[^/]+/i, "");
  const parts = u.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  if (parts[0] !== "eps" && parts[0] !== "page") return null;
  try {
    return {
      id: decodeURIComponent(parts[1]),
      epId: parts.length >= 3 ? decodeURIComponent(parts[2]) : null,
    };
  } catch (e) {
    return null;
  }
}

function jcFindComicLink(card) {
  if (!card) return null;
  const selfHref = card.attributes ? card.attributes.href : null;
  if (selfHref && /\/(eps|page)\//.test(String(selfHref))) return card;
  const anchors = card.querySelectorAll("a");
  for (let i = 0; i < anchors.length; i++) {
    const h = anchors[i].attributes ? anchors[i].attributes.href : null;
    if (h && /\/(eps|page)\//.test(String(h))) return anchors[i];
  }
  return null;
}

function jcAttr(el, name) {
  if (!el || !el.attributes) return null;
  const v = el.attributes[name];
  return v == null || v === undefined ? null : String(v);
}

function jcText(el) {
  return el && el.text ? String(el.text).trim() : "";
}

function jcParseComicCard(card, base) {
  try {
    const link = jcFindComicLink(card);
    if (!link) return null;
    const href = jcAttr(link, "href");
    const parsed = jcSplitHref(href);
    if (!parsed || !parsed.id) return null;

    let img = card.querySelector("img.comic-thumb");
    if (!img) img = card.querySelector("img");
    let cover = img ? jcAttr(img, "src") || jcAttr(img, "data-src") || "" : "";
    if (cover && !/^https?:\/\//i.test(cover)) {
      cover = cover.charAt(0) === "/" ? base + cover : base + "/" + cover;
    }

    const titleEl = card.querySelector("p.comic-title");
    const rawTitle = titleEl ? jcText(titleEl) : "";
    const title = jcTrimTitle(rawTitle) || parsed.id;

    let author = "";
    const authorBtn = card.querySelector('a[href*="/author/"] button');
    if (authorBtn) author = jcText(authorBtn);
    if (!author) {
      const authorLink = card.querySelector('a[href*="/author/"]');
      if (authorLink) author = jcText(authorLink);
    }

    const tags = [];
    const catButtons = card.querySelectorAll('a[href*="/cat/"] button');
    if (catButtons && catButtons.length) {
      catButtons.forEach((b) => {
        const t = jcText(b);
        if (t) tags.push(t);
      });
    } else {
      const catAnchors = card.querySelectorAll('a[href*="/cat/"]');
      if (catAnchors) {
        catAnchors.forEach((a) => {
          const t = jcText(a);
          if (t && tags.indexOf(t) < 0) tags.push(t);
        });
      }
    }

    const dateEl = card.querySelector("p.comic-date");
    const description = dateEl ? jcText(dateEl) : "";

    return new Comic({
      id: parsed.id,
      title,
      subtitle: author,
      subTitle: author,
      cover,
      tags,
      language: "zh-Hant",
      description,
    });
  } catch (e) {
    return null;
  }
}

function jcParseComicList(doc, base) {
  const result = [];
  let cards = doc.querySelectorAll(
    "div.row.col-lg-4.col-md-6.col-xs-12, div.row.col-md-6.col-xs-12"
  );
  if (!cards || cards.length === 0) {
    cards = doc.querySelectorAll('a[href*="/eps/"], a[href*="/page/"]');
  }
  if (!cards) return result;
  const seen = {};
  cards.forEach((card) => {
    const c = jcParseComicCard(card, base);
    if (c && !seen[c.id]) {
      seen[c.id] = true;
      result.push(c);
    }
  });
  return result;
}

function jcParseMaxPage(doc, page, count) {
  let max = 0;
  const pag = doc.querySelector("ul.pagination");
  if (pag) {
    const as = pag.querySelectorAll("a");
    if (as) {
      as.forEach((a) => {
        const n = parseInt(jcText(a), 10);
        if (!Number.isNaN(n) && n > max) max = n;
      });
    }
  }
  if (!max) {
    const links = doc.querySelectorAll("a");
    if (links) {
      links.forEach((a) => {
        const h = jcAttr(a, "href");
        if (!h) return;
        const m = /(?:^|\/)cat\/[^/]+\/(\d+)\/?(?:[?#]|$)/.exec(h);
        if (m) {
          const n = parseInt(m[1], 10);
          if (!Number.isNaN(n) && n > max) max = n;
        }
      });
    }
  }
  if (max > 0) return max;
  return count > 0 ? page + 1 : Math.max(1, page - 1);
}

function jcEpNumber(epId) {
  const m = /^(\d+(?:\.\d+)?)/.exec(String(epId || ""));
  return m ? parseFloat(m[1]) : NaN;
}

class JComic extends ComicSource {
  name = "jcomic.net";
  key = "jcomic";
  version = "1.0.1";
  minAppVersion = "1.4.6";
  url = "https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/jcomic.js";

  settings = {
    base_url: {
      title: "访问地址（无法直连 jcomic.net 时改成可达镜像/反代）",
      type: "input",
      validator: null,
      default: JCOMIC_DEFAULT_BASE,
    },
  };

  currentComic = null;

  get baseUrl() {
    let v = this.loadSetting("base_url");
    if (v == null || v === "") v = JCOMIC_DEFAULT_BASE;
    v = String(v).trim();
    if (!/^https?:\/\//i.test(v)) v = "https://" + v;
    v = v.replace(/\/+$/, "");
    return v || JCOMIC_DEFAULT_BASE;
  }

  get referer() {
    return this.baseUrl + "/";
  }

  _buildUrl(path) {
    if (!path) return this.baseUrl + "/";
    if (/^https?:\/\//i.test(path)) return path;
    if (path.charAt(0) !== "/") path = "/" + path;
    return this.baseUrl + path;
  }

  _absolute(u) {
    if (!u) return "";
    const s = String(u).trim();
    if (/^https?:\/\//i.test(s)) return s;
    if (s.indexOf("//") === 0) return "https:" + s;
    if (s.charAt(0) === "/") return this.baseUrl + s;
    return this.baseUrl + "/" + s;
  }

  _pageHeaders() {
    return {
      "User-Agent": JCOMIC_UA,
      Accept: JCOMIC_PAGE_ACCEPT,
      "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
      "Accept-Encoding": "gzip, deflate",
      Referer: this.referer,
    };
  }

  _imageHeaders() {
    return {
      "User-Agent": JCOMIC_UA,
      Accept: JCOMIC_IMAGE_ACCEPT,
      Referer: this.referer,
    };
  }

  async _fetchPage(path, purpose) {
    const url = this._buildUrl(path);
    let resp;
    try {
      resp = await Network.get(url, this._pageHeaders());
    } catch (e) {
      const detail = String(e && e.message ? e.message : e).slice(0, 180);
      throw new Error(
        "无法连接 " + this.baseUrl + "（" + purpose + "）：" + detail +
          "。如果本机无法直连该站，请在漫画源设置里把「访问地址」改成可达镜像/反代，或给 Venera 配置可用代理。"
      );
    }
    if (!resp || resp.status !== 200) {
      throw new Error(
        purpose + "失败：" + url + " 返回 " + (resp ? resp.status : "无响应")
      );
    }
    return resp;
  }

  init() {}

  explore = [
    {
      title: "JComic",
      type: "multiPageComicList",
      load: async (page) => {
        if (!page) page = 1;
        const encoded = encodeURI("最近更新");
        const path = page === 1 ? "/cat/" + encoded : "/cat/" + encoded + "/" + page;
        const resp = await this._fetchPage(path, "加载最近更新");
        const doc = new HtmlDocument(resp.body);
        const comics = jcParseComicList(doc, this.baseUrl);
        return { comics, maxPage: jcParseMaxPage(doc, page, comics.length) };
      },
      loadNext(next) {},
    },
  ];

  category = {
    title: "jcomic.net",
    parts: [
      {
        name: "分類",
        type: "fixed",
        categories: [
          "最近更新", "隨機", "全彩", "長篇", "單行本", "同人", "短篇", "Cosplay",
          "歐美", "WEBTOON", "圓神領域", "碧藍幻想", "CG雜圖", "英語 ENG", "生肉",
          "純愛", "百合花園", "耽美花園", "偽娘哲學", "後宮閃光", "扶他樂園",
          "姐姐系", "妹妹系", "SM", "性轉換", "足の恋", "重口地帶", "人妻", "NTR",
          "強暴", "非人類", "艦隊收藏", "Love Live", "SAO 刀劍神域", "Fate",
          "東方", "禁書目錄",
        ],
        itemType: "category",
        categoryParams: [
          "最近更新", "隨機", "全彩", "長篇", "單行本", "同人", "短篇", "Cosplay",
          "歐美", "WEBTOON", "圓神領域", "碧藍幻想", "CG雜圖", "英語 ENG", "生肉",
          "純愛", "百合花園", "耽美花園", "偽娘哲學", "後宮閃光", "扶他樂園",
          "姐姐系", "妹妹系", "SM", "性轉換", "足の恋", "重口地帶", "人妻", "NTR",
          "強暴", "非人類", "艦隊收藏", "Love Live", "SAO 刀劍神域", "Fate",
          "東方", "禁書目錄",
        ],
      },
    ],
    enableRankingPage: false,
  };

  categoryComics = {
    load: async (category, param, options, page) => {
      if (!page) page = 1;
      const target = param || category || "最近更新";
      const encoded = encodeURI(target);
      const path = page === 1 ? "/cat/" + encoded : "/cat/" + encoded + "/" + page;
      const resp = await this._fetchPage(path, "加载分类 " + target);
      const doc = new HtmlDocument(resp.body);
      const comics = jcParseComicList(doc, this.baseUrl);
      return { comics, maxPage: jcParseMaxPage(doc, page, comics.length) };
    },
    optionList: [],
    ranking: null,
  };

  search = {
    load: async (keyword, options, page) => {
      if (!page) page = 1;
      const kw = (keyword || "").trim();
      if (!kw) return { comics: [], maxPage: 1 };
      const encoded = encodeURIComponent(kw);
      const path = page === 1 ? "/search/" + encoded : "/search/" + encoded + "/" + page;
      const resp = await this._fetchPage(path, "搜索 " + kw);
      const doc = new HtmlDocument(resp.body);
      const comics = jcParseComicList(doc, this.baseUrl);
      return { comics, maxPage: jcParseMaxPage(doc, page, comics.length) };
    },
    loadNext: async (keyword, options, next) => {},
    optionList: [
      { type: "select", options: ["0-Default"], label: "sort", default: null },
    ],
    enableTagsSuggestions: false,
  };

  comic = {
    loadInfo: async (id) => {
      const encodedId = encodeURI(id);
      const url = this._buildUrl("/eps/" + encodedId);
      const resp = await this._fetchPage("/eps/" + encodedId, "加载作品详情");
      const doc = new HtmlDocument(resp.body);

      const infoBlock = doc.querySelector("div.row.col-md-6.col-xs-12") || doc;
      const titleEl = infoBlock.querySelector("p.comic-title");
      const rawTitle = titleEl ? jcText(titleEl) : id;
      const title = jcTrimTitle(rawTitle) || id;

      let totalPages = 1;
      const pageMatch = /\((\d+)\)\s*$/.exec(rawTitle);
      if (pageMatch) totalPages = parseInt(pageMatch[1], 10) || 1;

      let img = infoBlock.querySelector("img.comic-thumb");
      if (!img) img = infoBlock.querySelector("img");
      let cover = img ? jcAttr(img, "src") || jcAttr(img, "data-src") || "" : "";
      cover = this._absolute(cover);

      let author = "";
      const authorBtn = infoBlock.querySelector('a[href*="/author/"] button');
      if (authorBtn) author = jcText(authorBtn);
      if (!author) {
        const authorLink = infoBlock.querySelector('a[href*="/author/"]');
        if (authorLink) author = jcText(authorLink);
      }
      const authors = author ? [author] : [];

      const categories = [];
      const catButtons = infoBlock.querySelectorAll('a[href*="/cat/"] button');
      if (catButtons && catButtons.length) {
        catButtons.forEach((b) => {
          const t = jcText(b);
          if (t && categories.indexOf(t) < 0) categories.push(t);
        });
      }
      const catLinks = infoBlock.querySelectorAll('a[href*="/cat/"]');
      if (catLinks && !catButtons.length) {
        catLinks.forEach((a) => {
          const t = jcText(a);
          if (t && categories.indexOf(t) < 0) categories.push(t);
        });
      }

      const dateEl = infoBlock.querySelector("p.comic-date");
      const uploadTime = dateEl ? jcText(dateEl) : "";

      const allPageLinks = doc.querySelectorAll('a[href*="/page/"]');
      const eps = [];
      const seenEp = {};
      if (allPageLinks) {
        allPageLinks.forEach((a) => {
          const href = jcAttr(a, "href");
          const p = jcSplitHref(href);
          if (!p || !p.id || p.id !== id || !p.epId || seenEp[p.epId]) return;
          seenEp[p.epId] = true;
          let text = jcText(a);
          if (!text) {
            const btn = a.querySelector("button");
            if (btn) text = jcText(btn);
          }
          eps.push({ id: p.epId, title: text || "第" + p.epId + "話" });
        });
      }
      eps.sort((a, b) => {
        const na = jcEpNumber(a.id);
        const nb = jcEpNumber(b.id);
        const aNaN = Number.isNaN(na);
        const bNaN = Number.isNaN(nb);
        if (aNaN && bNaN) return 0;
        if (aNaN) return 1;
        if (bNaN) return -1;
        return na - nb;
      });

      const tags = {};
      if (authors.length) tags["作者"] = authors;
      if (categories.length) tags["分類"] = categories;

      const chapters = {};
      eps.forEach((ep) => {
        chapters["c" + ep.id] = ep.title;
      });

      this.currentComic = {
        id,
        title,
        cover,
        authors,
        categories,
        eps,
        totalPages,
      };

      const details = {
        title,
        cover,
        subtitle: author,
        tags,
        chapters,
        thumbnails: cover ? [cover] : [],
        uploadTime,
        url: url,
      };
      return new ComicDetails(details);
    },

    loadEp: async (comicId, epId) => {
      let ep = String(epId == null ? "" : epId);

      if (ep.charAt(0) === "c" && /^\d/.test(ep.slice(1))) ep = ep.slice(1);

      const path = "/page/" + encodeURI(comicId) + (ep ? "/" + encodeURIComponent(ep) : "");
      const resp = await this._fetchPage(path, "加载章节图片");
      const doc = new HtmlDocument(resp.body);

      let imgs = doc.querySelectorAll("img.comic-thumb");
      if (!imgs || !imgs.length) imgs = doc.querySelectorAll("img");
      const images = [];
      const seen = {};
      if (imgs) {
        imgs.forEach((img) => {
          const cls = String(jcAttr(img, "class") || "");
          if (/logo|avatar|icon/i.test(cls)) return;
          let u = jcAttr(img, "src") || jcAttr(img, "data-src") || "";
          if (!u) return;
          u = this._absolute(u);
          if (!/\.(jpg|jpeg|png|webp|gif)(?:[?#]|$)/i.test(u) && u.indexOf("/media/") < 0) return;
          if (!seen[u]) {
            seen[u] = true;
            images.push(u);
          }
        });
      }
      if (!images.length) {
        throw new Error(
          "未取到本章图片（" + this._buildUrl(path) + "）。请确认章节地址是否可在浏览器打开，或检查访问地址设置。"
        );
      }
      return { images };
    },

    onImageLoad: (url, comicId, epId) => this._imageConfig(url),
    onThumbnailLoad: (url) => this._imageConfig(url),

    onClickTag: (namespace, tag) => ({
      page: "category",
      attributes: { category: "分類", param: tag },
    }),

    link: {
      domains: ["jcomic.net", "www.jcomic.net"],
      linkToId: (url) => {
        const reg = /https?:\/\/(?:www\.)?jcomic\.net\/(?:eps|page)\/([^\/?#]+)/;
        const m = reg.exec(url);
        if (!m) throw new Error("Invalid jcomic url");
        return decodeURIComponent(m[1]);
      },
    },
  };

  _imageConfig(url) {
    const headers = this._imageHeaders();
    return {
      url,
      method: "GET",
      headers,
      onLoadFailed: () => ({ url, method: "GET", headers }),
    };
  }
  onImageLoad(url, comicId, epId) {
    return this._imageConfig(url);
  }
  onThumbnailLoad(url) {
    return this._imageConfig(url);
  }
}
