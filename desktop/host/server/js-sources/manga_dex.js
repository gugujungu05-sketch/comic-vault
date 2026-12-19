
class MangaDex extends ComicSource {
    
    name = "MangaDex"

    
    key = "manga_dex"

    version = "1.2.2"

    minAppVersion = "1.6.0"
 
    url = ""

    comicsPerPage = 20

    defaultUserAgent = "Venera-MangaDexSource/1.2.2"

    ua() {
        let ua = ""
        try {
            ua = this.loadSetting("user_agent")
        } catch (e) {
            ua = ""
        }
        if (ua === undefined || ua === null) {
            ua = ""
        }
        ua = String(ua).replace(/^\s+|\s+$/g, "")
        return ua === "" ? this.defaultUserAgent : ua
    }

    
    apiHeaders() {
        return {
            "User-Agent": this.ua(),
            "Accept": "application/json",
        }
    }

    
    
    
    imageHeaders() {
        return {
            "User-Agent": this.ua(),
            "Referer": "https://mangadex.org/",
            "Accept": "image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.5",
            "Accept-Encoding": "identity",
        }
    }

    
    isHtmlResponse(text) {
        if (text === undefined || text === null) {
            return false
        }
        let s = String(text)
        if (s.indexOf("bot challenge") !== -1) {
            return true
        }
        let t = s.replace(/^\s+/, "")
        return t.charAt(0) === "<"
    }

    challengeError() {
        return new Error(
            "MangaDex 触发了浏览器人机验证（bot challenge）：请求被重定向到验证页，无法取到 JSON。\n" +
            "请在 源设置 里把 User-Agent 清空（留空即使用默认的非浏览器 UA），或稍后重试。"
        )
    }

    async requestText(url) {
        let res = await fetch(url, { headers: this.apiHeaders() })
        let text = await res.text()
        if (this.isHtmlResponse(text)) {
            throw this.challengeError()
        }
        if (!res.ok) {
            throw new Error("MangaDex 请求失败：HTTP " + res.status)
        }
        return text
    }

    async requestJson(url) {
        let text = await this.requestText(url)
        if (String(text).replace(/^\s+|\s+$/g, "") === "") {
            throw new Error("MangaDex 返回了空响应，请稍后重试。")
        }
        return JSON.parse(text)
    }

    headerValue(headers, name) {
        if (!headers) {
            return null
        }
        let want = String(name).toLowerCase()
        let keys = Object.keys(headers)
        for (let i = 0; i < keys.length; i++) {
            if (keys[i].toLowerCase() === want) {
                return headers[keys[i]]
            }
        }
        return null
    }

    
    async requestHtml(url, depth) {
        let d = (depth === undefined || depth === null) ? 0 : depth
        let res = await fetch(url, {
            headers: {
                "User-Agent": this.ua(),
                "Accept": "text/html,application/xhtml+xml",
            }
        })
        if (res.status >= 300 && res.status < 400 && d < 3) {
            let loc = this.headerValue(res.headers, "location")
            if (loc) {
                let next = String(loc)
                if (next.indexOf("http") !== 0) {
                    next = "https://forums.mangadex.org" + (next.charAt(0) === "/" ? "" : "/") + next
                }
                return await this.requestHtml(next, d + 1)
            }
        }
        let text = await res.text()
        if (this.isHtmlResponse(text) && String(text).indexOf("<html") === -1) {
            throw this.challengeError()
        }
        if (!res.ok) {
            throw new Error("加载 MangaDex 论坛页失败：HTTP " + res.status)
        }
        return text
    }

    api = {
        parseComic: (data) => {
            let id = data['id']
            let titles = {}
            let mainTitles = data['attributes']['title'] || {}
            for (let lang of Object.keys(mainTitles)) {
                titles[lang] = mainTitles[lang]
            }
            for (let at of (data['attributes']['altTitles'] || [])) {
                for (let lang of Object.keys(at)) {
                    if (titles[lang] === undefined) {
                        titles[lang] = at[lang]
                    }
                }
            }
            let locale = APP.locale
            let mainTitle = ''
            let firstTitle = titles[Object.keys(titles)[0]]
            if (locale.startsWith('en')) {
                mainTitle = titles['en'] || titles['ja'] || firstTitle
            } else if (locale.startsWith('zh_CN')) {
                mainTitle = titles['zh'] || titles['zh-hk'] || titles['zh-tw'] || titles['ja'] || firstTitle
            } else if (locale.startsWith('zh_TW')) {
                mainTitle = titles['zh-hk'] || titles['zh-tw'] || titles['zh'] || titles['ja'] || firstTitle
            }
            if (!mainTitle) {
                mainTitle = firstTitle || ''
            }
            let tags = []
            for (let tag of (data['attributes']['tags'] || [])) {
                let name = tag['attributes'] ? tag['attributes']['name']['en'] : undefined
                if (name) {
                    tags.push(name)
                }
            }
            
            let cover = ""
            let coverRel = data['relationships'].find((e) => e['type'] === 'cover_art')
            if (coverRel && coverRel['attributes'] && coverRel['attributes']['fileName']) {
                cover = `https://mangadex.org/covers/${id}/${coverRel['attributes']['fileName']}.256.jpg`
            }
            let descMap = data['attributes']['description'] || {}
            let description = descMap['en'] || descMap['zh'] || descMap['zh-hk'] ||
                descMap['ja'] || descMap[Object.keys(descMap)[0]] || ""
            let createTime = data['attributes']['createdAt']
            let updateTime = data['attributes']['updatedAt']
            let status = data['attributes']['status']
            let authors = []
            let artists = []
            for (let rel of data['relationships']) {
                if (rel['type'] === 'author' || rel['type'] === 'artist') {
                    let name = rel['attributes'] ? rel['attributes']['name'] : undefined
                    if (!name) {
                        continue
                    }
                    if (rel['type'] === 'author') {
                        authors.push(name)
                        this.authors[name] = rel['id']
                    } else {
                        artists.push(name)
                        this.artists[name] = rel['id']
                    }
                }
            }

            return {
                id: id,
                title: mainTitle,
                subtitle: authors.at(0),
                titles: titles,
                cover: cover,
                tags: tags,
                description: description,
                createTime: createTime,
                updateTime: updateTime,
                status: status,
                authors: authors,
                artists: artists,
            }
        },
        getPopular: async (page) => {
            let time = new Date()
            time = new Date(time.getTime() - 30 * 24 * 60 * 60 * 1000)
            let popularUrl = `https://api.mangadex.org/manga?` +
                `includes[]=cover_art&` +
                `includes[]=artist&` +
                `includes[]=author&` +
                `order[followedCount]=desc&` +
                `hasAvailableChapters=true&` +
                `createdAtSince=${time.toISOString().substring(0, 19)}&` +
                `limit=${this.comicsPerPage}`
            if (page && page > 1) {
                popularUrl += `&offset=${(page - 1) * this.comicsPerPage}`
            }
            let data = await this.requestJson(popularUrl)
            let total = data['total'] || 0
            let maxPage = total ? Math.ceil(total / this.comicsPerPage) : page
            let comics = []
            for (let comic of (data['data'] || [])) {
                comics.push(this.api.parseComic(comic))
            }
            return {
                comics: comics,
                maxPage: maxPage
            }
        },
        getRecent: async (page) => {
            let recentUrl = `https://api.mangadex.org/manga?` +
                `includes[]=cover_art&` +
                `includes[]=artist&` +
                `includes[]=author&` +
                `order[createdAt]=desc&` +
                `hasAvailableChapters=true&` +
                `limit=${this.comicsPerPage}`
            if (page && page > 1) {
                recentUrl += `&offset=${(page - 1) * this.comicsPerPage}`
            }
            let data = await this.requestJson(recentUrl)
            let total = data['total'] || 0
            let maxPage = total ? Math.ceil(total / this.comicsPerPage) : page
            let comics = []
            for (let comic of (data['data'] || [])) {
                comics.push(this.api.parseComic(comic))
            }
            return {
                comics: comics,
                maxPage: maxPage
            }
        },
        getUpdated: async (page) => {
            let updatedUrl = `https://api.mangadex.org/manga?` +
                `includes[]=cover_art&` +
                `includes[]=artist&` +
                `includes[]=author&` +
                `order[latestUploadedChapter]=desc&` +
                `contentRating[]=safe&` +
                `contentRating[]=suggestive&` +
                `hasAvailableChapters=true&` +
                `limit=${this.comicsPerPage}`
            if (page && page > 1) {
                updatedUrl += `&offset=${(page - 1) * this.comicsPerPage}`
            }
            let data = await this.requestJson(updatedUrl)
            let total = data['total'] || 0
            let maxPage = total ? Math.ceil(total / this.comicsPerPage) : page
            let comics = []
            for (let comic of (data['data'] || [])) {
                comics.push(this.api.parseComic(comic))
            }
            return {
                comics: comics,
                maxPage: maxPage
            }
        }
    }

    
    explore = [
        {
            
            
            title: "Manga Dex",

            
            type: "multiPartPage",

            load: async (page) => {
                let res = await Promise.all([
                    this.api.getPopular(page),
                    this.api.getRecent(page),
                    this.api.getUpdated(page)
                ])
                let titles = ["Popular", "Recent", "Updated"]
                let viewMore = [
                    {
                        page: "search",
                        attributes: {
                            options: ["popular", "any", "any"],
                        },
                    },
                    {
                        page: "search",
                        attributes: {
                            options: ["recent", "any", "any"],
                        },
                    },
                    {
                        page: "search",
                        attributes: {
                            options: ["updated", "any", "any"],
                        },
                    }
                ]
                let parts = []
                for (let i = 0; i < res.length; i++) {
                    let part = res[i]
                    parts.push({
                        title: titles[i],
                        comics: part.comics,
                        viewMore: viewMore[i]
                    })
                }
                return parts
            },
        }
    ]

    
    category = {
        
        title: "MangaDex",
        parts: [
            {
                
                name: "Tags",

                
                
                
                type: "dynamic",

                
                

                
                loader: () => {
                    let categories = []
                    for (let tag of Object.keys(this.tags)) {
                        categories.push({
                            label: tag,
                            target: {
                                action: "category",
                                keyword: tag,
                                param: this.tags[tag],
                            }
                        })
                    }
                    return categories
                }
            }
        ],
        
        enableRankingPage: false,
    }

    
    
    
    parseOption(option, fallback) {
        if (option === undefined || option === null || option === "") {
            return fallback
        }
        let value = String(option).split("-")[0]
        return value === "" ? fallback : value
    }

    categoryComics = {
        load: async (category, param, options = [], page = 1) => {
            if (!param) {
                throw new Error("No tag id provided for category comics")
            }

            const sortOption = this.parseOption(options[0], "popular")
            const ratingOption = this.parseOption(options[1], "any")
            const statusOption = this.parseOption(options[2], "any")

            let params = [
                "includes[]=cover_art",
                "includes[]=artist",
                "includes[]=author",
                "hasAvailableChapters=true",
                `limit=${this.comicsPerPage}`,
                `includedTags[]=${encodeURIComponent(param)}`
            ]

            if (page && page > 1) {
                params.push(`offset=${(page - 1) * this.comicsPerPage}`)
            }

            if (sortOption !== "any") {
                const orderMap = {
                    popular: "followedCount",
                    follows: "followedCount",
                    recent: "createdAt",
                    updated: "latestUploadedChapter",
                    rating: "rating"
                }
                const orderKey = orderMap[sortOption]
                if (orderKey) {
                    params.push(`order[${orderKey}]=desc`)
                }
            }

            let ratingList
            if (ratingOption === "any") {
                ratingList = ["safe", "suggestive", "erotica"]
            } else {
                ratingList = [ratingOption]
            }
            for (let rating of ratingList) {
                params.push(`contentRating[]=${encodeURIComponent(rating)}`)
            }

            if (statusOption !== "any") {
                params.push(`status[]=${encodeURIComponent(statusOption)}`)
            }

            let url = `https://api.mangadex.org/manga?${params.join("&")}`
            let data = await this.requestJson(url)
            let total = data['total'] || 0
            let comics = []
            for (let comic of (data['data'] || [])) {
                comics.push(this.api.parseComic(comic))
            }
            let maxPage = total ? Math.ceil(total / this.comicsPerPage) : (comics.length < this.comicsPerPage ? page : page + 1)
            return {
                comics: comics,
                maxPage: maxPage
            }
        },
        optionList: [
            {
                options: [
                    "any-Any",
                    "popular-Popular",
                    "recent-Recent",
                    "updated-Updated",
                    "rating-Rating",
                    "follows-Follows"
                ]
            },
            {
                options: [
                    "any-Any",
                    "safe-Safe",
                    "suggestive-Suggestive",
                    "erotica-Erotica"
                ]
            },
            {
                options: [
                    "any-Any",
                    "ongoing-Ongoing",
                    "completed-Completed",
                    "hiatus-Hiatus",
                    "cancelled-Cancelled"
                ]
            }
        ]
    }

    
    search = {
        
        load: async (keyword, options, page) => {
            options = options || []
            let sortOption = this.parseOption(options[0], "any")
            let ratingOption = this.parseOption(options[1], "any")
            let statusOption = this.parseOption(options[2], "any")

            let order = ""
            if (sortOption !== "any") {
                let orderKey = {
                    "popular": "followedCount",
                    "recent": "createdAt",
                    "updated": "latestUploadedChapter",
                    "rating": "rating",
                    "follows": "followedCount"
                }[sortOption]
                if (orderKey) {
                    order = `order[${orderKey}]=desc&`
                }
            }
            let contentRating = ""
            if (ratingOption !== "any") {
                contentRating = `contentRating[]=${encodeURIComponent(ratingOption)}&`
            }
            let status = ""
            if (statusOption !== "any") {
                status = `status[]=${encodeURIComponent(statusOption)}&`
            }
            let url = `https://api.mangadex.org/manga?` +
                `includes[]=cover_art&` +
                `includes[]=artist&` +
                `includes[]=author&` +
                order +
                contentRating +
                status +
                `hasAvailableChapters=true&` +
                `limit=${this.comicsPerPage}`
            if (page && page > 1) {
                url += `&offset=${(page - 1) * this.comicsPerPage}`
            }
            if (keyword) {
                let splits = keyword.split(" ")
                let reformated = []
                for (let s of splits) {
                    if (s === "") {
                        continue
                    }
                    if (s.startsWith('tag:')) {
                        let tag = s.substring(4)
                        tag = tag.replaceAll('_', ' ')
                        let id = this.tags[tag]
                        if (id !== undefined) {
                            url += `&includedTags[]=${id}`
                        } else {
                            reformated.push(s)
                        }
                    } else if (s.startsWith('author:')) {
                        let author = s.substring(7)
                        author = author.replaceAll('_', ' ')
                        let id = this.authors[author]
                        if (id !== undefined) {
                            url += `&authorOrArtist=${id}`
                        } else {
                            reformated.push(s)
                        }
                    } else if (s.startsWith('artist:')) {
                        let artist = s.substring(7)
                        artist = artist.replaceAll('_', ' ')
                        let id = this.artists[artist]
                        if (id !== undefined) {
                            url += `&authorOrArtist=${id}`
                        } else {
                            reformated.push(s)
                        }
                    } else {
                        reformated.push(s)
                    }
                }
                keyword = reformated.join(" ")
                if (keyword !== "")
                    url += `&title=${encodeURIComponent(keyword)}`
            }
            let data = await this.requestJson(url)
            let total = data['total'] || 0
            let maxPage = total ? Math.ceil(total / this.comicsPerPage) : (page || 1)
            let comics = []
            for (let comic of (data['data'] || [])) {
                comics.push(this.api.parseComic(comic))
            }
            return {
                comics: comics,
                maxPage: maxPage
            }
        },

        
        optionList: [
            {
                label: "Sort By",
                type: "select",
                options: [
                    "any-Any",
                    "popular-Popular",
                    "recent-Recent",
                    "updated-Updated",
                    "rating-Rating",
                    "follows-Follows",
                ],
            },
            {
                label: "Content Rating",
                type: "select",
                options: [
                    "any-Any",
                    "safe-Safe",
                    "suggestive-Suggestive",
                    "erotica-Erotica",
                ]
            },
            {
                label: "Status",
                type: "select",
                options: [
                    "any-Any",
                    "ongoing-Ongoing",
                    "completed-Completed",
                    "hiatus-Hiatus",
                    "cancelled-Cancelled",
                ]
            },
        ],

        
        enableTagsSuggestions: false,
    }

    
    comic = {
        getComic: async (id) => {
            let data = await this.requestJson(`https://api.mangadex.org/manga/${id}?includes[]=cover_art&includes[]=artist&includes[]=author`)
            return this.api.parseComic(data['data'])
        },
        getChapters: async (id) => {
            let chapters = new Map()
            let offset = 0
            let total = -1
            let guard = 0
            
            while (guard < 20) {
                let url = `https://api.mangadex.org/manga/${id}/feed?limit=500&offset=${offset}` +
                    `&translatedLanguage[]=en&order[chapter]=asc`
                let data = await this.requestJson(url)
                if (total < 0) {
                    total = data['total'] || 0
                }
                let list = data['data'] || []
                for (let chapter of list) {
                    let id = chapter['id']
                    let chapterId = chapter['attributes']['chapter'] ?? "Oneshot"
                    let title = chapter['attributes']['title']
                    if (title) {
                        title = `${chapterId}: ${title}`
                    } else {
                        title = chapterId
                    }
                    let volume = chapter['attributes']['volume']
                    if (volume) {
                        volume = `Volume ${volume}`
                    } else {
                        volume = "No Volume"
                    }
                    if (chapters.get(volume) === undefined) {
                        chapters.set(volume, new Map())
                    }
                    chapters.get(volume).set(id, title)
                }
                offset += list.length
                guard++
                if (list.length === 0 || offset >= total) {
                    break
                }
            }
            return chapters
        },
        getStats: async (id) => {
            let data = await this.requestJson(`https://api.mangadex.org/statistics/manga/${id}`)
            let stat = data['statistics'][id] || {}
            let rating = stat['rating'] || {}
            return {
                comments: (stat['comments'] || {})['repliesCount'] || 0,
                threadId: (stat['comments'] || {})['threadId'],
                follows: stat['follows'] || 0,
                rating: rating['bayesian'] || rating['average'] || 0,
            }
        },
        
        loadInfo: async (id) => {
            let res = await Promise.all([
                this.comic.getComic(id),
                this.comic.getChapters(id),
                this.comic.getStats(id)
            ])
            let comic = res[0]
            let chapters = res[1]
            let stats = res[2]

            return new ComicDetails({
                id: comic.id,
                title: comic.title,
                subtitle: comic.subtitle,
                cover: comic.cover,
                tags: {
                    "Tags": comic.tags,
                    "Status": comic.status,
                    "Authors": comic.authors,
                    "Artists": comic.artists,
                },
                description: comic.description,
                updateTime: comic.updateTime,
                uploadTime: comic.createTime,
                status: comic.status,
                chapters: chapters,
                stars: (stats.rating || 0) / 2,
                url: `https://mangadex.org/title/${comic.id}`,
            })
        },

        
        starRating: async (id, rating) => {
            
        },

        
        loadEp: async (comicId, epId) => {
            if (!epId) {
                throw new Error("No chapter id provided")
            }
            let data = await this.requestJson(`https://api.mangadex.org/at-home/server/${epId}`)
            let images = []
            let image_quality = this.loadSetting('image_quality')
            if (image_quality == "Original") {
                
                
                for (let image of data['chapter']['data']) {
                    images.push(`https://uploads.mangadex.org/data/${data['chapter']['hash']}/${image}`)
                }
            } else {
                for (let image of data['chapter']['dataSaver']) {
                    images.push(`https://uploads.mangadex.org/data-saver/${data['chapter']['hash']}/${image}`)
                }
            }
            if (images.length === 0) {
                throw new Error("该章节没有可用的图片（可能已被上传组移除）。")
            }
            return {
                images: images
            }
        },
        
        loadComments: async (comicId, subId, page, replyTo) => {
            let stats = await this.comic.getStats(comicId);
            let threadId = stats.threadId;
            if (!threadId) {
                return { comments: [], maxPage: 1 };
            }
            let htmlText = await this.requestHtml(`https://forums.mangadex.org/threads/${threadId}/page-${page}`);
            let document = new HtmlDocument(htmlText);
            let comments = [];

            let messageElements = document.querySelectorAll("article.message");
            for (let msg of messageElements) {
                let id = msg.attributes['id'] || ""

                let userNameElement = msg.querySelector(".message-name");
                let userName = userNameElement ? userNameElement.text : "Unknown";

                let avatarElement = msg.querySelector(".avatar img");
                let avatar = avatarElement ? avatarElement.attributes['src'] : null;
                if (avatar) {
                    avatar = "https://forums.mangadex.org" + avatar;
                }

                let timeElement = msg.querySelector("time");
                let time = timeElement ? timeElement.text : "Unknown";

                let contentElement = msg.querySelector(".bbWrapper");
                let content = "";
                if (contentElement) {
                    content = contentElement.innerHTML;
                    content = contentElement.innerHTML.replace(/[\r\n\t]+/g, '');

                    
                    content = content.replace(/<div class="bbCodeBlock-expandLink[^>]*>.*?<\/div>/gi, '');
                    
                    content = content.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');

                    
                    content = content.replace(/<blockquote[^>]*>/gi, '<span style="font-style:italic;font-weight:lighter">');
                    content = content.replace(/<\/blockquote>/gi, '</span>');

                    
                    content = content.replace(/<button[^>]*class="[^"]*bbCodeSpoiler-button[^"]*"[^>]*>([\s\S]*?)<\/button>/gi, '<span style="font-weight:bold">[$1]</span>');

                    
                    content = content.replace(/<img([^>]*)>/gi, (match, attrs) => {
                        
                        if (attrs.includes('smilie')) {
                            let altMatch = attrs.match(/alt="([^"]+)"/i);
                            return altMatch ? altMatch[1] : '';
                        }

                        let srcMatch = attrs.match(/src="([^"]+)"/i);
                        if (srcMatch) {
                            let imgUrl = srcMatch[1];
                            
                            if (imgUrl.startsWith('/')) {
                                imgUrl = "https://forums.mangadex.org" + imgUrl;
                                return `<img${attrs.replace(srcMatch[0], `src="${imgUrl}"`)}>`;
                            }
                        }

                        return match;
                    });

                    
                    content = content.replace(/<\/?([a-z0-9]+)[^>]*>/gi, (match, tag) => {
                        const allowed = ['img', 'a', 'b', 'i', 'u', 's', 'br', 'span', 'strong'];
                        if (allowed.includes(tag.toLowerCase())) {
                            return match;
                        }
                        if (['div', 'p'].includes(tag.toLowerCase()) && match.startsWith('</')) {
                            return '<br>';
                        }
                        return '';
                    });
                }

                comments.push(new Comment({
                    id: id,
                    userName: userName,
                    avatar: avatar,
                    content: content,
                    time: time
                }));
            }

            let maxPage = page;
            let pageNavItems = document.querySelectorAll(".pageNav-page > a");
            if (pageNavItems && pageNavItems.length > 0) {
                let lastPageText = pageNavItems[pageNavItems.length - 1].text;
                let parsedMax = parseInt(lastPageText);
                if (!isNaN(parsedMax)) {
                    maxPage = Math.max(maxPage, parsedMax);
                }
            }
            document.dispose();
            return {
                comments: comments,
                maxPage: maxPage
            };
        },
        
        sendComment: async (comicId, subId, content, replyTo) => {
            throw new Error("Not implemented")
        },
        
        onClickTag: (namespace, tag) => {
            tag = tag.replaceAll(' ', '_')
            let keyword = tag
            if (namespace === "Tags") {
                keyword = `tag:${tag}`
            } else if (namespace === "Authors") {
                keyword = `author:${tag}`
            } else if (namespace === "Artists") {
                keyword = `artist:${tag}`
            }
            return {
                page: "search",
                attributes: {
                    'keyword': keyword,
                },
            }
        },
        
        onImageLoad: (url, comicId, epId) => this.imageConfigWithRetry(url),
        onThumbnailLoad: (url) => this.imageConfig(url),
        
        link: {
            
            domains: [
                'mangadex.org'
            ],
            
            linkToId: (url) => {
                if (url.includes('?')) {
                    url = url.split('?')[0];
                }
                let match = url.match(/\/(title|manga)\/([a-f0-9-]{36})/i);
                return match ? match[2] : null;
            }
        },
    }

    
    
    imageConfig(url) {
        return {
            url: url,
            method: "GET",
            headers: this.imageHeaders(),
        }
    }

    
    
    imageConfigWithRetry(url) {
        let config = this.imageConfig(url)
        config.onLoadFailed = () => this.imageConfig(url)
        return config
    }

    
    
    
    
    
    onImageLoad(url, comicId, epId) {
        return this.imageConfigWithRetry(url)
    }

    onThumbnailLoad(url) {
        return this.imageConfig(url)
    }

    settings = {
        image_quality: {
            title: "Image Quality",
            type: "select",
            options: [
                {
                    value: 'Original',
                    text: 'Original'
                },
                {
                    value: 'Compressed',
                    text: 'Compressed'
                }
            ],
            default: "Original"
        },
        user_agent: {
            title: "User-Agent (留空 = 默认，浏览器 UA 会被 MangaDex 拦截)",
            type: "input",
            validator: null,
            default: ""
        }
    }

    
    translation = {
        'zh_CN': {},
        'zh_TW': {},
        'en': {}
    }

    tags = {"Oneshot":"0234a31e-a729-4e28-9d6a-3f87c4966b9e","Thriller":"07251805-a27e-4d59-b488-f0bfbec15168","Award Winning":"0a39b5a1-b235-4886-a747-1d05d216532d","Reincarnation":"0bc90acb-ccc1-44ca-a34a-b9f3a73259d0","Sci-Fi":"256c8bd9-4904-4360-bf4f-508a76d67183","Time Travel":"292e862b-2d17-4062-90a2-0356caa4ae27","Genderswap":"2bd2e8d0-f146-434a-9b51-fc9ff2c5fe6a","Loli":"2d1f5d56-a1e5-4d0d-a961-2193588b08ec","Traditional Games":"31932a7e-5b8e-49a6-9f12-2afa39dc544c","Official Colored":"320831a8-4026-470b-94f6-8353740e6f04","Historical":"33771934-028e-4cb3-8744-691e866a923e","Monsters":"36fd93ea-e8b8-445e-b836-358f02b3d33d","Action":"391b0423-d847-456f-aff0-8b0cfc03066b","Demons":"39730448-9a5f-48a2-85b0-a70db87b1233","Psychological":"3b60b75c-a2d7-4860-ab56-05f391bb889c","Ghosts":"3bb26d85-09d5-4d2e-880c-c34b974339e9","Animals":"3de8c75d-8ee3-48ff-98ee-e20a65c86451","Long Strip":"3e2b8dae-350e-4ab8-a8ce-016e844b9f0d","Romance":"423e2eae-a7a2-4a8b-ac03-a8351462d71d","Ninja":"489dd859-9b61-4c37-af75-5b18e88daafc","Comedy":"4d32cc48-9f00-4cca-9b5a-a839f0764984","Mecha":"50880a9d-5440-4732-9afb-8f457127e836","Anthology":"51d83883-4103-437c-b4b1-731cb73d786c","Boys' Love":"5920b825-4181-4a17-beeb-9918b0ff7a30","Incest":"5bd0e105-4481-44ca-b6e7-7544da56b1a3","Crime":"5ca48985-9a9d-4bd8-be29-80dc0303db72","Survival":"5fff9cde-849c-4d78-aab0-0d52b2ee1d25","Zombies":"631ef465-9aba-4afb-b0fc-ea10efe274a8","Reverse Harem":"65761a2a-415e-47f3-bef2-a9dababba7a6","Sports":"69964a64-2f90-4d33-beeb-f3ed2875eb4c","Superhero":"7064a261-a137-4d3a-8848-2d385de3a99c","Martial Arts":"799c202e-7daa-44eb-9cf7-8a3c0441531e","Fan Colored":"7b2ce280-79ef-4c09-9b58-12b7c23a9b78","Samurai":"81183756-1453-4c81-aa9e-f6e1b63be016","Magical Girls":"81c836c9-914a-4eca-981a-560dad663e73","Mafia":"85daba54-a71c-4554-8a28-9901a8b0afad","Adventure":"87cc87cd-a395-47af-b27a-93258283bbc6","Self-Published":"891cf039-b895-47f0-9229-bef4c96eccd4","Virtual Reality":"8c86611e-fab7-4986-9dec-d1a2f44acdd5","Office Workers":"92d6d951-ca5e-429c-ac78-451071cbf064","Video Games":"9438db5a-7e2a-4ac0-b39e-e0d95a34b8a8","Post-Apocalyptic":"9467335a-1b83-4497-9231-765337a00b96","Sexual Violence":"97893a4c-12af-4dac-b6be-0dffb353568e","Crossdressing":"9ab53f92-3eed-4e9b-903a-917c86035ee3","Magic":"a1f53773-c69a-4ce5-8cab-fffcd90b1565","Girls' Love":"a3c67850-4684-404e-9b7f-c69850ee5da6","Harem":"aafb99c1-7f60-43fa-b75f-fc9502ce29c7","Military":"ac72833b-c4e9-4878-b9db-6c8a4a99444a","Wuxia":"acc803a4-c95a-4c22-86fc-eb6b582d82a2","Isekai":"ace04997-f6bd-436e-b261-779182193d3d","4-Koma":"b11fda93-8f1d-4bef-b2ed-8803d3733170","Doujinshi":"b13b2a48-c720-44a9-9c77-39c9979373fb","Philosophical":"b1e97889-25b4-4258-b28b-cd7f4d28ea9b","Gore":"b29d6a3d-1569-4e7a-8caf-7557bc92cd5d","Drama":"b9af3a63-f058-46de-a9a0-e0c13906197a","Medical":"c8cbe35b-1b2b-4a3f-9c37-db84c4514856","School Life":"caaa44eb-cd40-4177-b930-79d3ef2afe87","Horror":"cdad7e68-1419-41dd-bdce-27753074a640","Fantasy":"cdc58593-87dd-415e-bbc0-2ec27bf404cc","Villainess":"d14322ac-4d6f-4e9b-afd9-629d5f4d8a41","Vampires":"d7d1730f-6eb0-4ba6-9437-602cac38664c","Delinquents":"da2d50ca-3018-4cc0-ac7a-6b7d472a29ea","Monster Girls":"dd1f77c5-dea9-4e2b-97ae-224af09caf99","Shota":"ddefd648-5140-4e5f-ba18-4eca4071d19b","Police":"df33b754-73a3-4c54-80e6-1a74a8058539","Web Comic":"e197df38-d0e7-43b5-9b09-2842d0c326dd","Slice of Life":"e5301a23-ebd9-49dd-a0cb-2add944c7fe9","Aliens":"e64f6742-c834-471d-8d72-dd51fc02b835","Cooking":"ea2bc92d-1c26-4930-9b7c-d5c0dc1b6869","Supernatural":"eabc5b4c-6aff-42f3-b657-3e90cbd00b75","Mystery":"ee968100-4191-4968-93d3-f82d72be7e46","Adaptation":"f4122d1c-3b44-44d0-9936-ff7502c39ad3","Music":"f42fbf9e-188a-447b-9fdc-f19dc1e4d685","Full Color":"f5ba408b-0e7a-484d-8d49-4e9125ac96de","Tragedy":"f8f62932-27da-4fe4-8ee1-6779a8c5edba","Gyaru":"fad12b5e-68ba-460e-b933-9ae8318f5b65"}


    
    authors = {}
    artists = {}
}
