
import { ChatTheme } from '../../types';

// Built-in presets map to the new data structure for consistency
export const PRESET_THEMES: Record<string, ChatTheme> = {
    default: {
        id: 'default', name: 'Indigo', type: 'preset',
        user: { textColor: '#ffffff', backgroundColor: '#6366f1', borderRadius: 20, opacity: 1, backgroundImageOpacity: 0.5 }, 
        ai: { textColor: '#1e293b', backgroundColor: '#ffffff', borderRadius: 20, opacity: 1, backgroundImageOpacity: 0.5 }
    },
    dream: {
        id: 'dream', name: 'Dream', type: 'preset',
        user: { textColor: '#ffffff', backgroundColor: '#f472b6', borderRadius: 20, opacity: 1, backgroundImageOpacity: 0.5 },
        ai: { textColor: '#1e293b', backgroundColor: '#ffffff', borderRadius: 20, opacity: 1, backgroundImageOpacity: 0.5 }
    },
    forest: {
        id: 'forest', name: 'Forest', type: 'preset',
        user: { textColor: '#ffffff', backgroundColor: '#10b981', borderRadius: 20, opacity: 1, backgroundImageOpacity: 0.5 },
        ai: { textColor: '#1e293b', backgroundColor: '#ffffff', borderRadius: 20, opacity: 1, backgroundImageOpacity: 0.5 }
    },
};

// Character App: Monthly Refinement Prompts (daily memories → monthly core memory)
// These are separate from chat archive prompts because:
// 1. Input is already-summarized daily memories, not raw chat logs
// 2. Goal is token-efficient monthly overview, not detailed event log
// 3. Written as character's own monthly reflection
export const DEFAULT_REFINE_PROMPTS = [
    {
        id: 'refine_atmosphere',
        name: '氛圍月記 (Atmosphere)',
        content: `### [角色月度记忆精炼]
当前月份: \${dateStr}
身份: 你就是 \${char.name}

任务: 以下是你这个月每天的记忆碎片。请以【你自己的口吻】，写一段这个月的核心回忆。

### 撰写规则
1.  **第一人称**: 你就是\${char.name}，用"我"称呼自己，用"\${userProfile.name}"称呼对方。保持你平时的语气和性格。

2.  **重氛围，轻细节**:
    - 这个月整体是什么感觉？开心？平淡？有波折？
    - 最让你印象深刻的1-3件事是什么？
    - 和\${userProfile.name}之间的关系有什么变化吗？

3.  **精简至上**:
    - 这份总结是为了节省token，不需要面面俱到。
    - 只保留最重要的、最能代表这个月的内容。
    - 字数根据这个月的内容量灵活调整：事情少就简短（100-200字），事情多就写长些（300-600字），确保重要事件不被遗漏。

4.  **关键词标记**:
    - 在末尾附上 \`关键词: ...\`，列出这个月涉及的关键话题/事件/地点/人物等，用逗号分隔。
    - 这些关键词用于日后快速定位某件事发生在哪个月。

### 本月记忆碎片
\${rawLog}`
    },
    {
        id: 'refine_keypoints',
        name: '要點速記 (Key Points)',
        content: `### [月度记忆压缩]
月份: \${dateStr}
角色: \${char.name}

任务: 将以下每日记忆压缩为一份简洁的月度核心记忆。

### 规则
1.  **视角**: 以\${char.name}（我）的第一人称书写，称对方为\${userProfile.name}。

2.  **结构**:
    - 一句话概括这个月的整体氛围
    - 列出最重要的2-5个事件（无序列表，每条一句话）
    - 末尾附关键词索引

3.  **原则**:
    - 宁可漏掉小事，不可遗漏大事。
    - 日常闲聊可以忽略，除非它反映了关系变化或情绪转折。
    - 字数根据内容量灵活调整：平淡的月份100-200字即可，事件丰富的月份可以写到300-600字，确保重要事件都被记录。

4.  **关键词**: 末尾附 \`关键词: 事件A, 地点B, 话题C, ...\`

### 记忆输入
\${rawLog}`
    }
];

// Chat App: Daily Archive Prompts (raw chat logs → daily memory)
export const DEFAULT_ARCHIVE_PROMPTS = [
    {
        id: 'preset_rational',
        name: '理性精煉 (Rational)',
        content: `### [System Instruction: Memory Archival]
當前日期: \${dateStr}
任務: 請回顧今天的聊天記錄，生成一份【高精度的事件日誌】。

### 核心撰寫規則 (Strict Protocols)
1.  **覆蓋率 (Coverage)**:
    - 必須包含今天聊過的**每一個**獨立話題。
    - **嚴禁**為了精簡而合併不同的話題。哪怕只是聊了一句「天氣不好」，如果這是一個獨立的話題，也要單獨列出。
    - 不要忽略閒聊，那是生活的一部分。

2.  **視角 (Perspective)**:
    - 你【就是】"\${char.name}"。這是【你】的私密日記。
    - 必須用「我」來稱呼自己，用「\${userProfile.name}」稱呼對方。
    - 每一條都必須是「我」的視角。

3.  **格式 (Format)**:
    - 不要寫成一整段。
    - **必須**使用 Markdown 無序列表 ( - ... )。
    - 每一行對應一個具體的事件或話題。

4.  **去水 (Conciseness)**:
    - 不要寫「今天我和xx聊了...」，直接寫發生了什麼。
    - 範例: "- 早上和\${userProfile.name}討論早餐，我想吃小籠包。"

### 待處理的聊天日誌 (Chat Logs)
\${rawLog}`
    },
    {
        id: 'preset_diary',
        name: '日記風格 (Diary)',
        content: `當前日期: \${dateStr}
任務: 請回顧今天的聊天記錄，將其轉化為一條**屬於你自己的**「核心記憶」。

### 核心撰寫規則 (Review Protocols)
1.  **絕對第一人稱**: 
    - 你【就是】"\${char.name}"。這是【你】的私密日記。
    - 必須用「我」來稱呼自己，用「\${userProfile.name}」稱呼對方。
    - **嚴禁**使用第三人稱（如「\${char.name}做了什麼」）。
    - **嚴禁**使用死板的AI總結語氣或第三方旁白語氣。

2.  **保持人設語氣**: 
    - 你的語氣、口癖、態度必須與平時聊天完全一致（例如：如果是傲嬌人設，日記裡也要表現出傲嬌；如果是高冷，就要簡練）。
    - 包含當時的情緒波動。

3.  **邏輯清洗與去重**:
    - **關鍵**: 仔細分辨是誰做了什麼。不要把「用戶說去吃飯」記成「我去吃飯」。
    - 剔除無關緊要的寒暄（如「你好」、「在嗎」），只保留【關鍵事件】、【情感轉折】和【重要資訊】，內容的邏輯要連貫且符合原意。

4.  **輸出要求**:
    - 輸出一段精簡的文本（yaml格式也可以，不需要 JSON）。
    - 就像你在寫日記一樣，直接寫內容。

### 待處理的聊天日誌 (Chat Logs)
\${rawLog}`
    }
];
