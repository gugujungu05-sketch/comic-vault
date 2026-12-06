#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成角色关系图数据 (charRelations)。

数据来源：严格取自 unisearch-zh-pack.json 中角色 desc/roleDetail 已经真实写明的关系，
不编造、不臆测。每条关系 = {a, b, label, type}。
type 用于前端连线配色/样式：family 亲属 / romance 恋人 / friend 好友 /
mentor 师徒 / colleague 同伴同事 / rival 对手 / other 其他。

重跑幂等：先清除所有条目的 charRelations，再按本表重建。
"""
import json, os, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAIN = os.path.join(ROOT, 'server', 'unisearch-zh-pack.json')
COPIES = [
    os.path.join(ROOT, 'data', 'unisearch-zh-pack.json'),
    os.path.join(ROOT, 'desktop', 'host', 'server', 'unisearch-zh-pack.json'),
    os.path.join(ROOT, 'desktop', 'release', 'linux-unpacked', 'resources', 'app.asar.unpacked', 'host', 'server', 'unisearch-zh-pack.json'),
]

# titleZh -> [(a, b, label, type), ...]
R = {
'怪谈上班': [
 ('金率音','白思勋','同期同事 · 室友','colleague'),
 ('金率音','高英恩','同期同事','colleague'),
 ('金率音','朴敏成','同期同事','colleague'),
 ('银河代理','金率音','直属上司','colleague'),
 ('白赦贤','金率音','室友 · 患难交情','friend'),
 ('崔耀元','金率音','敌对 · 设计诱捕','rival'),
 ('布朗','金率音','关键互动','other'),
 ('李子贤','银河代理','D组同事','colleague'),
 ('柳在官','崔耀元','灾害管理局同事','colleague'),
 ('柳在官','李星海','旧交','friend'),
 ('李星海','姜以学','旧交','friend'),
 ('姜以学','崔耀元','旧交 · 打探线索','friend'),
],
'不出道就完蛋了': [
 ('柳建佑','朴炆旲','同一人·前世今生','other'),
 ('裴世珍','李世珍','本名同源（A/B 区分）','other'),
 ('柳建佑','裴世珍','TeSTAR 队友','colleague'),
 ('柳建佑','李世珍','TeSTAR 队友','colleague'),
 ('柳建佑','金来彬','TeSTAR 队友','colleague'),
 ('柳建佑','宣雅炫','TeSTAR 队友','colleague'),
 ('柳建佑','车尤金','TeSTAR 队友','colleague'),
 ('柳清佑','朴炆旲','同期练习生','colleague'),
 ('车尤金','金来彬','同属舞线','colleague'),
 ('清丽','彩律','VTIC 队长与中心','colleague'),
 ('清丽','信旿','VTIC 队长与成员','colleague'),
 ('清丽','朱丹','VTIC 队长与成员','colleague'),
 ('清丽','비한','VTIC 队长与前主唱','colleague'),
 ('彩律','信旿','VTIC 同龄队友','colleague'),
],
'葬送的芙莉莲': [
 ('芙莉莲','菲伦','师徒','mentor'),
 ('芙莉莲','修塔尔克','冒险队友','colleague'),
 ('菲伦','修塔尔克','冒险队友','colleague'),
 ('修塔尔克','艾冉','师徒','mentor'),
 ('芙莉莲','辛美尔','勇者小队队友','colleague'),
 ('辛美尔','海塔','勇者小队队友','colleague'),
 ('辛美尔','艾冉','勇者小队队友','colleague'),
 ('海塔','菲伦','抚养照料','family'),
 ('芙莉莲','芙兰梅','师徒','mentor'),
 ('芙兰梅','塞莉艾','师徒','mentor'),
 ('赛因','芙莉莲','一度同行','colleague'),
 ('克拉夫特','芙莉莲','山中相遇同行','friend'),
],
'间谍过家家': [
 ('劳埃德·福杰','约尔·福杰','假扮夫妻','romance'),
 ('劳埃德·福杰','阿尼亚·福杰','收养父女','family'),
 ('约尔·福杰','阿尼亚·福杰','临时母女','family'),
 ('约尔·福杰','尤里·布莱尔','姐弟','family'),
 ('阿尼亚·福杰','贝姬·布莱克贝尔','挚友','friend'),
 ('达米安·德斯蒙德','尤恩·埃奇伯格','挚友','friend'),
 ('阿尼亚·福杰','达米安·德斯蒙德','同班同学','colleague'),
 ('劳埃德·福杰','西尔维娅·舍伍德','情报联络人','colleague'),
 ('劳埃德·福杰','弗兰基·富兰克林','情报合作','friend'),
 ('多诺万·德斯蒙德','达米安·德斯蒙德','父子','family'),
],
'十八岁的床': [
 # 依据 namu.wiki 角色条目 + 原作第一章中文译文 + 新浪BL指南 + 微信公众号剧情透（2026-12-06 修正）
 ('姜俊','韩俊宇','姜俊单恋 · 从初中起的「朋友」','romance'),
 ('韩俊宇','韩泰山','迷恋却求而不得 · 霸凌','rival'),
 ('高曜翰','姜俊','特别对待 · 从韩俊宇手里抢走','romance'),
 ('高曜翰','韩俊宇','K.O. · 情敌/权力更替','rival'),
 ('姜俊','韩泰山','暗中被帮助 · 带着算计','other'),
 ('韩俊宇','姜俊','使唤姜俊圆谎还债 · 玩弄','other'),
],
'咒术回战': [
 ('虎杖悠仁','伏黑惠','同学 · 搭档','colleague'),
 ('虎杖悠仁','钉崎野蔷薇','同学 · 搭档','colleague'),
 ('伏黑惠','钉崎野蔷薇','同学','colleague'),
 ('五条悟','虎杖悠仁','师徒','mentor'),
 ('五条悟','伏黑惠','师徒','mentor'),
 ('五条悟','钉崎野蔷薇','师徒','mentor'),
 ('五条悟','乙骨忧太','师徒','mentor'),
 ('五条悟','夏油杰','昔日同窗 · 对立','rival'),
 ('虎杖悠仁','宿傩','宿主','rival'),
 ('禅院真希','禅院真依','双胞胎姐妹','family'),
 ('七海建人','虎杖悠仁','导师','mentor'),
 ('夏油杰','真人','结盟','colleague'),
],
'药屋少女的呢喃': [
 ('猫猫','壬氏','赏识 · 主从','romance'),
 ('猫猫','罗门','养父女','family'),
 ('壬氏','高顺','主从','colleague'),
 ('皇帝','阿多','乳姐弟 · 青梅竹马','family'),
 ('玉叶妃','红娘','主仆','colleague'),
],
'蓝色监狱': [
 ('洁世一','凪诚士郎','Z队队友','colleague'),
 ('凪诚士郎','御影玲王','同校同学','friend'),
 ('糸师凛','糸师冴','兄弟 · 宿敌','rival'),
 ('洁世一','千切豹马','Z队队友','colleague'),
 ('洁世一','蜂乐廻','Z队队友','colleague'),
 ('洁世一','国神炼介','Z队队友','colleague'),
 ('千切豹马','国神炼介','Z队队友','colleague'),
 ('绘心甚八','洁世一','项目总负责人','other'),
],
'我推的孩子': [
 ('星野爱久爱海','星野露比','双胞胎兄妹','family'),
 ('星野爱','星野爱久爱海','母子','family'),
 ('星野爱','星野露比','母女','family'),
 ('星野露比','不知火芙露露','好友','friend'),
 ('星野爱','齐藤美夜子','经纪人与偶像','colleague'),
 ('有马佳奈','黑川茜','剧团同事','colleague'),
 ('鲛岛阿比子','吉祥寺赖子','师徒','mentor'),
],
'电锯人': [
 ('电次','帕瓦','搭档','colleague'),
 ('电次','玛奇玛','主从','colleague'),
 ('早川秋','姬野','搭档','colleague'),
 ('早川秋','电次','监督搭档','colleague'),
 ('三鹰朝','夜','宿主','rival'),
 ('黑濑悠太郎','天童美知子','搭档','colleague'),
 ('电次','蕾塞','好感','romance'),
],
'排球少年': [
 ('日向翔阳','影山飞雄','搭档','colleague'),
 ('泽村大地','菅原孝支','队长与副队长','colleague'),
 ('日向翔阳','关向幸治','初中好友','friend'),
 ('日向翔阳','泉行高','初中好友','friend'),
 ('泽村大地','日向翔阳','队长与队员','colleague'),
],
'进击的巨人': [
 ('艾伦·耶格尔','三笠·阿克曼','义兄妹','family'),
 ('艾伦·耶格尔','阿尔敏·阿诺德','青梅竹马','friend'),
 ('三笠·阿克曼','阿尔敏·阿诺德','青梅竹马','friend'),
 ('艾伦·耶格尔','汉内斯','救命恩人','friend'),
 ('利威尔','艾伦·耶格尔','上司与部下','colleague'),
 ('艾尔文·史密斯','利威尔','团长与班长','colleague'),
 ('艾伦·耶格尔','莱纳·布朗','同期 · 敌对','rival'),
 ('艾伦·耶格尔','贝尔托特·胡佛','104期同期','colleague'),
],
'魔法少女小圆': [
 ('鹿目圆','晓美焰','轮回守护','romance'),
 ('鹿目圆','巴麻美','前后辈','mentor'),
 ('鹿目圆','美树沙耶香','青梅竹马','friend'),
 ('美树沙耶香','上条恭介','暗恋','romance'),
 ('美树沙耶香','佐仓杏子','对立到理解','friend'),
 ('鹿目圆','丘比','契约','other'),
 ('鹿目圆','志筑仁美','同班同学','friend'),
],
'辉夜大小姐想让我告白': [
 ('四宫辉夜','白银御行','互相暗恋','romance'),
 ('白银御行','白银圭','兄妹','family'),
 ('四宫辉夜','早坂爱','主仆','colleague'),
 ('藤原千花','伊井野弥子','崇拜','friend'),
 ('石上优','子安燕','应援对象','romance'),
],
'迷宫饭': [
 ('莱欧斯·托登','法琳·托登','兄妹','family'),
 ('莱欧斯·托登','玛露西尔·多纳托','队友','colleague'),
 ('莱欧斯·托登','森西','队友','colleague'),
 ('莱欧斯·托登','奇尔查克·蒂姆斯','队友','colleague'),
 ('莱欧斯·托登','一月','队友','colleague'),
 ('莱欧斯·托登','半本俊朗','前队友','colleague'),
 ('卡布尔','琳夏','队友 · 暗恋','romance'),
 ('莱欧斯·托登','娜玛莉','前队友','colleague'),
],
'更衣人偶坠入爱河': [
 ('喜多川海梦','五条新菜','恋人','romance'),
 ('五条新菜','五条薰','祖孙','family'),
 ('喜多川海梦','乾纱寿叶','仰慕','friend'),
 ('乾纱寿叶','乾心寿','姐妹','family'),
 ('五条新菜','五条美织','堂姐弟','family'),
],
'流浪地球': [
 ('刘培强','刘启','父子','family'),
 ('刘启','韩朵朵','兄妹','family'),
 ('刘启','王磊','救援队','colleague'),
],
'哪吒之魔童降世': [
 ('哪吒','敖丙','朋友','friend'),
 ('哪吒','殷夫人','母子','family'),
 ('哪吒','李靖','父子','family'),
],
'黑神话：悟空': [
 ('天命人','孙悟空','真相追寻','other'),
 ('孙悟空','二郎神','旧战对手','rival'),
 ('老猴子','天命人','引导','mentor'),
],
'原神': [
 ('旅行者','派蒙','向导搭档','friend'),
 ('旅行者','钟离','相遇相交','friend'),
 ('旅行者','雷电将军','相遇相交','friend'),
],
'红楼梦': [
 ('贾宝玉','林黛玉','木石前盟','romance'),
 ('贾宝玉','薛宝钗','金玉良缘','romance'),
 ('贾宝玉','王熙凤','堂姐弟 · 管家','family'),
 ('贾宝玉','贾母','祖孙','family'),
 ('贾母','林黛玉','外祖孙','family'),
],
'西游记': [
 ('唐僧','孙悟空','师徒','mentor'),
 ('唐僧','猪八戒','师徒','mentor'),
 ('唐僧','沙僧','师徒','mentor'),
 ('唐僧','白龙马','师徒 · 坐骑','mentor'),
 ('孙悟空','猪八戒','师兄弟','colleague'),
],
'三国演义': [
 ('刘备','关羽','桃园结义','friend'),
 ('刘备','张飞','桃园结义','friend'),
 ('关羽','张飞','结义兄弟','friend'),
 ('刘备','诸葛亮','君臣','colleague'),
 ('刘备','曹操','对手','rival'),
],
'水浒传': [
 ('宋江','李逵','主从','friend'),
 ('林冲','鲁智深','好友','friend'),
 ('宋江','林冲','梁山兄弟','colleague'),
 ('武松','宋江','梁山兄弟','colleague'),
],
}


def main():
    data = json.load(open(MAIN, encoding='utf-8'))
    entries = data.get('entries', [])
    by_title = {e.get('titleZh'): e for e in entries}

    # 幂等：先清空
    for e in entries:
        e.pop('charRelations', None)

    total = 0
    missing = []
    for title, rels in R.items():
        e = by_title.get(title)
        if not e:
            missing.append(f'作品不存在: {title}')
            continue
        names = {c.get('name') for c in e.get('characters', [])}
        out = []
        for a, b, label, typ in rels:
            for n in (a, b):
                if n not in names:
                    missing.append(f'{title}: 角色名未匹配 -> {n}')
            out.append({'a': a, 'b': b, 'label': label, 'type': typ})
        e['charRelations'] = out
        total += len(out)

    if missing:
        print('⚠ 校验告警:')
        for m in missing:
            print('  ', m)

    with open(MAIN, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    for dst in COPIES:
        if os.path.exists(os.path.dirname(dst)):
            shutil.copyfile(MAIN, dst)
            print('同步 ->', dst)

    covered = sum(1 for e in entries if e.get('charRelations'))
    print(f'完成：{covered} 部作品 / {total} 条关系')


if __name__ == '__main__':
    main()
