import React, { useId } from 'react';
import { IS_IOS_PACKAGE } from '../../utils/iosPackage';
import { THIRD_PARTY_PUSH_PROVIDERS, getThirdPartyPushProviderMeta, type ThirdPartyPushProviderMeta } from '../../utils/amsgThirdPartyPush';

// iOS 包默认用系统推送（APNs，docs/ios-native-push.md，通知带角色头像），第三方推送 App 是备选；其中 Bark 同样走苹果推送，排第一。
// provider 元数据和 worker 共用、不能读构建开关，所以 iOS 的名字和说明只在界面这层换。
// 审核指南 2.3.10：iOS 包里的文字不提其他移动平台，所以标签也要换掉。
const IOS_PROVIDER_TEXT: Record<ThirdPartyPushProviderMeta['id'], Pick<ThirdPartyPushProviderMeta, 'label' | 'badge' | 'helpText'>> = {
  bark: { label: 'Bark', badge: '走蘋果推播', helpText: '蘋果推播，可顯示角色大頭貼（需公開連結）。經 Bark 伺服器（預設 api.day.app）傳送，正文不加密。貼上 Bark 連結或 Device Key 即可。' },
  wxpusher: { label: 'WxPusher', badge: '個人免費', helpText: '個人免費且無需科學上網。在 WxPusher App 或公眾號取得 SPT_ 開頭的極簡推播 Token 填入即可。' },
  meow: { label: 'MeoW', badge: '備用', helpText: '開啟 MeoW App 設定好暱稱後填入即可。' },
};

/** 设置页列出的第三方推送 App：网页版和安卓包原样，iOS 包换顺序、名字和说明。 */
export const thirdPartyPushProvidersForDisplay = (): readonly ThirdPartyPushProviderMeta[] => IS_IOS_PACKAGE
  ? (['bark', 'wxpusher', 'meow'] as const).map(id => ({ ...getThirdPartyPushProviderMeta(id), ...IOS_PROVIDER_TEXT[id] }))
  : THIRD_PARTY_PUSH_PROVIDERS;

export default function PushModeSelector({ nativeApp, thirdParty, disabled, onSelect }: {
  nativeApp: boolean;
  thirdParty: boolean;
  disabled: boolean;
  onSelect: (mode: 'web-push' | 'third-party') => void;
}) {
  // The guide and notification panel can both be mounted; each needs its own radio group.
  const id = useId();
  const options = [
    { value: 'web-push' as const, title: '系統推播', description: nativeApp ? '僅網頁／PWA 支援，目前的 App 不適用' : IS_IOS_PACKAGE ? '透過 Apple 推播接收通知，顯示角色頭貼（建議）' : '直接透過目前瀏覽器接收通知', selected: !thirdParty, unavailable: nativeApp },
    { value: 'third-party' as const, title: '第三方推播 App', description: '選擇一個推播 App 來接收通知', selected: thirdParty, unavailable: false },
  ];
  return <fieldset className="amsg-push-choice" aria-describedby={`${id}-help`}>
    <legend>通知接收方式<span>二選一</span></legend>
    <p id={`${id}-help`} className="amsg-push-choice-help">選擇一種即可，不需要兩邊都開啟。</p>
    <div className="amsg-push-options">
      {options.map(option => <label key={option.value} className="amsg-push-option" data-selected={option.selected} data-disabled={disabled || option.unavailable}>
        <input type="radio" name={`${id}-push-mode`} value={option.value} checked={option.selected} disabled={disabled || option.unavailable}
          aria-label={option.title} aria-describedby={`${id}-${option.value}-description`} onChange={() => onSelect(option.value)} />
        <span className="amsg-push-option-copy"><strong>{option.title}</strong><small id={`${id}-${option.value}-description`}>{option.description}</small></span>
        {option.selected && <span className="amsg-push-selected" aria-hidden="true">已選擇</span>}
      </label>)}
    </div>
  </fieldset>;
}
