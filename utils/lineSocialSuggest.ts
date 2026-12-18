// utils/lineSocialSuggest.ts
// LINE Worker 社群行動的底層 client：呼叫 POST /social-suggest（dry-run）。
// Worker 挑一則她最近的 Threads 貼文、起草一則 LINE 私訊，不發送、不發文、不寫記憶。
// 沒有使用者操作入口（Kess 12/18 11:22 定案：不放進「LINE 接入」設定）；
// 後續接進既有角色自主活動與自然對話流程時由那邊呼叫，實際發送另走授權、頻率、預算與安靜時段。
// 不呼叫 /social-share。每呼叫一次會用一次角色模型額度（Worker 端呼叫角色的 API）。
import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';

export interface LineSocialSuggestion {
  /** 他挑中的貼文；null 表示他覺得沒有值得分享的。 */
  postText: string | null;
  /** 起草的 LINE 私訊（不會送出）。 */
  draft: string | null;
  /** 他自己給的一句原因；可能是空字串。 */
  reason: string;
}

// Worker 回 ok:false 時的 reason → 給玩家看的說明。
const REASON_TEXT: Record<string, string> = {
  no_her_posts: '還沒有你的 Threads 貼文。先到「嗶嗶 → 連線 Threads」同步，再回來試。',
  no_character_bound: '還沒綁定角色。先在「LINE 接入」選好要接 LINE 的角色。',
  no_snapshot: '還沒上傳角色快照。先在進階設定按「上傳快照」。',
  suggest_parse_failed: '他的回覆格式不對，這次沒有建議。可以再試一次。',
  proactive_disabled: '主動訊息沒有開，這次不挑貼文。',
  quiet_hours_taipei: '現在是安靜時段，這次不挑貼文。',
};

export function describeSocialSuggestReason(reason: string): string {
  if (REASON_TEXT[reason]) return REASON_TEXT[reason];
  if (reason.startsWith('llm_failed')) return '角色的模型這次沒有回應，請檢查 API 設定或稍後再試。';
  if (reason.startsWith('daily_cap_reached')) return '今天的主動訊息已到上限，這次不挑貼文。';
  return `沒有建議（${reason.slice(0, 80)}）`;
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** 試跑一次社群建議。成功回建議（可能是「沒有值得分享的」）；任何失敗都拋易懂的繁中錯誤。 */
export async function previewLineSocialSuggest(
  config: LineChannelConfig,
  fetchFn: typeof fetch = fetch,
): Promise<LineSocialSuggestion> {
  const headers = lineAuthHeaders(config);
  const base = config.workerUrl.trim().replace(/\/+$/, '');
  if (!base || !headers) throw new Error('請先在進階設定填好 Worker 地址和 LINE_WORKER_TOKEN');
  let res: Response;
  try {
    res = await fetchFn(`${base}/social-suggest`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    });
  } catch {
    throw new Error('連不上 Worker，檢查地址和 Token 是否填對');
  }
  if (res.status === 401) throw new Error('Worker 不接受這把 Token，請檢查 LINE_WORKER_TOKEN');
  if (res.status === 404) throw new Error('Worker 還是舊版，沒有社群建議功能。請先更新 LINE Worker 再試。');
  const data = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (!data || typeof data !== 'object') throw new Error(`社群建議試跑失敗（${res.status}）`);
  const reason = str(data.reason) ?? '';
  if (data.ok !== true) {
    const error = data.error as Record<string, unknown> | undefined;
    throw new Error(reason ? describeSocialSuggestReason(reason) : `社群建議試跑失敗（${res.status}）${str(error?.message) ? `：${str(error?.message)!.slice(0, 120)}` : ''}`);
  }
  return { postText: str(data.postText), draft: str(data.draft), reason };
}
