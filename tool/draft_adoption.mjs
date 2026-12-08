#!/usr/bin/env node
/**
 * 稿件采用工具（手册实测表第 8 项后半）。
 *
 * 手册实测：定稿「把灯留着」之后，只对调备选顺序，采用结果就变成
 * 「等月亮升起来」。根因是用**数组位置**记采用了哪一句——换序即换句。
 *
 * 这里把采用动作锚定到「稿件 id + 正文版本」：
 * 重排只改展示顺序，不改稿件身份；版本对不上时明确返回 undefined，
 * 绝不静默换成同位置上的另一句。
 *
 * 用法（作为模块导入）：
 *   import { draftOf, reorder, adopt } from './tool/draft_adoption.mjs';
 */
import { createHash } from 'node:crypto';

/** 一份稿件：身份 id 与正文版本分开记。 */
export function draftOf(id, text, at = 0) {
    if (typeof id !== 'string' || id.trim() === '')
        throw new Error('稿件必须有 id（不能用数组位置当身份）');
    const body = String(text ?? '');
    const version = createHash('sha256').update(body).digest('hex').slice(0, 12);
    return Object.freeze({ id, version, text: body, at });
}

/**
 * 重排备选：只改展示顺序。
 * 返回的新数组里仍是**原来的稿件对象**，身份与版本都不重建。
 */
export function reorder(drafts, ids) {
    const byId = new Map(drafts.map((draft) => [draft.id, draft]));
    return ids.map((id) => byId.get(id)).filter((draft) => draft !== undefined);
}

/**
 * 采用一份稿件。
 *
 * 选稿件必须给 `id`；`version` 给了就校验，对不上返回 undefined。
 * 明确禁止数字下标——那正是「对调顺序就换句」的入口。
 *
 * @param drafts 当前备选列表。
 * @param selector `{ id, version? }`。
 * @param at 采用时刻（只做记录，不参与选稿）。
 */
export function adopt(drafts, selector, at = 0) {
    if (typeof selector === 'number' || Array.isArray(selector))
        throw new Error('禁止用数组位置采用稿件：换序即换句（手册实测表第 8 项）');
    if (selector === null || typeof selector !== 'object' || typeof selector.id !== 'string')
        throw new Error('采用必须带稿件 id');
    const found = drafts.find((draft) => draft.id === selector.id);
    if (found === undefined)
        return undefined;
    if (selector.version !== undefined && selector.version !== found.version)
        return undefined; // 正文变了：宁可没采用，也不静默换成另一句。
    return Object.freeze({ ...found, adoptedAt: at });
}
