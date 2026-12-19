class ComicWalker extends ComicSource {
  name = "カドコミ";
  key = "comic_walker";
  version = "1.0.2";
  minAppVersion = "1.6.0";
  url =
    "https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/comic_walker.js";

  api_key = "ytBrdQ2ZYdRQguqEusVLxQVUgakNnVht";

  api_base = "https://mobileapp.comic-walker.com";
 
  buildFloor = "1.7.0";

  
  latestVersion = "1.7.0";

  
  tokenPaths = ["/v1//users", "/v1/users"];

  _tokenPromise = null;

  get headers() {
    const headers = {
      "X-API-Environment-Key": this.api_key,
      "User-Agent": `BookWalkerApp/${this.latestVersion} (Android 13)`,
      "Host": "mobileapp.comic-walker.com",
      "Content-Type": "application/json",
    };
    const token = this.loadData("token");
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return headers;
  }

  
  get imageHeaders() {
    return {
      "X-API-Environment-Key": this.api_key,
      "User-Agent": `BookWalkerApp/${this.latestVersion} (Android 13)`,
    };
  }

  _cmpVer(a, b) {
    const pa = String(a).split(".");
    const pb = String(b).split(".");
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
      const x = parseInt(pa[i]) || 0;
      const y = parseInt(pb[i]) || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }

  _nextVer(v) {
    const p = String(v).split(".");
    const major = parseInt(p[0]) || 1;
    const minor = parseInt(p[1]) || 0;
    return `${major}.${minor + 1}.0`;
  }

  _applyVersion(v) {
    if (!v) return;
    let next = String(v);
    if (this._cmpVer(next, this.buildFloor) < 0) {
      next = this.buildFloor;
    }
    this.latestVersion = next;
    this.saveData("app_version", next);
  }

  
  
  async updateAppVersion() {
    try {
      const resp = await Network.get(
        "https://itunes.apple.com/lookup?bundleId=jp.co.bookwalker.cwapp.ios&country=jp",
      );
      if (resp && resp.status === 200) {
        const data = JSON.parse(resp.body);
        const version = data && data.results && data.results[0]
          ? data.results[0].version
          : null;
        if (version && this._cmpVer(version, this.buildFloor) >= 0 &&
            this._cmpVer(version, this.latestVersion) > 0) {
          this._applyVersion(version);
        }
      }
    } catch (e) {
      
    }
    return this.latestVersion;
  }

  _json(resp) {
    if (!resp) throw new Error("接口无响应");
    if (resp.status === 204) return { status: 204 };
    const text = resp.body == null ? "" : String(resp.body);
    try {
      return JSON.parse(text);
    } catch (e) {
      const head = text.replace(/\s+/g, " ").slice(0, 120);
      if (resp.status === 403) {
        throw new Error(
          `接口被边缘节点拦截（HTTP 403），通常说明 token 接口路径已变更：${head}`,
        );
      }
      throw new Error(`接口返回非 JSON（HTTP ${resp.status}）：${head}`);
    }
  }

  async _send(url, headers, method, data) {
    if (method === "POST") {
      const payload = data === undefined ? "{}" : JSON.stringify(data);
      return await Network.post(url, headers, Convert.encodeUtf8(payload));
    }
    return await Network.get(url, headers);
  }

  _isAuthError(body) {
    if (!body || !body.code) return false;
    if (body.code === "unauthorized") return true;
    if (body.code !== "invalid_request_parameter") return false;
    const msg = String(body.message || "");
    return (
      msg.indexOf("Authorization") >= 0 ||
      msg.indexOf("認証") >= 0 ||
      msg.indexOf("トークン") >= 0
    );
  }

  async refreshToken() {
    
    if (this._tokenPromise) return this._tokenPromise;
    this._tokenPromise = this._refreshTokenInner().then(
      (v) => {
        this._tokenPromise = null;
        return v;
      },
      (e) => {
        this._tokenPromise = null;
        throw e;
      },
    );
    return this._tokenPromise;
  }

  async _refreshTokenInner() {
    let lastError = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      let body = null;
      for (let i = 0; i < this.tokenPaths.length; i++) {
        const path = this.tokenPaths[i];
        let resp = null;
        try {
          resp = await Network.post(
            `${this.api_base}${path}`,
            this.headers,
            Convert.encodeUtf8("{}"),
          );
        } catch (e) {
          lastError = e;
          continue;
        }
        if (!resp) {
          lastError = new Error(`POST ${path} 无响应`);
          continue;
        }
        if (resp.status === 403) {
          lastError = new Error(`POST ${path} 被边缘节点拦截（403）`);
          continue;
        }
        body = this._json(resp);
        break;
      }
      if (!body) throw lastError || new Error("无法获取访问令牌");

      const token = body.resources && body.resources.access_token;
      if (token) {
        this.saveData("token", token);
        return token;
      }

      if (body.code === "upgrade_required") {
        const before = this.latestVersion;
        this._applyVersion(this._nextVer(before));
        lastError = new Error(
          `服务端拒绝了 UA 版本 ${before}（upgrade_required）`,
        );
        continue;
      }

      throw new Error(
        "无法获取访问令牌：" + (body.message || body.code || "空响应"),
      );
    }
    throw lastError || new Error("无法获取访问令牌");
  }

  async request(url, method = "GET", data) {
    let resp = await this._send(url, this.headers, method, data);
    let body = this._json(resp);
    if (body.status === 204) return body;

    if (body.code === "upgrade_required") {
      this._applyVersion(this._nextVer(this.latestVersion));
      resp = await this._send(url, this.headers, method, data);
      body = this._json(resp);
      if (body.status === 204) return body;
      if (body.code === "upgrade_required") {
        throw new Error(
          `服务端仍拒绝 UA 版本 ${this.latestVersion}（upgrade_required），请更新漫画源`,
        );
      }
    }

    if (this._isAuthError(body)) {
      await this.refreshToken();
      resp = await this._send(url, this.headers, method, data);
      body = this._json(resp);
      if (body.status === 204) return body;
      if (this._isAuthError(body)) {
        throw new Error(
          "重新获取 token 后仍鉴权失败：" + (body.message || body.code),
        );
      }
    }

    return body;
  }

  async init() {
    const saved = this.loadData("app_version");
    if (saved) this._applyVersion(saved);
    await this.updateAppVersion();
    try {
      await this.refreshToken();
    } catch (e) {
      
    }
  }

  explore = [
    {
      title: "カドコミ",
      type: "singlePageWithMultiPart",
      load: async () => {
        const res = await this.request(`${this.api_base}/v2/screens/home`);
        const r = res.resources || {};
        const result = {};

        result["今日の更新"] = (r.new_arrival_comics || []).map((item) =>
          new Comic({
            id: item.id,
            title: item.title,
            cover: item.thumbnail_1x1 || "",
            tags: (item.comic_labels || []).map((l) => l.name),
          })
        );

        result["注目作品"] = (r.attention_comics || []).map((item) =>
          new Comic({
            id: item.comic_id || item.id,
            title: item.title,
            cover: item.image_url || item.thumbnail_1x1 || "",
            tags: (item.comic_labels || []).map((l) => l.name),
          })
        );

        for (const pickup of r.pickup_comics || []) {
          if (!pickup || !pickup.name) continue;
          result[pickup.name] = (pickup.comics || []).map((item) =>
            new Comic({
              id: item.id,
              title: item.title,
              cover: item.thumbnail_1x1 || "",
              tags: (item.comic_labels || []).map((l) => l.name),
            })
          );
        }

        result["新連載"] = (r.new_serialization_comics || []).map((item) =>
          new Comic({
            id: item.id,
            title: item.title,
            cover: item.thumbnail_1x1 || "",
            tags: (item.comic_labels || []).map((l) => l.name),
          })
        );

        
        Object.keys(result).forEach((k) => {
          if (!result[k] || result[k].length === 0) delete result[k];
        });

        return result;
      },
    },
  ];

  search = {
    load: async (keyword, _, page) => {
      const limit = 20;
      const offset = ((page || 1) - 1) * limit;
      const res = await this.request(
        `${this.api_base}/v1/search/comics?keyword=${
          encodeURIComponent(keyword)
        }&limit=${limit}&offset=${offset}`,
      );

      const list = res.resources || [];
      const comics = list.map((item) =>
        new Comic({
          id: item.id,
          title: item.title,
          cover: item.thumbnail_1x1 || "",
          tags: [
            ...(item.authors || []).map((a) => a.name),
            ...(item.comic_labels || []).map((l) => l.name),
          ],
        })
      );

      return {
        comics,
        maxPage: list.length === limit ? (page || 1) + 1 : (page || 1),
        endCursor: null,
      };
    },
  };

  comic = {
    loadInfo: async (id) => {
      const res = await this.request(`${this.api_base}/v2/screens/comics/${id}`);
      const resources = res.resources || {};
      const detail = resources.detail;
      if (!detail) {
        throw new Error("未取到作品详情，请稍后重试");
      }

      const totalCount = resources.episode_total_count || 0;
      const episodes = [];
      for (let offset = 0; offset < totalCount; offset += 100) {
        const chunk = await this.request(
          `${this.api_base}/v1/comics/${id}/episodes?offset=${offset}&limit=100&sort=asc`,
        );
        episodes.push(...(chunk.resources || []));
      }
      if (episodes.length === 0 && Array.isArray(resources.episodes)) {
        episodes.push(...resources.episodes);
      }

      const tags = {};
      const addTag = (ns, name) => {
        if (!name) return;
        if (!tags[ns]) tags[ns] = [];
        tags[ns].push(name);
      };
      (detail.authors || []).forEach((a) => addTag(a.role || "著者", a.name));
      (detail.comic_labels || []).forEach((l) => addTag("Labels", l.name));
      (detail.tags || []).forEach((t) => addTag(t.type || "Tags", t.name));

      const chapters = {};
      for (const ep of episodes) {
        const plans = (ep.plans || []).filter((p) => p.type !== "paid");
        const readable = plans.length > 0;
        chapters[ep.id] = readable ? ep.title : `❌ ${ep.title}`;
      }

      return new ComicDetails({
        title: detail.title,
        subtitle: (detail.authors || []).map((a) => a.name).join("・"),
        cover: detail.thumbnail_1x1 || "",
        description: String(detail.story || "").replace(/<br\s*\/?>/gi, "\n"),
        tags: tags,
        chapters: chapters,
        updateTime: detail.next_update_at,
        url: detail.share_url,
        maxPage: totalCount,
      });
    },

    loadEp: async (comicId, epId) => {
      const detail = await this.request(`${this.api_base}/v1/episodes/${epId}`);
      const plans = (detail.plans || []).filter((p) => p.type !== "paid");
      if (plans.length === 0) {
        throw new Error("该话没有可用的阅读方案（可能已下架或仅限付费）");
      }
      console.log("plans: " + plans.map((p) => p.type).join(","));

      const isFree = plans.some((p) => p.type === "free");
      if (!isFree) {
        
        const avail = (detail.user_rental_status &&
          detail.user_rental_status.available_rental_plan_types) || [];
        const usable = plans.filter((p) => {
          if (avail.length > 0) return avail.indexOf(p.type) >= 0;
          return p.type !== "daily_video_reward";
        });
        const plan = usable.find((p) => p.type === "daily_free_reward") ||
          usable.find((p) => p.type === "daily_video_free") ||
          usable[0];
        if (!plan) {
          throw new Error(
            "该话当前没有可用额度（可能今日免费次数已用完），请明天再试",
          );
        }
        await this.request(
          `${this.api_base}/v1/users/me/rental_episodes`,
          "POST",
          { episode_id: epId, reading_method: plan.type },
        );
      }

      const res = await this.request(
        `${this.api_base}/v1/screens/comics/${comicId}/episodes/${epId}/viewer`,
      );
      const manuscripts = (res.resources && res.resources.manuscripts) || [];
      if (manuscripts.length === 0) {
        throw new Error("该话没有返回任何图片");
      }
      return {
        images: manuscripts.map((m) =>
          `${m.drm_image_url}&drm_hash=${m.drm_hash}`
        ),
      };
    },

    onImageLoad: (url) => {
      let drm_hash = null;
      let cleanUrl = url;
      const drmHashMatch = String(url).match(/[?&]drm_hash=([^&]+)/);
      if (drmHashMatch) {
        drm_hash = decodeURIComponent(drmHashMatch[1]);
        cleanUrl = cleanUrl
          .replace(/([?&])drm_hash=[^&]+(&)?/, (match, p1, p2) => {
            if (p2) return p1;
            return "";
          })
          .replace(/[?&]$/, "");
      }
      cleanUrl = cleanUrl
        .replace(/([?&])weight=[^&]+(&)?/, (match, p1, p2) => {
          if (p2) return p1;
          return "";
        })
        .replace(/[?&]$/, "");
      cleanUrl = cleanUrl
        .replace(/([?&])height=[^&]+(&)?/, (match, p1, p2) => {
          if (p2) return p1;
          return "";
        })
        .replace(/[?&]$/, "");

      if (!drm_hash || drm_hash.length < 2) {
        throw new Error("该图片缺少 drm_hash，无法解密");
      }
      const version = drm_hash.slice(0, 2);
      if (version !== "01") {
        throw new Error("不支持的 DRM 版本: " + version);
      }
      const key_part = drm_hash.slice(2);
      if (key_part.length < 16) {
        throw new Error("drm_hash 的密钥段长度不足（应为 8 个 hex 字节）");
      }
      const key = [];
      for (let i = 0; i < 8; i++) {
        key.push(parseInt(key_part.slice(i * 2, i * 2 + 2), 16));
      }

      const onResponseScript = `
        function onResponse(buffer) {
          var key = [${key.join(",")}];
          var view = new Uint8Array(buffer);
          for (var i = 0; i < view.length; i++) {
            view[i] ^= key[i % key.length];
          }
          return buffer;
        }
        onResponse;
      `;
      return {
        url: cleanUrl,
        headers: this.imageHeaders,
        onResponse: async (buffer) => {
          return await compute(onResponseScript, buffer);
        },
      };
    },

    onThumbnailLoad: (url) => {
      return { headers: this.imageHeaders };
    },

    onClickTag: (namespace, tag) => {
      if (
        namespace === "漫画" || namespace === "原作" ||
        namespace === "キャラクター原案" || namespace === "著者"
      ) {
        return {
          action: "search",
          keyword: tag,
          param: null,
        };
      }
      throw "未支持此类Tag检索";
    },
  };
}
