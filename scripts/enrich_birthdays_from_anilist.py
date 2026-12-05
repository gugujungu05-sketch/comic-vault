# -*- coding: utf-8 -*-
"""批量从 AniList 拉取角色的真实生日/年龄/血型，沉淀进中文包（真实来源，不编造）。"""
import json, sys, urllib.request, time

URL = 'https://graphql.anilist.co'
QUERY = '''query ($name: String) {
  Character(search: $name) {
    id name { full native }
    dateOfBirth { year month day }
    bloodType age gender
  }
}'''

def get_character(name):
    body = json.dumps({'query': QUERY, 'variables': {'name': name}}).encode()
    req = urllib.request.Request(URL, data=body, headers={'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0'})
    for attempt in range(2):
        try:
            raw = urllib.request.urlopen(req, timeout=15).read()
            d = json.loads(raw)
            return (d.get('data') or {}).get('Character')
        except Exception:
            time.sleep(1.2)
    return None

def fmt_birthday(dob):
    if not dob: return ''
    y, m, day = dob.get('year'), dob.get('month'), dob.get('day')
    if m and day:
        return f'{m}月{day}日' + (f'（{y}年）' if y else '')
    return ''

def patch(path):
    data = json.load(open(path, encoding='utf-8'))
    updated = 0
    for e in data['entries']:
        for c in e['characters']:
            if c.get('birthday') and c.get('bloodType'):
                continue
            # 用罗马音/原名查询，命中率最高
            orig = str(c.get('original', ''))
            candidates = [x.strip() for x in orig.replace('/', ' ').split() if len(x.strip()) >= 3]
            # 优先取英文罗马音（含空格的全名），其次取首段
            queries = []
            if orig: queries.append(orig.split('/')[-1].strip())
            queries += candidates[:2]
            hit = None
            for q in queries:
                hit = get_character(q)
                if hit: break
            if not hit: continue
            dob = fmt_birthday(hit.get('dateOfBirth'))
            changed = False
            if dob and not c.get('birthday'):
                c['birthday'] = dob; changed = True
            if hit.get('bloodType') and not c.get('bloodType'):
                c['bloodType'] = hit['bloodType']; changed = True
            if hit.get('age') and not c.get('age'):
                c['age'] = str(hit['age']); changed = True
            if changed: updated += 1
            time.sleep(0.35)  # 温和限流
    json.dump(data, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'[{path}] 从 AniList 补全 {updated} 个角色的真实生日/血型/年龄')

if __name__ == '__main__':
    for p in sys.argv[1:]: patch(p)
