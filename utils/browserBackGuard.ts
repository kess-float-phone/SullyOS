export const BROWSER_BACK_GUARD_KEY = '__sullyOSBrowserBackGuardV1';

type HistoryStateRecord = Record<string, unknown>;

const asHistoryStateRecord = (state: unknown): HistoryStateRecord => (
    state !== null && typeof state === 'object' && !Array.isArray(state)
        ? state as HistoryStateRecord
        : {}
);

export const isBrowserBackGuardState = (state: unknown): boolean => (
    asHistoryStateRecord(state)[BROWSER_BACK_GUARD_KEY] === true
);

export const makeBrowserBackGuardState = (state: unknown): HistoryStateRecord => ({
    ...asHistoryStateRecord(state),
    [BROWSER_BACK_GUARD_KEY]: true,
});

/** history.back() 是非同步的：記下每個視窗還有幾次自己發出、尚未落地的退回。 */
const pendingReleases = new WeakMap<Window, number>();

/** 回到桌面後，把帶守衛標記的同頁紀錄退掉。 */
export function releaseAppBrowserBack(browser: Window) {
    const history = browser.history;
    if (!isBrowserBackGuardState(history.state)) return;
    const count = (delta: number) => pendingReleases.set(browser, (pendingReleases.get(browser) || 0) + delta);
    let disposed = false;
    const release = () => {
        if (disposed || !isBrowserBackGuardState(history.state)) return;
        try {
            history.back();
            count(1);
            // 不隨 disposed 移除：就算馬上又打開 App，這次退回仍要銷帳。
            browser.addEventListener('popstate', () => count(-1), { once: true });
        } catch { /* leave browser history untouched */ }
    };
    browser.addEventListener('popstate', release);
    release();
    return () => {
        disposed = true;
        browser.removeEventListener('popstate', release);
    };
}

/** Reuse the original same-document entry across consecutive system back gestures. */
export function listenForAppBrowserBack(browser: Window, back: () => void) {
    const history = browser.history;
    // 回桌面後立刻重開 App 時，上一次的退回可能還在路上，它不是使用者按返回。
    let ownReleaseInFlight = (pendingReleases.get(browser) || 0) > 0;
    if (!isBrowserBackGuardState(history.state)) {
        try { history.pushState(makeBrowserBackGuardState(history.state), '', browser.location.href); }
        catch { return; }
    }
    let returningToGuard = false;
    const onPop = (event: PopStateEvent) => {
        if (ownReleaseInFlight) {
            ownReleaseInFlight = false;
            // 只把守衛紀錄走回來，不觸發 back()。
            if (!isBrowserBackGuardState(event.state)) history.forward();
            return;
        }
        if (isBrowserBackGuardState(event.state)) {
            if (returningToGuard) {
                returningToGuard = false;
                back();
            }
            return;
        }
        // A new pushState from popstate lacks a fresh user gesture. Mobile browsers
        // may skip that replacement entry on the next hardware back or edge swipe.
        returningToGuard = true;
        try { history.forward(); } catch { returningToGuard = false; back(); }
    };
    browser.addEventListener('popstate', onPop);
    return () => browser.removeEventListener('popstate', onPop);
}
