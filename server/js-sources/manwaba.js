class ManWaBa extends ComicSource {
  name = "漫蛙吧";
  key = "manwaba";
  version = "1.2.0";
  minAppVersion = "1.6.0";
  url = "https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/manwaba.js";

  defaultBases = [
    "https://manwauu.cc",
    "https://manwarr.cc",
    "https://www.manwamm.cc",
    "https://manwayy.cc",
    "https://www.manwawz.cc",
  ];

  discoveryPages = [
    "https://manwami.cc/",
    "https://manwaha.cc/",
    "https://manwala.cc/",
  ];

  _memBase = "";

  categoryPaths = {
    "全部": "",
    "热血": "/hotblooded",
    "玄幻": "/xuanhuan",
    "恋爱": "/romance",
    "冒险": "/adventure",
    "古风": "/historical",
    "都市": "/urban",
    "穿越": "/transmigration",
    "奇幻": "/fantasy",
    "搞笑": "/comedy",
    "少男": "/shounen",
    "战斗": "/action",
    "重生": "/rebirth",
    "逆袭": "/counterattack",
    "爆笑": "/hilarious",
    "少年": "/youth",
    "后宫": "/harem",
    "系统": "/system",
    "BL": "/bl",
    "韩漫": "/manhwa",
    "完整版": "/fullversion",
    "19r": "/19plus",
    "台版": "/taiwanver",
    "其他": "/other",
  };

  settings = {
    base_url: {
      title: "站点域名（留空 = 自动，推荐）",
      type: "input",
      validator: null,
      default: "",
    },
  };

  init() {

  }

  _log(level, msg) {
    try {
      if (typeof log === "function") log(level, this.name, msg);
    } catch (e) {}
  }

  _normBase(v) {
    let s = String(v == null ? "" : v).trim();
    if (!s) return "";
    if (!/^https?:\/\//i.test(s)) s = "https://" + s;
    s = s.replace(/\/+$/, "");
    return /^https?:\/\/[^\/]+$/i.test(s) ? s : "";
  }

  _originOf(url) {
    const m = String(url == null ? "" : url).match(/^(https?:\/\/[^\/?#]+)/i);
    return m ? this._normBase(m[1]) : "";
  }

  _headerOf(headers, name) {
    if (!headers) return null;
    const want = String(name).toLowerCase();

    try {
      const keys = Object.keys(headers);
      for (let i = 0; i < keys.length; i++) {
        if (keys[i].toLowerCase() === want) {
          const v = headers[keys[i]];
          return v == null ? null : v;
        }
      }
    } catch (e) {}
    try {
      if (typeof headers.get === "function") {
        const v = headers.get(name);
        if (v != null) return v;
      }
    } catch (e) {}
    return null;
  }

  _manualBase() {
    try {
      return this._normBase(this.loadSetting("base_url"));
    } catch (e) {
      return "";
    }
  }

  _savedBase() {
    try {
      return this._normBase(this.loadData("_active_base"));
    } catch (e) {
      return "";
    }
  }

  _rememberBase(base) {
    const b = this._normBase(base);
    if (!b) return;
    this._memBase = b;
    if (b === this._savedBase()) return;
    try {
      this.saveData("_active_base", b);
      this._log("info", "站点域名已切到 " + b);
    } catch (e) {}
  }

  _candidateBases() {
    const out = [];
    const push = (b) => {
      const v = this._normBase(b);
      if (v && out.indexOf(v) === -1) out.push(v);
    };
    push(this._memBase);
    push(this._manualBase());
    push(this._savedBase());
    for (let i = 0; i < this.defaultBases.length; i++) push(this.defaultBases[i]);
    return out;
  }

  baseUrl() {
    const list = this._candidateBases();
    return list.length ? list[0] : "";
  }

  _browserHeaders() {
    const base = this.baseUrl();
    return {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36",
      "Referer": (base || "https://manwauu.cc") + "/",
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",

      "Accept-Encoding": "gzip, deflate",
    };
  }

  _imageHeaders() {
    const base = this.baseUrl();
    return {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36",
      "Referer": (base || "https://manwauu.cc") + "/",

      "Accept": "image/webp,image/png,image/gif,image/jpeg,image/bmp",
    };
  }

  _mergeHeaders(extra) {
    const base = this._browserHeaders();
    if (!extra) return base;
    const keys = Object.keys(extra);
    for (let i = 0; i < keys.length; i++) base[keys[i]] = extra[keys[i]];
    return base;
  }

  _payloadHeaders(extra, payload) {
    const h = this._mergeHeaders(extra);
    if (payload !== undefined && payload !== null) {
      const hasCT = Object.keys(h).some((k) => k.toLowerCase() === "content-type");
      if (!hasCT) h["Content-Type"] = "application/json";
    }
    return h;
  }

  _buildUrl(base, path, params) {
    let url = String(base || "").replace(/\/+$/, "") + path;
    if (!params) return url;
    const parts = [];
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = params[k];
      if (v === undefined || v === null) continue;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(v));
    }
    if (parts.length) url += (url.indexOf("?") === -1 ? "?" : "&") + parts.join("&");
    return url;
  }

  _parseBody(res) {
    try {
      return JSON.parse(res.body);
    } catch (e) {
      return {};
    }
  }

  async _tryOnce(method, base, path, opts) {
    const url = this._buildUrl(base, path, opts.params);
    let res = null;
    try {
      res = await Network.sendRequest(method, url, this._payloadHeaders(opts.headers, opts.payload), opts.payload);
    } catch (e) {
      return { ok: false, base: base, error: "连不上 " + base + "（" + String(e).slice(0, 80) + "）" };
    }
    if (!res) return { ok: false, base: base, error: "空响应 " + base };

    const status = res.status;
    if (status === 200) return { ok: true, res: res, base: base };

    if (status >= 300 && status < 400) {
      const origin = this._originOf(this._headerOf(res.headers, "location"));
      return {
        ok: false,
        base: base,
        redirect: origin || "",
        error: origin ? "HTTP " + status + " → " + origin : "HTTP " + status + "（无 Location）",
      };
    }
    if (status === 405) {

      return { ok: false, base: base, error: "HTTP 405（" + base + " 不接受该请求方法，疑被重定向降级）" };
    }
    if (status === 415 || status === 400) {

      return { ok: false, base: base, error: "HTTP " + status + "（" + base + " 拒绝了请求体格式，检查 Content-Type）" };
    }
    return { ok: false, base: base, error: "HTTP " + status + "（" + base + "）" };
  }

  async _discoverBases() {
    const out = [];
    const seen = {};
    const add = (u) => {
      const b = this._normBase(u);
      if (!b || seen[b]) return;
      seen[b] = 1;
      out.push(b);
    };

    for (let i = 0; i < this.discoveryPages.length; i++) {
      const page = this.discoveryPages[i];
      let res = null;
      try {
        res = await Network.get(page, this._browserHeaders());
      } catch (e) {
        continue;
      }
      if (!res || res.status !== 200 || !res.body) continue;

      const html = String(res.body);
      const hrefs = html.match(/href="https?:\/\/[a-z0-9.\-]+/gi) || [];
      for (let j = 0; j < hrefs.length; j++) {
        const raw = hrefs[j].replace(/^href="/i, "");
        const host = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");

        if (/aizhantj|cloudflare|w3\.org|jquery|google|mwapp|manwala/i.test(host)) continue;
        add(raw);
      }
      if (out.length) {
        this._log("info", "从走失页发现候选域名 " + out.length + " 个");
        break;
      }
    }
    return out;
  }

  async _request(method, path, opts) {
    opts = opts || {};
    const tried = [];
    const errors = [];

    const queue = this._candidateBases().slice();
    const push = (b) => {
      const v = this._normBase(b);
      if (v && queue.indexOf(v) === -1 && tried.indexOf(v) === -1) queue.push(v);
    };

    let guard = 0;
    while (queue.length && guard < 24) {
      guard++;
      const base = queue.shift();
      if (!base || tried.indexOf(base) !== -1) continue;
      tried.push(base);

      const r = await this._tryOnce(method, base, path, opts);
      if (r.ok) {
        this._rememberBase(base);
        return r.res;
      }
      if (r.redirect) push(r.redirect);
      errors.push(r.error);
    }

    let discovered = [];
    try {
      discovered = await this._discoverBases();
    } catch (e) {
      discovered = [];
    }
    for (let i = 0; i < discovered.length; i++) {
      const base = discovered[i];
      if (tried.indexOf(base) !== -1) continue;
      tried.push(base);
      const r = await this._tryOnce(method, base, path, opts);
      if (r.ok) {
        this._rememberBase(base);
        return r.res;
      }
      errors.push(r.error);
    }

    if (errors.length) {
      const last = errors[errors.length - 1];
      throw "请求失败：" + last + "（已尝试 " + tried.length + " 个域名。若站点又换了域名，可在本源的设置里手填当前域名）";
    }
    throw "请求失败：没有可用的站点域名";
  }

  _extractId(c) {
    if (c == null) return "";
    let id = c.id != null && c.id !== "" ? c.id : (c.cid != null && c.cid !== "" ? c.cid : "");
    if ((id === "" || id == null) && c.url) {
      const m = String(c.url).match(/(\d+)/);
      id = m ? m[1] : "";
    }
    return String(id == null ? "" : id);
  }

  _parseComic(c) {
    const tags = String((c && c.tags) || "").split(",").filter((t) => t);
    return new Comic({
      id: this._extractId(c),
      title: String((c && c.title) || "未知标题"),
      subtitle: String((c && c.author) || ""),
      cover: String((c && (c.pic || c.cover || c.image)) || ""),
      tags: tags,
    });
  }

  _opt(options, idx, fallback) {
    if (!options) return fallback;
    const raw = options[idx];
    if (raw === undefined || raw === null || raw === "") return fallback;
    let s = String(raw);
    const dash = s.indexOf("-");
    if (dash > 0) s = s.slice(0, dash);
    else if (dash === 0) return fallback;
    s = s.trim();
    return s === "" ? fallback : s;
  }

  explore = [
    {
      title: this.name,
      type: "singlePageWithMultiPart",
      load: async (page) => {
        const res = await this._request("GET", "/api/home", {
          params: { page: 1, pageSize: 12, type: "", flag: false },
        });
        const data = this._parseBody(res).data || {};

        const sections = [
          ["热门漫画", data.comicList],
          ["最新完整", data.gufengList],
          ["最新更新", data.xuanhuanList],
          ["热门收藏", data.xiaoyuanList],
          ["VIP专区", data.vipList],
        ];

        const result = {};
        for (let i = 0; i < sections.length; i++) {
          const title = sections[i][0];
          const list = sections[i][1];
          if (!list || !list.length) continue;
          const comics = [];
          for (let j = 0; j < list.length; j++) comics.push(this._parseComic(list[j]));
          if (comics.length) result[title] = comics;
        }
        return result;
      },
    },
  ];

  category = {
    title: this.name,
    parts: [
      {
        name: "类型",
        type: "fixed",
        categories: [
          "全部", "热血", "玄幻", "恋爱", "冒险", "古风", "都市", "穿越",
          "奇幻", "搞笑", "少男", "战斗", "重生", "逆袭", "爆笑", "少年",
          "后宫", "系统", "BL", "韩漫", "完整版", "19r", "台版", "其他",
        ],
        itemType: "category",
        categoryParams: [
          "全部", "热血", "玄幻", "恋爱", "冒险", "古风", "都市", "穿越",
          "奇幻", "搞笑", "少男", "战斗", "重生", "逆袭", "爆笑", "少年",
          "后宫", "系统", "BL", "韩漫", "完整版", "19r", "台版", "其他",
        ],
      },
    ],
    enableRankingPage: false,
  };

  categoryComics = {
    load: async (category, param, options, page) => {
      const key = param == null || param === "" ? "全部" : String(param);
      const slug = Object.prototype.hasOwnProperty.call(this.categoryPaths, key) ? this.categoryPaths[key] : "";

      const statusRaw = this._opt(options, 0, "all");
      const status = statusRaw === "all" ? -1 : parseInt(statusRaw, 10);
      const day = parseInt(this._opt(options, 1, "0"), 10);
      const sort = parseInt(this._opt(options, 2, "0"), 10);

      const pageSize = 20;
      const payload = JSON.stringify({
        page: { page: page || 1, pageSize: pageSize },
        category: "comic",
        sort: isNaN(sort) ? 0 : sort,
        comic: {
          status: isNaN(status) ? -1 : status,
          day: isNaN(day) ? 0 : day,
          tag: key === "全部" ? "" : key,
        },
      });

      const res = await this._request("POST", "/api/cate" + slug, { payload: payload });
      const data = this._parseBody(res).data || {};
      const list = data.list || [];

      const total =
        data.total != null && data.total !== ""
          ? data.total
          : (data.pagination && data.pagination.total) || 0;

      const comics = [];
      for (let i = 0; i < list.length; i++) comics.push(this._parseComic(list[i]));

      let maxPage = total > 0 ? Math.ceil(total / pageSize) : (comics.length > 0 ? (page || 1) + 1 : (page || 1));
      if (!isFinite(maxPage) || maxPage < 1) maxPage = 1;

      return { comics: comics, maxPage: maxPage };
    },
    optionList: [
      {
        label: "状态",
        options: ["all-全部", "0-连载中", "1-已完结"],
        notShowWhen: null,
        showWhen: null,
      },
      {
        label: "更新日",
        options: [
          "0-全部", "1-周一", "2-周二", "3-周三", "4-周四",
          "5-周五", "6-周六", "7-周日",
        ],
        notShowWhen: null,
        showWhen: null,
      },
      {

        label: "排序",
        options: ["0-更新", "1-新作", "3-热门"],
        notShowWhen: null,
        showWhen: null,
      },
    ],
  };

  search = {
    load: async (keyword, options, page) => {
      const pageSize = 20;
      const res = await this._request("GET", "/api/search", {
        params: { keyword: keyword, type: "mh", page: page || 1, pageSize: pageSize },
      });
      const data = this._parseBody(res).data || {};
      const list = data.list || [];
      const total = data.total != null ? data.total : (data.pagination && data.pagination.total) || 0;

      const comics = [];
      for (let i = 0; i < list.length; i++) comics.push(this._parseComic(list[i]));

      let maxPage = Math.ceil(total / pageSize);
      if (!isFinite(maxPage) || maxPage < 1) maxPage = 1;
      return { comics: comics, maxPage: maxPage };
    },
  };

  comic = {
    loadInfo: async (id) => {
      const detail = this._parseBody(await this._request("GET", "/api/comic/" + id));
      const data = detail.data || {};

      const first = this._parseBody(
        await this._request("GET", "/api/comic/chapter", {
          params: { comicId: data.id, page: 1, pageSize: 1 },
        })
      );
      const pager = first.pagination || (first.data && first.data.pagination) || {};
      const total = pager.total || 0;

      const chapterRes = this._parseBody(
        await this._request("GET", "/api/comic/chapter", {
          params: { comicId: data.id, page: 1, pageSize: total > 0 ? total : 500 },
        })
      );
      const list = Array.isArray(chapterRes.data)
        ? chapterRes.data
        : (chapterRes.data && chapterRes.data.list) || [];

      const chapters = {};
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || item.id == null || item.id === "") continue;
        chapters["c" + String(item.id)] = String(item.title == null ? "未命名" : item.title);
      }

      const tagList = String(data.tags || "").split(",").filter((t) => t);
      const statusText = data.status == 1 ? "连载中" : "已完结";

      return new ComicDetails({
        title: String(data.title || "未知"),
        subtitle: String(data.author || ""),
        cover: String(data.cover || data.pic || data.image || ""),
        description: String(data.intro || ""),
        tags: {
          "类型": tagList,
          "状态": [statusText],
        },
        chapters: chapters,
        updateTime: data.editTime ? new Date(data.editTime * 1000).toLocaleDateString() : "",
      });
    },

    loadEp: async (comicId, epId) => {

      const realId = String(epId == null ? "" : epId).replace(/^[cnm](?=\d)/, "");
      const api = "/api/comic/image/" + realId;

      const first = this._parseBody(
        await this._request("GET", api, { params: { page: 1, page_size: 25 } })
      );
      const pager = (first.data && first.data.pagination) || {};
      const total = pager.total || 0;
      let images = ((first.data && first.data.images) || []).slice();

      if (total > images.length) {
        try {
          const all = this._parseBody(
            await this._request("GET", api, { params: { page: 1, page_size: total } })
          );
          const allImgs = (all.data && all.data.images) || [];
          if (allImgs.length > images.length) images = allImgs;
        } catch (e) {}
      }

      if (total > images.length) {
        const pageSize = 25;
        const totalPages = Math.ceil(total / pageSize);
        for (let p = 2; p <= totalPages && p <= 40; p++) {
          try {
            const r = this._parseBody(
              await this._request("GET", api, { params: { page: p, page_size: pageSize } })
            );
            const part = (r.data && r.data.images) || [];
            for (let i = 0; i < part.length; i++) images.push(part[i]);
          } catch (e) {
            break;
          }
        }
      }

      const urls = [];
      for (let i = 0; i < images.length; i++) {
        const it = images[i];
        const u = it && (it.url || it.pic || it.image);
        if (u) urls.push(String(u));
      }
      if (!urls.length) {
        throw "这一话没有取到任何图片（站点侧数据为空，不是本源的问题）";
      }
      return { images: urls };
    },

    onImageLoad: (url, comicId, epId) => this._imageConfig(url),
    onThumbnailLoad: (url) => this._imageConfig(url),
  };

  _magicOf(view) {
    if (view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff) return "jpeg";
    if (view[0] === 0x89 && view[1] === 0x50 && view[2] === 0x4e && view[3] === 0x47) return "png";
    if (view[0] === 0x47 && view[1] === 0x49 && view[2] === 0x46) return "gif";
    if (view[0] === 0x52 && view[1] === 0x49 && view[2] === 0x46 && view[3] === 0x46) return "webp";
    if (view[0] === 0x42 && view[1] === 0x4d) return "bmp";
    return "";
  }

  _decryptImage(buffer) {
    try {
      if (!buffer) return buffer;
      const view = new Uint8Array(buffer);
      if (view.length <= 32) return buffer;
      if (this._magicOf(view)) return buffer;

      const iv = buffer.slice(0, 16);
      const ciphertext = buffer.slice(16);
      const key = Convert.encodeUtf8("0B6666A0-BB59-1381-B746-a0E4C9AC").slice(0, 32);
      const plain = Convert.decryptAesCbc(ciphertext, key, iv);
      if (!plain) return buffer;
      return plain;
    } catch (e) {

      this._log("warning", "图片解密失败：" + String(e).slice(0, 120));
      return buffer;
    }
  }

  _imageConfig(url) {
    return {
      url: String(url == null ? "" : url),
      headers: this._imageHeaders(),
      onResponse: (buf) => this._decryptImage(buf),
    };
  }

  onImageLoad(url, comicId, epId) {
    return this._imageConfig(url);
  }

  onThumbnailLoad(url) {
    return this._imageConfig(url);
  }
}
