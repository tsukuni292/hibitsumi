// 住民との交流：名前・性格・好感度・毎日のお願い・贈り物（あげる・もらう）
import { toDayNumber, type GameDate } from './date';

// ---- 名前と性格 ----

const NAMES = [
  'ちよ', 'ごろう', 'はる', 'きち', 'うめ', 'へいた', 'すず', 'とら', 'こはる', 'ぶんた',
  'たま', 'げん', 'さくら', 'まつ', 'いと', 'ろく', 'ふく', 'たけ', 'もも', 'しげ',
  'つる', 'くま', 'はな', 'きん', 'ゆき', 'ぎん', 'みつ', 'さぶ', 'よね', 'こう',
  'なつ', 'じろう', 'あき', 'たろう', 'ふゆ', 'せい', 'まめ', 'とめ', 'きく', 'かめ',
];
const SUFFIX = ['', '二', '三', '四', '五'];
export const RESIDENT_NAME_MAX = 8;

/** 自動で付く名前（40人目からは「ちよ二」のように番号を付ける） */
export function defaultResidentName(index: number): string {
  return `${NAMES[index % NAMES.length]}${SUFFIX[Math.floor(index / NAMES.length)] ?? `${Math.floor(index / NAMES.length) + 1}`}`;
}

export function residentName(names: Readonly<Record<string, string>>, index: number): string {
  return names[String(index)] ?? defaultResidentName(index);
}

export type Personality = 'cheerful' | 'shy' | 'lonely' | 'calm';
export const PERSONALITY_LABEL: Record<Personality, string> = { cheerful: '陽気', shy: 'てれや', lonely: 'さみしがり', calm: 'のんびり' };

/** 住民ごとに決まった性格 */
export function personalityOf(index: number): Personality {
  return (['cheerful', 'shy', 'lonely', 'calm'] as const)[(index * 7 + 3) % 4]!;
}

// ---- 好感度 ----

export const AFFINITY_MAX = 150;
/** はじめて話しかけた日（1日1回、住民ごと） */
export const TALK_AFFINITY = 1;
/** お願いをかなえたとき */
export const REQUEST_AFFINITY = 3;
export const REQUEST_COINS = 20;
/** ♥の段階（この値以上で ♥1〜♥5）。段階が上がるごとに宝物をくれる */
export const HEART_LEVELS = [10, 30, 60, 100, 150] as const;

export function heartLevel(affinity: number): number {
  return HEART_LEVELS.filter(v => affinity >= v).length;
}

/** 住民がくれる宝物（性格ごと、♥1〜♥5で1つずつ） */
export const TREASURES: Record<Personality, readonly string[]> = {
  cheerful: ['どんぐり', '手作りのお面', '祭りのうちわ', '金の鈴', '宝の地図'],
  shy: ['押し花', '折り鶴', '手ぬぐい', '匂い袋', 'こっそり書いた詩'],
  lonely: ['手紙', 'おそろいの組みひも', '思い出の写真', '手編みのマフラー', '友情の証'],
  calm: ['きれいな石', 'お茶の葉', '盆栽の苗', '古い本', 'ひなたぼっこの特等席'],
};

// ---- 贈り物（こちらからあげる。1人に1日1回） ----

export type GiftKind = 'letter' | 'tea' | 'sweets' | 'flowers';

export interface GiftDef {
  label: string;
  coins: number;
  affinity: number;
}

export const GIFTS: Record<GiftKind, GiftDef> = {
  letter: { label: '手紙', coins: 5, affinity: 1 },
  tea: { label: 'お茶', coins: 10, affinity: 2 },
  sweets: { label: 'お菓子', coins: 10, affinity: 2 },
  flowers: { label: '花束', coins: 25, affinity: 5 },
};
export const GIFT_ORDER: GiftKind[] = ['letter', 'tea', 'sweets', 'flowers'];

/** 好きな贈り物（好感度が2倍） */
export const FAVORITE_GIFT: Record<Personality, GiftKind> = { cheerful: 'flowers', shy: 'sweets', lonely: 'letter', calm: 'tea' };

export function giftAffinity(kind: GiftKind, index: number): number {
  const def = GIFTS[kind];
  return FAVORITE_GIFT[personalityOf(index)] === kind ? def.affinity * 2 : def.affinity;
}

// ---- 毎日のお願い ----

export type RequestKind = 'ideal' | 'allDone' | 'diary' | 'todo' | 'assignment';

export interface DailyRequest {
  /** お願いした住民 */
  resident: number;
  kind: RequestKind;
  /** 目標の数（理想で2つ・ToDo 2つ・日記の文字数など） */
  target: number;
}

/** 日付から決まる乱数（同じ日はいつも同じ） */
function dayHash(date: GameDate, salt: number): number {
  let h = (toDayNumber(date) * 2654435761 + salt * 40503) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * その日のお願い。かなえられるもの（applicable）の中から日付で選び、お願いする住民も日付で選ぶ。
 * residents は街を歩いている住民の数（タップして話せる人の中から）
 */
export function requestFor(date: GameDate, residents: number, applicable: Array<{ kind: RequestKind; target: number }>): DailyRequest | null {
  if (residents <= 0 || applicable.length === 0) return null;
  const pick = applicable[dayHash(date, 1) % applicable.length]!;
  return { resident: dayHash(date, 2) % residents, kind: pick.kind, target: pick.target };
}

/** お願いの文（住民のセリフ） */
export function requestText(r: DailyRequest): string {
  switch (r.kind) {
    case 'ideal': return `今日は理想ラインで${r.target}つ達成してほしいな`;
    case 'allDone': return '今日の目標を、ぜんぶ達成してほしいな';
    case 'diary': return `日記を${r.target}文字以上、書いてみてほしいな`;
    case 'todo': return `ToDoを${r.target}つ片づけてほしいな`;
    case 'assignment': return '課題を1つ、期限内に終わらせてほしいな';
  }
}

/** 好感度の段階ごとのひとこと */
export function affinityLine(level: number): string {
  return ['はじめまして！', 'また来てくれたんですね', 'リーダーと話すと元気が出ます', 'いつもありがとう、リーダー', 'リーダーはこの街の自慢です', 'ずっとこの街にいたいな'][Math.min(level, 5)]!;
}
