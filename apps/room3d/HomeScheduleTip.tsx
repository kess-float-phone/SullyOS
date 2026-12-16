import React from 'react';
import {HOME_SCHEDULE_RECOMMENDATION} from '../../utils/homeScheduleRecommendation';
import './homeScheduleTip.css';

export default function HomeScheduleTip(){
 return <aside className="home-schedule-tip" aria-label="日程功能推薦"><strong>讓小屋跟著 TA 的日程生活</strong><p>{HOME_SCHEDULE_RECOMMENDATION}</p><small>也可以先自由體驗，稍後再開啟。</small></aside>;
}
