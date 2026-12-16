import type { CloudGenPurpose } from '../../utils/cloudGen/types';

/** Display labels do not change the purpose values used by analytics or storage. */
export const cloudGenDisplayName = (purpose: CloudGenPurpose): string => ({
  schedule: '日程',
  'persona-sim': '人格模擬',
  dream: '夢境',
})[purpose];
