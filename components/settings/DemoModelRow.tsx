import React from 'react';
import { useOS } from '../../context/OSContext';
import { enterDemoModel, exitDemoModel, isOnDemoModel } from '../../utils/demoModel';
import { hasGuideApi } from '../../utils/firstUseGuide';
import { IS_IOS_PACKAGE } from '../../utils/iosPackage';

/** 设置「API 配置 → 对话」里的演示模式入口，见 docs/fake-llm.md「应用内演示模式」。 */
const DemoModelRow: React.FC = () => {
    const { apiConfig, updateApiConfig } = useOS();
    const on = isOnDemoModel(apiConfig);
    // 开启入口只给 iOS 安装包里还没接好模型的人；已经在演示里时任何平台都留着退出（配置可能随备份导过来）。
    if (!on && (!IS_IOS_PACKAGE || hasGuideApi(apiConfig))) return null;
    return (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-100 bg-emerald-50/60 p-3.5">
            <div>
                <div className="text-xs font-bold text-slate-600">{on ? '已開啟示範模式' : '示範模式'}</div>
                <p className="mt-1 text-[10px] leading-relaxed text-slate-400">
                    {on
                        ? '目前只會顯示固定的示範回覆，不使用 AI。設定自己的模型前，請先離開示範模式。'
                        : '還沒有模型服務時，可以先用固定的回覆試聊。不會連線到網路。'}
                </p>
            </div>
            <button
                type="button"
                onClick={() => (on ? exitDemoModel(updateApiConfig) : enterDemoModel(apiConfig, updateApiConfig))}
                className="shrink-0 rounded-full bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-white active:scale-95"
            >
                {on ? '離開示範模式' : '開啟'}
            </button>
        </div>
    );
};

export default DemoModelRow;
