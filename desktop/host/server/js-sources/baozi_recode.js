const GK_POW_PREFIX = "gatekeeper-pow-v1:";

const GK_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const GK_W = new Int32Array(64);
const GK_H = new Int32Array(8);

function gkSha256(buf, len, out) {
  const bitLen = len * 8;
  buf[len] = 0x80;
  let padEnd = len + 1;
  while (padEnd % 64 !== 56) buf[padEnd++] = 0;
  buf[padEnd++] = 0;
  buf[padEnd++] = 0;
  buf[padEnd++] = 0;
  buf[padEnd++] = 0;
  buf[padEnd++] = (bitLen >>> 24) & 0xff;
  buf[padEnd++] = (bitLen >>> 16) & 0xff;
  buf[padEnd++] = (bitLen >>> 8) & 0xff;
  buf[padEnd++] = bitLen & 0xff;

  GK_H[0] = 0x6a09e667; GK_H[1] = 0xbb67ae85; GK_H[2] = 0x3c6ef372; GK_H[3] = 0xa54ff53a;
  GK_H[4] = 0x510e527f; GK_H[5] = 0x9b05688c; GK_H[6] = 0x1f83d9ab; GK_H[7] = 0x5be0cd19;

  for (let off = 0; off < padEnd; off += 64) {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      GK_W[i] = (buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3];
    }
    for (let i = 16; i < 64; i++) {
      const w15 = GK_W[i - 15];
      const w2 = GK_W[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      GK_W[i] = (GK_W[i - 16] + s0 + GK_W[i - 7] + s1) | 0;
    }
    let a = GK_H[0], b = GK_H[1], c = GK_H[2], d = GK_H[3];
    let e = GK_H[4], f = GK_H[5], g = GK_H[6], h = GK_H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + GK_K[i] + GK_W[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    GK_H[0] = (GK_H[0] + a) | 0;
    GK_H[1] = (GK_H[1] + b) | 0;
    GK_H[2] = (GK_H[2] + c) | 0;
    GK_H[3] = (GK_H[3] + d) | 0;
    GK_H[4] = (GK_H[4] + e) | 0;
    GK_H[5] = (GK_H[5] + f) | 0;
    GK_H[6] = (GK_H[6] + g) | 0;
    GK_H[7] = (GK_H[7] + h) | 0;
  }
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (GK_H[i] >>> 24) & 0xff;
    out[i * 4 + 1] = (GK_H[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (GK_H[i] >>> 8) & 0xff;
    out[i * 4 + 3] = GK_H[i] & 0xff;
  }
}

function gkLeadingZeroBits(out) {
  let z = 0;
  for (let i = 0; i < 32; i++) {
    const b = out[i];
    if (b === 0) {
      z += 8;
      continue;
    }
    if (b < 0x02) return z + 7;
    if (b < 0x04) return z + 6;
    if (b < 0x08) return z + 5;
    if (b < 0x10) return z + 4;
    if (b < 0x20) return z + 3;
    if (b < 0x40) return z + 2;
    if (b < 0x80) return z + 1;
    return z;
  }
  return z;
}

function gkSolvePow(challengeId, bits, maxAttempts) {
  const limit = maxAttempts || 3000000;
  const prefix = GK_POW_PREFIX + challengeId + ":";
  const buf = new Uint8Array(prefix.length + 24 + 72);
  for (let i = 0; i < prefix.length; i++) buf[i] = prefix.charCodeAt(i) & 0xff;
  const out = new Uint8Array(32);
  for (let n = 0; n < limit; n++) {
    const s = "" + n;
    let p = prefix.length;
    for (let i = 0; i < s.length; i++) buf[p++] = s.charCodeAt(i) & 0xff;
    gkSha256(buf, p, out);
    if (gkLeadingZeroBits(out) >= bits) return s;
  }
  return null;
}

class BaoziRecode extends ComicSource {
  name = "包子漫画（重制版）";

  key = "baozi_recode";

  version = "1.2.2";

  minAppVersion = "1.0.0";

  url = null;

  settings = {
    language: {
      title: "简繁切换",
      type: "select",
      options: [
        { value: "cn", text: "简体" },
        { value: "tw", text: "繁體" },
      ],
      default: "cn",
    },

    domain_pick: {
      title: "主域名",
      type: "select",
      options: [
        { value: "dinnerku.com", text: "dinnerku.com（默认，未上 gatekeeper，启动最快）" },
        { value: "bzmgcn.com", text: "bzmgcn.com（被 gatekeeper 拦截，源会自动解题通过）" },
        { value: "webmota.com", text: "webmota.com" },
        { value: "kukuc.co", text: "kukuc.co" },
        { value: "twmanga.com", text: "twmanga.com" },
        { value: "baozimhcn.com", text: "baozimhcn.com（被 gatekeeper 拦截，源会自动解题通过）" },
      ],
      default: "dinnerku.com",
    },
    domain_custom: {
      title: "自定义主域名（留空用上面的下拉；站点换域名时只改这里）",
      type: "input",
      validator: null,
      default: "",
    },
    img_mode: {
      title: "图片模式",
      type: "select",
      options: [
        { value: "origin", text: "原图（站点直链，最清晰）" },
        { value: "w640", text: "省流 640p（走 as 图床，体积约 1/18）" },
      ],
      default: "origin",
    },

    cdn_pick: {
      title: "省流图床（仅「省流 640p」模式生效）",
      type: "select",
      options: [
        { value: "static-tw.bzmgcn.com", text: "static-tw.bzmgcn.com（默认；仅原图，忽略 640p）" },
        { value: "as.baozimh.com", text: "as.baozimh.com（支持 640p）" },
        { value: "as2.baozimh.com", text: "as2.baozimh.com（支持 640p）" },
        { value: "static-tw.baozimh.com", text: "static-tw.baozimh.com（仅原图，忽略 640p）" },
      ],
      default: "static-tw.bzmgcn.com",
    },
  };

  static defaultDomain = "dinnerku.com";

  static defaultImageHost = "static-tw.bzmgcn.com";

  static deadImageHosts = [
    "s1.baozicdn.com",
    "s.baozicdn.com",
    "as-rsa1-usla.baozicdn.com",
    "ascn-a3.bzcdn.net",
    "asgb-a3.bzcdn.net",
  ];

  static gateStamp = {};

  get lang() {
    return this.loadSetting("language") || this.settings.language.default;
  }

  get domain() {
    let custom = "";
    try {
      custom = (this.loadSetting("domain_custom") || "").trim();
    } catch (e) {
      custom = "";
    }
    custom = custom.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
    if (custom && custom.indexOf(".") > 0) return custom;
    return this.loadSetting("domain_pick") || BaoziRecode.defaultDomain;
  }

  get baseUrl() {
    return `https://${this.lang}.${this.domain}`;
  }

  get imageHost() {
    let host = this.loadSetting("cdn_pick") || "";
    if (!host || BaoziRecode.deadImageHosts.indexOf(host) >= 0) {
      host = BaoziRecode.defaultImageHost;
    }
    return host;
  }

  get coverHost() {
    let domain = this.domain;
    const staticDomains = ["bzmgcn.com", "baozimhcn.com"];
    if (staticDomains.indexOf(domain) >= 0) return `static-tw.${domain}`;
    return "static-tw.bzmgcn.com";
  }

  _log(msg) {
    try {
      console.log(`[包子] ${msg}`);
    } catch (e) {

    }
  }

  _headerValue(headers, name) {
    if (!headers) return "";
    const target = String(name).toLowerCase();
    for (const key in headers) {
      if (String(key).toLowerCase() === target) {
        const value = headers[key];
        return Array.isArray(value) ? value[0] || "" : value || "";
      }
    }
    return "";
  }

  _absoluteUrl(url, base) {
    if (!url) return "";
    const origin = base || this.baseUrl;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.charAt(0) === "/") {
      const m = origin.match(/^https?:\/\/[^/]+/i);
      return (m ? m[0] : origin) + url;
    }
    if (url.indexOf("//") === 0) return "https:" + url;
    return origin.replace(/\/$/, "") + "/" + url;
  }

  _normalizeCover(url) {
    if (!url) return url;
    return url.replace(/^https:\/\/static-tw\.[^/]+/, `https://${this.coverHost}`);
  }

  _isGateChallenge(res) {
    if (!res) return false;
    if (res.status !== 403 && res.status !== 401 && res.status !== 429) return false;
    const body = res.body ? String(res.body) : "";
    if (body.indexOf("challenge_required") < 0 && body.indexOf("__gatekeeper_challenge") < 0) {
      return false;
    }
    return true;
  }

  _assertNotCloudflare(res) {
    const v = this._headerValue(res && res.headers, "cf-mitigated");
    if (v && String(v).toLowerCase().indexOf("challenge") >= 0) {
      throw `CloudflareException: ${this.baseUrl}/`;
    }
  }

  _parseGateConfig(html) {
    const text = String(html || "");
    const pick = (key) => {
      const m = text.match(new RegExp(key + '\\s*:\\s*"([^"]+)"'));
      return m ? m[1] : "";
    };
    const bitsMatch = text.match(/difficultyBits\s*:\s*(\d+)/);
    return {
      challengeId: pick("challengeId"),
      ticket: pick("ticket"),
      verifyUrl: pick("verifyUrl") || "/__gatekeeper_challenge/verify",
      difficultyBits: bitsMatch ? parseInt(bitsMatch[1], 10) : 16,
    };
  }

  async _gatePass(origin) {
    let res = await Network.get(origin + "/");
    if (!this._isGateChallenge(res)) return res.status < 400;

    let json = null;
    try {
      json = JSON.parse(String(res.body));
    } catch (e) {
      return false;
    }
    const challengeUrl = this._absoluteUrl(
      json.challenge_url || "/__gatekeeper_challenge/start?return=%2F",
      origin + "/"
    );

    const page = await Network.get(challengeUrl);
    if (page.status !== 200) return false;

    const cfg = this._parseGateConfig(page.body);
    if (!cfg.challengeId) {
      this._log(`挑战页解析失败（缺 challengeId）：${challengeUrl}`);
      return false;
    }

    const t0 = Date.now();
    const nonce = gkSolvePow(cfg.challengeId, cfg.difficultyBits);
    if (nonce === null) {
      this._log(`PoW 求解失败（difficulty=${cfg.difficultyBits}，已达尝试上限）`);
      return false;
    }

    const payload = JSON.stringify({
      challenge_id: cfg.challengeId,
      ticket: cfg.ticket,
      nonce: nonce,
    });
    const verifyUrl = this._absoluteUrl(cfg.verifyUrl, origin + "/");

    const vr = await Network.post(
      verifyUrl,
      {
        "content-type": "application/json",
        origin: origin,
        referer: challengeUrl,
      },
      Convert.encodeUtf8(payload)
    );
    BaoziRecode.gateStamp[origin] = Date.now();
    this._log(
      `gatekeeper 已提交 ${origin} nonce=${nonce} 耗时=${Date.now() - t0}ms ` +
        `verify=${vr.status}${vr.status !== 200 ? " body=" + String(vr.body).slice(0, 120) : ""}`
    );
    return vr.status === 200;
  }

  _httpError(url, status) {
    return `包子漫画站点返回 HTTP ${status}（地址：${url}）。可能是站点临时异常，或该域名的反爬策略有变。`;
  }

  async _httpGet(url, headers) {
    let current = url;
    for (let hop = 0; hop < 6; hop++) {
      let res;
      try {
        res = await Network.get(current, headers);
      } catch (e) {
        throw `网络请求失败：${current}\n${String(e).slice(0, 200)}`;
      }
      this._assertNotCloudflare(res);

      if (this._isGateChallenge(res)) {
        const origin = (current.match(/^https?:\/\/[^/]+/i) || [current])[0];
        const ok = await this._gatePass(origin);
        if (!ok) {
          throw (
            `包子漫画的人机验证（gatekeeper）未能通过：${origin}\n` +
            `可以在设置里把「主域名」换成别的镜像域名再试（本站有多个同构镜像）。`
          );
        }
        res = await Network.get(current, headers);
        this._assertNotCloudflare(res);
        if (this._isGateChallenge(res)) {
          throw `人机验证已提交但请求仍被拦截（${origin}）。请稍后重试，或在设置里换一个主域名。`;
        }
      }

      const loc = this._headerValue(res.headers, "location");
      if (res.status >= 300 && res.status < 400 && loc) {
        current = this._absoluteUrl(loc, current);
        continue;
      }
      return res;
    }
    throw `重定向次数过多：${url}`;
  }

  async _httpPost(url, headers, data) {
    let current = url;
    for (let hop = 0; hop < 4; hop++) {
      let res;
      try {
        res = await Network.post(current, headers, data);
      } catch (e) {
        throw `网络请求失败：${current}\n${String(e).slice(0, 200)}`;
      }
      this._assertNotCloudflare(res);

      if (this._isGateChallenge(res)) {
        const origin = (current.match(/^https?:\/\/[^/]+/i) || [current])[0];
        const ok = await this._gatePass(origin);
        if (!ok) throw `包子漫画的人机验证（gatekeeper）未能通过：${origin}`;
        res = await Network.post(current, headers, data);
        this._assertNotCloudflare(res);
        if (this._isGateChallenge(res)) {
          throw `人机验证已提交但请求仍被拦截（${origin}）。请稍后重试。`;
        }
      }

      const loc = this._headerValue(res.headers, "location");
      if (res.status >= 300 && res.status < 400 && loc) {
        current = this._absoluteUrl(loc, current);
        continue;
      }
      return res;
    }
    throw `重定向次数过多：${url}`;
  }

  async _getPage(url, headers, what) {
    const res = await this._httpGet(url, headers);
    if (res.status !== 200) {
      throw `${what || "页面"}加载失败：${this._httpError(url, res.status)}`;
    }
    return res;
  }

  parseComic(e) {
    let url = e.querySelector("a").attributes["href"];
    let id = url.split("/").pop();
    let title = e.querySelector("h3").text.trim();
    let coverNode = e.querySelector("a > amp-img") || e.querySelector("amp-img") || e.querySelector("img");
    let cover = coverNode ? this._normalizeCover(coverNode.attributes["src"] || coverNode.attributes["data-src"]) : "";
    let tags = e.querySelectorAll("div.tabs > span").map((e) => e.text.trim());
    let descNode = e.querySelector("small");
    let description = descNode ? descNode.text.trim() : "";
    return {
      id: id,
      title: title,
      cover: cover,
      tags: tags,
      description: description,
    };
  }

  parseJsonComic(e) {
    return {
      id: e.comic_id,
      title: e.name,

      subtitle: e.author,
      cover: `https://${this.coverHost}/cover/${e.topic_img}?w=285&h=375&q=100`,
      tags: e.type_names,
    };
  }

  account = {
    login: async (account, pwd) => {
      let res = await Network.post(
        `${this.baseUrl}/api/bui/signin`,
        {
          "content-type":
            "multipart/form-data; boundary=----WebKitFormBoundaryFUNUxpOwyUaDop8s",
        },
        "------WebKitFormBoundaryFUNUxpOwyUaDop8s\r\nContent-Disposition: form-data; name=\"username\"\r\n\r\n" +
          account +
          "\r\n------WebKitFormBoundaryFUNUxpOwyUaDop8s\r\nContent-Disposition: form-data; name=\"password\"\r\n\r\n" +
          pwd +
          "\r\n------WebKitFormBoundaryFUNUxpOwyUaDop8s--\r\n"
      );
      if (res.status !== 200) {
        throw "登录失败：HTTP " + res.status;
      }
      let json = JSON.parse(res.body);
      let token = json.data;
      Network.setCookies(this.baseUrl, [
        new Cookie({
          name: "TSID",
          value: token,
          domain: this.domain,
        }),
      ]);
      return "ok";
    },

    logout: function () {
      Network.deleteCookies(this.domain);
    },

    registerWebsite: "https://cn.bzmgcn.com/user/signup",
  };

  explore = [
    {
      title: "包子漫画（重制版）",
      type: "singlePageWithMultiPart",

      load: async () => {
        const res = await this._getPage(this.baseUrl + "/", null, "首页");
        let document = new HtmlDocument(res.body);
        let parts = document.querySelectorAll("div.index-recommend-items");
        let result = {};

        const pickTitle = (part) => {
          const node =
            part.querySelector("h2.catalog-title") ||
            part.querySelector(".catalog-title") ||
            part.querySelector("div.catalog-title");
          return node ? String(node.text).trim() : "";
        };
        for (let part of parts) {
          let title = pickTitle(part);
          let comics = part
            .querySelectorAll("div.comics-card")
            .map((e) => this.parseComic(e))
            .filter((e) => e && e.id);
          if (comics.length === 0) continue;
          if (!title) title = "推荐";
          if (result[title]) title = `${title}（${Object.keys(result).length + 1}）`;
          result[title] = comics;
        }
        if (Object.keys(result).length === 0) {
          throw "首页没有解析出任何分区：站点页面结构可能又变了，请把这份日志反馈给源作者。";
        }
        return result;
      },
    },
  ];

  category = {
    title: "包子漫画（重制版）",
    parts: [
      {
        name: "类型",
        type: "fixed",
        categories: [
          "全部",
          "恋爱",
          "纯爱",
          "古风",
          "异能",
          "悬疑",
          "剧情",
          "科幻",
          "奇幻",
          "玄幻",
          "穿越",
          "冒险",
          "推理",
          "武侠",
          "格斗",
          "战争",
          "热血",
          "搞笑",
          "大女主",
          "都市",
          "总裁",
          "后宫",
          "日常",
          "韩漫",
          "少年",
          "其它",
        ],

        itemType: "category",

        categoryParams: [
          "all",
          "lianai",
          "chunai",
          "gufeng",
          "yineng",
          "xuanyi",
          "juqing",
          "kehuan",
          "qihuan",
          "xuanhuan",
          "chuanyue",
          "mouxian",
          "tuili",
          "wuxia",
          "gedou",
          "zhanzheng",
          "rexie",
          "gaoxiao",
          "danuzhu",
          "dushi",
          "zongcai",
          "hougong",
          "richang",
          "hanman",
          "shaonian",
          "qita",
        ],
      },
    ],
    enableRankingPage: false,
  };

  static categorySlugs = {
    全部: "all",
    恋爱: "lianai",
    纯爱: "chunai",
    古风: "gufeng",
    异能: "yineng",
    悬疑: "xuanyi",
    剧情: "juqing",
    科幻: "kehuan",
    奇幻: "qihuan",
    玄幻: "xuanhuan",
    穿越: "chuanyue",
    冒险: "mouxian",
    推理: "tuili",
    武侠: "wuxia",
    格斗: "gedou",
    战争: "zhanzheng",
    热血: "rexie",
    搞笑: "gaoxiao",
    大女主: "danuzhu",
    都市: "dushi",
    总裁: "zongcai",
    后宫: "hougong",
    日常: "richang",
    韩漫: "hanman",
    少年: "shaonian",
    其他: "qita",
    其它: "qita",
  };

  categoryComics = {
    load: async (category, param, options, page) => {

      let slug = param != null ? String(param).trim() : "";
      if (!slug) slug = BaoziRecode.categorySlugs[category] || "all";
      const region = options && options[0] ? options[0] : "all";
      const state = options && options[1] ? options[1] : "all";
      const url =
        `${this.baseUrl}/api/bzmhq/amp_comic_list?type=${slug}&region=${region}&state=${state}` +
        `&filter=%2a&page=${page}&limit=36&language=${this.lang}` +
        `&__amp_source_origin=${encodeURIComponent(this.baseUrl)}`;
      const res = await this._getPage(url, null, "分类列表");
      let json;
      try {
        json = JSON.parse(res.body);
      } catch (e) {
        throw "分类接口返回的不是 JSON：站点可能改了接口或又一次弹了人机验证。";
      }
      let comics = (json.items || []).map((e) => this.parseJsonComic(e));
      return {
        comics: comics,
        maxPage: json.next ? page + 1 : page,
      };
    },

    optionList: [
      {
        label: "地区",
        options: ["all-全部", "cn-国漫", "jp-日本", "kr-韩国", "en-欧美"],
        notShowWhen: null,
        showWhen: null,
      },
      {
        label: "状态",
        options: ["all-全部", "serial-连载中", "pub-已完结"],
        notShowWhen: null,
        showWhen: null,
      },
    ],
  };

  search = {
    load: async (keyword, options, page) => {

      const url = `${this.baseUrl}/search?q=${encodeURIComponent(keyword)}`;
      const res = await this._getPage(url, null, "搜索");
      let document = new HtmlDocument(res.body);
      let comics = document
        .querySelectorAll("div.comics-card")
        .map((e) => this.parseComic(e))
        .filter((e) => e && e.id);
      return {
        comics: comics,
        maxPage: 1,
      };
    },

    optionList: [],
  };

  favorites = {
    multiFolder: false,
    addOrDelFavorite: async (comicId, folderId, isAdding) => {
      const op = isAdding ? "set_bookmark" : "del_bookmark";
      const res = await this._httpPost(
        `${this.baseUrl}/user/operation_v2?op=${op}&comic_id=${comicId}&chapter_slot=0`,
        null,
        null
      );
      if (!res.status || res.status >= 400) {
        throw "收藏操作失败：HTTP " + res.status;
      }
      return "ok";
    },
    loadFolders: null,
    loadComics: async (page, folder) => {
      const res = await this._getPage(`${this.baseUrl}/user/my_bookshelf`, null, "书架");
      let document = new HtmlDocument(res.body);
      function parseComic(e) {
        let aNode = e.querySelector("h4 > a");
        let title = aNode ? aNode.text.trim() : "";
        let url = aNode ? aNode.attributes["href"] || "" : "";
        let id = url.split("/").pop();
        let infoUl = e.querySelector("div.info > ul");
        let author = "";
        let description = "";
        if (infoUl && infoUl.children && infoUl.children.length > 1) {
          const t = infoUl.children[1].text || "";
          author = t.split("：").length > 1 ? t.split("：")[1].trim() : t.trim();
        }
        if (infoUl && infoUl.children && infoUl.children.length > 4) {
          const node = infoUl.children[4];
          description = node.children && node.children[0] ? node.children[0].text.trim() : node.text.trim();
        }
        let img = e.querySelector("amp-img") || e.querySelector("img");
        return {
          id: id,
          title: title,
          subtitle: author,
          description: description,
          cover: this._normalizeCover(img ? img.attributes["src"] || img.attributes["data-src"] : ""),
        };
      }
      let comics = document
        .querySelectorAll("div.bookshelf-items")
        .map((e) => parseComic(e))
        .filter((e) => e && e.id);
      return {
        comics: comics,
        maxPage: 1,
      };
    },
  };

  comic = {
    loadInfo: async (id) => {

      const res = await this._getPage(`${this.baseUrl}/comic/${id}`, null, "详情页");
      let document = new HtmlDocument(res.body);

      const pickText = (sel) => {
        const n = document.querySelector(sel);
        return n ? n.text.trim() : "";
      };

      let title = pickText("h1.comics-detail__title");
      if (!title) throw "详情页解析失败：没有取到标题（站点结构可能变了）。";

      let coverNode =
        document.querySelector("div.l-content > div > div > amp-img") ||
        document.querySelector("h1.comics-detail__title") ||
        document.querySelector("amp-img");
      let cover = "";
      if (coverNode) {
        const cv = coverNode.attributes ? coverNode.attributes["src"] || coverNode.attributes["data-src"] : "";
        cover = this._normalizeCover(cv);
      }

      let author = pickText("h2.comics-detail__author");
      let tags = document
        .querySelectorAll("div.tag-list > span")
        .map((e) => e.text.trim())
        .filter((e) => e !== "");
      let description = pickText("p.comics-detail__desc");

      const chapters = new Map();
      const collect = (containerSel) => {
        const containers = document.querySelectorAll(containerSel);
        for (let c of containers) {
          for (let a of c.querySelectorAll("a")) {
            const href = a.attributes["href"] || "";
            const m = href.match(/section_slot=(\d+).*?chapter_slot=(\d+)/);
            if (!m) continue;
            const span = a.querySelector("span");
            const label = span ? span.text.trim() : "";
            if (!label) continue;
            const key = `${m[1]}_${m[2]}`;
            if (!chapters.has(key)) chapters.set(key, label);
          }
        }
      };
      collect("div#chapter-items > div.comics-chapters");
      collect("div#chapters_other_list > div.comics-chapters");

      if (chapters.size === 0) {

        for (let a of document.querySelectorAll("a")) {
          const href = (a.attributes && a.attributes["href"]) || "";
          const m = href.match(/section_slot=(\d+).*?chapter_slot=(\d+)/);
          if (!m) continue;
          const span = a.querySelector("span");
          const label = span ? span.text.trim() : "";
          const key = `${m[1]}_${m[2]}`;
          if (label && !chapters.has(key)) chapters.set(key, label);
        }
      }
      if (chapters.size === 0) {
        throw "详情页没有解析出任何章节：站点结构可能变了，请反馈日志。";
      }

      const sorted = Array.from(chapters.entries()).sort((a, b) => {
        const pa = a[0].split("_").map(Number);
        const pb = b[0].split("_").map(Number);
        if (pa[0] !== pb[0]) return pa[0] - pb[0];
        return pa[1] - pb[1];
      });
      let maxChapter = 0;
      for (const entry of sorted) {
        const n = Number(entry[0].split("_")[1]);
        if (n > maxChapter) maxChapter = n;
      }
      const chaptersAsc = new Map();
      for (const entry of sorted) chaptersAsc.set(entry[0], entry[1]);

      let updateTime = pickText("div.supporting-text > div > span > em")
        .replace("(", "")
        .replace(")", "");
      if (!updateTime) {

        const last = sorted.length ? sorted[sorted.length - 1] : null;
        updateTime = last ? last[1] : "暂无更新信息";
      }
      let updateDate = updateTime
        .replace(/年/g, "-")
        .replace(/月/g, "-")
        .replace(/日/g, "");

      let recommend = [];
      for (let c of document.querySelectorAll("div.recommend--item")) {
        if (c.querySelectorAll("div.tag-comic").length > 0) {
          let tNode = c.querySelector("span");
          let img = c.querySelector("amp-img") || c.querySelector("img");
          let a = c.querySelector("a");
          if (!a) continue;
          let url = a.attributes["href"] || "";
          let id = url.split("/").pop();
          recommend.push({
            id: id,
            title: tNode ? tNode.text.trim() : "",
            cover: this._normalizeCover(img ? img.attributes["src"] || img.attributes["data-src"] : ""),
          });
        }
      }

      this._log(`详情 ${id}：章节 ${chaptersAsc.size} 条（最大话号 ${maxChapter}）`);

      return new ComicDetails({
        title: title,
        cover: cover,
        description: description,
        tags: {
          作者: author ? [author] : [],
          标签: tags,
        },
        chapters: chaptersAsc,
        recommend: recommend,
        updateTime: updateDate,
      });
    },

    loadEp: async (comicId, epId) => {

      let sec = "0";
      let slot = String(epId == null ? "0" : epId);
      const parts = slot.split("_");
      if (parts.length === 2) {
        sec = parts[0];
        slot = parts[1];
      }
      const base = `${this.baseUrl}/comic/chapter/${comicId}`;
      let currentUrl = `${base}/${sec}_${slot}.html`;

      const images = [];
      const seen = {};
      const visited = {};
      let totalPages = 1;

      for (let pageIndex = 0; pageIndex < 40; pageIndex++) {
        if (visited[currentUrl]) break;
        visited[currentUrl] = true;

        const res = await this._getPage(currentUrl, null, "章节页");
        const doc = new HtmlDocument(res.body);

        if (pageIndex === 0) {
          const tNode = doc.querySelector("title");
          const t = tNode ? tNode.text : "";
          const m = t.match(/\((\d+)\s*\/\s*(\d+)\)/);
          if (m) totalPages = parseInt(m[2], 10);
        }

        let nodes = doc.querySelectorAll("ul.comic-contain amp-img");
        if (nodes.length === 0) nodes = doc.querySelectorAll(".comic-contain amp-img");
        if (nodes.length === 0) nodes = doc.querySelectorAll("amp-img[data-src]");
        if (nodes.length === 0) nodes = doc.querySelectorAll("img[data-src]");

        for (let node of nodes) {
          const raw = (node.attributes && (node.attributes["data-src"] || node.attributes["src"])) || "";
          if (!raw) continue;
          if (/^data:/i.test(raw)) continue;
          let url = this._absoluteUrl(raw, currentUrl);
          if (seen[url]) continue;
          seen[url] = true;
          images.push(this._applyImageMode(url));
        }

        if (pageIndex + 1 >= totalPages) break;

        let next = "";
        for (let a of doc.querySelectorAll("a")) {
          const txt = a.text ? a.text.trim() : "";
          if (!txt || txt.indexOf("下一页") < 0) continue;
          const href = a.attributes && a.attributes["href"];
          if (!href) continue;
          next = this._absoluteUrl(String(href).split("#")[0], currentUrl);
          break;
        }
        if (!next) {

          next = `${base}/${sec}_${slot}_${pageIndex + 2}.html`;
          this._log(`第 ${pageIndex + 1} 页没给「下一页」链接，按站点分页规则尝试 ${next}`);
        }
        if (!next || next === currentUrl) break;
        currentUrl = next;
      }

      if (images.length === 0) {
        throw (
          "这一话没有解析到任何图片。可能原因：① 章节页结构变了；" +
          "② 该话站点本身没有图（可在网页上确认）；③ 人机验证未通过导致返回的是验证页。"
        );
      }
      return { images: images };
    },

    onImageLoad: (url, comicId, epId) => ({ headers: this._imageHeaders(this.baseUrl + "/") }),
    onThumbnailLoad: (url) => ({ headers: this._imageHeaders(this.baseUrl + "/") }),
  };

  _applyImageMode(url) {
    let mode = "origin";
    try {
      mode = this.loadSetting("img_mode") || "origin";
    } catch (e) {
      mode = "origin";
    }
    if (mode !== "w640") return url;
    const host = this.imageHost;
    const m = url.match(/^(https?:\/\/)([^/\s:]+)(:\d+)?(\/.*)$/);
    if (!m) return url;

    const quality = host.indexOf("static-tw") === 0 ? "" : "/w640";
    return `${m[1]}${host}${m[3] || ""}${quality}${m[4]}`;
  }

  _imageHeaders(referer) {
    return {
      Referer: referer,
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",

      Accept: "image/webp,image/png,image/jpeg,image/gif,image/bmp",
    };
  }

  onImageLoad(url, comicId, epId) {

    return { headers: this._imageHeaders(this.baseUrl + "/") };
  }

  onThumbnailLoad(url) {
    return { headers: this._imageHeaders(this.baseUrl + "/") };
  }
}
