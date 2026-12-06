#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""MAL 网页抓取：按标题找到条目，抓角色名 + 日配声优 + 主演/配角。
MAL 在本沙箱可达（200），角色区为服务端渲染 HTML，可稳定解析。
只补角色与声优，中文本体仍以内置中文包 / AniList 为准。
"""
import urllib.request, urllib.parse, re, ssl, html as H, time, threading

CTX = ssl.create_default_context(); CTX.check_hostname = False; CTX.verify_mode = ssl.CERT_NONE
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9,ja;q=0.8'}
_lock = threading.Lock()
_cache = {}
_last = [0.0]

def _fetch(url, timeout=20):
    with _lock:
        dt = time.time() - _last[0]
        if dt < 0.55:
            time.sleep(0.55 - dt)
        _last[0] = time.time()
    try:
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            return r.status, r.read().decode('utf-8', 'ignore')
    except Exception as e:
        return 'ERR', str(e)[:90]

def _clean(s):
    return H.unescape(re.sub(r'<[^>]+>', '', s or '')).strip()

def find_mal_id(title, kind='anime'):
    """用 MAL 搜索页按标题找 anime/manga id。返回 (id, matched_title) 或 (None,'')."""
    key = (kind, title)
    if key in _cache:
        return _cache[key]
    url = 'https://myanimelist.net/%s.php?q=%s' % (kind, urllib.parse.quote(title))
    s, h = _fetch(url)
    result = (None, '')
    if s == 200 and isinstance(h, str):
        # 搜索结果：<a href="https://myanimelist.net/anime/52991/Sousou_no_Frieren">...</a>
        m = re.search(r'myanimelist\.net/%s/(\d+)/([^"\'<>]+)' % kind, h)
        if m:
            result = (int(m.group(1)), _clean(m.group(2)))
    _cache[key] = result
    return result

def scrape_characters(mal_id, kind='anime', limit=24):
    """抓角色名 + 日配声优。返回 [{name, nameOriginal, role, voiceActors:[{name}], sourceUrl, image}]"""
    if not mal_id:
        return []
    ck = ('chars', kind, mal_id)
    if ck in _cache:
        return _cache[ck]
    url = 'https://myanimelist.net/%s/%d/x' % (kind, mal_id)
    s, h = _fetch(url)
    chars = []
    if s == 200 and isinstance(h, str):
        idx = h.find('Characters & Voice Actors')
        seg = h[idx:idx + 26000] if idx > 0 else ''
        # 按角色表格分块：<h3 class="h3_characters_voice_actors"><a href=".../character/ID/Name">Name</a></h3>
        blocks = re.split(r'<h3 class="h3_characters_voice_actors">', seg)[1:]
        for b in blocks[:limit]:
            m = re.search(r'/character/(\d+)/[^"\']*">([^<]+)</a>', b)
            if not m:
                continue
            cid, nm = m.group(1), _clean(m.group(2))
            # 角色图
            im = re.search(r'images/characters/[^"\']+\.(?:jpg|png|webp)', b)
            image = 'https://cdn.myanimelist.net/' + im.group(0) if im else ''
            # 主演/配角：紧跟的 <small>Main</small>
            role = '主要角色' if re.search(r'<small>\s*Main\s*</small>', b[:400]) else '重要配角'
            # 声优：/people/ID/Name，其后 <small>Japanese</small>
            vas = []
            for pm in re.finditer(r'/people/(\d+)/[^"\']*">([^<]+)</a>\s*<br>\s*<small>([^<]+)</small>', b):
                lang = _clean(pm.group(3))
                if 'Japanese' in lang:
                    vas.append({'name': _clean(pm.group(2)), 'nameOriginal': '', 'image': ''})
            if not vas:
                # 兜底：任意 language 的第一个
                pm = re.search(r'/people/(\d+)/[^"\']*">([^<]+)</a>', b)
                if pm:
                    vas = [{'name': _clean(pm.group(2)), 'nameOriginal': '', 'image': ''}]
            chars.append({'name': nm, 'nameOriginal': '', 'role': role,
                          'voiceActors': vas, 'image': image,
                          'sourceUrl': 'https://myanimelist.net/character/%s/x' % cid,
                          'source': 'MAL', 'description': ''})
    _cache[ck] = chars
    return chars

def enrich(query_titles, kind='anime', limit=20):
    """给定候选标题列表（中文/英文/罗马音），找到 MAL 条目并抓角色。"""
    for t in query_titles:
        if not t:
            continue
        mid, _ = find_mal_id(t, kind)
        if mid:
            return scrape_characters(mid, kind, limit), mid
    return [], None

if __name__ == '__main__':
    # 自测：英文/罗马音标题
    for title, kind in [('Sousou no Frieren', 'anime'), ('Jujutsu Kaisen', 'anime'), ('Chainsaw Man', 'manga')]:
        mid, mt = find_mal_id(title, kind)
        chars = scrape_characters(mid, kind) if mid else []
        print('%-22s -> id=%s chars=%d' % (title, mid, len(chars)))
        for c in chars[:3]:
            print('    %s [%s] VA=%s' % (c['name'], c['role'], [v['name'] for v in c['voiceActors']]))
