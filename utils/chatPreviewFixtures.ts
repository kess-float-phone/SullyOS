import type {Message, MessageType} from '../types';
import {BEAUTY_PREVIEW_AVATAR} from './beautyPreviewAssets';

// Synthetic only: no DB reads, real identities, API calls, payments or app navigation.
const base = {charId:'whitebox-preview',role:'assistant' as const,timestamp:1790386860000};
const msg = (id:number,type:MessageType,content:string,metadata?:Record<string,unknown>,role:Message['role']='assistant'):Message => ({...base,id,type,content,metadata,role});
export const CHAT_TYPE_SAMPLES = {
 friend_feed_share_card:msg(30,'friend_feed_share_card','[分享好友圈帖子]',{friendFeedShare:{version:1,postId:'sample-share',authorId:'user',authorName:'小雨',text:'在小巷裡找到一家很小的咖啡店。\n窗邊的位置剛好留給兩個人。',sharedAt:1790386860000,comments:[{id:'reply',authorId:'whitebox-preview',authorName:'小白',text:'靠窗的那個位置，先替我佔著。',createdAt:1790386860000}],originalComments:[],imagesEnabled:false,imageRefs:[],imageCount:0}},'user'),
 text:msg(1,'text','歡迎回家。今天也有想和你分享的小事。'),
 image:msg(2,'image',BEAUTY_PREVIEW_AVATAR),
 emoji:msg(3,'emoji',BEAUTY_PREVIEW_AVATAR),
 voice:msg(4,'voice','晚安，明天見。',{duration:6}),
 collaboration_file:msg(5,'collaboration_file','一起整理的旅行手冊.pdf',{fileName:'一起整理的旅行手冊.pdf',mimeType:'application/pdf',fileSize:286720,format:'pdf'}),
 interaction:msg(6,'interaction','戳了戳'),
 transfer:msg(7,'transfer','給你買一杯熱飲',{amount:25,note:'給你買一杯熱飲',status:'pending'}),
 system:msg(8,'system','以下是裝扮預覽的虛構訊息',undefined,'system'),
 social_card:msg(9,'social_card','今天的小確幸',{post:{title:'今天的小確幸',content:'在轉角遇見了一家花店。',images:['🌼'],authorName:'範例作者'}}),
 chat_forward:msg(10,'chat_forward',JSON.stringify({fromUserName:'我',fromCharName:'範例角色',count:2,preview:['我：周末去看海吧。','範例角色：好，一起。'],messages:[]})),
 xhs_card:msg(11,'xhs_card','周末散步路線',{xhsNote:{title:'周末散步路線',desc:'沿著河邊慢慢走。',authorName:'範例作者',likes:128}}),
 score_card:msg(12,'score_card','寫給晚風的歌',{scoreCard:{title:'寫給晚風的歌',genre:'民謠',lyrics:'晚風替我捎去一句晚安。',author:'範例角色'}}),
 music_card:msg(13,'music_card','一起聽歌',{song:{songId:0,name:'晚風來信',artists:'範例歌手',albumPic:''},intent:'join'}),
 mcd_card:msg(14,'mcd_card','推薦菜單',{mcdCardKind:'proposal',mcdProposal:{items:[{name:'薯條'},{name:'漢堡'}]}}),
 luckin_card:msg(15,'luckin_card','下午茶',{luckinCardKind:'proposal',luckinProposal:{items:[{name:'拿鐵'},{name:'可頌'}]}}),
 html_card:msg(16,'html_card','給你的小紙條',{htmlSource:'<article style="width:240px;padding:22px;background:#fff5df;border-radius:16px;box-sizing:border-box"><h3>給你的小紙條</h3><p>今天也要好好吃飯。</p></article>'}),
 news_card:msg(17,'news_card','城市書展',{title:'周末的城市書展開始了',source:'範例資訊',desc:'一起去找一本喜歡的書。'}),
 vr_card:msg(18,'vr_card','在圖書館讀完了短篇小說。',{room:'library',summary:'在窗邊坐了一下午。',privateWords:'下次想和你一起來。'}),
 trpg_card:msg(19,'trpg_card','一次冒險',{trpg:{gameTitle:'月光森林',partyNames:['範例角色','我'],excerpt:[{speaker:'旁白',text:'林間亮起一盞燈。'},{speaker:'範例角色',text:'跟緊我。'}]}}),
 novel_card:msg(20,'novel_card','一起寫的書',{novel:{bookTitle:'海邊來信',collaboratorNames:['範例角色','我'],chapters:[{index:1,summary:'故事從一封信開始。'}]}}),
 world_card:msg(21,'world_card','另一個世界的一天',{worldName:'小城',narrative:'街角的花店開門了。',statusPanel:{心情:'輕鬆'},phonePosts:['今天遇見了一隻貓。']}),
 sim_card:msg(22,'sim_card','一段回憶',{simCard:{title:'雨後散步',theme:'日常',summary:'我們共撐一把傘，慢慢走過長街。',ending:'平凡又美好'}}),
 phone_card:msg(23,'phone_card','手機動態',{phoneCard:{kind:'app',app:'備忘錄',title:'周末計劃',detail:'買花、看電影，記得帶傘。'}}),
 webpage_card:msg(24,'webpage_card','收藏的網頁',{webpage:{title:'一份周末出行清單',description:'把喜歡的小事記下來。',url:'https://example.com',siteName:'範例網頁'}}),
 theater_card:msg(25,'theater_card','一段回放',{activity:'窗邊看書',slotTime:'09:30',theater:{lines:[{text:'翻開書頁，又想起了你。'},{text:'「下次一起看這本。」'}]}}),
 room_card:msg(26,'room_card','給窗台的植物澆了水。',{emoji:'🌱'}),
 contract_card:msg(231,'contract_card','一起讀三天詩',{contractCard:{entryId:'preview-habit',title:'一起讀三天詩',entryKind:'habit',action:'created',author:'user',targetCount:3}},'user'),
 life_card:msg(27,'life_card','今天走了很遠',{module:'exercise',summary:'散步 30 分鐘',dateStr:'2026-09-26',reviewStatus:'active'}),
 group_topic_card:msg(28,'group_topic_card','群聊回憶',{groupTopicBox:{title:'周末野餐',summary:'大家約好了帶上各自拿手的食物。',groupName:'朋友們',messageCount:12}}),
 friend_feed_card:msg(29,'friend_feed_card','[好友圈記錄] 你評論：那我帶杯子過來。',{source:'friend_feed',friendFeedComment:{postId:'preview-coffee',commentId:'preview-comment',postAuthor:'小雨',postExcerpt:'今天終於把咖啡機研究明白了。先聲明：上次的焦味不算。',comment:'那我帶杯子過來。焦味的那杯先留給你。'}},'system'),
// 秘密小纸条不在气泡里渲染，Sully-11 卡片只给内置客服角色用，装扮预览都用不到。
} satisfies Record<Exclude<MessageType, 'secret_note' | 'sully_help_card'>, Message>;

export interface ChatPreviewScene {id:string;label:string;messages:Message[];expanded?:boolean;voiceLoading?:boolean;voicePlaying?:boolean}
const scene=(id:string,label:string,messages:Message[],extra:Partial<ChatPreviewScene>={}):ChatPreviewScene=>({id,label,messages,...extra});
const score=(id:number,type:string,extra:Record<string,unknown>)=>msg(id,'score_card','範例分享',{scoreCard:{type,...extra}});
export const CHAT_PREVIEW_SCENES:ChatPreviewScene[] = [
 scene('conversation','普通聊天',[
  CHAT_TYPE_SAMPLES.text,
  msg(102,'text','剛才看到一朵很漂亮的雲，想等你回來一起看。',{amsgToolTrace:[{name:'web_search',count:2},{name:'recall',count:1}]}),
  msg(101,'text','我也有想分享的！',undefined,'user'),
  msg(160,'text','我發現了一套很喜歡的美化，想換上試試。連著說兩句，也能看看氣泡和頭像的間距。',undefined,'user'),
 ]),
 scene('psyche','心象 · 摺疊',[msg(103,'text','回來就好。',{thinkingChain:'聽到開門的聲音，忽然想把剛才看到的那朵雲也分享給你。這段文字只是用來檢查心象排版的範例。'})]),
 scene('psyche-open','心象 · 展開',[msg(104,'text','回來就好。',{thinkingChain:'聽到開門的聲音，忽然想把剛才看到的那朵雲也分享給你。\n\n這是一段較長的虛構文字，用來檢查字號、行距、換行和展開後的閱讀效果。'})],{expanded:true}),
 scene('transfer','轉帳 · 待接收',[CHAT_TYPE_SAMPLES.transfer]),
 ...(['accepted','returned'] as const).map((status,i)=>scene('transfer-'+status,status==='accepted'?'轉帳 · 已接收與回執':'轉帳 · 已退回與回執',[msg(110+i,'transfer','熱飲',{amount:25,status,note:'給你買一杯熱飲'}),msg(120+i,'transfer','回執',{amount:25,receipt:status},'user')])),
 scene('voice','語音',[msg(130,'text','<語音>晚安，明天見。</語音>'),CHAT_TYPE_SAMPLES.voice]),
 scene('voice-loading','語音 · 載入',[msg(131,'text','<語音>晚安。</語音>')],{voiceLoading:true}),
 scene('voice-playing','語音 · 播放與字幕',[msg(132,'text','<語音>晚安，明天見。</語音>')],{voicePlaying:true,expanded:true}),
 scene('reply','引用與雙語',[{...msg(140,'text','%%BILINGUAL%%\n[LANG_A]明天一起看海。[/LANG_A]\n[LANG_B]Let’s see the sea tomorrow.[/LANG_B]'),replyTo:{id:0,name:'我',content:'周末有什麼安排？'}}]),
 ...Object.entries(CHAT_TYPE_SAMPLES).filter(([type])=>!['text','transfer','voice'].includes(type)).map(([type,message])=>scene(type,({friend_feed_share_card:'好友圈分享',friend_feed_card:'好友圈評論',image:'圖片',emoji:'表情',collaboration_file:'協同文件',interaction:'互動',system:'系統提示',social_card:'動態分享',chat_forward:'聊天轉發',xhs_card:'小紅書',score_card:'寫歌',music_card:'音樂',mcd_card:'麥當勞',luckin_card:'瑞幸',html_card:'HTML 卡片',news_card:'資訊',vr_card:'彼方',trpg_card:'跑團',novel_card:'筆友會',world_card:'世界',sim_card:'人生體驗',phone_card:'查手機',webpage_card:'網頁',theater_card:'劇場',room_card:'小屋',life_card:'生活記錄',contract_card:'時光契約',group_topic_card:'群聊話題'} as Record<string,string>)[type], [message])),
 scene('quiz','答題報告',[score(150,'quiz_card',{score:9,total:10,scorePercent:90,courseTitle:'文學小測',chapterTitle:'第一章'})]),
 scene('guidebook','攻略本',[score(151,'guidebook_card',{title:'心動練習',charName:'範例角色',initialAffinity:20,finalAffinity:35,charVerdict:'今天更了解你了。',charNewInsight:'你會記住每一件小事。',rounds:5})]),
 scene('whiteday','白色情人節',[score(152,'whiteday_card',{charName:'範例角色',score:8,total:10,passed:true,finalDialogue:'這份巧克力送給你。'})]),
 scene('like520','520 卡片',[score(153,'like520_card',{title:'喜歡你的每一天',charName:'範例角色',timestamp:base.timestamp,message:'想和你一起看好多次日落。'})]),
 scene('qixi','七夕卡片',[score(154,'qixi_event_card',{title:'星月夢境',charName:'範例角色',userName:'我',summary:'一起走過星光搭成的橋。',timestamp:base.timestamp})]),
 scene('lifesim','都市人生結算',[{...score(155,'lifesim_reset_card',{title:'城市小結',summary:'又在這座城市裡留下了一些回憶。',userName:'我',charName:'範例角色',participantNames:['範例角色'],mainPlotCount:3,turnCount:12}),role:'system'}]),
 scene('diary','日記卡片',[{...score(156,'diary_card',{date:'2026-09-26',userText:'今天一起散步。',charText:'記得你說路邊的花很好看。',charName:'範例角色'}),role:'system'}]),
 scene('call','通話回憶',[msg(157,'system','一次愉快的通話',{source:'call-end-popup',durationSec:120,turnCount:6,keepsakeLine:'分享了今天發生的小事。'},'system')]),
 scene('schedule','日程修改回執',[]),
];
// A complete, scrollable conversation is also available, in addition to focused scenes.
CHAT_PREVIEW_SCENES.unshift(scene('all','完整聊天記錄',Array.from(new Map(CHAT_PREVIEW_SCENES.flatMap(item=>item.messages).map(message=>[message.id,message])).values())));
