import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CafeLoungeView from '../../components/bank/CafeLoungeView';
import { themes } from '../../components/bank/CafePosterTheme';
import type { BankPatisserieOrder } from '../../types';
import { migrateBankStateToV3 } from './bankMigration';
import { cafeRank, categoryNames } from './cafeRecipeEngine';
import { cafeGuestLabel, cafeOrderHint, cafeRequestLineLabel, cafeShiftTitleLabel, cafeStaffLabel, cafeTagLabel } from './cafeDisplayCopy';

it('renders Taiwan café copy without rewriting guest dialogue, rank, order keys or shop name', () => {
    const {shop} = migrateBankStateToV3(null, [], '2026-12-17');
    const order: BankPatisserieOrder = {
        id: 'order-stable', seatLabel: '1 號桌', guestName: '手账插画师', category: 'drink',
        preference: '云纹挂壁', hintLabel: '微弧冰饮 · 云纹挂壁',
        requestLine: '请给我原样的冰饮。', rewardAp: 0, fulfilled: false,
    };
    shop.patisserieStudio!.orders = [order];
    const html = renderToStaticMarkup(React.createElement(CafeLoungeView, {
        shop, characters: [], onCook() {}, onServe() {},
    }));
    for (const label of ['咖啡館', '街角新舖', '微狐冰飲 · 雲紋掛壁', '手帳插畫師', order.requestLine]) {
        expect(html).toContain(label);
    }
    expect(shop.shopName).toBe('咖啡馆');
    expect(cafeRank(shop).title).toBe('街角新铺');
    expect(categoryNames.drink).toBe('微弧冰饮');
    expect(order.preference).toBe('云纹挂壁');
    expect(cafeTagLabel(order.preference!)).toBe('雲紋掛壁');
    expect(cafeGuestLabel({...order, isCharacter: true})).toBe(order.guestName);
    expect(themes.find(t=>t.id==='band')?.name).toBe('夜場票根');
});

it('keeps the BankApp tab values and tracking event while translating their labels', () => {
    const source = readFileSync(new URL('../../apps/BankApp.tsx', import.meta.url), 'utf8');
    for (const pair of ["['studio', '料理臺'", "['manage', '店務'", "['report', '帳本'"]) expect(source).toContain(pair);
    expect(source).toContain("trackEvent('切换记账 App 底部标签', { tab: id })");
    expect(source).toContain(' /> 記帳');
});

it('translates Seat 02-04 guests, Dirty hint, duty staff and shift title for display only', () => {
    expect(cafeGuestLabel({ guestName: '独立杂志主编' })).toBe('獨立雜誌主編');
    expect(cafeGuestLabel({ guestName: '赶分镜的原画师' })).toBe('趕分鏡的原畫師');
    expect(cafeGuestLabel({ guestName: '便装溜达的可颂小弟' })).toBe('便裝溜達的可頌小弟');
    expect(cafeGuestLabel({ guestName: '赶分镜的原画师', isCharacter: true })).toBe('赶分镜的原画师');
    expect(cafeTagLabel('Dirty分层')).toBe('Dirty分層');
    expect(cafeOrderHint({ category: 'coffee', hintLabel: '黑猫咖啡 · Dirty分层' })).toBe('黑貓咖啡 · Dirty分層');
    expect(cafeRequestLineLabel('校完最后一页了，能用那只墨镜黑猫杯吗？')).toBe('校完最後一頁了，能用那隻墨鏡黑貓杯嗎？');
    expect(cafeRequestLineLabel('千万别搅散！我想看浓缩压在冰奶上的Dirty分界线，一口闷续命。')).toBe('千萬別攪散！我想看濃縮壓在冰奶上的Dirty分界線，一口悶續命。');
    expect(cafeRequestLineLabel('嘘……别告诉我们老大，我偷偷来买一盘奶油挤得最软的蛋糕。')).toBe('噓……別告訴我們老大，我偷偷來買一盤奶油擠得最軟的蛋糕。');
    expect(cafeStaffLabel('帮工纸袋团')).toBe('幫工紙袋團');
    expect(cafeShiftTitleLabel('完熟草莓纸箱里的融化团子')).toBe('完熟草莓紙箱裡的融化糰子');
});
