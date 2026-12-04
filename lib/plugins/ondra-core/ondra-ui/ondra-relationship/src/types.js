/**
 * `ondra-relationship` 的对外契约（手册 §6.5.6 关系）。
 *
 * ## 为什么只有一个数
 *
 * 多维关系向量会产生「信任高但亲密低」这种没人会处理的状态：界面上要解释、
 * 提示词里要加权、阶段判定还要再合一次。一个 `trust` 加一个 `stage` 就够了，
 * `familiarity` 与 `weightOwner` 都是现算的派生量，不落盘。
 *
 * ## 为什么阶段只升不降
 *
 * 关系退回上一阶在叙事上很诱人（「吵架了，回到试探期」），但落地时没有任何
 * 事件能可靠地触发它：一天不回消息算不算？回了但很冷淡算不算？一旦要让代码
 * 回答这个问题，就会写出一个「她记仇」的判定表。信任会掉，阶段不动。
 */
/** 本插件注册的服务键。全仓唯一归属。 */
export const RELATIONSHIP_SERVICE_KEY = 'ondra-relationship';
/** 段键（配置段 id，kebab，符合 §8.4）。 */
export const CONFIG_SECTION_ID = 'relationship';
/** 关系表名。 */
export const TABLE_RELATIONSHIP = 'relationship';
/** 阶段上限。 */
export const STAGE_MAX = 5;
/** 阶段中文名。只给日志与面板，**不进提示词**（措辞归 O-031）。 */
export const STAGE_ZH = Object.freeze({
    1: '敌意',
    2: '试探',
    3: '心动',
    4: '占有',
    5: '病态',
});
/**
 * 升阶双闸（手册 §6.5.6）。
 *
 * 信任够天数不够、天数够信任不够，都不进。天数用「认识多少天」而不是
 * 「最后一次聊天距今多少天」：后者会让久别重逢反而降阶。
 */
export const STAGE_GATES = Object.freeze([
    { stage: 2, trust: 0.15, days: 1 },
    { stage: 3, trust: 0.3, days: 3 },
    { stage: 4, trust: 0.55, days: 14 },
    { stage: 5, trust: 0.8, days: 30 },
]);
/** 单日信任上下限（手册 §6.5.6：伤害比修复快，对称模型不真实）。 */
export const DAILY_CAP = Object.freeze({ up: 0.06, down: -0.15 });
/** 表结构。列名与手册 §1257 对齐，`days` 改叫 `known_days` 免与 SQL 保留字撞。 */
export const RELATIONSHIP_TABLE = Object.freeze({
    name: TABLE_RELATIONSHIP,
    columns: Object.freeze([
        Object.freeze({ name: 'peer_id', type: 'TEXT', notNull: true, primaryKey: true }),
        Object.freeze({ name: 'trust', type: 'REAL', notNull: true, default: '0.05' }),
        Object.freeze({ name: 'stage', type: 'INTEGER', notNull: true, default: '1' }),
        Object.freeze({ name: 'known_days', type: 'INTEGER', notNull: true, default: '0' }),
        Object.freeze({ name: 'first_seen_at', type: 'INTEGER', notNull: true, default: '0' }),
        Object.freeze({ name: 'updated_at', type: 'INTEGER', notNull: true, default: '0' }),
    ]),
    strict: true,
});
/**
 * 读一条关系。
 * @param row 表行。
 */
export function viewOf(row) {
    const trust = Number(row['trust'] ?? 0);
    const stage = Math.min(STAGE_MAX, Math.max(1, Math.trunc(Number(row['stage'] ?? 1))));
    return Object.freeze({
        peerId: String(row['peer_id'] ?? ''),
        trust,
        stage,
        stageLabel: STAGE_ZH[stage],
        knownDays: Math.max(0, Math.trunc(Number(row['known_days'] ?? 0))),
        updatedAt: Number(row['updated_at'] ?? 0),
    });
}
