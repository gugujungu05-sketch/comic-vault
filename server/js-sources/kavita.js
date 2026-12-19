class Kavita extends ComicSource {
    name = "Kavita"

    key = "kavita"

    version = "1.7.0"

    minAppVersion = "1.4.0"

    url = "https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/kavita.js"

    settings = {
        base_url: {
            title: "服务器地址",
            type: "input",

            default: "https://demo.kavitareader.com",
            validator: "^(https?:\\/\\/).+$"
        },

        default_username: {
            title: "默认账号",
            type: "input",
            default: "demouser"
        },
        default_password: {
            title: "默认密码",
            type: "input",
            default: "Demouser64"
        },
        http_client: {
            title: "改用 dart:io 网络栈（逃生舱）",
            type: "switch",
            default: false
        },

        cf_clearance: {
            title: "Cloudflare Cookie（可选，cf_clearance）",
            type: "input",
            default: ""
        },
        user_agent: {
            title: "自定义 UA（可选，须与上面 Cookie 出自同一浏览器）",
            type: "input",
            default: ""
        }
    }

    manualCookieApplied = false

    get userAgent() {
        const ua = this.loadSetting('user_agent')
        return typeof ua === 'string' && ua.trim() ? ua.trim() : null
    }

    applyManualCloudflareCookie() {
        if (this.manualCookieApplied) return
        const value = this.loadSetting('cf_clearance')
        if (typeof value !== 'string' || !value.trim()) return
        try {
            const host = this.baseUrl.replace(/^https?:\/\//i, '').split('/')[0]
            Network.setCookies(this.baseUrl, [new Cookie({
                name: 'cf_clearance',
                value: value.trim(),
                domain: host
            })])
            this.manualCookieApplied = true
        } catch (e) {
            console.log("设置 cf_clearance 失败:", String(e))
        }
    }

    get baseUrl() {
        let raw = this.loadSetting('base_url')
        if (typeof raw !== 'string' || !raw.trim()) {
            raw = this.settings.base_url.default
        }
        let value = raw.trim()
        if (!/^https?:\/\//i.test(value)) {
            value = `https://${value}`
        }
        return value.replace(/\/$/, '')
    }

    get token() {
        const token = this.loadData('token')
        if (!token) return null
        const host = this.loadData('token_host')
        if (host && host !== this.baseUrl) return null
        return token
    }

    get apiKey() {
        const apiKey = this.loadData('apiKey')
        if (!apiKey) return null
        const host = this.loadData('apiKey_host')
        if (host && host !== this.baseUrl) return null
        return apiKey
    }

    get headers() {
        const headers = { "Accept": "application/json" }
        const token = this.token
        if (token) headers["Authorization"] = `Bearer ${token}`
        const ua = this.userAgent
        if (ua) headers["User-Agent"] = ua

        if (this.loadSetting('http_client') === true) headers["http_client"] = "dart:io"
        return headers
    }

    imageHeaders() {
        const headers = {}
        const ua = this.userAgent
        if (ua) headers["User-Agent"] = ua
        return headers
    }

    isCfError(e) {
        return String(e).indexOf('CloudflareException') !== -1
    }

    cfException() {

        return `CloudflareException: ${this.baseUrl}/`
    }

    headerValue(headers, name) {
        if (!headers) return null
        const want = String(name).toLowerCase()
        if (typeof headers.get === 'function') {
            const value = headers.get(name)
            if (value !== undefined && value !== null) return value
        }
        for (const key of Object.keys(headers)) {
            if (String(key).toLowerCase() === want) return headers[key]
        }
        return null
    }

    isChallengeResponse(res) {
        if (!res) return false
        const mitigated = this.headerValue(res.headers, 'cf-mitigated')
        if (mitigated && String(mitigated).toLowerCase().indexOf('challenge') !== -1) return true
        const body = res.body ? String(res.body) : ''
        if (body.indexOf('challenge-platform') !== -1) return true
        if (body.indexOf('Just a moment') !== -1) return true
        if (body.indexOf('Attention Required') !== -1) return true
        return false
    }

    async ensureCfPassed() {
        if (this._cfChecked) return

        this.applyManualCloudflareCookie()
        const res = await Network.get(`${this.baseUrl}/`, { "Accept": "text/html,application/xhtml+xml" })
        if (this.isChallengeResponse(res)) throw this.cfException()
        this._cfChecked = true
    }

    async init() {
        try {

            await this.ensureCfPassed()

            if (!this.token) {
                await this.account.login(
                    this.loadSetting('default_username'),
                    this.loadSetting('default_password')
                )
            }

            await this.refreshReferenceData(false)
        } catch (e) {
            console.log("Kavita 初始化未完成（后续请求会重试）:", String(e))
        }
    }

    FilterComparison = {
        Equals: 0,
        GreaterThan: 1,
        GreaterThanEqual: 2,
        LessThan: 3,
        LessThanEqual: 4,
        Contains: 5,
        MustContains: 6,
        Matches: 7,
        NotContains: 8,
        NotEqual: 9,
        BeginsWith: 10,
        EndsWith: 11,
        IsBefore: 12,
        IsAfter: 13,
        IsInLast: 14,
        IsNotInLast: 15,
        IsEmpty: 16
    }

    FilterField = {
        Summary: 0,
        SeriesName: 1,
        PublicationStatus: 2,
        Languages: 3,
        AgeRating: 4,
        UserRating: 5,
        Tags: 6,
        CollectionTags: 7,
        Translators: 8,
        Publisher: 10,
        Editor: 11,
        CoverArtist: 12,
        Letterer: 13,
        Colorist: 14,
        Inker: 15,
        Penciller: 16,
        Writers: 17,
        Genres: 18,
        Libraries: 19,
        ReadProgress: 20,
        Formats: 21,
        ReleaseYear: 22,
        ReadTime: 23,
        Path: 24,
        FilePath: 25,
        WantToRead: 26,
        ReadingDate: 27,
        AverageRating: 28,
        Imprint: 29,
        Team: 30,
        Location: 31,
        ReadLast: 32,
        FileSize: 33
    };

    account = {

        login: async (account, pwd) => {

            const username = account || this.loadSetting('default_username')
            const password = pwd || this.loadSetting('default_password')

            if (!username || !password) {
                throw '账号或密码不能为空'
            }

            const res = await Network.post(
                this.buildUrl('/api/Account/login'),
                this.headers,
                {
                    username: username,
                    password: password
                }
            )

            if (this.isChallengeResponse(res)) throw this.cfException()
            if (res.status === 401) {
                throw '账号或密码错误（官方 demo 账号：demouser / Demouser64）'
            }
            if (res.status !== 200) {
                throw `登录失败: HTTP ${res.status}`
            }
            const payload = JSON.parse(res.body)
            this.saveData('token', payload.token)
            this.saveData('apiKey', payload.apiKey)
            this.saveData('token_host', this.baseUrl)
            this.saveData('apiKey_host', this.baseUrl)
            this._cfChecked = true
            await this.refreshReferenceData(true)
            return username
        },

        logout: () => {
            this.deleteData('token')
            this.deleteData('apiKey')
            this.deleteData('token_host')
            this.deleteData('apiKey_host')
            this.deleteData('kavita_libraries')
            this.deleteData('kavita_genres')
            this.deleteData('kavita_authors')
            this.deleteData('kavita_meta_ts')
        },

        registerWebsite: null
    }

    explore = [
        {
            title: "Kavita",
            type: "singlePageWithMultiPart",
            load: async () => {
                await this.ensureCfPassed()
                await this.refreshReferenceData(false)
                const feeds = {}
                const data = {
                    id: 0,
                    name: "",
                    statements: [],
                    combination: 0,
                    sortOptions: {
                        sortField: 4,
                        isAscending: false
                    },
                    limitTo: 0
                }
                const latest = await this.fetchSeriesList(`/api/Series/v2`, { PageNumber: 0, PageSize: 12 }, data)
                if (latest.comics.length) feeds["最新上架"] = latest.comics
                return feeds
            },
        }
    ]

    category = {

        title: "Kavita",
        parts: [
            {
                name: "常用",
                type: "dynamic",
                loader: () => (
                    [
                        {
                            label: "全部",
                            target: {
                                page: 'category',
                                attributes: {
                                    category: '全部',
                                    param: 'all',
                                },
                            },
                        }
                    ]
                )
            },
            {
                name: "书库",
                type: "dynamic",
                loader: () => {
                    const libraries = this.loadData('kavita_libraries')
                    if (!Array.isArray(libraries) || !libraries.length) {
                        return []
                    }
                    return libraries.map((library) => ({
                        label: library.name,
                        target: {
                            page: 'category',
                            attributes: {
                                category: library.name,
                                param: `library:${library.id}`,
                            },
                        },
                    }))
                }
            },
            {
                name: "作者",
                type: "dynamic",
                loader: () => {
                    const authors = this.loadData('kavita_authors')
                    if (!Array.isArray(authors) || !authors.length) {
                        return []
                    }
                    return authors.map((author) => ({
                        label: author.name,
                        target: {
                            page: 'category',
                            attributes: {
                                category: author.name,
                                param: `author:${author.id}`,
                            },
                        },
                    }))
                }
            },
            {
                name: "题材",
                type: "dynamic",
                loader: () => {
                    const genres = this.loadData('kavita_genres')
                    if (!Array.isArray(genres) || !genres.length) {
                        return []
                    }
                    return genres.map((genre) => ({
                        label: genre.title,
                        target: {
                            page: 'category',
                            attributes: {
                                category: genre.title,
                                param: `genre:${genre.id}`,
                            },
                        },
                    }))
                }
            },
        ],

        enableRankingPage: false,
    }

    categoryComics = {

        load: async (category, param, options, page) => {
            await this.ensureCfPassed()
            await this.refreshReferenceData(false)
            const pageSize = 30
            const data = {
                statements: [],
                combination: 0,
                sortOptions: {
                    sortField: 4,
                    isAscending: false
                },
                limitTo: 0
            }

            if (options && options.length) {
                const [sortField, isAscending] = options[0].split(',')
                data.sortOptions.sortField = parseInt(sortField)
                data.sortOptions.isAscending = isAscending === 'true'
            }

            const params = (typeof param === 'string' ? param : '').split(":")
            if (params[0] === 'library' && params[1]) {
                const libraryId = params[1]
                data.statements.push({
                    comparison: this.FilterComparison.Equals,
                    field: this.FilterField.Libraries,
                    value: libraryId
                })
            }

            if (params[0] === 'genre' && params[1]) {
                const genreId = params[1]
                data.statements.push({
                    comparison: this.FilterComparison.Equals,
                    field: this.FilterField.Genres,
                    value: genreId
                })
            }

            if (params[0] === 'author' && params[1]) {
                const authorId = params[1]
                data.statements.push({
                    comparison: this.FilterComparison.Equals,
                    field: this.FilterField.Writers,
                    value: authorId
                })
            }

            const allowedCategories = ['all', 'library', 'genre', 'author']
            if (!param || !allowedCategories.includes(params[0])) {
                return { comics: [], maxPage: 1 }
            }
            const { comics, totalPages } = await this.fetchSeriesList(`/api/Series/v2`, { PageNumber: page, PageSize: pageSize }, data)
            return {
                comics: comics,
                maxPage: totalPages
            }
        },
        optionList: [
            {
                options: [
                    "4,false-最近添加",
                    "1,true-名称[升序]",
                    "1,false-名称[降序]",
                    "2,false-创建时间[降序]",
                    "2,true-创建时间[升序]",
                    "3,false-修改时间[降序]",
                    "3,true-修改时间[升序]",
                ],
                notShowWhen: null,
                showWhen: null
            }
        ],
    }

    search = {

        load: async (keyword, options, page) => {
            await this.ensureCfPassed()
            const pageSize = 30
            const data = {
                statements: [],
                combination: 0,
                sortOptions: {
                    sortField: 4,
                    isAscending: false
                },
                limitTo: 0
            }

            if (options && options.length) {
                const type = options[0]
                if (type === 'FilePath') {
                    data.statements.push({
                        comparison: this.FilterComparison.Matches,
                        field: this.FilterField.FilePath,
                        value: keyword
                    })
                } else if (type === 'SeriesName') {
                    data.statements.push({
                        comparison: this.FilterComparison.Matches,
                        field: this.FilterField.SeriesName,
                        value: keyword
                    })
                } else {
                    data.statements.push({
                        comparison: this.FilterComparison.Matches,
                        field: this.FilterField.SeriesName,
                        value: keyword
                    }, {
                        comparison: this.FilterComparison.Matches,
                        field: this.FilterField.Summary,
                        value: keyword
                    }, {
                        comparison: this.FilterComparison.Matches,
                        field: this.FilterField.FilePath,
                        value: keyword
                    })
                }
            }

            const { comics, totalPages } = await this.fetchSeriesList(`/api/Series/v2`, { PageNumber: page, PageSize: pageSize }, data)
            return {
                comics: comics,
                maxPage: totalPages
            }

        },

        optionList: [
            {
                type: 'select',
                options: [
                    'All-全部',
                    'SeriesName-名称',
                    'FilePath-文件名',
                ],
                label: '搜索选项'
            }
        ],

        enableTagsSuggestions: false,

        onTagSuggestionSelected: (namespace, tag) => {

            return `${namespace}:${tag}`
        },
    }

    comic = {

        loadInfo: async (id) => {
            await this.ensureCfPassed()
            const data = await this.getJson(`/api/Series/${id}`)
            const metadata = (await this.getJson(`/api/Series/metadata`, { seriesId: id })) || {}
            const volume = (await this.getJson(`/api/Series/volumes`, { seriesId: id })) || []
            const chapters = (Array.isArray(volume) ? volume : [])
                .flatMap(item => (item && item.chapters) || [])
                .reduce((map, item) => {
                    const chapterId = item.id
                    let title = item.titleName
                    if (!title && item.files && item.files.length && item.files[0].filePath) {
                        title = item.files[0].filePath.split('/').pop()
                    }
                    map[chapterId] = title || `章节 ${chapterId}`
                    return map
                }, {})
            const writers = Array.isArray(metadata.writers) ? metadata.writers : []
            const genres = Array.isArray(metadata.genres) ? metadata.genres : []
            const tags = Array.isArray(metadata.tags) ? metadata.tags : []
            const authors = writers.map(item => item.name)
            const apiKey = this.apiKey
            const tagSections = {}
            const isReadable = this.isReadable(data.format)
            if (authors.length) tagSections['作者'] = authors
            if (genres.length) tagSections['类型'] = genres.map(item => item.title)
            if (tags.length) tagSections['标签'] = tags.map(item => item.title)
            if (!isReadable) tagSections['提示'] = ['该系列包含的项目暂不支持阅读']
            const info = new ComicDetails({
                title: data.name,
                subtitle: authors.join(', '),
                cover: this.buildUrl(`/api/Image/series-cover`, { seriesId: id, apiKey: apiKey }),
                description: metadata.summary || '暂无简介',
                tags: tagSections,
                chapters,
                updateTime: data.lastChapterAdded,
                uploadTime: data.created,
                url: this.buildUrl(`/api/Series/${id}`)
            })
            return info
        },

        starRating: async (id, rating) => {

        },

        loadEp: async (comicId, epId) => {
            await this.ensureCfPassed()
            const data = await this.getJson(`/api/Series/chapter`, { chapterId: epId })
            if (!data) throw '章节信息为空，请稍后重试'
            const page = data.pages
            const isReadable = this.isReadable(data.format)
            if (!isReadable) {
                throw '该项目暂不支持阅读'
            }
            if (!page || page <= 0) throw '该章节没有可显示的页面'
            const apiKey = this.apiKey
            const extractPdf = data.format === 4
            return { images: Array.from({ length: page }, (_, i) => this.buildUrl(`/api/Reader/image`, { chapterId: epId, page: i, apiKey: apiKey, extractPdf })) }
        },

        onClickTag: (namespace, tag) => {
            if (namespace === '类型') {
                const genres = this.loadData('kavita_genres')
                const genre = Array.isArray(genres) ? genres.find(item => item.title === tag) : null
                if (genre && genre.id) {
                    return {
                        action: 'category',
                        keyword: tag,
                        param: `genre:${genre.id}`
                    }
                }
            }
            if (namespace === '作者') {
                const authors = this.loadData('kavita_authors')
                const author = Array.isArray(authors) ? authors.find(item => item.name === tag) : null
                if (author && author.id) {
                    return {
                        action: 'category',
                        keyword: tag,
                        param: `author:${author.id}`
                    }
                }
            }
            UI.showMessage(`不支持的标签类型: ${namespace}:${tag}`)
        },

        enableTagsTranslate: false,

        onImageLoad: (url, comicId, epId) => ({
            url: url,
            method: "GET",
            headers: this.imageHeaders()
        }),

        onThumbnailLoad: (url) => ({
            headers: this.imageHeaders()
        }),
    }

    onImageLoad(url, comicId, epId) {
        return {
            url: url,
            method: "GET",
            headers: this.imageHeaders()
        }
    }

    onThumbnailLoad(url) {
        return { headers: this.imageHeaders() }
    }

    async refreshReferenceData(force) {
        const token = this.token
        if (!token) {
            this.saveData('kavita_libraries', [])
            this.saveData('kavita_genres', [])
            this.saveData('kavita_authors', [])
            return
        }
        const now = Date.now()
        const last = this.loadData('kavita_meta_ts')
        if (!force && last && now - last < 5 * 60 * 1000) return
        try {
            const [libraries, genres, authors] = await Promise.all([
                this.getJson('/api/Library/libraries'),
                this.getJson('/api/Metadata/genres'),
                this.getJson('/api/metadata/people-by-role?role=3')
            ])
            const libraryList = Array.isArray(libraries) ? libraries.filter((library) => library && library.id) : []
            this.saveData('kavita_libraries', libraryList.map(item => ({ id: item.id, name: item.name })))
            this.saveData('kavita_genres', Array.isArray(genres) ? genres : [])
            this.saveData('kavita_authors', Array.isArray(authors) ? authors.map(item => ({ id: item.id, name: item.name })) : [])
            this.saveData('kavita_meta_ts', now)
        } catch (error) {
            this.saveData('kavita_libraries', [])
            this.saveData('kavita_genres', [])
            this.saveData('kavita_authors', [])

            if (this.isCfError(error) || String(error) === 'Login expired') throw error
        }
    }

    async fetchSeriesList(path, query, data) {
        const { content, page } = await this.postJson(path, query, data)
        const series = Array.isArray(content) ? content : []
        const apiKey = this.apiKey
        const comics = series.map((item) => this.parseSeries(item, apiKey)).filter(Boolean)
        return {
            comics,
            totalPages: page && page.totalPages ? page.totalPages : 1
        }
    }

    parseSeries(series, apiKey) {
        if (!series) return null
        const id = series.id || series.seriesId
        const title = series.name
        return new Comic({
            id: `${id}`,
            title,
            cover: this.buildUrl(`/api/Image/series-cover`, { seriesId: id, apiKey: apiKey }),
        })
    }

    isReadable(format) {
        const readableFormats = [0, 1, 4]
        return readableFormats.includes(format)
    }

    async getJson(path, query) {
    try {
        const res = await Network.get(this.buildUrl(path, query), this.headers)
        this.ensureOk(res)
        const text = res.body
        if (!text) return null
        return JSON.parse(text)
    } catch (e) {
        if (String(e) === 'Login expired') {
            await this.account.login(
                this.loadSetting('default_username'),
                this.loadSetting('default_password')
            )

            const retry = await Network.get(this.buildUrl(path, query), this.headers)
            this.ensureOk(retry)
            return JSON.parse(retry.body)
        }
        throw e
    }
}

    async postJson(path, query, data) {
    try {
        const res = await Network.post(this.buildUrl(path, query), this.headers, data)
        this.ensureOk(res)
        const text = res.body
        if (!text) return { content: null, page: { totalPages: 1 } }
        return {
            content: JSON.parse(text),
            page: this.parsePagination(res.headers)
        }
    } catch (e) {
        if (this.isCfError(e)) throw e
        if (String(e) === 'Login expired') {
            await this.account.login(
                this.loadSetting('default_username'),
                this.loadSetting('default_password')
            )

            const retry = await Network.post(this.buildUrl(path, query), this.headers, data)
            this.ensureOk(retry)

            return {
                content: JSON.parse(retry.body),
                page: this.parsePagination(retry.headers)
            }
        }
        throw e
    }
}

    parsePagination(headers) {
        try {
            const raw = this.headerValue(headers, 'pagination')
            if (!raw) return { totalPages: 1 }
            const parsed = JSON.parse(raw)
            const totalPages = parsed && parsed.totalPages ? parsed.totalPages : 1
            return { totalPages }
        } catch (_) {
            return { totalPages: 1 }
        }
    }

    ensureOk(res) {
    if (!res) throw '请求失败：没有收到响应'

    if (this.isChallengeResponse(res)) throw this.cfException()

    if (res.status === 401 || res.status === 403) {
        this.deleteData('token')
        this.deleteData('apiKey')
        throw 'Login expired'
    }

    if (res.status < 200 || res.status >= 300) {
        throw `请求失败: HTTP ${res.status}`
    }
}

    buildUrl(path, query) {
        let url = path
        if (!/^https?:\/\//i.test(path)) {
            url = `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`
        }
        const qs = this.buildQuery(query)
        return qs ? `${url}?${qs}` : url
    }

    buildQuery(query) {
        if (!query) return ''
        const parts = []
        for (const key of Object.keys(query)) {
            const value = query[key]
            if (value === undefined || value === null) continue
            if (Array.isArray(value)) {
                for (const item of value) {
                    if (item === undefined || item === null) continue
                    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`)
                }
            } else {
                parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
            }
        }
        return parts.join('&')
    }

    formatDate(value) {
        if (!value) return null
        try {
            const date = new Date(value)
            if (Number.isNaN(date.getTime())) return null
            return date.toISOString().split('T')[0]
        } catch (_) {
            return null
        }
    }
}
