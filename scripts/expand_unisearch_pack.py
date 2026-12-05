#!/usr/bin/env python3
"""扩充内置中文检索包：影视 / 游戏 / 音乐 / 中国古典小说。

目标：让这些品类在站内就有中文条目、角色、内容导览和平台信息，
不再只跳外链；所有字段均为中文，外链仅作正版入口补充。
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKS = [
    ROOT / "data" / "unisearch-zh-pack.json",
    ROOT / "server" / "unisearch-zh-pack.json",
    ROOT / "desktop" / "host" / "server" / "unisearch-zh-pack.json",
    # DATA_DIR 回退路径（ROOT/data 存在于随应用发布的 host/data 内），也必须同步，
    # 否则桌面端从 CV_DATA_DIR 外部启动时可能命中旧包导致新分类/新条目缺失。
    ROOT / "desktop" / "host" / "data" / "unisearch-zh-pack.json",
]

ENTRIES = [
    {
        "keys": ["流浪地球", "流浪地球电影", "The Wandering Earth"],
        "titleZh": "流浪地球", "category": "movie", "subCategory": "film",
        "subtitle": "带着地球去流浪", "author": "郭帆（导演）", "artist": "刘慈欣（原著）",
        "publisher": "中影 / 北京登峰国际", "year": "2019", "status": "已上映",
        "tags": ["科幻", "灾难", "亲情", "中国电影", "太空"],
        "description": "太阳即将毁灭，人类联合政府启动“流浪地球”计划：建造上万台行星发动机，推动地球离开太阳系，前往新的恒星。影片以普通家庭的逃生与重逢为线索，把宏大的科幻设定落到父亲承诺、父子和解与家园守望上，是中国科幻电影的代表作之一。",
        "motif": "film-sci", "fx": "starline",
        "vibe": "冰原、星轨与行星发动机尾焰",
        "palette": {"primary": "#76c8ff", "deep": "#123a63", "glow": "#a7e6ff", "soft": "#e7f5ff"},
        "contentGuide": [
            {"title": "计划背景", "text": "太阳危机、联合政府与流浪地球计划的全球协作设定。"},
            {"title": "冰原逃亡", "text": "地表冰封、运输车穿越上海与赤道转向发动机。"},
            {"title": "最后救援", "text": "刘培强空间站任务与地球发动机重启的双线高潮。"},
        ],
        "characters": [
            {"name": "刘培强", "role": "主角", "desc": "航天员，因执行空间站任务长期离家。他把对儿子的亏欠转化为守护地球的决绝，最终以自我牺牲完成关键救援。"},
            {"name": "刘启", "role": "主角", "desc": "刘培强之子，带着妹妹从地下城出走。冲动、倔强，却在冰原逃亡中学会承担，是影片的成长线核心。"},
            {"name": "韩朵朵", "role": "主要角色", "desc": "刘启的妹妹，地下城少女。她的求救广播成为全球救援的情感支点。"},
            {"name": "王磊", "role": "主要角色", "desc": "地球救援队队长，冷静果断，带领小队护送火石，承担最艰难的地面任务。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "哔哩哔哩（正版搜索）", "url": "https://search.bilibili.com/all?keyword=流浪地球", "type": "watch", "language": "中文", "note": "站内搜索正版片源与官方片段"},
            {"site": "豆瓣电影（中文资料）", "url": "https://search.douban.com/movie/subject_search?search_text=流浪地球", "type": "zh", "language": "中文", "note": "评分、演职员与剧情资料"},
        ],
        "cover": "", "source": "内置中文内容包 · 影视",
    },
    {
        "keys": ["哪吒之魔童降世", "哪吒魔童降世", "哪吒"],
        "titleZh": "哪吒之魔童降世", "category": "movie", "subCategory": "film",
        "subtitle": "我命由我不由天", "author": "饺子（导演）", "artist": "饺子",
        "publisher": "彩条屋影业", "year": "2019", "status": "已上映",
        "tags": ["动画", "神话", "成长", "中国电影", "亲情"],
        "description": "元始天尊将混元珠分为魔丸与灵珠，本应降世救世的灵珠被调包，哪吒成了被陈塘关百姓惧怕的“魔童”。他在偏见中长大，却在父母与师父的引导下选择反抗命运：是魔是仙，自己说了算。",
        "motif": "film-fantasy", "fx": "ember",
        "vibe": "火焰、风火轮与反抗命运的金句",
        "palette": {"primary": "#ff8a4c", "deep": "#8a2e1a", "glow": "#ffd166", "soft": "#fff1e6"},
        "contentGuide": [
            {"title": "魔丸降世", "text": "灵珠调包、哪吒出生与陈塘关的恐惧。"},
            {"title": "偏见与友情", "text": "哪吒与敖丙的相遇、隐瞒与对决。"},
            {"title": "天劫并肩", "text": "二人共同承受天劫，完成“我命由我”的抉择。"},
        ],
        "characters": [
            {"name": "哪吒", "role": "主角", "desc": "魔丸转世，外表顽劣、内心渴望认同。母亲陪他踢毽子的片段，是角色从孤独走向被理解的关键。"},
            {"name": "敖丙", "role": "主角", "desc": "灵珠转世，龙族复兴的希望。温和克制，却在责任与友情之间做出自己的选择。"},
            {"name": "殷夫人", "role": "主要角色", "desc": "哪吒母亲，斩妖除魔也抽空陪孩子玩耍。她用行动告诉哪吒：他不是妖怪。"},
            {"name": "李靖", "role": "主要角色", "desc": "陈塘关总兵，笨拙却沉默地爱着儿子，愿意用自己的方式替哪吒承担天劫。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "哔哩哔哩（正版搜索）", "url": "https://search.bilibili.com/all?keyword=哪吒之魔童降世", "type": "watch", "language": "中文", "note": "站内搜索正版片源"},
            {"site": "豆瓣电影（中文资料）", "url": "https://search.douban.com/movie/subject_search?search_text=哪吒之魔童降世", "type": "zh", "language": "中文", "note": "评分与中文影评"},
        ],
        "cover": "", "source": "内置中文内容包 · 影视",
    },
    {
        "keys": ["长安三万里", "长安三万里电影"],
        "titleZh": "长安三万里", "category": "movie", "subCategory": "film",
        "subtitle": "唐诗里的盛唐与失意", "author": "追光动画", "artist": "追光动画",
        "publisher": "追光动画 / 华策影业", "year": "2023", "status": "已上映",
        "tags": ["动画", "历史", "诗歌", "中国电影", "盛唐"],
        "description": "影片以高适的回忆为线索，横跨数十年，串联他与李白在盛唐的相遇、分别、失意与重逢。诗不是装饰，而是人物在仕途、战乱与衰老中保存自我的方式：只要诗在，长安就在。",
        "motif": "film-poetry", "fx": "ink",
        "vibe": "水墨山河、唐诗吟诵与长安夜色",
        "palette": {"primary": "#e7c98b", "deep": "#5b4321", "glow": "#ffe3a3", "soft": "#fbf3e2"},
        "contentGuide": [
            {"title": "少年相逢", "text": "高适与李白在盛唐初遇，诗与剑意气飞扬。"},
            {"title": "漫游与失意", "text": "二人各自求仕，经历扬州、长安与梁宋的聚散。"},
            {"title": "乱世守望", "text": "安史之乱后，诗成为他们彼此确认与自我保存的方式。"},
        ],
        "characters": [
            {"name": "高适", "role": "主角", "desc": "边塞诗人，出身寒门却始终在自己的节奏里积累。沉默、钝感、可靠，是影片的现实主义锚点。"},
            {"name": "李白", "role": "主角", "desc": "浪漫到近乎不羁的诗人。求仕、入幕、流放，一路失败却从未停下把人生写成诗。"},
            {"name": "裴十二", "role": "重要角色", "desc": "裴家才女，文武兼备，以女性视角点出盛唐热闹背后的局限。"},
            {"name": "杜甫", "role": "配角", "desc": "年轻时的杜甫出现在盛唐人群里，后来成为见证乱世诗史的另一条暗线。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "哔哩哔哩（正版搜索）", "url": "https://search.bilibili.com/all?keyword=长安三万里", "type": "watch", "language": "中文", "note": "站内搜索正版片源"},
            {"site": "豆瓣电影（中文资料）", "url": "https://search.douban.com/movie/subject_search?search_text=长安三万里", "type": "zh", "language": "中文", "note": "评分与中文资料"},
        ],
        "cover": "", "source": "内置中文内容包 · 影视",
    },
    {
        "keys": ["卧虎藏龙", "卧虎藏龙电影"],
        "titleZh": "卧虎藏龙", "category": "movie", "subCategory": "film",
        "subtitle": "竹林之上的江湖", "author": "李安（导演）", "artist": "王度庐（原著）",
        "publisher": "索尼经典 / 好机器", "year": "2000", "status": "已上映",
        "tags": ["武侠", "爱情", "江湖", "华语电影"],
        "description": "李慕白退隐江湖前，把青冥剑交给贝勒爷，却牵出玉娇龙擅自盗剑、罗小虎旧情与碧眼狐狸的恩怨。影片以克制镜头写欲望与礼法，以竹林轻功写自由的诱惑：人心里的江湖，比刀剑更难降伏。",
        "motif": "film-wuxia", "fx": "bamboo",
        "vibe": "竹林、青冥剑与压抑的情意",
        "palette": {"primary": "#9fd3a0", "deep": "#24443a", "glow": "#d8f3cf", "soft": "#edf7ee"},
        "contentGuide": [
            {"title": "赠剑与盗剑", "text": "李慕白交出青冥剑，玉娇龙盗剑引动江湖。"},
            {"title": "竹林对峙", "text": "李慕白与玉娇龙在竹梢交手，动作戏成为欲望的镜像。"},
            {"title": "江湖散场", "text": "恩怨落定，人物各自承担选择。"},
        ],
        "characters": [
            {"name": "李慕白", "role": "主角", "desc": "武当宗师，剑术与修为皆高。退隐前想求得内心宁静，却在与玉娇龙的较量里看清自己的执念。"},
            {"name": "玉娇龙", "role": "主角", "desc": "新疆之女，天赋极高、任性骄傲。她偷剑、闯江湖，其实是在试探礼法之外到底有什么。"},
            {"name": "罗小虎", "role": "主要角色", "desc": "“半天云”式豪侠，与玉娇龙有一段热烈旧情，是她野性一面的来处。"},
            {"name": "俞秀莲", "role": "主要角色", "desc": "镖局女当家，稳重、清醒，始终在李慕白身边维持着克制的秩序。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "豆瓣电影（中文资料）", "url": "https://search.douban.com/movie/subject_search?search_text=卧虎藏龙", "type": "zh", "language": "中文", "note": "评分、剧情与影评"},
            {"site": "哔哩哔哩（正版搜索）", "url": "https://search.bilibili.com/all?keyword=卧虎藏龙", "type": "watch", "language": "中文", "note": "站内搜索正版片源"},
        ],
        "cover": "", "source": "内置中文内容包 · 影视",
    },
    {
        "keys": ["黑神话悟空", "黑神话：悟空"],
        "titleZh": "黑神话：悟空", "category": "game", "subCategory": "game",
        "subtitle": "天命人的西游后传", "author": "游戏科学", "artist": "游戏科学",
        "publisher": "游戏科学", "year": "2024", "status": "已发行",
        "tags": ["动作角色扮演", "神话", "国产游戏", "西游", "单机"],
        "description": "游戏以《西游记》之后的世界为舞台，玩家扮演“天命人”，循着老猴子的讲述重走昔日的险路。它没有直接复述取经故事，而是把神佛、妖怪与旧日因果拆成一场关于自由、反抗与身份的黑暗神话。",
        "motif": "game-myth", "fx": "ember",
        "vibe": "金山寺、金箍棒与妖雾",
        "palette": {"primary": "#f0b36b", "deep": "#4a2b12", "glow": "#ffd79a", "soft": "#fff2dd"},
        "contentGuide": [
            {"title": "黑风山", "text": "第一章以黑风山为舞台，学习棍法与定身术，重遇黑熊精。"},
            {"title": "黄风岭", "text": "风沙、黄风怪与灵吉菩萨线索，展开更完整的妖怪因果。"},
            {"title": "小西天", "text": "以极度华丽的佛国场景写黄眉与“真假”之辨。"},
            {"title": "盘丝岭与火焰山", "text": "蜘蛛精、红孩儿与牛魔王，逐渐逼近悟空旧事的核心。"},
        ],
        "characters": [
            {"name": "天命人", "role": "主角", "desc": "玩家操控的猴子，踏遍旧日妖洞，收集六根，逐渐拼出悟空的真相。"},
            {"name": "孙悟空", "role": "主要角色", "desc": "传说中的齐天大圣，在游戏中更多以回忆、残渣与传说的方式存在。"},
            {"name": "老猴子", "role": "主要角色", "desc": "故事讲述者，以看似可靠的叙述引导天命人前行。"},
            {"name": "二郎神", "role": "重要角色", "desc": "与悟空旧战有关的关键人物，贯穿游戏对“胜负”与“因果”的追问。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "TapTap（官方社区）", "url": "https://www.taptap.cn/app/359322", "type": "official", "language": "中文", "note": "官方社区与正版购买入口"},
            {"site": "Steam（正版购买）", "url": "https://store.steampowered.com/search/?term=Black+Myth%3A+Wukong", "type": "official", "language": "多语言", "note": "正版购买页面"},
        ],
        "cover": "", "source": "内置中文内容包 · 游戏",
    },
    {
        "keys": ["原神", "Genshin Impact"],
        "titleZh": "原神", "category": "game", "subCategory": "game",
        "subtitle": "提瓦特大陆的开放世界冒险", "author": "米哈游", "artist": "米哈游",
        "publisher": "米哈游", "year": "2020", "status": "运营中",
        "tags": ["开放世界", "角色扮演", "国产游戏", "奇幻", "元素"],
        "description": "玩家扮演旅行者，在提瓦特大陆寻找失散的血亲。七国各有不同的制度、神话与矛盾；元素反应、角色养成与探索构成玩法主轴，剧情则把个人寻亲线逐渐扩展为对世界规则的追问。",
        "motif": "game-openworld", "fx": "element",
        "vibe": "风起地、元素符文与七国路标",
        "palette": {"primary": "#8fd8ff", "deep": "#1c5a7a", "glow": "#b7f0ff", "soft": "#eaf8ff"},
        "contentGuide": [
            {"title": "蒙德", "text": "自由之国，风神与骑士团的开场，以风元素与开放探索建立基调。"},
            {"title": "璃月", "text": "契约之国，岩神、仙人与凡人的秩序，是剧情第一次真正展开。"},
            {"title": "稻妻", "text": "永恒之国，雷电将军与锁国令，把冲突推向家国层面。"},
            {"title": "须弥 / 枫丹", "text": "智慧与正义之国，世界树、机械与社会议题逐步浮出水面。"},
        ],
        "characters": [
            {"name": "旅行者", "role": "主角", "desc": "来自异世的旅人，为寻找血亲踏遍七国。玩家视角的载体，也不断见证各国的抉择。"},
            {"name": "派蒙", "role": "主要角色", "desc": "旅行者的向导与搭档，承担大量世界观解说与轻喜剧节奏。"},
            {"name": "钟离", "role": "重要角色", "desc": "璃月岩神，契约与秩序的化身。退位后以人类身份观察人间。"},
            {"name": "雷电将军", "role": "重要角色", "desc": "稻妻的雷神，追求永恒，也在与旅行者的相遇中重新理解“变化”。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "TapTap（官方社区）", "url": "https://www.taptap.cn/app/139349", "type": "official", "language": "中文", "note": "国服官方社区与下载"},
            {"site": "米哈游官网", "url": "https://ys.mihoyo.com/", "type": "official", "language": "中文", "note": "游戏官网与版本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 游戏",
    },
    {
        "keys": ["王者荣耀", "王者荣耀游戏"],
        "titleZh": "王者荣耀", "category": "game", "subCategory": "game",
        "subtitle": "5V5 峡谷对战", "author": "腾讯天美", "artist": "腾讯天美",
        "publisher": "腾讯游戏", "year": "2015", "status": "运营中",
        "tags": ["MOBA", "竞技", "国产游戏", "多人对战"],
        "description": "国产 5V5 移动端 MOBA 代表作。玩家选择英雄，在三条兵线与野区之间推进、团战、争夺资源，最终摧毁敌方水晶。英雄取材于历史、神话与原创设定，形成跨作品的国民级角色池。",
        "motif": "game-moba", "fx": "arena",
        "vibe": "王者峡谷、兵线与五杀播报",
        "palette": {"primary": "#e7c878", "deep": "#4b3a12", "glow": "#ffe9a8", "soft": "#fff7df"},
        "contentGuide": [
            {"title": "对线期", "text": "上单、中单、射手、打野、辅助的分工与资源交换。"},
            {"title": "团战期", "text": "暴君、主宰与高地攻防，视野与开团时机决定胜负。"},
            {"title": "英雄体系", "text": "坦克、战士、法师、射手、辅助五大定位与阵容搭配。"},
        ],
        "characters": [
            {"name": "亚瑟", "role": "战士", "desc": "新手引导中的骑士英雄，技能直接、定位稳定，是峡谷秩序感的象征。"},
            {"name": "李白", "role": "刺客", "desc": "以唐代诗人形象重构的刺客，飘逸、高风险，是操作美学的代表。"},
            {"name": "妲己", "role": "法师", "desc": "狐妖形象法师，爆发高、上手快，承担大量新手教学与流行文化传播。"},
            {"name": "鲁班七号", "role": "射手", "desc": "矮小机关师，输出极高但生存能力弱，是“走位”教学的最佳例子。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "官网（正版下载）", "url": "https://pvp.qq.com/", "type": "official", "language": "中文", "note": "游戏官网与赛事信息"},
            {"site": "TapTap（官方社区）", "url": "https://www.taptap.cn/app/110549", "type": "official", "language": "中文", "note": "官方社区与版本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 游戏",
    },
    {
        "keys": ["崩坏星穹铁道", "崩坏：星穹铁道", "星穹铁道"],
        "titleZh": "崩坏：星穹铁道", "category": "game", "subCategory": "game",
        "subtitle": "星穹列车上的银河冒险", "author": "米哈游", "artist": "米哈游",
        "publisher": "米哈游", "year": "2023", "status": "运营中",
        "tags": ["回合制", "角色扮演", "国产游戏", "科幻", "银河"],
        "description": "玩家作为“开拓者”登上星穹列车，与列车组穿行银河，拜访不同星球。每一站都是一种文明样本：冰封的雅利洛、仙舟罗浮、匹诺康尼……叙事把幽默日常与“星神”“命途”的宏大设定并置。",
        "motif": "game-space", "fx": "starline",
        "vibe": "星穹列车、命途光轨与车厢灯光",
        "palette": {"primary": "#9bb7ff", "deep": "#24356b", "glow": "#cbd8ff", "soft": "#eef1ff"},
        "contentGuide": [
            {"title": "雅利洛-VI", "text": "冰封星球与贝洛伯格，学习属性克制和回合制战斗。"},
            {"title": "仙舟罗浮", "text": "长生种、丰饶与药师，东方科幻场景与戏剧冲突。"},
            {"title": "匹诺康尼", "text": "梦境、礼拜堂与钟表匠，叙事进入更抽象的精神领域。"},
        ],
        "characters": [
            {"name": "开拓者", "role": "主角", "desc": "被星穹列车捡到的旅人，玩家视角。选择不同命途会影响战斗定位。"},
            {"name": "三月七", "role": "主要角色", "desc": "列车组气氛担当，冰属性守护者。失忆的她把每次旅行都拍成照片。"},
            {"name": "丹恒", "role": "主要角色", "desc": "冷静寡言的列车组成员，枪与龙角藏着饮月君的过往。"},
            {"name": "姬子", "role": "主要角色", "desc": "星穹列车领航员，温柔坚定，是“开拓”意义的讲述者。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "官网（正版下载）", "url": "https://hsr.hoyoverse.com/zh-cn/", "type": "official", "language": "中文", "note": "游戏官网"},
            {"site": "TapTap（官方社区）", "url": "https://www.taptap.cn/app/222733", "type": "official", "language": "中文", "note": "官方社区与版本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 游戏",
    },
    {
        "keys": ["七里香", "周杰伦七里香"],
        "titleZh": "七里香", "category": "music", "subCategory": "album",
        "subtitle": "周杰伦 2004 年专辑", "author": "周杰伦", "artist": "周杰伦",
        "publisher": "阿尔发音乐", "year": "2004", "status": "已发行",
        "tags": ["华语流行", "专辑", "青春", "节奏布鲁斯"],
        "description": "《七里香》是周杰伦 2004 年发行的专辑，同名主打歌以夏日、雨、庭院与初恋意象构成华语流行里极鲜明的青春记忆。专辑把中式旋律、节奏布鲁斯与说唱拼接得自然，是许多人循环过整个夏天的作品。",
        "motif": "music-pop", "fx": "vinyl",
        "vibe": "夏日雷雨、窗台与旧 CD",
        "palette": {"primary": "#9fd6a0", "deep": "#2f5b3a", "glow": "#d9f2c8", "soft": "#f0f8ea"},
        "contentGuide": [
            {"title": "同名曲", "text": "《七里香》：窗台雨水、初恋与夏日的经典文本。"},
            {"title": "专辑曲目", "text": "《夜曲》《稻香》式生活叙事与快节奏曲目交错。"},
            {"title": "影响", "text": "华语流行融合中式旋律与 节奏布鲁斯 的代表阶段。"},
        ],
        "characters": [
            {"name": "周杰伦", "role": "歌手 / 作曲", "desc": "专辑的创作者与演唱者，把中式意象和节奏布鲁斯结合成极具辨识度的旋律。"},
            {"name": "方文山", "role": "作词", "desc": "同名曲作词者，以画面感强的文字写出“雨下整夜”的青春场景。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "网易云音乐（正版收听）", "url": "https://music.163.com/#/search/m/?s=七里香", "type": "watch", "language": "中文", "note": "站内搜索正版音源"},
            {"site": "QQ音乐（正版收听）", "url": "https://y.qq.com/n/ryqq/search?w=七里香", "type": "watch", "language": "中文", "note": "站内搜索正版音源"},
        ],
        "cover": "", "source": "内置中文内容包 · 音乐",
    },
    {
        "keys": ["倔强", "五月天倔强"],
        "titleZh": "倔强", "category": "music", "subCategory": "song",
        "subtitle": "五月天 · 不服输的青春", "author": "五月天", "artist": "五月天",
        "publisher": "滚石唱片", "year": "2004", "status": "已发行",
        "tags": ["华语摇滚", "励志", "青春", "乐队"],
        "description": "《倔强》是五月天最具代表性的励志摇滚之一。它没有空喊口号，而是把“别人怎么说我不理”的少年执拗写成可以反复循环的旋律，成为考试、跑操、低谷时刻的自我打气曲。",
        "motif": "music-rock", "fx": "spotlight",
        "vibe": "livehouse、吉他反馈与荧光棒",
        "palette": {"primary": "#ff7b7b", "deep": "#7a2430", "glow": "#ffc2c2", "soft": "#fff0f0"},
        "contentGuide": [
            {"title": "原曲", "text": "《倔强》收录于 2004 年专辑《神的孩子都在跳舞》。"},
            {"title": "现场版本", "text": "多年演唱会现场常成为万人合唱段落。"},
            {"title": "主题", "text": "在质疑中坚持自我，把挫折写成继续前进的节奏。"},
        ],
        "characters": [
            {"name": "陈信宏（阿信）", "role": "主唱 / 作词作曲", "desc": "五月天主唱，用直白而准确的词曲把少年情绪写成集体合唱。"},
            {"name": "五月天", "role": "乐队", "desc": "台湾地区华语摇滚乐队，以现场演出和青春叙事建立长期影响力。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "网易云音乐（正版收听）", "url": "https://music.163.com/#/search/m/?s=五月天 倔强", "type": "watch", "language": "中文", "note": "站内搜索正版音源"},
            {"site": "QQ音乐（正版收听）", "url": "https://y.qq.com/n/ryqq/search?w=五月天 倔强", "type": "watch", "language": "中文", "note": "站内搜索正版音源"},
        ],
        "cover": "", "source": "内置中文内容包 · 音乐",
    },
    {
        "keys": ["月亮代表我的心", "邓丽君月亮代表我的心"],
        "titleZh": "月亮代表我的心", "category": "music", "subCategory": "song",
        "subtitle": "邓丽君 · 华语抒情经典", "author": "邓丽君", "artist": "邓丽君",
        "publisher": "宝丽金 / 环球唱片", "year": "1977", "status": "已发行",
        "tags": ["华语抒情", "经典老歌", "月亮", "民谣"],
        "description": "《月亮代表我的心》由邓丽君唱成华语世界最广泛流传的情歌之一。歌词以月亮的恒常映照感情的坚定，旋律朴素、气声细腻，让“你问我爱你有多深”成为几代人的共同记忆。",
        "motif": "music-ballad", "fx": "moon",
        "vibe": "月光、老唱片与温柔气声",
        "palette": {"primary": "#c9d8ff", "deep": "#3a4577", "glow": "#e8edff", "soft": "#f4f6ff"},
        "contentGuide": [
            {"title": "词曲", "text": "孙仪作词、翁清溪作曲，1970 年代由邓丽君唱红。"},
            {"title": "演绎", "text": "气声与咬字把简单旋律唱出层层递进的温柔。"},
            {"title": "流传", "text": "跨越语言与年代，成为华语抒情曲的公共记忆。"},
        ],
        "characters": [
            {"name": "邓丽君", "role": "演唱者", "desc": "华语乐坛最具代表性的抒情歌手之一，以细腻气声与广阔曲目影响数代听众。"},
            {"name": "孙仪", "role": "作词", "desc": "以极简而准确的月亮意象写下华语情歌中最广为流传的歌词之一。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "网易云音乐（正版收听）", "url": "https://music.163.com/#/search/m/?s=月亮代表我的心", "type": "watch", "language": "中文", "note": "站内搜索正版音源"},
            {"site": "QQ音乐（正版收听）", "url": "https://y.qq.com/n/ryqq/search?w=月亮代表我的心", "type": "watch", "language": "中文", "note": "站内搜索正版音源"},
        ],
        "cover": "", "source": "内置中文内容包 · 音乐",
    },
    {
        "keys": ["难忘今宵", "李谷一难忘今宵"],
        "titleZh": "难忘今宵", "category": "music", "subCategory": "song",
        "subtitle": "春晚结束曲 · 团聚的记忆", "author": "李谷一", "artist": "李谷一",
        "publisher": "中央电视台", "year": "1984", "status": "已发行",
        "tags": ["华语歌曲", "春晚", "团圆", "经典"],
        "description": "《难忘今宵》自 1984 年春晚亮相后，成为许多家庭除夕夜的固定尾声。旋律温婉、歌词朴素，把“告别”和“团圆”同时装进一首歌里，也因此带有强烈的集体记忆属性。",
        "motif": "music-festival", "fx": "lantern",
        "vibe": "春晚舞台、灯笼与除夕倒计时",
        "palette": {"primary": "#ff9a6b", "deep": "#7a2f22", "glow": "#ffd39b", "soft": "#fff3e8"},
        "contentGuide": [
            {"title": "首次亮相", "text": "1984 年春节联欢晚会由李谷一演唱。"},
            {"title": "歌词主题", "text": "告别今宵、相约明年，把离别写成团圆的延续。"},
            {"title": "文化记忆", "text": "长期作为春晚结束曲，承载除夕夜的集体情感。"},
        ],
        "characters": [
            {"name": "李谷一", "role": "演唱者", "desc": "中国著名女高音歌唱家，以民歌与抒情唱法影响深远。"},
            {"name": "乔羽", "role": "作词", "desc": "著名词作家，以朴素语言写出最具国民度的团圆歌曲之一。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "哔哩哔哩（正版搜索）", "url": "https://search.bilibili.com/all?keyword=难忘今宵", "type": "watch", "language": "中文", "note": "站内搜索官方舞台与正版音源"},
            {"site": "QQ音乐（正版收听）", "url": "https://y.qq.com/n/ryqq/search?w=难忘今宵", "type": "watch", "language": "中文", "note": "站内搜索正版音源"},
        ],
        "cover": "", "source": "内置中文内容包 · 音乐",
    },
    {
        "keys": ["红楼梦", "石头记"],
        "titleZh": "红楼梦", "category": "classic", "subCategory": "classic",
        "subtitle": "中国古典小说四大名著之一", "author": "曹雪芹", "artist": "曹雪芹 / 高鹗（续）",
        "publisher": "古典小说", "year": "清代", "status": "古典文学",
        "tags": ["中国古典小说", "世情", "家族", "爱情", "四大名著"],
        "description": "《红楼梦》以贾、史、王、薛四大家族的兴衰为背景，写大观园里少男少女的诗社、宴饮、情感与命运。它把日常生活写成一部精密的人情史：宝玉与黛玉的知己之情、宝钗的克制周全、凤姐的机变与末世感，共同构成中国古典小说的高峰。",
        "motif": "classic-dream", "fx": "petal",
        "vibe": "大观园、落花与朱红楼阁",
        "palette": {"primary": "#f2a7b8", "deep": "#6a3048", "glow": "#ffd0da", "soft": "#fff0f4"},
        "contentGuide": [
            {"title": "木石前盟", "text": "黛玉进贾府，宝玉与黛玉的知己之情初现。"},
            {"title": "大观园", "text": "诗社、宴饮、葬花与日常琐事，构成人物命运的细节网络。"},
            {"title": "抄检与凋零", "text": "抄检大观园后，人物逐一走向离散，家族衰败不可逆。"},
            {"title": "结局", "text": "通行本以宝玉出家、家族败落收束，留下“白茫茫大地真干净”。"},
        ],
        "characters": [
            {"name": "贾宝玉", "role": "主角", "desc": "衔玉而生的贾府公子，厌恶功名仕途，珍视女儿天性。他的叛逆与深情是整个故事的轴心。"},
            {"name": "林黛玉", "role": "主角", "desc": "寄居贾府的才女，敏感孤高，诗才与真情并列。和宝玉的“木石前盟”是全书最动人的精神契约。"},
            {"name": "薛宝钗", "role": "主要角色", "desc": "端庄周全、通达人情，代表另一种被广泛认可的女性秩序。她的克制与宝玉的本心形成长久张力。"},
            {"name": "王熙凤", "role": "主要角色", "desc": "贾府实际管理者，精明泼辣、善于理财，也深陷权力与算计之中。"},
            {"name": "贾母", "role": "重要角色", "desc": "贾府最高长辈，疼爱宝玉与黛玉，也是大观园热闹岁月的守护者。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "中国哲学书电子化计划（中文古籍）", "url": "https://ctext.org/wiki.pl?if=gb&res=510548", "type": "zh", "language": "中文", "note": "中文古籍数字化文本入口"},
            {"site": "豆瓣读书（中文版本）", "url": "https://search.douban.com/book/subject_search?search_text=红楼梦", "type": "zh", "language": "中文", "note": "中文版本与整理本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 中国古典小说",
    },
    {
        "keys": ["西游记", "西游"],
        "titleZh": "西游记", "category": "classic", "subCategory": "classic",
        "subtitle": "中国古典小说四大名著之一", "author": "吴承恩", "artist": "吴承恩",
        "publisher": "古典小说", "year": "明代", "status": "古典文学",
        "tags": ["中国古典小说", "神魔", "取经", "四大名著", "冒险"],
        "description": "《西游记》写唐僧师徒四人西天取经，一路收妖伏魔、过山越水。它表面是神魔历险，内里却充满对心性、欲望与制度的讽刺：孙悟空从大闹天宫的“妖”变成取经路上的“徒”，每一步都是约束与自由的拉扯。",
        "motif": "classic-pilgrim", "fx": "rune",
        "vibe": "取经路、经卷与山妖洞府",
        "palette": {"primary": "#f0c26b", "deep": "#6b4310", "glow": "#ffe0a0", "soft": "#fff6e2"},
        "contentGuide": [
            {"title": "大闹天宫", "text": "孙悟空出世、学艺、闹天宫，建立反叛的英雄底色。"},
            {"title": "取经缘起", "text": "唐僧受命西行，五行山下收悟空，后续收白龙马、八戒、沙僧。"},
            {"title": "八十一难", "text": "白骨精、火焰山、女儿国等关卡，把神通、心性与人情逐一考验。"},
            {"title": "灵山取经", "text": "到达灵山、取得真经，师徒各自证得果位。"},
        ],
        "characters": [
            {"name": "孙悟空", "role": "主角", "desc": "齐天大圣，机敏、桀骜、忠心。七十二变与金箍棒是能力，紧箍则是他必须学会的规则。"},
            {"name": "唐僧", "role": "主角", "desc": "取经团队的精神核心，慈悲坚定但常被表象迷惑，是“信念”与“判断”的复杂结合。"},
            {"name": "猪八戒", "role": "主要角色", "desc": "贪吃懒散却也憨直可爱，代表人性里难以消除的欲望与喜剧感。"},
            {"name": "沙僧", "role": "主要角色", "desc": "沉默、稳定、任劳任怨，是团队中最可靠的秩序维护者。"},
            {"name": "白龙马", "role": "重要角色", "desc": "西海龙王之子，化作白马驮唐僧西行，承担最安静也最持久的牺牲。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "中国哲学书电子化计划（中文古籍）", "url": "https://ctext.org/wiki.pl?if=gb&res=458154", "type": "zh", "language": "中文", "note": "中文古籍数字化文本入口"},
            {"site": "豆瓣读书（中文版本）", "url": "https://search.douban.com/book/subject_search?search_text=西游记", "type": "zh", "language": "中文", "note": "中文版本与整理本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 中国古典小说",
    },
    {
        "keys": ["三国演义", "三国志演义"],
        "titleZh": "三国演义", "category": "classic", "subCategory": "classic",
        "subtitle": "中国古典小说四大名著之一", "author": "罗贯中", "artist": "罗贯中",
        "publisher": "古典小说", "year": "明代", "status": "古典文学",
        "tags": ["中国古典小说", "历史", "战争", "四大名著", "群像"],
        "description": "《三国演义》以东汉末年至西晋初年为背景，写群雄逐鹿、魏蜀吴三分天下。它把史事、权谋与民间想象熔成宏大的英雄叙事：桃园结义、赤壁之战、空城计、六出祁山，人物在“义”与“势”之间不断做选择。",
        "motif": "classic-war", "fx": "banner",
        "vibe": "战旗、沙盘与烽火",
        "palette": {"primary": "#e59a65", "deep": "#5d2c1c", "glow": "#ffd0a0", "soft": "#fff1e6"},
        "contentGuide": [
            {"title": "群雄起", "text": "黄巾之乱、讨伐董卓与各地诸侯登场。"},
            {"title": "三分天下", "text": "官渡、赤壁、夷陵等战役奠定魏蜀吴格局。"},
            {"title": "蜀汉北伐", "text": "诸葛亮治蜀与六出祁山，把理想推向耗尽。"},
            {"title": "归晋", "text": "三国相继终结，天下重归一统。"},
        ],
        "characters": [
            {"name": "刘备", "role": "主角", "desc": "蜀汉建立者，以仁德与韧性聚拢人心。桃园结义决定了他一生的情感底色。"},
            {"name": "关羽", "role": "主要角色", "desc": "忠义的化身，万人敌，却也因骄傲失荆州。义与气的代价在他身上最鲜明。"},
            {"name": "张飞", "role": "主要角色", "desc": "勇猛直率，豪饮与暴躁并存，是蜀汉性格最外放的一面。"},
            {"name": "诸葛亮", "role": "主要角色", "desc": "战略家与政治家，隆中对、出师表与北伐构成“知其不可而为之”的悲剧感。"},
            {"name": "曹操", "role": "重要角色", "desc": "魏国奠基者，雄才大略与多疑狠绝并存，是全书最复杂的权力人物。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "中国哲学书电子化计划（中文古籍）", "url": "https://ctext.org/wiki.pl?if=gb&res=847423", "type": "zh", "language": "中文", "note": "中文古籍数字化文本入口"},
            {"site": "豆瓣读书（中文版本）", "url": "https://search.douban.com/book/subject_search?search_text=三国演义", "type": "zh", "language": "中文", "note": "中文版本与整理本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 中国古典小说",
    },
    {
        "keys": ["水浒传", "水浒"],
        "titleZh": "水浒传", "category": "classic", "subCategory": "classic",
        "subtitle": "中国古典小说四大名著之一", "author": "施耐庵", "artist": "施耐庵 / 罗贯中",
        "publisher": "古典小说", "year": "明代", "status": "古典文学",
        "tags": ["中国古典小说", "侠义", "江湖", "四大名著", "群像"],
        "description": "《水浒传》从各路好汉被逼上梁山写起，聚义、受招安、征战、离散构成一条由江湖走向庙堂的悲剧线。它写的是“官逼民反”，也是一群人在义气、欲望与秩序之间寻找位置。",
        "motif": "classic-outlaw", "fx": "rain",
        "vibe": "雨夜、酒旗与梁山泊",
        "palette": {"primary": "#8fa7b8", "deep": "#2b3947", "glow": "#c9dbea", "soft": "#eef3f8"},
        "contentGuide": [
            {"title": "逼上梁山", "text": "林冲、武松、鲁智深等人各自因冤屈、杀戮或世道而落草。"},
            {"title": "聚义", "text": "梁山排座次，建立“替天行道”的江湖秩序。"},
            {"title": "招安", "text": "接受朝廷招安后出征，兄弟情义逐渐被现实消耗。"},
            {"title": "离散", "text": "征方腊后人物零落，理想以惨烈方式收束。"},
        ],
        "characters": [
            {"name": "林冲", "role": "主要角色", "desc": "八十万禁军教头，被高俅一步步逼上梁山。他是“逼上梁山”最典型的人物。"},
            {"name": "武松", "role": "主要角色", "desc": "打虎、杀嫂、血溅鸳鸯楼，勇猛与复仇构成他的强烈轮廓。"},
            {"name": "鲁智深", "role": "主要角色", "desc": "粗中有细、嫉恶如仇，三拳打死镇关西后走上江湖路。"},
            {"name": "宋江", "role": "主角", "desc": "梁山领袖，重义又始终向往被体制接纳。招安决定把全书推向悲剧终点。"},
            {"name": "李逵", "role": "重要角色", "desc": "直率暴烈、对宋江近乎盲从，是梁山最纯粹也最危险的力量。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "中国哲学书电子化计划（中文古籍）", "url": "https://ctext.org/wiki.pl?if=gb&res=457894", "type": "zh", "language": "中文", "note": "中文古籍数字化文本入口"},
            {"site": "豆瓣读书（中文版本）", "url": "https://search.douban.com/book/subject_search?search_text=水浒传", "type": "zh", "language": "中文", "note": "中文版本与整理本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 中国古典小说",
    },
    {
        "keys": ["聊斋志异", "聊斋"],
        "titleZh": "聊斋志异", "category": "classic", "subCategory": "classic",
        "subtitle": "狐鬼世界与人间情义", "author": "蒲松龄", "artist": "蒲松龄",
        "publisher": "古典小说", "year": "清代", "status": "古典文学",
        "tags": ["中国古典小说", "志怪", "狐鬼", "爱情", "讽刺"],
        "description": "《聊斋志异》以短篇志怪写狐、鬼、花妖与人间交往。它并不只是猎奇：许多故事借异类之情写人间不平，借冥府与因果讽刺现实秩序，狐鬼往往比人更重情义。",
        "motif": "classic-ghost", "fx": "lantern",
        "vibe": "荒寺、灯笼与狐火",
        "palette": {"primary": "#a5d6c6", "deep": "#23443d", "glow": "#d8fff2", "soft": "#edfaf5"},
        "contentGuide": [
            {"title": "狐鬼報恩", "text": "异类受人恩惠后以情义回报的故事群。"},
            {"title": "人鬼情缘", "text": "生死相隔仍坚持相守的爱情叙事。"},
            {"title": "世态讽刺", "text": "借冥府、官场与妖异讽刺人间不公。"},
        ],
        "characters": [
            {"name": "蒲松龄", "role": "作者", "desc": "清代文学家，以设茶听闻的方式收集民间异闻，写成这部文言短篇小说集。"},
            {"name": "聂小倩", "role": "名篇人物", "desc": "《聂小倩》中的女鬼，本受老妖驱使，后在宁采臣的正直与帮助下脱离控制。"},
            {"name": "宁采臣", "role": "名篇人物", "desc": "正直书生，面对美色与金钱不动心，成为聊斋中“义”的承担者。"},
            {"name": "婴宁", "role": "名篇人物", "desc": "狐女，爱笑天真。她的笑既是性格，也是对礼教秩序的轻盈冒犯。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "中国哲学书电子化计划（中文古籍）", "url": "https://ctext.org/wiki.pl?if=gb&res=506819", "type": "zh", "language": "中文", "note": "中文古籍数字化文本入口"},
            {"site": "豆瓣读书（中文版本）", "url": "https://search.douban.com/book/subject_search?search_text=聊斋志异", "type": "zh", "language": "中文", "note": "中文版本与整理本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 中国古典小说",
    },
    {
        "keys": ["儒林外史", "儒林"],
        "titleZh": "儒林外史", "category": "classic", "subCategory": "classic",
        "subtitle": "科举时代的士人百态", "author": "吴敬梓", "artist": "吴敬梓",
        "publisher": "古典小说", "year": "清代", "status": "古典文学",
        "tags": ["中国古典小说", "讽刺", "科举", "世情"],
        "description": "《儒林外史》以讽刺笔法写科举制度下的读书人：有人被功名吞噬，有人以隐逸保持清醒，也有人在礼乐理想中寻找另一种生活。它没有单一主角，而是用一连串人物片段构成时代群像。",
        "motif": "classic-satire", "fx": "ink",
        "vibe": "科举榜、笔墨与旧书房",
        "palette": {"primary": "#d7c19b", "deep": "#574729", "glow": "#f5e5c4", "soft": "#faf4e8"},
        "contentGuide": [
            {"title": "科举狂热", "text": "范进中举等名篇，把功名对人的扭曲写得入木三分。"},
            {"title": "名士风流", "text": "部分人物试图以诗酒、礼乐与隐逸对抗功名秩序。"},
            {"title": "理想落空", "text": "理想人物陆续离散，讽刺指向整个时代结构。"},
        ],
        "characters": [
            {"name": "范进", "role": "名篇人物", "desc": "多年应试，中举后喜极而疯。他的遭遇是科举制度对人的异化的经典讽刺。"},
            {"name": "严监生", "role": "名篇人物", "desc": "临死前因灯盏里两根灯草不肯断气，成为中国古典文学中极著名的吝啬形象。"},
            {"name": "杜少卿", "role": "重要角色", "desc": "轻财仗义、蔑视礼法，是作者寄托理想的人物之一。"},
            {"name": "王冕", "role": "开篇人物", "desc": "以隐逸与画梅开篇，为全书一个不被功名收编的价值坐标。"},
        ],
        "relations": [],
        "platforms": [
            {"site": "中国哲学书电子化计划（中文古籍）", "url": "https://ctext.org/wiki.pl?if=gb&res=506835", "type": "zh", "language": "中文", "note": "中文古籍数字化文本入口"},
            {"site": "豆瓣读书（中文版本）", "url": "https://search.douban.com/book/subject_search?search_text=儒林外史", "type": "zh", "language": "中文", "note": "中文版本与整理本信息"},
        ],
        "cover": "", "source": "内置中文内容包 · 中国古典小说",
    },
]


def main() -> None:
    for path in PACKS:
        if not path.exists():
            print(f"跳过不存在：{path}")
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        entries = data.setdefault("entries", [])
        have = {e.get("titleZh") for e in entries}
        added = 0
        for src in ENTRIES:
            if src["titleZh"] in have:
                continue
            entries.append(src)
            have.add(src["titleZh"])
            added += 1
        data["_meta"]["version"] = max(int(data["_meta"].get("version") or 1), 3)
        data["_meta"]["updated"] = "2026-12-05"
        data["_meta"]["note"] = "新增影视/游戏/音乐/中国古典小说全品类中文条目、内容导览与角色介绍。"
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"{path.name}: 新增 {added} 条，现有 {len(entries)} 条")


if __name__ == "__main__":
    main()
