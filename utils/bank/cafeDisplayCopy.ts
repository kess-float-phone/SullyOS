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

export const cafeTagLabel = (tag: string) => tag === '云纹挂壁' ? '雲紋掛壁' : tag;

export function cafeGuestLabel({ guestName: name, isCharacter }: Pick<BankPatisserieOrder, 'guestName' | 'isCharacter'>) {
    if (isCharacter) return name;
    switch (name) {
        case '手账插画师': return '手帳插畫師';
        case '夜场女贝斯手': return '夜場女貝斯手';
        default: return name;
    }
}

export function cafeOrderHint(order: Pick<BankPatisserieOrder, 'category' | 'hintLabel'>) {
    return order.hintLabel
        .replace(/^(?:圆鼓甜品|微弧冰饮|黑猫咖啡)(?= · )/, cafeCategoryLabel[order.category])
        .replace(/( · )云纹挂壁$/, '$1雲紋掛壁');
}

export function cafeWeatherLabel(label: string) {
    switch (label) {
        case '暴风雨夜场': return '暴風雨夜場';
        case '迷雾': return '迷霧';
        case '多云': return '多雲';
        default: return label;
    }
}
