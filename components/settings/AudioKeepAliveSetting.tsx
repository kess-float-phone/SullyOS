import React, { useState } from 'react';
import Switch from '../os/Switch';
import { isAudioKeepAliveEnabled, setAudioKeepAliveEnabled } from '../../utils/audioKeepAlive';

/**
 * 设置里的「背景运行」开关：回复生成时切到背景也继续跑。
 * 开关状态的唯一来源是 utils/audioKeepAlive.ts 的两个 accessor，
 * 这里只用本地 state 触发重渲染，不另建存储 key。
 */
export default function AudioKeepAliveSetting() {
    const [enabled, setEnabled] = useState(isAudioKeepAliveEnabled);
    return (
        <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-bold text-slate-600">切到背景也繼續生成回覆</span>
            <Switch aria-label="切到背景也繼續生成回覆" checked={enabled} onChange={next => {
                setEnabled(next);
                setAudioKeepAliveEnabled(next);
            }} />
        </div>
    );
}
