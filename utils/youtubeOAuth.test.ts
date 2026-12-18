import { describe, expect, it, vi } from 'vitest';
import { requestYouTubeAccessToken, YT_OAUTH_SCOPE, type GisOauth2, type GisTokenResponse } from './youtubeOAuth';

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('./iosPackage', () => ({ IS_IOS_PACKAGE: false }));
vi.stubGlobal('window', { location: { protocol: 'https:', origin: 'https://nuomi.example' } });

/** 假 GIS：記下設定，requestAccessToken 時回傳指定結果。 */
function fakeGis(outcome: { resp?: GisTokenResponse; error?: string }) {
  const configs: any[] = [];
  const requested = vi.fn();
  const gis: GisOauth2 = {
    initTokenClient(config) {
      configs.push(config);
      return {
        requestAccessToken: () => {
          requested();
          if (outcome.error) config.error_callback?.({ type: outcome.error });
          else config.callback(outcome.resp!);
        },
      };
    },
  };
  return { gis, configs, requested };
}

describe('Token Model：只填 Client ID、token 只回傳不存', () => {
  it('用 Client ID 與唯讀範圍要 token，同步開出授權並回傳 access token', async () => {
    const { gis, configs, requested } = fakeGis({ resp: { access_token: 'at', expires_in: 3599, scope: YT_OAUTH_SCOPE } });
    const p = requestYouTubeAccessToken({ clientId: ' cid.apps.googleusercontent.com ', gis });
    expect(requested).toHaveBeenCalledTimes(1); // 同一個事件裡就開窗，不被擋
    await expect(p).resolves.toBe('at');
    expect(configs[0]).toMatchObject({ client_id: 'cid.apps.googleusercontent.com', scope: YT_OAUTH_SCOPE });
    expect(Object.keys(configs[0])).not.toContain('client_secret');
  });

  it('沒填 Client ID 不開窗', async () => {
    const { gis, requested } = fakeGis({});
    await expect(requestYouTubeAccessToken({ clientId: ' ', gis })).rejects.toMatchObject({ code: 'not_configured' });
    expect(requested).not.toHaveBeenCalled();
  });

  it('取消、沒勾範圍、彈窗被擋或關掉都回報對應原因', async () => {
    await expect(requestYouTubeAccessToken({ clientId: 'c', gis: fakeGis({ resp: { error: 'access_denied' } }).gis }))
      .rejects.toMatchObject({ code: 'denied' });
    await expect(requestYouTubeAccessToken({ clientId: 'c', gis: fakeGis({ resp: { access_token: 'x', scope: 'openid' } }).gis }))
      .rejects.toMatchObject({ code: 'denied' });
    await expect(requestYouTubeAccessToken({ clientId: 'c', gis: fakeGis({ error: 'popup_failed_to_open' }).gis }))
      .rejects.toThrow(/彈出視窗/);
    await expect(requestYouTubeAccessToken({ clientId: 'c', gis: fakeGis({ error: 'popup_closed' }).gis }))
      .rejects.toMatchObject({ code: 'popup' });
    await expect(requestYouTubeAccessToken({ clientId: 'c', gis: fakeGis({ resp: { error: 'invalid_client' } }).gis }))
      .rejects.toThrow(/Client ID/);
  });
});
