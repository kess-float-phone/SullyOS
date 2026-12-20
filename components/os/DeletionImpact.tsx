import React from 'react';

/**
 * 刪除確認視窗的說明：分開寫「會刪除」和「會保留」。
 * 只負責顯示；文字必須和該動作實際碰到的資料一致（對照見 utils/deletionImpact.test.ts）。
 */
const DeletionImpact: React.FC<{ removed: string; kept: string }> = ({ removed, kept }) => (
    <div className="space-y-2">
        <p><b className="text-slate-700">會刪除：</b>{removed}</p>
        <p><b className="text-slate-700">會保留：</b>{kept}</p>
        <p>刪除的部分無法復原。</p>
    </div>
);

/** DB.deleteCharacter 只刪角色資料列，不碰 messages、memory_nodes、diaries。 */
export const CharacterDeletionImpact: React.FC = () => (
    <DeletionImpact
        removed="角色資料和設定，包含寫在角色檔案裡的記憶總結與印象，以及僅對 TA 可見的專屬表情分類。"
        kept="這台裝置上的聊天記錄、記憶宮殿裡的記憶和日記。它們不會隨角色一起清除，仍會占用儲存空間。"
    />
);

export default DeletionImpact;
