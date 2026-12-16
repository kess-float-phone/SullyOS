import { describe, expect, it } from 'vitest';
import { isThreadsFeedVisible, setThreadsFeedVisible, stageThreadsChatDraft, threadsPermalink } from './threadsChatDraft';

function setupStorage() {
    const data = new Map<string, string>();
    return { getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => { data.set(key, value); } };
}

describe('Threads scoped to an explicit private draft', () => {
    it('defaults to hidden and can be turned off without touching the draft', () => {
        const storage = setupStorage();
        storage.setItem('chat_draft_alpha', '不用改我');
        expect(isThreadsFeedVisible(storage)).toBe(false);
        setThreadsFeedVisible(true, storage);
        expect(isThreadsFeedVisible(storage)).toBe(true);
        setThreadsFeedVisible(false, storage);
        expect(isThreadsFeedVisible(storage)).toBe(false);
        expect(storage.getItem('chat_draft_alpha')).toBe('不用改我');
    });
    it('appends only the chosen post as a marked quote and preserves the original draft', () => {
        const storage = setupStorage();
        storage.setItem('chat_draft_alpha', '我本來想說的話');
        storage.setItem('chat_draft_beta', '別的角色');
        const current = { username: 'authorized.account', text: '這是一句\n下一句 https://example.com/a', mediaType: 'TEXT' };
        expect(stageThreadsChatDraft(current, 'alpha', storage)).toBe('staged');
        const draft = storage.getItem('chat_draft_alpha')!;
        expect(draft).toContain('我本來想說的話\n\n【外部引文｜來源：Threads @authorized.account');
        expect(draft).toContain('> 這是一句\n> 下一句 ［連結略］');
        expect(draft).not.toContain('https://example.com');
        expect(storage.getItem('chat_draft_beta')).toBe('別的角色');
        expect(stageThreadsChatDraft({...current, text: '不能加入第二篇'}, 'alpha', storage)).toBe('already-attached');
        expect(storage.getItem('chat_draft_alpha')).toBe(draft);
    });
    it('rejects a missing target and limits quote length', () => {
        const storage = setupStorage();
        const post = { username: '', text: '甲'.repeat(501), mediaType: null };
        expect(() => stageThreadsChatDraft(post, '', storage)).toThrow();
        expect(stageThreadsChatDraft(post, 'alpha', storage)).toBe('staged');
        expect(storage.getItem('chat_draft_alpha')).toContain('甲'.repeat(500) + '…');
        expect(storage.getItem('chat_draft_alpha')).not.toContain('甲'.repeat(501));
    });
    it('only opens canonical HTTPS Threads post links and strips tracking', () => {
        expect(threadsPermalink('https://www.threads.net/@a.b/post/ABC-1?x=tracking')).toBe('https://www.threads.net/@a.b/post/ABC-1');
        expect(threadsPermalink('https://www.threads.com/@a/post/a')).not.toBeNull();
        for (const bad of ['javascript:alert(1)', 'https://threads.com.evil.test/@x/post/x',
            'https://evil.test@threads.com/@a/post/b', 'http://threads.com/@p/post/a', 'https://threads.com/account']) {
            expect(threadsPermalink(bad)).toBeNull();
        }
    });
});
