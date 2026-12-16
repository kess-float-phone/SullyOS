import {expect,it} from 'vitest';
import {BUILTIN_WIDGET_KINDS} from './launcherWidgetKinds';
import {widgetDisplayCopy} from './launcherWidgetDisplayCopy';

it('retains original identifiers and labels while serving Taiwan-specific copy',()=>{
    const fixed=BUILTIN_WIDGET_KINDS.chatPreview;
    expect(fixed.name).toBe('最近消息');
    expect(widgetDisplayCopy(fixed).name).toBe('最近訊息');
    expect(widgetDisplayCopy(fixed).description).toBe('你和角色的最新一則訊息。');
    expect(fixed.kind).toBe('chatPreview');
});
it('does not convert a user-defined label, its description, or an invalid inherited key',()=>{
    const original={...BUILTIN_WIDGET_KINDS.photo,kind:'custom:clock',name:'自制照片',description:'使用者原文简体'};
    expect(widgetDisplayCopy(original)).toEqual({name:'自制照片',description:'使用者原文简体'});
    expect(widgetDisplayCopy({...original,kind:'constructor'}).name).toBe(original.name);
});
