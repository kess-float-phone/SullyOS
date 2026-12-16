import React, { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { closeInstantChatSendHelp, getInstantChatSendHelp, subscribeInstantChatSendHelp } from '../../utils/instantChatSendHelp';
import './chatSendProgress.css';

/** One shared, on-demand help dialog; no chat content, credentials or request state are stored here. */
export default function InstantChatSendHelp() {
    const reason = useSyncExternalStore(subscribeInstantChatSendHelp, getInstantChatSendHelp, () => null);
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    useEffect(() => {
        if (!reason) return;
        const element = dialog.current;
        element?.showModal();
        return () => { element?.close(); };
    }, [reason]);
    useLocalBackHandler(() => { closeInstantChatSendHelp(); return true; }, 160, !!reason);
    if (!reason) return null;
    return createPortal(<dialog ref={dialog} className="instant-send-help" aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); closeInstantChatSendHelp(); }}>
        <h3 id={titleId}>等「傳送中」消失後再離開</h3>
        <div className="instant-send-demo" role="img" aria-label="示意：訊息下方、時間左側顯示「傳送中」。雲端收到後，只會留下時間。">
            <div className="instant-send-demo-bubble">待會見。</div>
            <div className="instant-send-demo-meta"><span className="instant-send-demo-working">傳送中<span>···</span></span><span>12:30</span></div>
            <div className="instant-send-demo-caption">↑ 看到這裡，請再等幾秒</div>
        </div>
        {reason === 'local' && <p className="instant-send-help-notice">這一輪在本機生成。請不要關閉 App，等回覆完成。</p>}
        {reason === 'failed' && <p className="instant-send-help-notice">還沒確認雲端收到。請先檢視聊天中的錯誤提示。</p>}
        <p>每次回覆前都要整理聊天記錄和記憶，會花幾秒準備，<strong>不開啟即時聊天也一樣</strong>。</p>
        <p><strong>「傳送中」消失後，可以離開 App 等回覆。</strong></p>
        <button type="button" className="instant-send-help-close" onClick={closeInstantChatSendHelp}>知道了</button>
    </dialog>, document.body);
}
