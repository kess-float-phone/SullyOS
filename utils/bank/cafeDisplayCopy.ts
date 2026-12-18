import type { BankPatisserieOrder } from '../../types';

// These are presentation aliases, not recipe tags, saved values or model inputs.
export const cafeCategoryLabel = {
    cake: '圓鼓甜點',
    drink: '微狐冰飲',
    coffee: '黑貓咖啡',
} as const;

const rankLabels = [
    '街角新舖', '鄰里茶座', '午後廚房', '甜點工房', '熟客會館',
    '星冠小館', '城市名片', '金章茶席', '匠心名店', '十星老店',
];
export const cafeRankLabel = (rank: { level: number; title: string }) =>
    rankLabels[rank.level - 1] ?? rank.title;

export const cafeShopLabel = (name: string) => name === '咖啡馆' ? '咖啡館' : name;

export const cafeTagLabel = (tag: string) => tag === '云纹挂壁' ? '雲紋掛壁' : tag === 'Dirty分层' ? 'Dirty分層' : tag;

export function cafeGuestLabel({ guestName: name, isCharacter }: Pick<BankPatisserieOrder, 'guestName' | 'isCharacter'>) {
    if (isCharacter) return name;
    switch (name) {
        case '手账插画师': return '手帳插畫師';
        case '夜场女贝斯手': return '夜場女貝斯手';
        case '独立杂志主编': return '獨立雜誌主編';
        case '赶分镜的原画师': return '趕分鏡的原畫師';
        case '便装溜达的可颂小弟': return '便裝溜達的可頌小弟';
        default: return name;
    }
}

export function cafeOrderHint(order: Pick<BankPatisserieOrder, 'category' | 'hintLabel'>) {
    return order.hintLabel
        .replace(/^(?:圆鼓甜品|微弧冰饮|黑猫咖啡)(?= · )/, cafeCategoryLabel[order.category])
        .replace(/( · )云纹挂壁$/, '$1雲紋掛壁')
        .replace(/( · )Dirty分层$/, '$1Dirty分層');
}

export function cafeWeatherLabel(label: string) {
    switch (label) {
        case '暴风雨夜场': return '暴風雨夜場';
        case '迷雾': return '迷霧';
        case '多云': return '多雲';
        default: return label;
    }
}

const cafeRequestLineLabels: ReadonlyArray<readonly [string, string]> = [
    ['校完最后一页了，能用那只墨镜黑猫杯吗？', '校完最後一頁了，能用那隻墨鏡黑貓杯嗎？'],
    ['千万别搅散！我想看浓缩压在冰奶上的Dirty分界线，一口闷续命。', '千萬別攪散！我想看濃縮壓在冰奶上的Dirty分界線，一口悶續命。'],
    ['嘘……别告诉我们老大，我偷偷来买一盘奶油挤得最软的蛋糕。', '噓……別告訴我們老大，我偷偷來買一盤奶油擠得最軟的蛋糕。'],
];
export function cafeRequestLineLabel(line: string) {
    return cafeRequestLineLabels.reduce((text, [from, to]) => text.replace(from, to), line);
}

export const cafeStaffLabel = (name: string) =>
    name === '帮工纸袋团' ? '幫工紙袋團' : name === '隔壁纸袋团' ? '隔壁紙袋團' : name;

export const cafeShiftTitleLabel = (title: string) =>
    title === '完熟草莓纸箱里的融化团子' ? '完熟草莓紙箱裡的融化糰子' : title;
