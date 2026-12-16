import { parse, type Rule } from 'postcss';
import { cssSelectorSubject, splitCssSelectors } from './cssRuleSelectors';

const inputScope = /\.sully-chat-(?:inputbar|input-wrap|composer)\b/;
const voiceSelector = /sully-chat-voice-button|aria-label\s*[*^$|~]?=\s*["']?(?:语音输入|語音輸入)/;
// Existing community themes may select the localized control by its original aria-label.
// Translate only known exact selector values at render time, never rewrite saved CSS.
const legacyInputAriaLabels: Record<string, string> = {
    '语音输入': '語音輸入',
    '表情包面板': '貼圖面板',
    '发送文字': '傳送文字',
    '生成回复': '生成回覆',
    '停止回复': '停止回覆',
};
const localizedInputSelector = (selector: string) => selector.replace(
    /\[\s*aria-label\s*=\s*(["'])([^"'\]]+)\1(\s*(?:[iIsS]\s*)?\])/g,
    (full, quote: string, label: string, end: string) => Object.hasOwn(legacyInputAriaLabels, label)
        ? `[aria-label=${quote}${legacyInputAriaLabels[label]}${quote}${end}` : full,
);
const excludeVoice = ':not(:where(.sully-chat-voice-button, .sully-chat-voice-button *))';
const placementOrVisibility = /^(?:display|visibility|opacity|position|inset(?:-.+)?|top|right|bottom|left|transform(?:-.+)?|translate|rotate|scale|grid(?:-.+)?|order|flex(?:-.+)?|(?:min-|max-)?(?:width|height)|margin(?:-.+)?|padding(?:-.+)?|overflow(?:-.+)?|clip(?:-path)?|pointer-events|content)$/;

/** Rendering only: never write compatibility rules back to saved/shared CSS.
 * Legacy input rules predate the microphone. Explicit voice styling wins;
 * broad old rules keep targeting the pre-existing controls and decorations.
 */
export function resolveChatInputCss(css: string, hasInlineVoice = true): string {
    if (!inputScope.test(css) || !hasInlineVoice && !Object.keys(legacyInputAriaLabels).some(label => css.includes(label))) return css;
    try {
        const root = parse(css);
        const rules: Rule[] = [];
        root.walkRules(rule => { rules.push(rule); });
        for (const rule of rules) {
            const selectors = splitCssSelectors(rule.selector).map(s => s.trim());
            const blockWraps = selectors.filter(s => !voiceSelector.test(s) && /\.sully-chat-input-wrap$/.test(s));
            const block = rule.nodes.some(n => n.type === 'decl' && n.prop === 'display' && /^(?:inline-)?block$/i.test(n.value.trim()));
            const canDisplaceOrHide = rule.nodes.some(n => n.type === 'decl' && (placementOrVisibility.test(n.prop)
                || /^(?:color|fill|stroke)$/.test(n.prop) && n.value.trim() === 'transparent'));
            rule.selector = selectors.map(selector => {
                if (!inputScope.test(selector)) return selector;
                selector = localizedInputSelector(selector);
                if (!hasInlineVoice || voiceSelector.test(selector)) return selector;
                // Before voice input, the textarea's next button was emoji.
                selector = selector.replace(/\btextarea(\.sully-chat-textarea)?\s*\+\s*button\b/g,
                    'textarea$1 ~ button:where(.sully-chat-emoji-button)');
                // Pure palette rules can safely color the new control too.
                if (!canDisplaceOrHide) return selector;
                const at = cssSelectorSubject(selector).pseudo;
                return selector.slice(0, at) + excludeVoice + selector.slice(at);
            }).join(',\n');
            if (hasInlineVoice && block && blockWraps.length) {
                // Only block wrappers need horizontal flow. display:contents /
                // grid themes must retain their original placement and sizing.
                const layout = rule.clone({ selector: blockWraps.map(s => `${s}:has(.sully-chat-voice-button)`).join(',\n'), nodes: [] });
                layout.append({ prop: 'display', value: 'flex', important: true });
                rule.after(layout);
            }
        }
        return root.toString();
    } catch {
        // A broken author stylesheet must not prevent the chat from opening.
        return css;
    }
}
