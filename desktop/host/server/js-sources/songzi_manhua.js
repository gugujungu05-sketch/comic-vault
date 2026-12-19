
const SITE_KEY = "site_mrvqvm41l3anih";
const DEFAULT_BASE = "https://songzimanhua.com";

// 题材标签 id 映射，供 onClickTag 跳转到对应分类（name -> cid）
const SONGZI_TAG_ID = {
  "耽美": "41", "恋爱": "9", "校园": "29", "霸总": "5", "都市": "42", "穿越": "8",
  "古风": "23", "玄幻": "25", "奇幻": "31", "科幻": "22", "灵异": "21", "动作": "54",
  "悬疑": "11", "冒险": "30", "搞笑": "15", "热血": "13", "恐怖": "14", "系统": "148",
  "逆袭": "97", "脑洞": "55", "复仇": "61", "真人": "17", "其它": "27",
};

// 题材列表（来自 categories API，已实测可用）
const SONGZI_GENRES = [
  ["耽美", "41"], ["恋爱", "9"], ["校园", "29"], ["霸总", "5"], ["都市", "42"],
  ["穿越", "8"], ["古风", "23"], ["玄幻", "25"], ["奇幻", "31"], ["科幻", "22"],
  ["灵异", "21"], ["动作", "54"], ["悬疑", "11"], ["冒险", "30"], ["搞笑", "15"],
  ["热血", "13"], ["恐怖", "14"], ["系统", "148"], ["逆袭", "97"], ["脑洞", "55"],
  ["复仇", "61"], ["真人", "17"], ["其它", "27"],
];

class SongziManhua extends ComicSource {
  name = "松子漫画";
  key = "songzi_manhua";
  version = "1.0.0";
  minAppVersion = "1.0.0";
  url = "https://songzimanhua.com";

  // 本站无需登录；保留最小 account 字段以避免解析期歧义
  account = {
    registerWebsite: null,
  };

  // 访问域名（派生 API 基址）。仅在运行期调用，绝不在解析期执行。
  get baseUrl() {
    return this.loadSetting("base_url_custom") || this.loadSetting("base_url") || DEFAULT_BASE;
  }
  get apiBase() {
    let b = this.baseUrl;
    if (b.endsWith("/")) b = b.slice(0, -1);
    return b + "/api/site/";
  }

  async _getJson(endpoint, params) {
    let qs = "site_key=" + SITE_KEY;
    for (const k in params) {
      const v = params[k];
      if (v !== null && v !== undefined && v !== "") {
        qs += "&" + k + "=" + encodeURIComponent(v);
      }
    }
    const url = this.apiBase + endpoint + "?" + qs;
    const res = await Network.get(url, { Referer: this.baseUrl + "/" });
    if (res.status !== 200) {
      throw `Invalid status code: ${res.status}`;
    }
    const json = JSON.parse(res.body);
    if (json.error_code !== 0) {
      throw `API error: ${json.msg || json.error_code}`;
    }
    return json.data;
  }

  _parseComic(c) {
    const cover = c.cover || c.pic || c.image || c.pic_thumb || "";
    return new Comic({
      id: String(c.id),
      title: c.name || "",
      subTitle: c.author || "",
      cover: cover,
      tags: c.tags || [],
      description: c.description || c.content || "",
    });
  }

  // ===== 探索页 =====
  explore = [
    {
      title: "松子漫画",
      type: "multiPartPage",
      load: async () => {
        const sections = [
          { title: "人气榜", sort: "hits" },
          { title: "更新榜", sort: "update" },
          { title: "新作榜", sort: "addtime" },
          { title: "好评榜", sort: "score" },
        ];
        const parts = [];
        for (const s of sections) {
          let data;
          try {
            data = await this._getJson("comic_list", { page: 1, page_size: 20, sort: s.sort });
          } catch (e) {
            // 单分区失败不应炸掉整个探索页
            console.log("松子漫画 探索分区[" + s.title + "]失败: " + e);
            continue;
          }
          parts.push({
            title: s.title,
            comics: (data.data || []).map((c) => this._parseComic(c)),
            viewMore: { page: "category", attributes: { category: s.title, param: "sort:" + s.sort } },
          });
        }
        return parts;
      },
    },
  ];

  // ===== 分类导航 =====
  category = {
    title: "松子漫画",
    parts: [
      {
        name: "题材",
        type: "fixed",
        categories: SONGZI_GENRES.map((g) => g[0]),
        categoryParams: SONGZI_GENRES.map((g) => "cid:" + g[1]),
        itemType: "category",
      },
      {
        name: "状态",
        type: "fixed",
        categories: ["完结"],
        categoryParams: ["end:1"],
        itemType: "category",
      },
      {
        name: "受众",
        type: "fixed",
        categories: ["男频", "女频"],
        categoryParams: ["aud:52", "aud:53"],
        itemType: "category",
      },
    ],
  };

  // ===== 分类漫画列表 =====
  categoryComics = {
    optionList: [
      {
        label: "排序",
        options: [
          "hits-人气",
          "update-更新",
          "addtime-新作",
          "score-评分",
        ],
        default: "hits",
      },
    ],
    load: async (category, param, options, page) => {
      let sort = (options && options[0]) || "hits";
      if (param && param.startsWith("sort:")) sort = param.slice(5);

      const extra = {};
      if (param && param.startsWith("cid:")) extra.cid = param.slice(4);
      else if (param && param.startsWith("end:")) extra.is_end = param.slice(4);
      else if (param && param.startsWith("aud:")) extra.audience = param.slice(4);

      const data = await this._getJson(
        "comic_list",
        Object.assign({ page: page, page_size: 30, sort: sort }, extra)
      );
      return {
        comics: (data.data || []).map((c) => this._parseComic(c)),
        maxPage: data.last_page || 1,
      };
    },
  };

  // ===== 搜索 =====
  search = {
    optionList: [
      {
        label: "排序",
        options: [
          "hits-人气",
          "update-更新",
          "addtime-新作",
          "score-评分",
        ],
        default: "hits",
      },
    ],
    load: async (keyword, options, page) => {
      const sort = (options && options[0]) || "hits";
      const data = await this._getJson("comic_list", {
        page: page,
        page_size: 30,
        sort: sort,
        keyword: keyword,
      });
      return {
        comics: (data.data || []).map((c) => this._parseComic(c)),
        maxPage: data.last_page || 1,
      };
    },
  };

  // ===== 单本漫画 =====
  comic = {
    loadInfo: async (id) => {
      const data = await this._getJson("comic_info", { id: id, allow_locked: 1 });

      // 章节已按话号升序返回；再做一次按 xid 数值升序的防御性排序（非数值放末尾保序）
      const chs = data.chapters || [];
      const withNum = [];
      const without = [];
      for (const c of chs) {
        if (c.xid !== undefined && c.xid !== null && /^\d+$/.test(String(c.xid))) {
          withNum.push(c);
        } else {
          without.push(c);
        }
      }
      withNum.sort((a, b) => Number(a.xid) - Number(b.xid));
      const ordered = withNum.concat(without);

      // ⚠️ chapters 契约是扁平 Map<string,string>（见 _venera_.js）：{ 章节key: 标题 }，
      //    不是两层嵌套、也不要用 JS Map 实例。纯数字字符串 key 会被 JS 引擎按数值重排，
      //    破坏阅读顺序 → 加非数字前缀 "c"，loadEp 里剥掉前缀再请求接口。
      const chapters = {};
      for (const c of ordered) {
        chapters["c" + c.id] = c.name || "";
      }

      // ⚠️ tags 契约是 Map<string,string[]>（对象：分类名 -> 字符串数组），绝不能是 List！
      //    传数组会触发真机 `type 'List<dynamic>' is not a subtype of type 'Map<dynamic, dynamic>'`
      //    （本源 v1.0.0 / v1.0.1 的章节加载失败根因就是这里）。
      const tags = {};
      if (Array.isArray(data.tags) && data.tags.length) tags["标签"] = data.tags.slice();
      if (data.status) tags["状态"] = [data.status];
      if (data.author) tags["作者"] = [data.author];

      return new ComicDetails({
        title: data.name || "",
        subtitle: (data.author || "") + (data.status ? " · " + data.status : ""),
        cover: data.cover || data.pic || "",
        description: data.description || data.content || "",
        tags: tags,
        chapters: chapters,
      });
    },

    loadEp: async (comicId, epId) => {
      // 章节 key 在 loadInfo 里加了 "c" 前缀（防纯数字 key 被 JS 引擎重排），这里剥掉
      let chapterId = String(epId);
      if (chapterId.charAt(0) === "c") chapterId = chapterId.slice(1);
      const data = await this._getJson("chapter_pics", { id: chapterId });
      const images = [];
      for (const u of data.images || []) {
        let url = u;
        if (!url.startsWith("http")) {
          url = "https:" + (url.startsWith("//") ? url : "//" + url);
        }
        images.push(url);
      }
      return { images: images };
    },

    onImageLoad: (url, comicId, epId) => {
      return { headers: { Referer: this.baseUrl + "/" } };
    },
    onThumbnailLoad: (url) => {
      return { headers: { Referer: this.baseUrl + "/" } };
    },

    onClickTag: (namespace, tag) => {
      if (SONGZI_TAG_ID[tag]) {
        return { page: "category", attributes: { category: tag, param: "cid:" + SONGZI_TAG_ID[tag] } };
      }
      return { page: "search", keyword: tag };
    },

    link: {
      domains: ["songzimanhua.com"],
      linkToId: (url) => {
        const m = url.match(/\/book\/(\d+)\//);
        return m ? m[1] : null;
      },
    },
  };

  // ===== 设置 =====
  settings = {
    base_url: {
      title: "访问域名",
      type: "select",
      options: [
        { value: "https://songzimanhua.com", text: "songzimanhua.com（主站）" },
      ],
      default: "https://songzimanhua.com",
    },
    base_url_custom: {
      title: "自定义域名（站点换域名时改这里）",
      type: "input",
      validator: null,
      default: "",
    },
  };
}
