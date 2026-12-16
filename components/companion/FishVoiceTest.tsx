import React, { useState } from 'react';
import type { APIConfig, CharacterProfile } from '../../types';
import { canSynthesizeSpeech } from '../../utils/ttsRouter';
import { normalizeFishReferenceId, resolveFishModel } from '../../utils/fishAudioTts';
import { testCompanionVoice } from '../../utils/companion/apiTests';
import { CompanionApiTest, type BeginCompanionTest } from './CompanionApiTest';

/** A real Fish request using this form's credentials, without changing the active engine. */
export function FishVoiceTest({ api, characters, begin = () => {} }: {
  api: APIConfig; characters: CharacterProfile[]; begin?: BeginCompanionTest;
}) {
  const [selectedId, setSelectedId] = useState('');
  const char = characters.find(item => item.id === selectedId)
    ?? characters.find(item => item.voiceProfile?.fishReferenceId) ?? characters[0];
  const fishApi: APIConfig = { ...api, ttsProvider: 'fishaudio' };
  const reference = normalizeFishReferenceId(char?.voiceProfile?.fishReferenceId);
  const model = resolveFishModel(char, api);
  return <div className="companion-fish-test">
    {characters.length > 1 && <label>試聽角色<select aria-label="魚聲試聽角色" value={char?.id || ''} onChange={event => setSelectedId(event.target.value)}>
      {characters.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>}
    <p>魚聲模型：{model} · 音色：{reference || '尚未設定 Reference ID'}</p>
    <CompanionApiTest label="測試魚聲並試聽" config={{ apiKey: api.fishAudioApiKey, model, reference, charId: char?.id, speed: char?.voiceProfile?.speed }}
      description="使用目前填寫的魚聲 Key 和角色音色，傳送固定短句並播放；不讀舊音訊快取、不儲存配置或切換引擎，可能產生少量語音用量。"
      disabled={!char || !canSynthesizeSpeech(char, fishApi)} begin={begin}
      run={(signal, progress) => testCompanionVoice(fishApi, char!, signal, progress)}/>
    {!char ? <p>請先新增角色，再設定魚聲音色。</p> : !reference ? <p>請到「神經連結 → 目前角色 → 設定」填寫魚聲 Reference ID。</p>
      : !canSynthesizeSpeech(char, fishApi) && <p>請填寫魚聲 API Key 後測試。</p>}
  </div>;
}
