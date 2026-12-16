import React from 'react';

/**
 * 使用统计的首次告知弹窗，排在免责弹窗之后，只弹一次。给谁看、点完之后发生什么，
 * 都在 utils/analytics.ts（shouldShowAnalyticsNotice / answerAnalyticsNotice）。
 *
 * 这个组件里不许调 trackEvent：点掉弹窗之前不能有任何上报，弹窗自己也不例外。
 * 文案跟设置页「使用统计」那段和 docs/analytics.md 的边界保持一致，改一处要对另两处。
 */
const AnalyticsNoticePopup: React.FC<{ onAnswer: (participate: boolean) => void }> = ({ onAnswer }) => (
  <div
    className="fixed inset-0 z-[9999] flex items-center justify-center p-5 animate-fade-in"
    role="dialog"
    aria-modal="true"
    aria-labelledby="analytics-notice-title"
  >
    <div className="absolute inset-0 bg-black/60 backdrop-blur-md" />
    <div className="relative w-full max-w-sm bg-white/95 backdrop-blur-xl rounded-[2.5rem] shadow-2xl border border-white/30 overflow-hidden animate-slide-up">
      <div className="pt-7 pb-3 px-6 text-center">
        <h2 id="analytics-notice-title" className="text-lg font-extrabold text-slate-800">使用統計</h2>
      </div>

      <div className="px-6 pb-4 max-h-[55vh] overflow-y-auto no-scrollbar space-y-3">
        <p className="text-[13px] text-slate-600 leading-relaxed">
          SullyOS·糯米機 會收集使用統計，用來看清哪些功能真的有人用、大家設定時卡在哪一步。
        </p>
        <p className="text-[13px] text-slate-600 leading-relaxed">
          只數「哪個頁面被開啟了、哪個功能被用了一次」，各項設定開沒開、選了哪一種，
          以及記憶條數、角色數這類數字落在哪個區間。隨請求一起記下的還有系統與裝置類型、
          螢幕尺寸、語言和國家級的地區。網頁版另外會記這臺裝置開啟頁面花了多久。
        </p>
        <p className="text-[13px] text-slate-600 leading-relaxed">
          <strong className="text-slate-800">不碰你和角色的任何對話、記憶、設定</strong>，不碰你輸入的任何文字，不碰 API 和 MCP 的設定內容。
        </p>
        <p className="text-[12px] text-slate-500 leading-relaxed">
          之後隨時可以在「設定 → 使用統計」裡關掉，功能一點不受影響。
        </p>
      </div>

      <div className="px-6 pb-7 pt-2 space-y-2">
        <button
          onClick={() => onAnswer(true)}
          className="w-full py-3.5 bg-gradient-to-r from-indigo-500 to-purple-500 text-white font-bold rounded-2xl shadow-lg shadow-indigo-200 active:scale-95 transition-transform text-sm"
        >
          好的，參與統計
        </button>
        <button
          onClick={() => onAnswer(false)}
          className="w-full py-3 bg-slate-100 text-slate-500 font-bold rounded-2xl active:scale-95 transition-transform text-sm"
        >
          不參與，關閉統計
        </button>
      </div>
    </div>
  </div>
);

export default AnalyticsNoticePopup;
