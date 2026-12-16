import { readFileSync } from 'node:fs';
// 主动消息 2.0 角色面板底部主按钮的文案守卫。
//
// 两个开关都关着时，底部最显眼的按钮曾写着「关闭 2.0」，看着像要去关一个已经关着的东西。
// 文案必须跟按钮真实会做的事对上：没有可做的事就不显示，只剩取消排期就写取消排期。
import { describe, expect, it } from 'vitest';
import { describeFooterSubmit, describePacingSummary } from '../components/chat/ActiveMsg2SettingsModal';

const base = {
  enabled: false,
  savedEnabled: false,
  globalReady: true,
  taskCount: 0,
  taskEditorOpen: false,
  editing: false,
};

describe('主动消息 2.0 面板底部主按钮', () => {
  it('从没开过、也没有排期：不显示主按钮', () => {
    expect(describeFooterSubmit(base)).toBeNull();
  });

  it('已经关着但还挂着排期：按钮写取消排期，不写「关闭」', () => {
    const action = describeFooterSubmit({ ...base, taskCount: 2 });
    expect(action?.label).toBe('取消全部排期');
    expect(action?.label).not.toMatch(/关闭/);
  });

  it('后台没连上时取消不了远端排期，不给按钮', () => {
    expect(describeFooterSubmit({ ...base, taskCount: 2, globalReady: false })).toBeNull();
  });

  it('已保存是开、面板上刚拨成关：按钮确认这次关闭', () => {
    expect(describeFooterSubmit({ ...base, savedEnabled: true })).toEqual({ label: '确认关闭', danger: true });
  });

  it('开着时只在任务编辑页出现，按新建 / 编辑写', () => {
    expect(describeFooterSubmit({ ...base, enabled: true, savedEnabled: true })).toBeNull();
    expect(describeFooterSubmit({ ...base, enabled: true, savedEnabled: true, taskEditorOpen: true })?.label).toBe('新建任务');
    expect(describeFooterSubmit({ ...base, enabled: true, savedEnabled: true, taskEditorOpen: true, editing: true })?.label).toBe('保存修改');
  });
});

it('formats the role pacing summary with Taiwan rules and keeps the supplied numbers', () => {
  expect(describePacingSummary({maxUnansweredSends:3,minSendGapMinutes:90,dailySendCap:5}))
    .toBe('未回覆時主動聯絡 3 次 · 至少隔 1 小時 30 分鐘 · 每天最多 5 次');
});

it('keeps the character-modal control callbacks intact while localizing the overview and empty schedule', () => {
  const source = readFileSync(new URL('../components/chat/ActiveMsg2SettingsModal.tsx', import.meta.url), 'utf8');
  for (const label of ['啟用主動訊息 2.0','私聊雲端生成','主動頻率','訊息排期','暫無排期','TA 或你安排的訊息會顯示在這裡。']) {
    expect(source).toContain(label);
  }
  expect(source).toContain('僅調整 {char.name}，與系統設定中的角色開關同步。');
  expect(source).toContain('{tasks.length} 項');
  expect(source).toContain('onChange={handleToggleEnabled}');
  expect(source).toContain('onChange={handleToggleInstantChat}');
});
