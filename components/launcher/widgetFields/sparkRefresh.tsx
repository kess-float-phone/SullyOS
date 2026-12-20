/**
 * 「Spark 热帖」的刷新方式：存在 config.sparkRefresh（'cache' | 'manual' | 'auto'）和 config.sparkInterval（小时数字符串）。
 * 选「只显示缓存」就去掉这两个键（默认就是它）。签名同 WidgetInstanceSheet 里 FIELD_EDITORS 的编辑器。
 */
import React from 'react';
import { parseSparkRefresh, SPARK_INTERVAL_HOURS, type SparkRefreshMode } from '../../../utils/launcherWidgetData/online';

const MODES: { mode: SparkRefreshMode; label: string; detail: string }[] = [
    { mode: 'cache', label: '只顯示快取', detail: '只顯示 Spark 裡已有的帖子，從不發請求' },
    { mode: 'manual', label: '手動重新整理', detail: '卡片右上角放一個重新整理按鈕，點了才生成' },
    { mode: 'auto', label: '自動重新整理', detail: '元件在桌面上顯示時，隔一段時間自動生成一次' },
];

export const SparkRefreshFieldEditor = ({ config, onChange }: {
    config: Readonly<Record<string, string>>;
    onChange: (config: Record<string, string>) => void;
}) => {
    const { mode, intervalHours } = parseSparkRefresh(config);
    const pickMode = (next: SparkRefreshMode) => {
        const { sparkRefresh: _mode, sparkInterval: _interval, ...rest } = config;
        if (next === 'cache') onChange(rest);
        else onChange({ ...rest, sparkRefresh: next, ...(next === 'auto' ? { sparkInterval: String(intervalHours) } : {}) });
    };
    return (
        <div className="space-y-1.5">
            {MODES.map(option => {
                const active = option.mode === mode;
                return (
                    <button
                        key={option.mode}
                        type="button"
                        aria-pressed={active}
                        onClick={() => pickMode(option.mode)}
                        className={`w-full min-h-[44px] flex flex-col justify-center px-3 py-2 rounded-2xl text-left transition-colors ${active ? 'bg-[#4b4136] text-white' : 'bg-[#f6f2ec] text-[#4b4136]'}`}
                    >
                        <span className="text-sm font-semibold">{option.label}</span>
                        <span className={`text-[11px] ${active ? 'text-white/75' : 'text-[#8a7a66]'}`}>{option.detail}</span>
                    </button>
                );
            })}
            {mode === 'auto' && (
                <div className="flex gap-1.5 pt-1" role="group" aria-label="自動重新整理間隔">
                    {SPARK_INTERVAL_HOURS.map(hours => (
                        <button
                            key={hours}
                            type="button"
                            aria-pressed={hours === intervalHours}
                            onClick={() => onChange({ ...config, sparkRefresh: 'auto', sparkInterval: String(hours) })}
                            className={`flex-1 min-h-[40px] rounded-xl text-[13px] font-semibold transition-colors ${hours === intervalHours ? 'bg-[#4b4136] text-white' : 'bg-[#f6f2ec] text-[#4b4136]'}`}
                        >
                            {hours} 小時
                        </button>
                    ))}
                </div>
            )}
            {mode !== 'cache' && (
                <p className="px-1 pt-1 text-[11.5px] leading-relaxed text-[#a0522d]">
                    重新整理會呼叫你在 Spark 裡用的模型 API（設定 → API 設定裡的對話 API），每次都會消耗額度。
                </p>
            )}
        </div>
    );
};

export default SparkRefreshFieldEditor;
