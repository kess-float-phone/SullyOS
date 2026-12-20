import { AppID } from '../types';

// Presentation only. The original names still serve stored data, compatibility
// and callers outside the launcher. Never translate custom App names.
const builtinNames = new Map<string, string>([
    [AppID.Character, '神經連結'],
    [AppID.MemoryPalace, '記憶宮殿'],
    [AppID.Call, '電話'],
    [AppID.Room, '小小窩'],
    [AppID.WorldHome, '家園'],
    [AppID.CheckPhone, '查手機'],
    [AppID.FriendFeed, '嗶嗶'],
    [AppID.Date, '見面'],
    [AppID.User, '個人檔案'],
    [AppID.LifeRecord, '生活記錄'],
    [AppID.ChatHub, '糯米聊天'],
    [AppID.Bank, '存錢罐'],
    [AppID.Journal, '交換日記'],
    [AppID.Study, '自習室'],
    [AppID.Novel, '筆友會'],
    [AppID.Songwriting, '寫歌'],
    [AppID.Schedule, '時光契約'],
    [AppID.Worldbook, '世界書'],
    [AppID.HotNews, '熱門消息'],
    [AppID.FAQ, '使用說明'],
    [AppID.Gallery, '相簿'],
    [AppID.XhsFreeRoam, '自由活動'],
    [AppID.XhsStock, '小紅書圖庫'],
    [AppID.Appearance, '外觀'],
    [AppID.Settings, '設定'],
    [AppID.SpecialMoments, '特別時光'],
    [AppID.Music, '音樂'],
    [AppID.AppManager, 'App 管理'],
    [AppID.CharCreatorDev, '捏臉·開發'],
    [AppID.Guidebook, '攻略本'],
    [AppID.LifeSim, '都市人生'],
]);

export function launcherDisplayName(id: string, original: string, isCustom = false): string {
    return isCustom ? original : builtinNames.get(id) ?? original;
}
