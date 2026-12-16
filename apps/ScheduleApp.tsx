import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Bell, CalendarCheck, CaretDown, CaretLeft, Check, DotsThree, EnvelopeOpen, EnvelopeSimple, PencilSimple, Plus, Repeat, SlidersHorizontal, Sparkle, Trash } from '@phosphor-icons/react';
import { CharacterGroupFilterBar, filterCharactersByGroup, GROUP_FILTER_ALL } from '../components/character/CharacterGroupFilter';
import TokenImg from '../components/os/TokenImg';
import ContractChronicle, { ContractPager, PAGE_SIZE } from '../components/schedule/ContractChronicle';
import { applyHabitCheckIn, canCheckInToday, isContractPact, isCapsuleUnlocked, pactCharId, pickFeaturedAnniversary, resolveTaskPactKind, pactLabels } from '../utils/timeContract';
import ContractEntryRow from '../components/schedule/ContractEntryRow';
import { useLocalBackHandler } from '../hooks/useLocalBackHandler';
import ContractCover, { DualAvatars } from '../components/schedule/ContractCover';
import ContractNote from '../components/schedule/ContractNote';
import ContractWidgetPage from '../components/schedule/ContractWidgetPage';
import TimeContractCalendar from '../components/schedule/TimeContractCalendar';
import { AppID, type Anniversary, type Task } from '../types';
import { useOS } from '../context/OSContext';
import { DB } from '../utils/db';
import { ContextBuilder } from '../utils/context';
import { extractContent, safeFetchJson } from '../utils/safeApi';
import { dialogueMaxTokens, resolveDialogueApi } from '../utils/characterApi';
import { llmApiType, normalizeLlmBaseUrl } from '../utils/llmEndpoint';
import { injectMemoryPalace } from '../utils/memoryPalace/pipeline';
import { splitInlineThinking } from '../utils/assistantThinking';
import { describeAnniversary, notifyTimeContractChanged, resolveTimeContractTheme, taskDeadlineLabel } from '../utils/timeContract';
import { contractTimestamp, findContractConflict, nextContractDate, previewContractAppointment } from '../utils/contractAppointments';
import { startContractActivity } from '../utils/contractActivity';
import { getCalendarDayDifference, getLocalDateKey } from '../utils/localDate';
import { useLocalDateKey } from '../hooks/useLocalDateKey';
import { useAppShortcut } from '../utils/appShortcutLaunch';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { trackDiaryEvent } from '../utils/analytics';
import { isAndroidAlarm } from '../utils/nativeAlarm';
import { tzShortLabel } from '../utils/timezone';
import SystemAlarmDialog, { type AlarmTarget } from '../components/schedule/SystemAlarmDialog';
import ContractActivityFooter from '../components/schedule/ContractActivityFooter';
import ContractEditor, { anniversaryKinds, type ContractEntry, type SavedEntry } from '../components/schedule/ContractEditor';
import './ScheduleApp.css';

type Tab = 'quest' | 'server_events';
type Filter = 'all' | 'upcoming' | 'elapsed' | 'past';
const filters: Record<Filter, string> = { all: '全部', upcoming: '即將到來', elapsed: '累積中', past: '已過去' };
const AI_CHANGED = 'time-contract-ai-changed';
const pendingAI = new Set<string>();
const subscribeAI = (callback: () => void) => {
    window.addEventListener(AI_CHANGED, callback);
    return () => window.removeEventListener(AI_CHANGED, callback);
};
const notifyAI = () => window.dispatchEvent(new Event(AI_CHANGED));
const rowId = (kind: string, id: string) => 'time-contract-' + kind + '-' + id;

export default function ScheduleApp() {
    const { closeApp, openApp, theme, updateTheme, characters, characterGroups, activeCharacterId, userProfile, apiConfig, addToast } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    const today = useLocalDateKey();
    const appearance = resolveTimeContractTheme(theme.scheduleAppTheme);
    const [tab, setTab] = useState<Tab>('server_events');
    const [extraPage, setExtraPage] = useState<'calendar' | 'widgets' | null>(null);
    const [filter, setFilter] = useState<Filter>('all');
    const [scope, setScope] = useState('all');
    const [choosing, setChoosing] = useState(true);
    const [roleQuery, setRoleQuery] = useState('');
    const [group, setGroup] = useState(GROUP_FILTER_ALL);
    const [section, setSection] = useState<'active'|'capsules'|'history'>('active');
    const back = () => {
        if (choosing) return false;
        setChoosing(true); setExtraPage(null); selectScope('all'); return true;
    };
    useLocalBackHandler(back, 32, !choosing);
    const [page, setPage] = useState(0);
    const [search, setSearch] = useState('');
    function selectScope(id: string) {
        setSection('active'); setTab('server_events'); setFilter('all'); setScope(id); setSearch(''); setPage(0); setFocus(null);
    }
    const [editor, setEditor] = useState<ContractEntry | null>(null);
    const [menu, setMenu] = useState<{ entry: SavedEntry; alarmDate?: string } | null>(null);
    const menuDialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        if (!menu) return;
        const dialog = menuDialog.current;
        dialog?.showModal?.();
        return () => dialog?.close?.();
    }, [menu]);
    useLocalBackHandler(() => { setMenu(null); return true; }, 45, !!menu);
    const [alarm, setAlarm] = useState<AlarmTarget | null>(null);
    const [focus, setFocus] = useState<{ id: string; tab: Tab } | null>(null);
    const [tasks, setTasks] = useState<Task[]>([]);
    const [anniversaries, setAnniversaries] = useState<Anniversary[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [aiError, setAIError] = useState<{ key: string; message: string } | null>(null);
    const writeLocks = useRef(new Set<string>());
    useSyncExternalStore(subscribeAI, () => [...pendingAI].sort().join('\n'));
    useEffect(() => {
        let generation = 0;
        async function refresh() {
            const current = ++generation;
            try {
                const [ts, as] = await Promise.all([DB.getAllTasks(), DB.getAllAnniversaries()]);
                if (current !== generation) return;
                setTasks(ts);
                setAnniversaries(as);
                setLoaded(true);
                setLoadError(false);
            } catch {
                if (current === generation) setLoadError(true);
            }
        }
        void refresh();
        window.addEventListener('time-contract-changed', refresh);
        return () => { ++generation; window.removeEventListener('time-contract-changed', refresh); };
    }, []);

    useAppShortcut(AppID.Schedule, intent => {
        const dest = intent.entryId === 'server_events' ? 'server_events' : 'quest';
        selectScope(intent.characterId ? characters.some(c=>c.id === intent.characterId) ? intent.characterId : 'unbound' : 'all');
        setChoosing(!intent.characterId && !intent.resourceId); setTab(dest); setExtraPage(null); setFilter('all'); setEditor(null);
        setFocus(intent.resourceId ? { id: intent.resourceId, tab: dest } : null);
    });


    const changeTab = (next: Tab) => {
        setTab(next); setExtraPage(null); setFocus(null);
        trackDiaryEvent('切换日程标签页', { tab: next });
    };
    const showExtra = (next: 'calendar' | 'widgets') => {
        setChoosing(false); setExtraPage(next); setFocus(null);
        trackDiaryEvent('切换日程标签页', { tab: next });
    };
    async function persist(type: SavedEntry['type'], action: 'create' | 'update' | 'delete', id: string, write: () => Promise<void>, onError?: (message: string) => void) {
        const key = type + ':' + id;
        if (writeLocks.current.has(key)) return false;
        writeLocks.current.add(key);
        try {
            await write();
            notifyTimeContractChanged();
            trackDiaryEvent('保存时光契约条目', { kind: type, action, outcome: 'success' });
            return true;
        } catch (err) {
            trackDiaryEvent('保存时光契约条目', { kind: type, action, outcome: 'failed' });
            const message = err instanceof Error ? err.message : '保存失败，请重试';
            if (onError) onError(message); else addToast(message, 'error');
            return false;
        } finally { writeLocks.current.delete(key); }
    }
    async function save(entry: SavedEntry, isEdit: boolean, onError?: (message: string) => void, original?: ContractEntry) {
        return persist(entry.type, isEdit ? 'update' : 'create', entry.record.id, async () => {
            if (findContractConflict(entry.record, tasks, anniversaries)) throw new Error('这位角色在同一时刻已有约定，请调整时间');
            if (entry.type === 'task') await DB.saveContractTask(entry.record, original?.type === 'task' ? original.record : isEdit ? tasks.find(t => t.id === entry.record.id) : undefined);
            else await DB.saveAnniversary(entry.record, isEdit, original?.type === 'anniversary' ? original.record : undefined);
        }, onError);
    }
    async function remove(entry: SavedEntry) {
        const noun = entry.type === 'task' ? '约定' : '纪念日';
        if (!await requestConfirm({ title: '刪除' + noun + '？', message: '確定刪除「' + entry.record.title + '」嗎？', confirmText: '刪除', variant: 'danger' })) return;
        await persist(entry.type, 'delete', entry.record.id, () => entry.type === 'task' ? DB.deleteTask(entry.record.id) : DB.deleteAnniversary(entry.record.id));
    }

    async function deleteNote(entry: SavedEntry) {
        if (!await requestConfirm({title:'刪除這段留言？',message:'對應的未歸檔私聊卡片也會刪除。',confirmText:'刪除',variant:'danger'})) return;
        try {
            const saved = entry.type === 'task' ? await DB.saveTaskWitness(entry.record) : await DB.saveAnniversaryThought(entry.record);
            if (!saved) throw new Error('条目已变更，请重新打开');
            notifyTimeContractChanged();
            trackDiaryEvent('删除时光契约留言', { outcome: 'success' });
        } catch { addToast('未能刪除，請重新開啟後重試','error'); trackDiaryEvent('删除时光契约留言', { outcome: 'failed' }); }
    }

    async function generate(entry: SavedEntry) {
        const key = entry.type + ':' + entry.record.id;
        if (pendingAI.has(key)) return;
        const isTask = entry.type === 'task';
        const charId = isTask ? pactCharId(entry.record) : entry.record.charId;
        const source = characters.find(c => c.id === charId);
        if (!source) { addToast(isTask ? '請先選擇關聯角色' : '請先為這條紀念日關聯角色', 'error'); return; }
        const capsule = isTask && resolveTaskPactKind(entry.record) === 'capsule';
        if (isTask && !entry.record.isCompleted) return;
        const api = resolveDialogueApi(apiConfig, source);
        if (!api.baseUrl?.trim() || !api.model?.trim()) { addToast('請先設定角色專用或全域聊天 API', 'error'); return; }
        pendingAI.add(key);
        notifyAI();
        let finish: (() => void) | undefined;
        try {
            if (!isTask && entry.record.aiThought?.trim() && !await requestConfirm({
                title: '讓' + source.name + '再說一句？', message: '這會使用對話 API 額度。收到新留言後會替換原來那句。', confirmText: '再聽一句', variant: 'danger',
            })) return;
            if (isTask && entry.record.witnessNote && !await requestConfirm({title:'重新寫見證？', message:'新回覆會替換履約冊中的這段見證。',confirmText:'重新寫'})) return;
            finish = startContractActivity(source.name + (isTask ? '正在读你的完成记录…' : '正在为你写纪念日留言…'));
            setAIError(null);
            trackDiaryEvent(isTask ? '手动生成待办评价' : '手动生成纪念日留言');
            const char = structuredClone(source);
            await injectMemoryPalace(char, undefined, entry.record.title);
            const subject = isTask
                ? capsule ? '今天是' + today + '。请结合当下，为拆开的时光胶囊「' + entry.record.title + '」回信。封存正文：' + entry.record.capsuleNote
                    : userProfile.name + ' 完成了约定「' + entry.record.title + '」。' + (entry.record.checkInDates?.length ? '共打卡 ' + entry.record.checkInDates.length + ' 次。' : '') + '请以你的口吻写下见证。'
                : '纪念日「' + entry.record.title + '」，' + describeAnniversary(entry.record, getLocalDateKey()).label + '。请以你的口吻留一句感想。';
            const messages = await ContextBuilder.buildCharacterRequest({ char, user: userProfile, scene: 'apps.timeContract' }, [
                { role: 'system', content: '' }, { role: 'user', content: subject + '仅输出一句话，使用用户常用语言。' },
            ]);
            const base = normalizeLlmBaseUrl(api.baseUrl, llmApiType(api));
            const meta = { appId: 'schedule', appName: '时光契约', charId: char.id, charName: char.name,
                purpose: isTask ? '待办完成反馈' : '纪念日感想生成', slotStream: !!api.stream };
            const data = await safeFetchJson(base + '/chat/completions', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (api.apiKey || 'sk-none') },
                body: JSON.stringify({ model: api.model, messages, temperature: api.temperature ?? (isTask ? 0.9 : 0.8), max_tokens: dialogueMaxTokens(api), stream: !!api.stream }),
            }, 0, 0, meta);
            const text = extractContent(data).replace(/^["']|["']$/g, '').trim();
            if (!text) throw new Error('AI 未返回正文，请重试');
            if (isTask) {
                if (!await DB.saveTaskWitness(entry.record, text)) {
                    trackDiaryEvent('丢弃过期待办评价'); addToast('待辦已變更，本次評價未儲存', 'info'); return;
                }
                notifyTimeContractChanged();
                trackDiaryEvent('生成待办评价完成');
                addToast(char.name + '：' + text + '（已存入与 TA 的私聊）', 'success');
            } else {
                if (!await DB.saveAnniversaryThought(entry.record, text)) {
                    trackDiaryEvent('丢弃过期纪念日留言'); addToast('紀念日已變更，本次留言未儲存', 'info'); return;
                }
                notifyTimeContractChanged();
                trackDiaryEvent('生成纪念日留言完成');
                addToast('角色留言已儲存', 'success');
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : '生成失败，请重试';
            setAIError({ key, message }); addToast(message, 'error');
            if (finish) trackDiaryEvent(isTask ? '生成待办评价失败' : '生成纪念日留言失败');
        } finally { finish?.(); pendingAI.delete(key); notifyAI(); }
    }

    const knownIds = new Set(characters.map(c=>c.id));
    const matchesScope = (owner:string) => scope === 'all' || owner === scope || (scope === 'unbound' && !knownIds.has(owner));
    const scopedEvents = anniversaries.filter(a => matchesScope(a.charId));
    const scopedTasks = tasks.filter(t => isContractPact(t) && matchesScope(pactCharId(t)));
    const counts = new Map<string,{events:number; pending:number}>();
    function count(owner:string, field:'events'|'pending') {
        const key = knownIds.has(owner) ? owner : 'unbound';
        const value = counts.get(key) || {events:0,pending:0};
        value[field]++; counts.set(key,value);
    }
    for (const a of anniversaries) count(a.charId,'events');
    for (const t of tasks) if (isContractPact(t) && !t.isCompleted) count(pactCharId(t),'pending');
    const recorded = new Set([...anniversaries.map(a=>a.charId), ...tasks.filter(isContractPact).map(pactCharId)]);
    const rankRole = (id: string) => id === activeCharacterId ? 0 : recorded.has(id) ? 1 : 2;
    const roles = [...characters].sort((a,b)=>rankRole(a.id)-rankRole(b.id));
    const selectedRole = characters.find(c=>c.id === scope);
    const pair = selectedRole && {userAvatar:userProfile.perCharAvatars?.[scope] || userProfile.avatar, roleAvatar:selectedRole.avatar};
    const dated = scopedEvents.map(record => ({ record, info: describeAnniversary(record, today) }));
    const pending = scopedTasks.filter(t => !t.isCompleted).sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999') || b.createdAt - a.createdAt);
    const completed = scopedTasks.filter(t => t.isCompleted).sort((a, b) => (b.completedAt ?? b.createdAt) - (a.completedAt ?? a.createdAt));
    const shown = dated.filter(({record})=>record.title.includes(search.trim())).filter(({ info }) => filter === 'all' || (filter === 'upcoming' ? info.state === 'today' || info.state === 'future' : info.state === filter))
        .sort((a, b) => {
            const rank = { today: 0, future: 1, elapsed: 2, past: 3 };
            return rank[a.info.state] - rank[b.info.state] || (a.info.state === 'past' || a.info.state === 'elapsed'
                ? b.info.date.localeCompare(a.info.date) : a.info.date.localeCompare(b.info.date)) || a.record.title.localeCompare(b.record.title);
        });
    const featured = pickFeaturedAnniversary(scopedEvents, today, scope === 'unbound' ? 'all' : scope, activeCharacterId, theme.timeContractPinnedCovers);
    const currentPage = Math.min(page, Math.max(0, Math.ceil(shown.length/PAGE_SIZE)-1));
    useEffect(() => {
        if (!focus || !loaded || focus.tab !== tab) return;
        if (scope === 'all') {
            const task = tasks.find(t=>t.id === focus.id);
            const owner = tab === 'server_events' ? anniversaries.find(a=>a.id === focus.id)?.charId : task && pactCharId(task);
            setScope(owner && knownIds.has(owner) ? owner : 'unbound');
            return;
        }
        if (!(tab === 'server_events' ? scopedEvents : scopedTasks).some(t=>t.id === focus.id)) {
            setFocus(null); addToast('原條目已刪除或已移到其他分冊','info'); return;
        }
        if (tab === 'server_events') {
            const index = shown.findIndex(a=>a.record.id === focus.id);
            if (index >= 0 && Math.floor(index/PAGE_SIZE) !== currentPage) { setPage(Math.floor(index/PAGE_SIZE)); return; }
        }
        if (tab === 'quest') {
            const task = scopedTasks.find(t => t.id === focus.id);
            const next = task && (resolveTaskPactKind(task) === 'capsule' ? 'capsules' : task.isCompleted ? 'history' : 'active');
            if (next && next !== section) { setSection(next); return; }
        }
        const target = document.getElementById(rowId(tab, focus.id));
        target?.scrollIntoView?.({block:'center'}); target?.focus({preventScroll:true});
        if (target) setFocus(null);
    }, [focus, loaded, tab, currentPage, shown]);
    const android = isAndroidAlarm();
    function renderAppointment(entry: SavedEntry) {
        const proposal = !entry.record.appointment ? entry.record.proposedAppointment : undefined;
        const appt = entry.record.appointment ?? proposal;
        if (!appt) return null;
        const date = nextContractDate({ ...entry.record, appointment: appt });
        const char = characters.find(c => c.id === appt.charId);
        const preview = char && date ? previewContractAppointment(date, appt, char) : undefined;
        const decide = (accept:boolean) => {
            if (entry.type === 'anniversary') return save({ type:'anniversary',record:{...entry.record, appointment:accept ? proposal : undefined, proposedAppointment:undefined}},true);
            return save({type:'task',record:{...entry.record, appointment:accept ? proposal : undefined, proposedAppointment:undefined,
                pactKind:accept ? 'appointment' : 'goal'}},true);
        };
        return <div className={'tc-appointment-note' + (proposal ? ' is-proposal' : '')}>
            <div className="tc-appointment-head">
                <CalendarCheck size={14} weight="bold" aria-hidden="true" />
                <strong>{proposal ? '待確認的約定' : '角色日程約定'} · {char?.name || '角色已移除'}</strong>
            </div>
            <div className="tc-appointment-body">
                <span>{appt.activity} · {date} <span className="tc-appointment-zone">{appt.time}（{tzShortLabel(appt.timeZone)}）</span></span>
                {preview && (preview.date !== date || preview.time !== appt.time) && <span className="tc-appointment-local">角色當地 {preview.date} {preview.time}{preview.date !== date && '（跨日）'}</span>}
            </div>
            {proposal && <div className="tc-actions">
                <button className="tc-btn-accept" disabled={!char || !preview} onClick={() => void decide(true)}>加入 TA 日程</button>
                <button className="tc-btn-dismiss" onClick={() => void decide(false)}>忽略提議</button>
            </div>}
        </div>;
    }
    function rowActions(entry: SavedEntry, alarmDate?: string) {
        const noun = entry.type === 'task' ? '约定' : '纪念日';
        const displayNoun = entry.type === 'task' ? '約定' : '紀念日';
        return <>
            {entry.type === 'anniversary' && <button onClick={async () => {
                const pins = {...theme.timeContractPinnedCovers};
                if (pins[scope] === entry.record.id) delete pins[scope]; else pins[scope] = entry.record.id;
                try {
                    await updateTheme({timeContractPinnedCovers:pins});
                    trackDiaryEvent('选择分册封面',{mode:pins[scope] ? 'pinned' : 'auto',outcome:'success'}); setMenu(null);
                }
                catch { trackDiaryEvent('选择分册封面',{mode:pins[scope] ? 'pinned' : 'auto',outcome:'failed'}); addToast('封面選擇未儲存，請再試一次','error'); }
            }}>{theme.timeContractPinnedCovers?.[scope] === entry.record.id ? '取消置頂' : '設為封面'}</button>}
            <button aria-label={'編輯' + displayNoun + ' ' + entry.record.title} autoFocus onClick={() => { setMenu(null); setEditor(entry); }}><PencilSimple size={17} />編輯</button>
            {android && !(entry.type === 'task' && entry.record.isCompleted) && <button aria-label={'为' + noun + ' ' + entry.record.title + ' 设置系统闹钟'} onClick={() => { setMenu(null); setAlarm({ title: entry.record.title, date: alarmDate, kind: entry.type }); }}><Bell size={17} />鬧鐘</button>}
            <button className="tc-trash" title={'刪除' + displayNoun} aria-label={'刪除' + (entry.type === 'task' && entry.record.isCompleted ? '已完成' : '') + displayNoun + ' ' + entry.record.title} onClick={() => { setMenu(null); void remove(entry); }}><Trash size={17} />刪除</button>
        </>;
    }
    function roleBubble(entry: SavedEntry) {
        const role = characters.find(c => c.id === (entry.type === 'task' ? pactCharId(entry.record) : entry.record.charId));
        const doing = pendingAI.has(entry.type + ':' + entry.record.id);
        const note = splitInlineThinking((entry.type === 'anniversary' ? entry.record.aiThought : entry.record.witnessNote) || '').content.trim();
        if (!role) return note ? <div className="tc-speech"><ContractNote text={note} /><div className="tc-note-actions"><button className="tc-reinvite is-danger" onClick={()=>void deleteNote(entry)}>刪除留言</button></div></div> : null;
        const invite = entry.type === 'task' && entry.record.pactKind === 'capsule' ? '请 TA 结合当下回信' : note ? '听' + role.name + '再说一句' : '让' + role.name + '说点什么';
        return <div className={'tc-role-line' + (note ? ' has-note' : '')}>
            <span className="tc-role-face" aria-hidden="true">{role.avatar ? <TokenImg value={role.avatar} alt="" loading="lazy" /> : Array.from(role.name)[0]}</span>
            <div className="tc-speech">
                {note ? <>
                    <ContractNote text={note} />
                    <div className="tc-note-actions">
                        <button className="tc-reinvite" disabled={doing} aria-label={invite + '：' + entry.record.title} onClick={() => void generate(entry)}>
                            <span>{doing ? role.name + '正在想…' : invite}</span>
                        </button>
                        <button className="tc-reinvite is-danger" disabled={doing} onClick={()=>void deleteNote(entry)}>刪除{entry.type === 'anniversary' ? '留言' : '見證'}</button>
                    </div>
                </> : <button className="tc-invite" disabled={doing} aria-label={invite + '：' + entry.record.title} onClick={() => void generate(entry)}>
                    <Sparkle size={13} weight="fill" aria-hidden="true" />
                    <span>{doing ? role.name + '正在想…' : invite}</span>
                </button>}
            </div>
        </div>;
    }
    function errorFor(key: string) {
        return aiError?.key === key && <p role="alert" className="tc-error">{aiError.message}</p>;
    }
    function taskDeadlineTone(task: Task): 'overdue' | 'today' | 'upcoming' | 'undated' | 'done' {
        if (task.isCompleted) return 'done';
        const label = taskDeadlineLabel(task, today);
        if (label.startsWith('已逾期')) return 'overdue';
        if (label === '今天截止') return 'today';
        if (label.startsWith('还有')) return 'upcoming';
        return 'undated';
    }
    function taskRow(task: Task) {
        const entry = { type: 'task', record: task } as const;
        const id = rowId('quest', task.id);
        const kind = resolveTaskPactKind(task);
        const unlocked = isCapsuleUnlocked(task, today);
        const opened = task.isCompleted;
        const count = task.checkInDates?.length || 0;
        const target = Math.max(1, task.targetCount || 1);
        const pastAppointment = !!task.appointment && contractTimestamp(task.deadline?.slice(0,10) || '', task.appointment.time, task.appointment.timeZone) <= Date.now();
        const finish = () => save({type:'task',record:{...task,isCompleted:true,completedAt:Date.now()}},true);
        const tone = kind === 'habit' && !task.isCompleted ? 'upcoming' : taskDeadlineTone(task);
        const metaText = [kind === 'capsule' && (task.createdBy === 'char' ? 'TA 写给我' : '我写给 TA'), task.deadline?.slice(0, 10), characters.find(c => c.id === pactCharId(task))?.name].filter(Boolean).join(' · ');
        return <ContractEntryRow key={task.id} id={id} title={task.title} onOptions={() => setMenu({entry, alarmDate:task.deadline})}>
            <div className={'tc-task-layout' + (task.isCompleted ? ' is-done' : '')}>
                {kind === 'goal' ? (
                    <button className="tc-complete" aria-pressed={task.isCompleted} aria-label={(task.isCompleted ? '恢复约定 ' : '完成约定 ') + task.title}
                        onClick={() => void save({ type: 'task', record: { ...task, isCompleted: !task.isCompleted, completedAt: task.isCompleted ? undefined : Date.now() } }, true)}>{task.isCompleted && <Check size={12} weight="bold" />}</button>
                ) : (
                    <span className={'tc-pact-emblem' + (task.isCompleted ? ' is-done' : '')} data-kind={kind} aria-hidden="true">
                        {kind === 'capsule' ? (opened || task.isCompleted ? <EnvelopeOpen size={13} weight="bold" /> : <EnvelopeSimple size={13} weight="bold" />)
                            : kind === 'habit' ? <Repeat size={13} weight="bold" />
                            : <CalendarCheck size={13} weight="bold" />}
                    </span>
                )}
                <div className="tc-task-body">
                    <div className="tc-row-head">
                        <h3>{task.title}</h3>
                        <span className="tc-relative" data-tone={tone}>{kind === 'goal' ? taskDeadlineLabel(task, today) : kind !== 'personal' && pactLabels[kind]}</span>
                        <button className="tc-row-more" aria-label={'更多操作：' + task.title} onClick={() => setMenu({ entry, alarmDate: task.deadline })}><DotsThree size={18} weight="bold" /></button>
                    </div>
                    {metaText && <p className="tc-meta">{metaText}</p>}
                    {renderAppointment(entry)}
                    {kind === 'habit' && <div className="tc-habit-bar">
                        {target <= 7 ? (
                            <span className="tc-habit-pips" role="progressbar" aria-label="打卡進度" aria-valuemin={0} aria-valuemax={target} aria-valuenow={count}>
                                {Array.from({ length: target }, (_, i) => <span key={i} className={'tc-habit-pip' + (i < count ? ' is-filled' : '')} />)}
                            </span>
                        ) : (
                            <span className="tc-habit-track" role="progressbar" aria-label="打卡進度" aria-valuemin={0} aria-valuemax={target} aria-valuenow={count}>
                                <span className="tc-habit-fill" style={{ width: `${Math.min(100, Math.round((count / target) * 100))}%` }} />
                            </span>
                        )}
                        <span className="tc-habit-count">{count} / {target} 次</span>
                        {!task.isCompleted && <button className="tc-checkin-btn" disabled={!canCheckInToday(task,today)} onClick={async () => {
                            const next = applyHabitCheckIn(task,today);
                            const saved = await save({type:'task',record:next},true);
                            trackDiaryEvent('契约打卡结果',{outcome:saved ? next.isCompleted ? 'completed' : 'progress' : 'write_failed'});
                            if (saved && next.isCompleted) addToast('已完成契約，並收進履約冊','success');
                        }}>{canCheckInToday(task,today) ? '今日打卡' : '今日已打卡'}</button>}
                    </div>}
                    {kind === 'capsule' && <div className={'tc-capsule-sealed' + (opened ? ' is-open' : '')}>
                        {opened ? <p>{task.capsuleNote}</p>
                            : unlocked ? <div className="tc-capsule-ready"><span>✦ 時光膠囊已到期，可以拆封</span><button className="tc-checkin-btn" onClick={async()=>{if (await finish()) trackDiaryEvent('手动拆开时光胶囊');}}>拆開膠囊</button></div>
                            : <span>✦ 距拆封還有 {getCalendarDayDifference(today,task.deadline?.slice(0,10) || '') ?? '—'} 天 · {task.deadline?.slice(0,10).replaceAll('-','.')} 解鎖</span>}
                    </div>}
                    {kind === 'appointment' && task.appointment && !task.isCompleted && <div className="tc-actions">
                        {pastAppointment && <small>已過約定時刻</small>}<button disabled={!pastAppointment} onClick={finish}>已赴約</button>
                    </div>}

                    {(kind === 'capsule' ? opened : task.isCompleted) && roleBubble(entry)}
                    {errorFor('task:' + task.id)}
                </div>
            </div>
        </ContractEntryRow>;
    }

    const newEntry = () => {
        setEditor(tab === 'quest' ? { type: 'task', initialPact: section === 'capsules' ? 'capsule' : 'goal' } : { type: 'anniversary' });
        trackDiaryEvent('打开新建条目弹窗', { kind: tab });
    };
    const isDark = appearance === 'cyber' || (appearance === 'system' && theme.darkMode);
    return <div className="tc-app" data-theme={appearance} data-dark={isDark}>
        <div className="tc-chrome" data-statusbar-tone={isDark ? 'light' : undefined}>
            <div className="tc-chrome-inner">
                <header className="tc-nav">
                    <button className="tc-icon-btn" onClick={() => { if (!back()) closeApp(); }} aria-label={choosing ? '返回桌面' : '返回選角'}><CaretLeft size={19} weight="bold" /></button>
                    <div className="tc-masthead">
                        <div className="tc-masthead-title">
                            <span className="tc-ornament" aria-hidden="true">✦</span>
                            <h1>時光契約</h1>
                            <span className="tc-ornament" aria-hidden="true">✦</span>
                        </div>
                        <small>{selectedRole?.name || (choosing ? '選擇角色分冊' : '全部冊頁')} · {today}</small>
                    </div>
                    <button className="tc-icon-btn" onClick={() => openApp(AppID.Appearance)} aria-label="外觀設定"><SlidersHorizontal size={18} /></button>
                </header>
                {!choosing && (selectedRole || scope === 'unbound') && <nav className="tc-tabs" aria-label="時光契約欄目">
                    <button aria-current={!extraPage && tab === 'server_events' ? 'page' : undefined} onClick={() => changeTab('server_events')}>紀念日</button>
                    <button aria-label="待辦事項" aria-current={!extraPage && tab === 'quest' ? 'page' : undefined} onClick={() => changeTab('quest')}>約定</button>
                    <button aria-current={extraPage === 'calendar' ? 'page' : undefined} onClick={() => showExtra('calendar')}>月曆</button>
                    <button aria-current={extraPage === 'widgets' ? 'page' : undefined} onClick={() => showExtra('widgets')}>桌面小卡</button>
                </nav>}
            </div>
        </div>
        <main className="tc-scroll"><div className="tc-album">
            <div className="tc-page" key={extraPage || tab}>
                {choosing ? (() => {
                    const filteredRoles = filterCharactersByGroup(roles, characterGroups, group)
                        .filter(c => c.name.toLocaleLowerCase().includes(roleQuery.trim().toLocaleLowerCase()));
                    const hasUnbound = [...recorded].some(id => !knownIds.has(id));
                    return <section className="tc-chooser" aria-label="選擇契約角色">
                        <div className="tc-chooser-toolbar">
                            <span className="tc-chooser-lead">翻開與 TA 的專屬契約分冊</span>
                            <div className="tc-chooser-shortcuts">
                                <button type="button" onClick={() => showExtra('calendar')}>全域月曆</button>
                                <button type="button" onClick={() => showExtra('widgets')}>桌面小卡</button>
                            </div>
                        </div>
                        <input className="tc-chooser-search" placeholder="搜尋角色" aria-label="搜尋角色" value={roleQuery} onChange={e => setRoleQuery(e.target.value)} />
                        <CharacterGroupFilterBar className="tc-role-groups" characters={characters} groups={characterGroups} value={group} onChange={setGroup} dark={isDark} />
                        {(filteredRoles.length > 0 || hasUnbound) ? <div className="tc-chooser-card">
                            {filteredRoles.map(c => {
                                const evCount = counts.get(c.id)?.events || 0;
                                const pdCount = counts.get(c.id)?.pending || 0;
                                const hasRecords = evCount > 0 || pdCount > 0;
                                return <button key={c.id} type="button" className="tc-chooser-row" onClick={() => { selectScope(c.id); setChoosing(false); setExtraPage(null); }}>
                                    <span className="tc-chooser-avatar">{c.avatar ? <TokenImg value={c.avatar} alt="" loading="lazy" /> : c.name.slice(0, 1)}</span>
                                    <span className="tc-chooser-main">
                                        <span className="tc-chooser-name">
                                            <strong>{c.name}</strong>
                                            {c.id === activeCharacterId && <em className="tc-chooser-tag">目前聊天</em>}
                                        </span>
                                        <small className={hasRecords ? 'is-recorded' : ''}>{evCount} 個紀念日 · {pdCount} 項進行中</small>
                                    </span>
                                    <span className="tc-chooser-arrow" aria-hidden="true">›</span>
                                </button>;
                            })}
                            {hasUnbound && !roleQuery.trim() && <button type="button" className="tc-chooser-row is-unbound" onClick={() => { selectScope('unbound'); setChoosing(false); }}>
                                <span className="tc-chooser-avatar">?</span>
                                <span className="tc-chooser-main">
                                    <strong>待認領的舊記錄</strong>
                                    <small>為歷史條目重新指定所屬角色</small>
                                </span>
                                <span className="tc-chooser-arrow" aria-hidden="true">›</span>
                            </button>}
                        </div> : <p className="tc-empty">沒有找到匹配的角色。</p>}
                        {loadError && <p className="tc-error" role="alert">讀取失敗 <button onClick={notifyTimeContractChanged}>重新讀取</button></p>}
                    </section>;
                })() : extraPage === 'calendar' ? <div className="tc-calendar-spread"><TimeContractCalendar contentColor="currentColor" openApp={id => {
                    if (id === AppID.Schedule) setExtraPage(null); else openApp(id);
                }} key={scope} contractsOnly scopeLabel={selectedRole?.name} anniversaries={scopedEvents} tasks={scopedTasks} characters={characters} mode={appearance} dark={theme.darkMode} paper /></div>
                : extraPage === 'widgets' ? <ContractWidgetPage events={anniversaries} /> : <>
                {tab === 'server_events' && filter === 'all' && loaded && !featured && selectedRole && pair &&
                    <section className="tc-cover" aria-label="角色分冊封面"><div className="tc-cover-frame"><div className="tc-cover-stage" data-photo="false">
                        <DualAvatars pair={pair} user={userProfile.name} person={selectedRole.name} />
                        <h2 className="tc-cover-title text-center">{userProfile.name}與{selectedRole.name}的紀念日</h2>
                    </div></div></section>}
                {tab === 'server_events' && filter === 'all' && featured && <ContractCover key={featured.id} record={featured} pair={pair}
                    onChangeCoverImage={async (record,token)=>{await DB.saveAnniversary({...record,coverImage:token},true,record); notifyTimeContractChanged();}} today={today} user={userProfile.name}
                    person={characters.find(c => c.id === featured.charId)?.name} onError={message => addToast(message,'error')} onOpen={() => setFocus({id:featured.id,tab})} />}
                <div className="tc-list-heading"><h2>{tab === 'quest' ? '我們立下的約定' : '一起記住的日子'}</h2>
                    {selectedRole && <button className="tc-add" onClick={newEntry} aria-label={tab === 'quest' ? '新建約定' : '新建紀念日'}><Plus size={14} weight="bold" />{tab === 'quest' ? '立個約' : '記一筆'}</button>}
                </div>
                {loadError && <p className="tc-error" role="alert">讀取失敗 <button onClick={notifyTimeContractChanged}>重新讀取</button></p>}
                {tab === 'quest' ? <>
                    <div className="tc-filters" aria-label="約定分類">{([['active','进行中'],['capsules','时光胶囊'],['history','履约册']] as const).map(([key,label]) =>
                        <button key={key} aria-pressed={section === key} onClick={()=>setSection(key)}>{label}</button>)}</div>
                    {section === 'history' ? <ContractChronicle key={scope} focusId={focus?.id} onFocused={()=>setFocus(null)} tasks={completed} renderTask={taskRow} /> :
                        section === 'capsules' ? <>{[false,true].map(done => {
                            const letters = (done ? completed : pending).filter(t=>resolveTaskPactKind(t)==='capsule');
                            return <section key={String(done)} className="tc-capsule-group"><h2 className="tc-section">{done ? '已拆封' : '封蠟信匣'} <span>{letters.length}</span></h2>
                                {letters.length > 0 ? <div className="tc-capsule-list">{letters.map(taskRow)}</div> : <p className="tc-empty">{done ? '還沒有已拆封的信' : '暫無待拆的信'}</p>}</section>;
                        })}</> : <div className="tc-task-list">{pending.filter(t=>resolveTaskPactKind(t)!=='capsule').map(taskRow)}
                            {!pending.some(t=>resolveTaskPactKind(t)!=='capsule') && <p className="tc-empty">還沒有進行中的約定。</p>}</div>}
                </> : <>
                    <div className="tc-filters" role="group" aria-label="篩選紀念日">{Object.entries(filters).map(([value, label]) =>
                        <button key={value} aria-pressed={filter === value} onClick={() => {setFilter(value as Filter); setPage(0);}}>{label}</button>)}{(scopedEvents.length > 20 || search) && <input className="tc-search" aria-label="搜尋紀念日" placeholder="按標題查詢" value={search} onChange={e=>{setSearch(e.target.value); setPage(0);}} />}</div>
                    {loaded && !shown.length && <p className="tc-empty">{anniversaries.length ? '這個分類還沒有紀念日。' : '還沒有紀念日，點右上角「記一筆」留住第一個日子吧。'}</p>}
                    <div className="tc-keepsakes">{shown.slice(currentPage*PAGE_SIZE,(currentPage+1)*PAGE_SIZE).map(({ record, info }) => {
                        const entry = { type: 'anniversary', record } as const;
                        return <ContractEntryRow key={record.id} id={rowId('server_events', record.id)} title={record.title} onOptions={() => setMenu({entry, alarmDate:info.date})}>
                            {info.date && <time className="tc-margin-date" data-state={info.state} dateTime={info.date}><span>{Number(info.date.slice(5,7))}月</span><b>{info.date.slice(-2)}</b></time>}
                            <div className="tc-entry">
                                <div className="tc-row-head">
                                    <h3>{record.title}</h3>
                                    <span className="tc-relative" data-state={info.state}>{info.label}</span>
                                    <button className="tc-row-more" aria-label={'更多操作：' + record.title} onClick={() => setMenu({ entry, alarmDate: info.date })}><DotsThree size={18} weight="bold" /></button>
                                </div>
                                <p className="tc-meta">{[anniversaryKinds[record.kind ?? 'once'], record.kind === 'annual' ? undefined : record.date.slice(0,4), characters.find(c => c.id === record.charId)?.name].filter(Boolean).join(' · ')}</p>
                                {renderAppointment(entry)}
                                {roleBubble(entry)}
                                {errorFor('anniversary:' + record.id)}
                            </div>
                        </ContractEntryRow>;
                    })}</div><ContractPager page={currentPage} count={shown.length} onPage={setPage} />
                </>}</>}
            </div></div>
        </main>
        <ContractActivityFooter />
        {menu && <dialog ref={menuDialog} className="tc-option-sheet" aria-labelledby="tc-option-title"
            onCancel={e => { e.preventDefault(); setMenu(null); }}
            onClick={e => { if (e.target === e.currentTarget) setMenu(null); }}>
            <section><h2 id="tc-option-title">{menu.entry.record.title}</h2>
                <div className="tc-entry-options">{rowActions(menu.entry, menu.alarmDate)}</div>
                <button className="tc-option-close" onClick={() => setMenu(null)}>關閉</button>
            </section>
        </dialog>}
        {editor && <ContractEditor entry={editor} characters={selectedRole ? [selectedRole] : characters} groups={characterGroups} activeCharacterId={selectedRole?.id || activeCharacterId} today={today} dark={isDark} onClose={() => setEditor(null)} onSave={(entry, onError) => save(entry, !!editor.record, onError, editor)} />}
        <SystemAlarmDialog target={alarm} onClose={() => setAlarm(null)} onOpened={() => addToast('已交給系統時鐘，請核對鬧鐘是否儲存', 'info')} />
        {confirmDialog}
    </div>;
}
