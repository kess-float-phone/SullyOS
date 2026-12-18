# Apple Music（網頁版）
在音樂 App 的設定選 Apple Music，貼上部署者簽發給此網站的 [MusicKit 開發者權杖](https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens)，不是簽署私鑰或 Apple 帳號密碼。另用自己的 Apple Music 訂閱帳號登入。權杖沿用音樂設定與備份的金鑰開關。

切換 App 內頁面不會主動停播；iPhone 鎖屏及切到其他 App 須實機驗證。歌詞比對沿用 LRCLIB，送歌名、歌手、時長，不送 Apple 帳號、權杖或歌單。找不到可選版本或匯入 LRC。私人歌單只有手動按下才向 Apple 讀取，前 25 份、只顯示名稱。

角色只在本機私聊使用選定來源的既有音樂搜尋工具。Apple Music 搜尋結果按角色暫留，分享限本角色最近搜尋的 Apple 官方曲目連結，不會偷偷轉去 YouTube、播放或收藏。只有親自勾選最多 5 個歌單名稱並指定一位角色後，才會在 10 分鐘內把名稱送入該角色本機私聊的模型請求。不送曲目、歌單 ID、帳號或權杖。取消分享、登出、切換來源會停止未來傳送，不能收回已送出的內容。
