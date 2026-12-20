import React, { useEffect, useState } from 'react';
import ConfirmDialog from './ConfirmDialog';
import { acknowledgeRecalledSoundNotice, hasRecalledSoundNotice, RECALLED_SOUND_EVENT } from '../../utils/recalledNotificationSound';

export default function RecalledSoundNotice() {
    const [open, setOpen] = useState(hasRecalledSoundNotice);
    useEffect(() => {
        const show = () => setOpen(hasRecalledSoundNotice());
        window.addEventListener(RECALLED_SOUND_EVENT, show);
        show();
        return () => window.removeEventListener(RECALLED_SOUND_EVENT, show);
    }, []);
    const close = () => { acknowledgeRecalledSoundNotice(); setOpen(false); };
    return <ConfirmDialog isOpen={open} title="提示音已停用" confirmText="知道了" cancelText="關閉"
        message="這段提示音曾被誤打包分享，現已停用。本次不會播放該音訊；聊天使用時會恢復預設靜音。其他裝扮不受影響，你可以重新選擇喜歡的提示音。"
        onConfirm={close} onCancel={close} />;
}
