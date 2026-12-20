/** 聯絡人依拼音首字母分組；不是中文或英文開頭的放在最後的「#」。 */
const LETTERS = 'ABCDEFGHJKLMNOPQRSTWXYZ';
const FIRST = '阿八嚓哒妸发旮哈讥咔垃痳拏噢妑七呥扨它穵夕丫帀';
const pinyin = new Intl.Collator('zh-u-co-pinyin');

export function contactLetter(name: string): string {
    const first = Array.from(name.trim().normalize('NFKC'))[0] || '';
    if (/[a-z]/i.test(first)) return first.toUpperCase();
    if (!/\p{Script=Han}/u.test(first)) return '#';
    let index = -1;
    while (index + 1 < FIRST.length && pinyin.compare(FIRST[index + 1], first) <= 0) index++;
    return LETTERS[index] ?? '#';
}

export function groupContacts<T extends { name: string }>(people: readonly T[]): { letter: string; people: T[] }[] {
    const groups = new Map<string, T[]>();
    for (const person of people) {
        const letter = contactLetter(person.name);
        groups.set(letter, [...(groups.get(letter) || []), person]);
    }
    return [...groups].sort(([a], [b]) => Number(a === '#') - Number(b === '#') || a.localeCompare(b))
        .map(([letter, list]) => ({ letter, people: list.sort((a, b) => pinyin.compare(a.name, b.name)) }));
}
