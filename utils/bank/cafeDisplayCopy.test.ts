import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CafeLoungeView from '../../components/bank/CafeLoungeView';
import { themes } from '../../components/bank/CafePosterTheme';
import type { BankPatisserieOrder } from '../../types';
import { migrateBankStateToV3 } from './bankMigration';
import { cafeRank, categoryNames } from './cafeRecipeEngine';
import { cafeGuestLabel, cafeTagLabel } from './cafeDisplayCopy';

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
