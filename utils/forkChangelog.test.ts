import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('二改更新日誌', () => {
  it('列表把二改更新和原作者更新分區，預設來源是原作者', () => {
    const faqSource = readFileSync(path.resolve(__dirname, '../apps/FAQApp.tsx'), 'utf8');
    expect(faqSource).toContain("source?: 'fork' | 'upstream'");
    expect(faqSource).toContain("heading: '二改更新'");
    expect(faqSource).toContain("heading: '原作者更新'");
    expect(faqSource).toContain("(entry.source ?? 'upstream') === section.source");
  });

  it('二改條目連到二改詳情頁，詳情頁涵蓋主要二改功能', () => {
    const faqSource = readFileSync(path.resolve(__dirname, '../apps/FAQApp.tsx'), 'utf8');
    const detailSource = readFileSync(path.resolve(__dirname, '../public/changelogs/2026-12-17-fork.html'), 'utf8');
    expect(faqSource).toContain("id: 'changelog-fork-2026-12-17'");
    expect(faqSource).toContain("src: 'changelogs/2026-12-17-fork.html'");
    expect(faqSource).toContain("source: 'fork'");
    expect(detailSource).toContain('lang="zh-TW"');
    for (const topic of ['繁體中文與台灣用語', 'LINE 接入', 'Threads 接入', '即時對話與跨頻道一致', '自備金鑰（BYOK）', '五個生活引擎', '音樂一起聽']) {
      expect(detailSource).toContain(topic);
    }
    // 詳情頁要明說這是二改、不是原作者更新，避免混淆來源。
    expect(detailSource).toContain('不是原作者的更新');
    // 三處功能狀態要寫準確，不能寫成已可用或由角色自行決定。
    expect(detailSource).toContain('指定其他公開帳號讓角色讀的功能目前在介面鎖住，目前未申請 Meta 審查');
    expect(detailSource).not.toContain('可以另外指定一個公開帳號讓角色讀');
    expect(detailSource).toContain('按「立即測試」是強制發送一則，不是讓角色自己決定要不要傳；仍受主動訊息開關和安靜時段限制，關閉或安靜時段內不會馬上傳');
    expect(detailSource).not.toContain('讓角色現在決定要不要傳');
    expect(detailSource).toContain('包裹目前只是登記，還沒接物流查詢');
  });
});
