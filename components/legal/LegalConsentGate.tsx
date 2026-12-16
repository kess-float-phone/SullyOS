import React, { useState } from 'react';
import { acceptLegalConsent, type LegalDocId } from '../../utils/legalConsent';
import LegalDocumentPage, { LEGAL_DOC_TITLES } from './LegalDocumentPage';
import Checkbox from '../os/Checkbox';

const DocLink: React.FC<{ doc: LegalDocId; onOpen: (doc: LegalDocId) => void }> = ({ doc, onOpen }) => (
    // 书名号自带半格空白，下划线只画在标题文字下面，不然看着像链接前多了个空格
    <button type="button" onClick={() => onOpen(doc)} className="font-medium text-primary">
        《<span className="underline underline-offset-2">{LEGAL_DOC_TITLES[doc]}</span>》
    </button>
);

/**
 * 首次启动确认页。确认之前不挂载应用本身，所以来源提醒、统计告知、通知权限申请等都排在它之后。
 * 没有「不同意」按钮：iOS 不允许应用自己退出，不勾选就停在这一页。见 docs/legal-consent.md。
 */
const LegalConsentGate: React.FC<{ needed: boolean; children: React.ReactNode }> = ({ needed, children }) => {
    const [pending, setPending] = useState(needed);
    const [checked, setChecked] = useState(false);
    const [reading, setReading] = useState<LegalDocId | null>(null);

    if (!pending) return <>{children}</>;

    return (
        <div className="fixed inset-0 z-[10000] overflow-y-auto overscroll-contain bg-white text-slate-700 [color-scheme:light] dark:bg-slate-950 dark:text-slate-300 dark:[color-scheme:dark]">
            <div
                className="mx-auto flex min-h-full max-w-md flex-col px-6"
                style={{ paddingTop: 'calc(var(--safe-top, 0px) + 4rem)', paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.5rem)' }}
                {...(reading ? { inert: '' } : {})}
            >
                <h1 className="text-2xl font-bold text-slate-900 dark:text-white">使用前請確認</h1>
                <ul className="mt-8 space-y-5 text-[15px] leading-7">
                    <li>本應用僅面向年滿 18 週歲的使用者。</li>
                    <li>角色的回覆由 AI 模型生成，不是真人，內容可能不準確。</li>
                    <li>聊天內容儲存在本機，併傳送給你自己配置的模型服務商。專案方不接收你的聊天內容。</li>
                </ul>
                <p className="mt-5 text-[15px] leading-7">
                    詳細說明見<DocLink doc="terms" onOpen={setReading} />和<DocLink doc="privacy" onOpen={setReading} />。
                </p>

                <div className="mt-auto pt-10">
                    <Checkbox
                        checked={checked}
                        onChange={setChecked}
                        className="items-start gap-3 text-sm leading-6 [&>span:first-child]:mt-1"
                        label="我已年滿 18 週歲，並已閱讀並同意《使用者協議》和《隱私政策》"
                    />
                    <button
                        type="button"
                        disabled={!checked}
                        onClick={() => { acceptLegalConsent(); setPending(false); }}
                        className="mt-5 w-full rounded-2xl bg-primary py-3.5 text-sm font-bold text-white transition active:scale-[.98] disabled:bg-slate-200 disabled:text-slate-400 disabled:active:scale-100 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
                    >
                        同意並繼續
                    </button>
                </div>
            </div>
            {reading && <LegalDocumentPage doc={reading} onBack={() => setReading(null)} />}
        </div>
    );
};

export default LegalConsentGate;
