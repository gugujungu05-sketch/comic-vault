# -*- coding: utf-8 -*-
"""新增《魔法少女小圆》完整条目：真实角色资料 + AniList 真实图片(base64)。"""
import json, sys, urllib.request, base64, io
from PIL import Image

UA = {'User-Agent': 'Mozilla/5.0'}

def fetch_b64(url, maxw=360):
    try:
        req = urllib.request.Request(url, headers=UA)
        raw = urllib.request.urlopen(req, timeout=20).read()
        im = Image.open(io.BytesIO(raw)).convert('RGB')
        if im.width > maxw:
            im = im.resize((maxw, round(im.height * maxw / im.width)), Image.LANCZOS)
        buf = io.BytesIO(); im.save(buf, 'JPEG', quality=78)
        return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()
    except Exception as e:
        print('  img fail', url, e); return ''

# 真实角色资料（中文圈通用译名 + 公开设定；巴麻美含其著名剧情节点）
CHARS = [
    dict(name='鹿目圆', original='Madoka Kaname / 鹿目まどか', alias='圆神', role='主角',
         aliasStd='鹿目圆', short='小圆', birthday='10月3日', bloodType='', age='14岁', animal='',
         group='魔法少女', roleDetail='本作主人公，最终成为「圆神」',
         desc='就读于见泷原中学二年级的普通少女，性格温柔善良、对谁都很好。与魔法少女巴麻美相遇后卷入魔法少女的战斗与真相之中。在故事终章许下魔法少女的终极愿望，成为掌控整个宇宙因果律的「圆神」，以自身化为规则消除了所有魔法少女的悲剧。',
         traits=['主角', '圆神', '愿望', '温柔'], followUp='剧场版《叛逆的物语》中其「圆神」身份与晓美焰的羁绊进一步展开。',
         img='https://s4.anilist.co/file/anilistcdn/character/large/b37832-lzVj5IkUciLd.jpg'),
    dict(name='晓美焰', original='Homura Akemi / 暁美ほむら', alias='焰魔', role='主角',
         aliasStd='晓美焰', short='焰', birthday='', bloodType='', age='14岁', animal='',
         group='魔法少女', roleDetail='转学生，为拯救小圆而不断轮回',
         desc='突然转入小圆班级的少女，外表冷酷、成绩优异，实则为拯救鹿目圆而反复进行时间轮回的魔法少女。她无数次回到一个月前，试图阻止小圆成为魔法少女，背负着孤独而沉重的使命。剧场版中因执念化身为「焰魔」。',
         traits=['轮回者', '时间魔法', '焰魔', '孤独'], followUp='剧场版《叛逆的物语》揭示其深情与执念，成为另一条世界线的关键。',
         img='https://s4.anilist.co/file/anilistcdn/character/large/b38005-T3NR8p2f021x.jpg'),
    dict(name='巴麻美', original='Mami Tomoe / 巴マミ', alias='学姐', role='主角',
         aliasStd='巴麻美', short='麻美', birthday='', bloodType='', age='', animal='',
         group='魔法少女', roleDetail='资深魔法少女，小圆等人的「学姐」',
         desc='见泷原的资深魔法少女，外表成熟优雅、温柔可靠，常以「前辈」身份照顾后辈，喜爱奶茶与奶酪。武器为黄丝带与燧发枪，绝招「Tiro Finale」。她曾因一场车祸濒死，为活下去与丘比签约成为魔法少女；后来得知魔法少女的残酷真相，在与魔女的战斗中遭遇悲剧性的结局——这一剧情转折成为作品最著名的冲击性场面之一，也让「学姐」成为粉丝间流传的梗。',
         traits=['学姐', '黄丝带', 'Tiro Finale', '资深魔法少女'], followUp='其结局深刻影响了鹿目圆与晓美焰，是推动主线走向的关键人物。',
         img='https://s4.anilist.co/file/anilistcdn/character/large/b38194-gnlnx4XN4HYP.jpg'),
    dict(name='美树沙耶香', original='Sayaka Miki / 美樹さやか', alias='', role='主角',
         aliasStd='美树沙耶香', short='沙耶香', birthday='', bloodType='', age='14岁', animal='',
         group='魔法少女', roleDetail='小圆的好友，成为魔法少女的少女',
         desc='小圆青梅竹马的好友，性格开朗正直、富有正义感。为了帮助心上人上条恭介而成为魔法少女，却在愿望与现实的落差、以及魔法少女身份的真相中逐渐迷失，最终走向悲剧。',
         traits=['正义感', '青梅竹马', '悲剧'], followUp='其经历是小圆理解魔法少女真相的重要一环。',
         img='https://s4.anilist.co/file/anilistcdn/character/large/b38395-d24OayatTB5h.jpg'),
    dict(name='丘比', original='Kyuubey / キュゥべぇ', alias='QB', role='主角',
         aliasStd='丘比', short='QB', birthday='', bloodType='', age='', animal='',
         group='魔法少女契约者', roleDetail='诱导少女签订契约的神秘生物',
         desc='外表可爱的白色神秘生物，以「实现任何愿望」为诱饵，诱导少女们成为魔法少女。它 collecting 魔法少女的灵魂宝石与悲叹之种，背后隐藏着冷酷的宇宙真相与实验目的，是本作核心谜题的关键。',
         traits=['契约', '谜之生物', '真相', 'QB'], followUp='其真实目的贯穿全篇，是推动剧情走向的核心。',
         img='https://s4.anilist.co/file/anilistcdn/character/large/b38566-XzE2iqAodRQK.jpg'),
    dict(name='佐仓杏子', original='Kyouko Sakura / 佐倉杏子', alias='', role='主角',
         aliasStd='佐仓杏子', short='杏子', birthday='', bloodType='', age='', animal='',
         group='魔法少女', roleDetail='独自战斗的流浪魔法少女',
         desc='外表强硬、我行我素的魔法少女，曾因父亲的悲剧而对「为他人许愿」嗤之以鼻，独自在见泷原战斗。与美树沙耶香从对立到相互理解，是作品中重要的对照角色。武器为长枪。',
         traits=['流浪', '长枪', '倔强'], followUp='与沙耶香的关系是剧场版与正片的重要情感线。',
         img='https://s4.anilist.co/file/anilistcdn/character/large/b40006-zOwYYimuiO3m.png'),
    dict(name='志筑仁美', original='Hitomi Shizuki / 志筑仁美', alias='', role='配角',
         aliasStd='志筑仁美', short='仁美', birthday='', bloodType='', age='14岁', animal='',
         group='', roleDetail='小圆的同班同学',
         desc='小圆的同班同学，家境优越、成绩优秀的优等生，与美树沙耶香、上条恭介之间有复杂的情感纠葛。',
         traits=['同班同学', '优等生'], followUp='',
         img='https://s4.anilist.co/file/anilistcdn/character/large/b39584-YxtWll1k1zRe.jpg'),
    dict(name='上条恭介', original='Kyousuke Kamijou / 上条恭介', alias='', role='配角',
         aliasStd='上条恭介', short='恭介', birthday='', bloodType='', age='', animal='',
         group='', roleDetail='沙耶香心上人，小提琴手',
         desc='美树沙耶香暗恋的青梅竹马，曾是天才小提琴手，因意外受伤而放弃演奏。沙耶香许愿让他重新拉琴，由此成为魔法少女。',
         traits=['小提琴', '沙耶香心上人'], followUp='',
         img='https://s4.anilist.co/file/anilistcdn/character/large/b39835-poPdlPsql0Cy.jpg'),
]

def patch(path):
    data = json.load(open(path, encoding='utf-8'))
    if any('魔法少女小圆' in e.get('keys', []) or e.get('titleZh') == '魔法少女小圆' for e in data['entries']):
        print(f'[{path}] 已存在，跳过'); return
    print(f'[{path}] 下载封面与角色图…')
    cover = fetch_b64('https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx9756-QnUGwlwwnsuN.jpg', 400)
    chars = []
    for c in CHARS:
        image = fetch_b64(c['img'])
        chars.append({k: v for k, v in c.items() if k != 'img'} | {'image': image, 'cv': '', 'sourceUrl': ''})
    entry = {
        'keys': ['魔法少女小圆', '魔法少女まどか☆マギカ', 'Mahou Shoujo Madoka Magica', 'Puella Magi Madoka Magica', 'MADOKA', '小圆', '圆神'],
        'titleZh': '魔法少女小圆',
        'subtitle': '魔法少女まどか☆マギカ / 如果魔法少女不曾相遇…',
        'author': ' Magica Quartet（虚渊玄 编剧 / SHAFT 制作）',
        'artist': '苍树梅（うめ）角色原案',
        'publisher': 'SHAFT（2011 年 TV 动画）；芳文社（漫画）',
        'year': '2011-01', 'status': '已完结（含剧场版《叛逆的物语》）',
        'tags': ['魔法少女', '奇幻', '悬疑', '致郁', '治愈', '轮回', 'SHAFT'],
        'description': '见泷原中学的普通少女鹿目圆与晓美焰，因神秘生物丘比的出现，卷入魔法少女的契约与战斗之中。看似「实现愿望」的魔法少女制度背后，隐藏着残酷得令人窒息的真相。\n\n本作以颠覆传统魔法少女题材的黑暗奇幻设定、精良的制作与深刻主题闻名，是二十一世纪最具影响力的动画作品之一。',
        'characters': chars, 'relations': [],
        'platforms': [{'site': '哔哩哔哩（中文·正版）', 'url': 'https://www.bilibili.com/bangumi/media/md2824/', 'type': 'zh', 'note': '中文正版动画（含剧场版）'}],
        'source': 'AniList 真实角色与图片 + 公开作品资料整理',
        'cover': cover, 'motif': 'magical-girl',
        'palette': {'primary': '#f5d34a', 'deep': '#b8860b', 'glow': '#fff3b0', 'soft': '#fffbe8'},
        'vibe': '愿望与代价 · 魔法少女的残酷童话', 'fx': 'twinkle',
    }
    data['entries'].append(entry)
    json.dump(data, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'[{path}] 已新增《魔法少女小圆》，角色数 {len(chars)}')

if __name__ == '__main__':
    for p in sys.argv[1:]:
        patch(p)
