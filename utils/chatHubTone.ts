/**
 * 整合聊天的深淺色與強調色。深色跟隨系統；底色是純中性灰，不用全黑也不帶藍。
 * 聊天室沿用原生畫面，只把共用的中性色與淺彩色類別換成深色版。
 */
import { useSyncExternalStore } from 'react';
import type { ChatTheme } from '../types';

export const CHAT_HUB_NEUTRAL = '#6b6b6b';
export const CHAT_HUB_ACCENTS = [
    { value: CHAT_HUB_NEUTRAL, label: '中性灰' },
    { value: '#2563eb', label: '藍' },
    { value: '#0f766e', label: '青綠' },
    { value: '#15803d', label: '綠' },
    { value: '#b45309', label: '琥珀' },
    { value: '#be3455', label: '玫瑰' },
    { value: '#7c3aed', label: '紫' },
] as const;

/** 只收 #rrggbb：值會寫進樣式表，來源可能是匯入的備份。 */
export const resolveChatHubAccent = (value: unknown): string =>
    typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : CHAT_HUB_NEUTRAL;

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex: string) => {
    const [r, g, b] = rgb(hex).map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrastRatio = (a: string, b: string) => {
    const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
};
export const textOnAccent = (accent: string) =>
    contrastRatio('#ffffff', accent) >= contrastRatio('#1c1c1c', accent) ? '#ffffff' : '#1c1c1c';
const mix = (from: string, to: string, amount: number) => {
    const [a, b] = [rgb(from), rgb(to)];
    return `#${a.map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, '0')).join('')}`;
};
/** 強調色當文字用時，往白或往黑調到看得清為止。 */
export const accentText = (accent: string, dark: boolean) => {
    const surface = dark ? DARK.raised : LIGHT.ground;
    let color = accent;
    for (let step = 1; step <= 20 && contrastRatio(color, surface) < 4.5; step++) color = mix(accent, dark ? '#ffffff' : '#000000', step / 20);
    return color;
};
const hsl = (hex: string) => {
    const [r, g, b] = rgb(hex).map(v => v / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: Math.round(h * 60), s: d ? d / (1 - Math.abs(2 * l - 1)) * 100 : 0, l: l * 100 };
};

export const DARK = { ground: '#232323', surface: '#2d2d2d', raised: '#383838', line: '#424242', text: '#ededed', soft: '#cfcfcf', muted: '#adadad' };
export const LIGHT = { ground: '#f6f6f6', surface: '#ffffff', raised: '#ededed', line: '#e4e4e4', text: '#1f1f1f', soft: '#404040', muted: '#666666' };

const GREYS = ['slate', 'stone', 'gray', 'zinc', 'neutral'];
const HUES: Record<string, string> = {
    red: '239 68 68', rose: '244 63 94', pink: '236 72 153', fuchsia: '217 70 239', purple: '168 85 247', violet: '139 92 246',
    indigo: '99 102 241', blue: '59 130 246', sky: '14 165 233', cyan: '6 182 212', teal: '20 184 166', emerald: '16 185 129',
    green: '34 197 94', lime: '132 204 22', yellow: '234 179 8', amber: '245 158 11', orange: '249 115 22',
};
const SOLID = [50, 55, 60, 65, 70, 75, 80, 85, 90, 95];
const SOME = [40, 50, 60, 70, 80, 90];

/**
 * 卡片自己畫好淺底深字的（內嵌 background）維持原生配色，只換底或只換字都會看不清楚。
 * 執行期的 Tailwind 樣式可能排在後面，所以比重只比單一類別多一個元素；
 * 使用者以 .sully-chat-root 開頭的裝扮 CSS 仍然蓋得過。
 */
const SCOPE = 'html:where([data-chat-hub=dark])';
const OWN = '.sully-chat-card-face[style*=background]';
const SKIP = `:not(:where(${OWN},${OWN} *,[role=switch] *))`;

function darkRules(): string {
    const out: string[] = [];
    const fade = (hex: string, alpha: number) => alpha === 100 ? hex : `rgb(${rgb(hex).join(' ')} / ${alpha / 100})`;
    const rule = (name: string, body: (alpha: number) => string, opacities: readonly number[], options: { skip?: boolean; states?: boolean } = {}) => {
        for (const alpha of [100, ...opacities]) {
            const cls = alpha === 100 ? name : `${name}\\/${alpha}`;
            const guard = options.skip ? SKIP : '';
            const selectors = [`${SCOPE} .${cls}${guard}`];
            if (options.states) selectors.push(`${SCOPE} .hover\\:${cls}${guard}:hover`, `${SCOPE} .active\\:${cls}${guard}:active`);
            out.push(`${selectors.join(',')}{${body(alpha)}}`);
        }
    };
    const paint = (name: string, hex: string, opacities: readonly number[]) => rule(`bg-${name}`, a => `background-color:${fade(hex, a)}`, opacities, { skip: true, states: true });
    const stops = (name: string, value: (alpha: number) => string, opacities: readonly number[]) => {
        for (const stop of ['from', 'to'] as const) rule(`${stop}-${name}`, a => `--tw-gradient-${stop}:${value(a)} var(--tw-gradient-${stop}-position)`, opacities, { skip: true });
        rule(`via-${name}`, a => `--tw-gradient-stops:var(--tw-gradient-from),${value(a)} var(--tw-gradient-via-position),var(--tw-gradient-to)`, opacities, { skip: true });
    };

    // 低透明度的白是疊在深色上的亮邊與按鈕，不動。
    paint('white', DARK.surface, SOLID);
    stops('white', a => fade(DARK.surface, a), SOLID);
    rule('border-white', a => `border-color:${fade(DARK.line, a)}`, [40, ...SOLID], { skip: true });
    rule('text-black', () => `color:${DARK.text}`, [], { skip: true });
    for (const grey of GREYS) {
        const alphas = grey === 'slate' ? SOLID : grey === 'stone' ? SOME : [];
        for (const [shade, hex] of [['50', DARK.ground], ['100', DARK.raised], ['200', '#454545'], ['300', '#555555'], ['700', '#4d4d4d'], ['800', '#4d4d4d'], ['900', '#4d4d4d']]) paint(`${grey}-${shade}`, hex, alphas);
        for (const [shade, hex] of [['900', DARK.text], ['800', DARK.text], ['700', DARK.soft], ['600', DARK.soft], ['500', DARK.muted], ['400', DARK.muted]]) {
            rule(`text-${grey}-${shade}`, a => `color:${fade(hex, a)}`, alphas, { skip: true, states: true });
        }
        for (const shade of ['50', '100', '200', '300']) rule(`border-${grey}-${shade}`, a => `border-color:${fade(shade === '300' ? '#5a5a5a' : DARK.line, a)}`, alphas, { skip: true });
        for (const [shade, hex] of [['50', DARK.ground], ['100', DARK.raised], ['200', '#454545']]) stops(`${grey}-${shade}`, a => fade(hex, a), grey === 'slate' ? SOME : []);
        out.push(`${SCOPE} :is(${['300', '400', '500'].map(shade => `.placeholder\\:text-${grey}-${shade}`).join(',')})::placeholder{color:${DARK.muted}}`);
        out.push(`${SCOPE} :is(.divide-${grey}-50,.divide-${grey}-100,.divide-${grey}-200)>*+*{border-color:${DARK.line}}`);
    }
    for (const [hue, channels] of Object.entries(HUES)) {
        const wash = (strength: number) => (a: number) => `rgb(${channels} / ${Number((strength * a / 100).toFixed(3))})`;
        for (const [shade, strength] of [['50', 0.12], ['100', 0.2], ['200', 0.28]] as const) {
            rule(`bg-${hue}-${shade}`, a => `background-color:${wash(strength)(a)}`, SOME, { states: true });
            stops(`${hue}-${shade}`, wash(strength), []);
        }
        rule(`border-${hue}-100`, a => `border-color:${wash(0.32)(a)}`, SOME);
        rule(`border-${hue}-200`, a => `border-color:${wash(0.4)(a)}`, SOME);
        const light = mix(`#${channels.split(' ').map(v => Number(v).toString(16).padStart(2, '0')).join('')}`, '#ffffff', 0.5);
        for (const shade of ['500', '600', '700', '800', '900', '950']) rule(`text-${hue}-${shade}`, a => `color:${fade(light, a)}`, SOME, { skip: true });
    }
    out.push(`${SCOPE} :is(.bg-\\[\\#f1f5f9\\],.bg-\\[\\#eef2ff\\]){background-color:${DARK.ground}}`);
    out.push(`${SCOPE} :is(.bg-\\[\\#f7f7f7\\],.bg-\\[\\#f7f7f7\\]\\/95){background-color:${DARK.surface}}`);
    out.push(`${SCOPE} :is(input,textarea,select){color-scheme:dark}`);
    // 亮黃底的卡片標題維持原本的深字；嗶嗶的時間線註記原本是給淺底用的褐色。
    out.push(`${SCOPE} .from-yellow-300 :is(.text-yellow-900,.text-yellow-900\\/70){color:#713f12}`);
    out.push(`${SCOPE} .friend-feed-note{--text-secondary:#bdb8ac}`);
    // 一起聽的卡片把原生粉紫寫在 var() 的備用值裡，這裡只在深色時換掉。
    out.push(`html[data-chat-hub=dark] body{--hub-listen-face:linear-gradient(135deg,#40363b 0%,#3b363f 55%,#36383d 100%);--hub-listen-line:#544a50;--hub-listen-title:#ededed;--hub-listen-text:#cbc3cf;--hub-listen-label:#d3b4e6;--hub-listen-muted:#b5adba;--hub-listen-strong:#cfc1f2}`);
    return out.join('\n');
}

let darkCss: string | undefined;

export function buildChatHubCss(accentValue: unknown, dark: boolean): string {
    const accent = resolveChatHubAccent(accentValue);
    const { h, s, l } = hsl(accent);
    const tone = dark ? DARK : LIGHT;
    const vars = Object.entries(tone).map(([key, value]) => `--hub-${key}:${value}`).join(';');
    return `html[data-chat-hub] body{--primary-hue:${h};--primary-sat:${s.toFixed(1)}%;--primary-lightness:${l.toFixed(1)}%;`
        + `--hub-accent:${accent};--hub-on-accent:${textOnAccent(accent)};--hub-accent-text:${accentText(accent, dark)};${vars}}\n`
        + `html:where([data-chat-hub]) .text-primary{color:var(--hub-accent-text)}\n`
        + `html:where([data-chat-hub]) .bg-primary{color:var(--hub-on-accent)}\n`
        + `html:where([data-chat-hub]) :is(.bg-primary-light,.bg-primary\\/5,.bg-primary\\/10){background-color:color-mix(in srgb,var(--hub-accent) 16%,var(--hub-surface))}\n`
        + (dark ? (darkCss ??= darkRules()) : '')
        + `\nhtml:where([data-chat-hub]) :where(.sully-chat-header) .text-indigo-500{color:var(--hub-accent-text)}`;
}

// ─── 給原生聊天室用的目前色調 ────────────────────────────────────────────
export type ChatHubTone = { dark: boolean; accent: string } | null;
let tone: ChatHubTone = null;
const toneListeners = new Set<() => void>();
/** 只由 ChatHubScope 寫入；null 代表不在整合聊天裡，原生畫面完全照舊。 */
export const setChatHubTone = (next: ChatHubTone) => {
    if (tone === next || (tone && next && tone.dark === next.dark && tone.accent === next.accent)) return;
    tone = next;
    toneListeners.forEach(notify => notify());
};
export const useChatHubTone = () => useSyncExternalStore(
    notify => { toneListeners.add(notify); return () => { toneListeners.delete(notify); }; },
    () => tone,
);

/** 只調內建氣泡：預設款的我方跟強調色，深色時角色氣泡改灰底淺字。自製氣泡原樣保留。 */
export function adaptBubbleToHub(theme: ChatTheme, hub: ChatHubTone): ChatTheme {
    if (!hub || theme.type !== 'preset') return theme;
    return {
        ...theme,
        user: theme.id === 'default' || theme.id === 'group_default' ? { ...theme.user, backgroundColor: hub.accent, textColor: textOnAccent(hub.accent) } : theme.user,
        ai: hub.dark ? { ...theme.ai, backgroundColor: DARK.raised, textColor: DARK.text } : theme.ai,
    };
}

// ─── 系統深淺色 ──────────────────────────────────────────────────────────
const darkQuery = () => typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
export const useSystemDark = () => useSyncExternalStore(
    notify => {
        const query = darkQuery();
        query?.addEventListener?.('change', notify);
        return () => query?.removeEventListener?.('change', notify);
    },
    () => !!darkQuery()?.matches,
);
