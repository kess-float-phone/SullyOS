import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Microphone, PaperPlaneTilt, X } from '@phosphor-icons/react';
import type { APIConfig } from '../../types';
import { resolveSttProvider, startStt, type SttCallbacks, type SttSession } from '../../utils/speechToText';
import { countVoiceInput } from '../../utils/chatVoiceUsage';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import './chatVoiceInput.css';

interface Take {
    session?: SttSession;
    released?: boolean;
    recording?: Blob;
    transcript?: string;
    sending?: boolean;
}

interface VoiceDialogProps {
    listen?: (callbacks: SttCallbacks) => Promise<SttSession>;
    onSend(text: string, recording?: Blob): Promise<void>;
    onClose(): void;
}

// Keep recorder behavior independent of localized labels.
const voiceLabels = {
    hold: '按住說話',
    sending: '正在傳送…',
    opening: '正在開啟麥克風…',
    listening: '放開即可傳送',
    transcribing: '正在轉成文字…',
    recorded: '錄音已結束，放開即可傳送',
} as const;

export default function ChatVoiceInput({ config, ...actions }: Omit<VoiceDialogProps, 'listen'> & { config: APIConfig }) {
    const listen = resolveSttProvider(config)
        ? (callbacks: SttCallbacks) => startStt('zh-CN', callbacks, config)
        : undefined;
    return <ChatVoiceDialog {...actions} listen={listen} />;
}

export function ChatVoiceDialog({ listen, onSend, onClose }: VoiceDialogProps) {
    const [phase, setPhase] = useState<keyof typeof voiceLabels>('hold');
    const [draft, setDraft] = useState('');
    const [error, setError] = useState('');
    const take = useRef<Take | null>(null);
    const down = useRef<number | 'keyboard' | null>(null);
    const mode = listen ? '录音' : '文字';
    const dialogRef = useRef<HTMLDialogElement>(null);
    useLocalBackHandler(() => { onClose(); return true; }, 40);
    useEffect(() => {
        countVoiceInput(mode, '打开');
    }, [mode]);
    useEffect(() => {
        const dialog = dialogRef.current!;
        const opener = document.activeElement;
        if (dialog.showModal) dialog.showModal();
        else dialog.setAttribute('open', '');
        return () => {
            dialog.close?.();
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
        };
    }, []);
    const cancel = () => {
        const current = take.current;
        take.current = null;
        down.current = null;
        if (current && !current.sending) countVoiceInput(mode, '取消');
        current?.session?.cancel?.();
    };
    useEffect(() => {
        const leave = () => { if (document.hidden) { cancel(); setPhase('hold'); } };
        document.addEventListener('visibilitychange', leave);
        return () => { document.removeEventListener('visibilitychange', leave); cancel(); };
    }, []);
    const send = async (current: Take, text: string) => {
        current.sending = true; setPhase('sending');
        try {
            await onSend(text, current.recording);
            countVoiceInput(mode, '发出');
            if (take.current === current) setDraft('');
        } catch {
            countVoiceInput(mode, '保存失败');
            if (take.current === current) setError('無法儲存語音訊息，請重試。');
        } finally {
            if (take.current === current) { take.current = null; setPhase('hold'); }
        }
    };
    const begin = async (pointer: number | 'keyboard') => {
        if (!listen || take.current || down.current !== null) return;
        down.current = pointer;
        const current: Take = {};
        take.current = current;
        countVoiceInput(mode, '尝试');
        setError(''); setPhase('opening');
        let capturing = false;
        const fail = (message: string, reason: '无文本' | '转写失败' | '收音失败' = capturing ? '转写失败' : '收音失败') => {
            if (take.current !== current) return;
            take.current = null; down.current = null;
            setError(message); setPhase('hold'); countVoiceInput(mode, reason);
        };
        try {
            const session = await listen({
                onListening() { capturing = true; if (take.current === current && !current.released) setPhase('listening'); },
                onTranscribing(active) { if (active && take.current === current) setPhase('transcribing'); },
                onRecording(blob) { current.recording = blob; },
                onFinal(text) {
                    if (take.current !== current || !current.recording || current.sending) return;
                    current.transcript = text;
                    if (current.released) void send(current, text);
                    else setPhase('recorded');
                },
                onError: fail,
                onEnd() { if (take.current === current && !current.transcript && !current.sending) fail('沒收到說話聲，請重試。', '无文本'); },
            });
            current.session = session;
            if (take.current !== current) session.cancel?.();
            else if (current.released) session.stop();
        } catch (cause) { fail(cause instanceof Error ? cause.message : '無法開啟麥克風'); }
    };
    const release = (pointer: number | 'keyboard') => {
        if (down.current !== pointer) return;
        down.current = null;
        const current = take.current;
        if (current && !current.released && !current.sending) {
            current.released = true;
            if (current.transcript) void send(current, current.transcript);
            else { setPhase('transcribing'); current.session?.stop(); }
        }
    };
    const discard = (pointer: number | 'keyboard') => {
        if (down.current === pointer) { cancel(); setPhase('hold'); }
    };
    return createPortal(<dialog ref={dialogRef} className="chat-voice-dialog" aria-modal="true" aria-labelledby="chat-voice-title"
        onCancel={e => { e.preventDefault(); onClose(); }}
        onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
        <section className="chat-voice-card">
        <header className="chat-voice-header">
            <h2 id="chat-voice-title">傳送語音訊息</h2>
            <button type="button" aria-label="關閉語音輸入" className="chat-voice-dismiss" onClick={onClose}><X size={19}/></button>
        </header>
        {listen ? <div className="chat-voice-recorder"><button type="button" aria-label="按住說話，放開即可傳送"
            className="chat-voice-hold" data-live={phase === 'listening'}
            onPointerDown={e => {
                if (e.button !== 0 || down.current !== null || take.current) return;
                e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); void begin(e.pointerId);
            }}
            onPointerUp={e => release(e.pointerId)} onPointerCancel={e => discard(e.pointerId)}
            onLostPointerCapture={e => discard(e.pointerId)} onContextMenu={e => e.preventDefault()}
            onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) void begin('keyboard'); } }}
            onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); release('keyboard'); } }}
            onBlur={() => discard('keyboard')}>
            <Microphone size={32} weight="regular" aria-hidden />
        </button><span role="status">{voiceLabels[phase]}</span></div> : <>
            <p className="chat-voice-note">還沒設定語音辨識，可以輸入文字來傳送語音訊息。</p>
            <form className="chat-voice-form" onSubmit={event => {
                event.preventDefault();
                if (!draft.trim() || take.current) return;
                countVoiceInput(mode, '尝试');
                const current: Take = {};
                take.current = current; setError(''); void send(current, draft.trim());
            }}>
                <textarea aria-label="語音訊息文字" placeholder="想說什麼？" rows={3} value={draft} onChange={e => setDraft(e.target.value)} />
                <div className="chat-voice-footer"><button type="submit" disabled={!draft.trim() || phase === 'sending'}>
                    <span>{phase === 'sending' ? '傳送中' : '傳送'}</span><PaperPlaneTilt size={16} aria-hidden />
                </button></div>
            </form>
        </>}
        {error && <p role="alert" className="chat-voice-error">{error}</p>}
        </section>
    </dialog>, document.body);
}
