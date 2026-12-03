// ユーザーの操作。すべて「記録 + 操作 + 今日」→「新しい記録 or エラー」の純粋関数。
// 不正な操作（2日以上前のチェック、休養日のチェックなど）はここで必ず弾く。
import { normalizeLook, type BuildingLook } from './buildingLook';
import { EVENTS, seasonKey, seasonOf, type EventKind } from './seasons';
import { GIFTS, residentName, RESIDENT_NAME_MAX, type GiftKind } from './social';
import { cellKey, currentTerrain, isValidCell, TERRAIN, TERRAIN_HARD_MAX_LOG, TERRAIN_MAX_LOG, type TerrainKind } from './terrain';
import { addDays, gameDateFromLocal, isGameDate, maxDate, weekStart, type GameDate } from './date';
import { frequencyOn, hasMinimum, isActive, isAssignmentGoalOn, isCheckable, textOn, upsertTimed } from './goals';
import * as R from './rules';
import { checkOn, isFadedNow, isRegisteredBefore, simulate } from './simulate';
import type {
  Assignment, BuildingKind, CheckLevel, FacilityKind, Frequency, Goal, GoalText, GoalType, Placement, SaveData, Todo, WeeklyAssignment,
} from './types';
import { issueWeeklyAssignments, lastIssueDate, weeklyInstance } from './weekly';

export type Action =
  | { type: 'setCheck'; date: GameDate; goalId: string; level: CheckLevel | null }
  | { type: 'setDiary'; date: GameDate; text: string }
  | { type: 'declareRest' }
  /** 療養日にする・やめる（今日から14日前まで） */
  | { type: 'setSick'; date: GameDate; sick: boolean }
  | { type: 'cancelRest' }
  /** building が custom のときは look（名前と部品）が必要 */
  | { type: 'addGoal'; id: string; goalType?: GoalType; building: BuildingKind; look?: BuildingLook; text: GoalText; frequency: Frequency }
  | { type: 'editGoal'; goalId: string; building: BuildingKind; look?: BuildingLook; text: GoalText; frequency: Frequency }
  | { type: 'archiveGoal'; goalId: string }
  | { type: 'upgrade'; goalId: string }
  | { type: 'buyFacility'; id: string; kind: FacilityKind }
  | { type: 'addTodo'; id: string; title: string; due: GameDate | null }
  | { type: 'editTodo'; id: string; title: string; due: GameDate | null }
  | { type: 'toggleTodo'; id: string }
  | { type: 'deleteTodo'; id: string }
  | { type: 'addAssignment'; id: string; goalId: string; title: string; due: GameDate }
  | { type: 'editAssignment'; id: string; title: string; due: GameDate }
  /** date を省略すると今日。前日を指定すると「昨日完了した」として記録する */
  | { type: 'toggleAssignment'; id: string; date?: GameDate }
  | { type: 'deleteAssignment'; id: string }
  /** 毎週の課題。issueDay・dueDay は 0=月 … 6=日 */
  | { type: 'addWeeklyAssignment'; id: string; goalId: string; title: string; issueDay: number; dueDay: number }
  /** 毎週の課題をやめる（もう出ている課題はそのまま残す） */
  | { type: 'deleteWeeklyAssignment'; id: string }
  /** 街の物の位置をまとめて決める（入れ替えのときは2つ一緒に） */
  | { type: 'setPlacements'; placements: Record<string, Placement> }
  /** 自由配置をやめて自動で並べ直す */
  | { type: 'resetPlacements' }
  /** 今の季節の行事を開く（季節ごとに1回） */
  | { type: 'holdEvent'; id: string; kind: EventKind }
  /** 1マスに地形を置く（kind が null なら消す） */
  | { type: 'paintTerrain'; x: number; y: number; kind: TerrainKind | null }
  /** 住民に話しかける（その日はじめてのときだけ記録。好感度 +1） */
  | { type: 'talkResident'; resident: number }
  /** 住民に贈り物をあげる（1人に1日1回） */
  | { type: 'giveGift'; id: string; resident: number; kind: GiftKind }
  /** 住民の名前を変える（空なら自動の名前に戻す） */
  | { type: 'renameResident'; resident: number; name: string }
  | { type: 'setDayStartHour'; hour: number }
  | { type: 'markSummarySeen'; upTo: GameDate }
  | { type: 'markBackup' }
  | { type: 'touch' };

export type ActionResult =
  | { ok: true; save: SaveData; note?: string }
  | { ok: false; error: string };

/** 今日のゲーム日。時計が戻っても、これまでに見た最新日より前にはしない */
export function currentGameDate(save: SaveData, now: Date): GameDate {
  return maxDate(gameDateFromLocal(now, save.dayStartHour), save.lastSeenDate);
}

const fail = (error: string): ActionResult => ({ ok: false, error });

export const LIMITS = { name: 30, line: 40 } as const;

/** 日記は毎日書くもの（曜日指定にすると予定のない日に書けなくなるため固定） */
const DIARY_FREQUENCY: Frequency = { kind: 'daily' };

export function normalizeText(t: GoalText, type: GoalType = 'check'): GoalText | string {
  const name = t.name.trim();
  if (!name) return '目標の名前を入力してください';
  if (name.length > LIMITS.name) return `名前は${LIMITS.name}文字以内にしてください`;
  if (type === 'diary') {
    const n = t.idealChars ?? R.DIARY_DEFAULT_IDEAL_CHARS;
    if (!Number.isInteger(n) || n < 1 || n > R.DIARY_MAX_IDEAL_CHARS) return `理想の文字数は1〜${R.DIARY_MAX_IDEAL_CHARS}にしてください`;
    // 日記のラインは文字数から自動で決まる
    return { name, ideal: `${n}文字以上`, minimum: '一言', idealChars: n };
  }
  const ideal = t.ideal.trim();
  const minimum = t.minimum?.trim() ? t.minimum.trim() : null;
  if (!ideal) return '理想ラインを入力してください';
  if (ideal.length > LIMITS.line) return `理想ラインは${LIMITS.line}文字以内にしてください`;
  if (minimum && minimum.length > LIMITS.line) return `最低ラインは${LIMITS.line}文字以内にしてください`;
  return { name, ideal, minimum };
}

export function validateFrequency(f: Frequency): Frequency | string {
  if (f.kind === 'daily') return { kind: 'daily' };
  if (f.kind === 'assignments') return { kind: 'assignments' };
  if (f.kind === 'weekdays') {
    const days = [...new Set(f.days)].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
    if (days.length === 0) return '曜日を1つ以上選んでください';
    return { kind: 'weekdays', days };
  }
  if (!Number.isInteger(f.times) || f.times < 1 || f.times > 7) return '週の回数は1〜7回にしてください';
  return { kind: 'weekly', times: f.times };
}

/** 建物の種類と見た目。自分で作る建物は名前と部品を確かめる（それ以外の建物には見た目を持たせない） */
function normalizeBuilding(building: BuildingKind, look: BuildingLook | undefined): Pick<Goal, 'building' | 'look'> | string {
  if (building !== 'custom') return { building };
  if (!look) return '建物の部品を選んでください';
  const v = normalizeLook(look);
  return typeof v === 'string' ? v : { building, look: v };
}

function sameFrequency(a: Frequency | null, b: Frequency): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameText(a: GoalText | null, b: GoalText): boolean {
  return a !== null && a.name === b.name && a.ideal === b.ideal && a.minimum === b.minimum && a.idealChars === b.idealChars;
}

function replaceGoal(save: SaveData, goal: Goal): SaveData {
  return { ...save, goals: save.goals.map(g => (g.id === goal.id ? goal : g)) };
}

/** その日の有効なチェックの数（日記と、対象外になった目標の残りは数えない）。休養日の判定に使う */
export function validCheckCount(save: SaveData, date: GameDate): number {
  const rest = new Set(save.restDays);
  return save.goals.filter(g => g.type !== 'diary' && checkOn(save, rest, g, date) !== null).length;
}

/**
 * 目標の変更で無効になったチェックを消す（今日作った目標を今日のうちに編集・削除したとき用）。
 * 対象日でなくなった、または最低ラインがなくなったのに「最低」になっている場合。
 */
function dropInvalidCheck(save: SaveData, goalId: string, date: GameDate): SaveData {
  const level = save.checks[date]?.[goalId];
  const goal = save.goals.find(g => g.id === goalId);
  if (!level || !goal) return save;
  const valid = isCheckable(goal, date) && (level !== 'min' || hasMinimum(goal, date));
  if (valid) return save;
  const day = { ...(save.checks[date] ?? {}) };
  delete day[goalId];
  const checks = { ...save.checks };
  if (Object.keys(day).length === 0) delete checks[date];
  else checks[date] = day;
  return { ...save, checks };
}

function normalizeTodo(title: string, due: GameDate | null): { title: string; due: GameDate | null } | string {
  const t = title.trim();
  if (!t) return 'ToDoの内容を入力してください';
  if ([...t].length > R.TODO_TITLE_MAX) return `ToDoは${R.TODO_TITLE_MAX}文字以内にしてください`;
  if (due !== null && !isGameDate(due)) return '期限の日付が正しくありません';
  return { title: t, due };
}

function replaceTodo(save: SaveData, todo: Todo): SaveData {
  return { ...save, todos: save.todos.map(t => (t.id === todo.id ? todo : t)) };
}

function normalizeAssignmentTitle(title: string): string | { error: string } {
  const t = title.trim();
  if (!t) return { error: '課題の内容を入力してください' };
  if ([...t].length > R.ASSIGNMENT_TITLE_MAX) return { error: `課題の内容は${R.ASSIGNMENT_TITLE_MAX}文字以内にしてください` };
  return t;
}

function normalizeAssignment(title: string, due: GameDate, today: GameDate): { title: string; due: GameDate } | string {
  const t = normalizeAssignmentTitle(title);
  if (typeof t !== 'string') return t.error;
  if (!isGameDate(due)) return '期限の日付を入力してください';
  if (due < today) return '期限は今日以降にしてください';
  if (due > addDays(today, R.ASSIGNMENT_MAX_DAYS_AHEAD)) return `期限は${R.ASSIGNMENT_MAX_DAYS_AHEAD}日先までにしてください`;
  return { title: t, due };
}

function replaceAssignment(save: SaveData, a: Assignment): SaveData {
  return { ...save, assignments: save.assignments.map(x => (x.id === a.id ? a : x)) };
}

/**
 * 課題を追加できる目標か。今日が「課題があるときだけ」か、この先その頻度に切り替わる予定がある目標
 * （切り替え前から書き始められるように。評価は課題型になった日の完了から）
 */
export function acceptsAssignments(goal: Goal, today: GameDate): boolean {
  if (!isActive(goal, today)) return false;
  if (isAssignmentGoalOn(goal, today)) return true;
  const planned = goal.frequency.filter(f => f.from > today);
  const last = planned[planned.length - 1];
  return last !== undefined && last.value.kind === 'assignments' && isActive(goal, last.from);
}

/** 住民の番号として正しいか（歩いて見える住民の上限まで） */
const validResident = (r: number) => Number.isInteger(r) && r >= 0 && r < R.MAX_WALKING_RESIDENTS;

function apply(save: SaveData, action: Action, today: GameDate): ActionResult {
  const goalById = (id: string) => save.goals.find(g => g.id === id);
  const todoById = (id: string) => save.todos.find(t => t.id === id);
  const yesterday = addDays(today, -1);

  switch (action.type) {
    case 'touch':
      return { ok: true, save };

    case 'setCheck': {
      const { date, goalId, level } = action;
      if (date !== today && date !== yesterday) return fail('チェックを変更できるのは今日と前日だけです');
      if (date < save.startDate) return fail('開始日より前の日はチェックできません');
      if (save.restDays.includes(date)) return fail('休養日はチェックできません');
      if (save.sickDays.includes(date)) return fail('療養日はチェックできません（療養日を取り消すとチェックできます）');
      const goal = goalById(goalId);
      if (!goal || !isCheckable(goal, date)) return fail('この日はこの目標の対象日ではありません');
      if (goal.type === 'diary') return fail('日記は書くと自動で達成になります');
      if (level === 'min' && !hasMinimum(goal, date)) return fail('この目標には最低ラインがありません');
      const day = { ...(save.checks[date] ?? {}) };
      if (level === null) delete day[goalId];
      else day[goalId] = level;
      const checks = { ...save.checks };
      if (Object.keys(day).length === 0) delete checks[date];
      else checks[date] = day;
      return { ok: true, save: { ...save, checks } };
    }

    case 'setDiary': {
      const { date } = action;
      if (date !== today && date !== yesterday) return fail('日記を書き換えられるのは今日と前日だけです');
      if (date < save.startDate) return fail('開始日より前の日の日記は書けません');
      // 入力欄の maxLength と同じ数え方（UTF-16）。日本語は1字=1、絵文字は2字分
      if (action.text.length > R.DIARY_MAX_LENGTH) return fail(`日記は1日${R.DIARY_MAX_LENGTH}文字までです（絵文字は2文字分）`);
      const diary = { ...save.diary };
      // 空白だけなら「書いていない」扱いで消す
      if (action.text.trim() === '') delete diary[date];
      else diary[date] = action.text;
      return { ok: true, save: { ...save, diary } };
    }

    case 'setSick': {
      const { date } = action;
      if (!isGameDate(date) || date > today) return fail('その日は療養日にできません');
      if (date < addDays(today, -R.SICK_RETRO_DAYS)) return fail(`療養日にできるのは${R.SICK_RETRO_DAYS}日前までです`);
      if (date < save.startDate) return fail('開始日より前の日は療養日にできません');
      const has = save.sickDays.includes(date);
      if (!action.sick) {
        if (!has) return fail('その日は療養日ではありません');
        return { ok: true, save: { ...save, sickDays: save.sickDays.filter(d => d !== date) } };
      }
      if (has) return fail('その日はすでに療養日です');
      if (save.restDays.includes(date)) return fail('休養日は療養日にできません（休養日を取り消してから）');
      const recent = save.sickDays.filter(d => d > addDays(today, -30) && d <= today).length;
      if (recent >= R.SICK_MAX_IN_30) return fail(`療養日は直近30日で${R.SICK_MAX_IN_30}日までです`);
      return { ok: true, save: { ...save, sickDays: [...save.sickDays, date].sort() }, note: 'ゆっくり休んでください。住民も待っています' };
    }

    case 'declareRest': {
      if (save.restDays.includes(today)) return fail('今日はすでに休養日です');
      if (save.sickDays.includes(today)) return fail('今日は療養日です');
      if (validCheckCount(save, today) > 0) return fail('チェックが1つでもある日は休養日にできません');
      const ws = weekStart(today);
      const we = addDays(ws, 6);
      const used = save.restDays.filter(d => d >= ws && d <= we).length;
      if (used >= R.REST_DAYS_PER_WEEK) return fail(`休養日は週${R.REST_DAYS_PER_WEEK}回までです`);
      return { ok: true, save: { ...save, restDays: [...save.restDays, today].sort() } };
    }

    case 'cancelRest': {
      if (!save.restDays.includes(today)) return fail('今日は休養日ではありません');
      return { ok: true, save: { ...save, restDays: save.restDays.filter(d => d !== today) } };
    }

    case 'addGoal': {
      const goalType = action.goalType ?? 'check';
      if (save.goals.some(g => g.id === action.id)) return fail('同じIDの目標がすでにあります');
      const active = save.goals.filter(g => g.archivedFrom === null || g.archivedFrom > today);
      if (active.length >= R.MAX_GOALS) return fail(`目標は${R.MAX_GOALS}個までです`);
      if (goalType === 'diary' && active.some(g => g.type === 'diary')) return fail('日記の目標は1つまでです');
      const text = normalizeText(action.text, goalType);
      if (typeof text === 'string') return fail(text);
      const frequency = validateFrequency(goalType === 'diary' ? DIARY_FREQUENCY : action.frequency);
      if (typeof frequency === 'string') return fail(frequency);
      const building = normalizeBuilding(action.building, action.look);
      if (typeof building === 'string') return fail(building);
      const goal: Goal = {
        id: action.id,
        type: goalType,
        ...building,
        createdOn: today,
        archivedFrom: null,
        text: [{ from: today, value: text }],
        frequency: [{ from: today, value: frequency }],
      };
      return { ok: true, save: { ...save, goals: [...save.goals, goal] } };
    }

    case 'editGoal': {
      const goal = goalById(action.goalId);
      if (!goal || !isActive(goal, today)) return fail('この目標は編集できません');
      const text = normalizeText(action.text, goal.type);
      if (typeof text === 'string') return fail(text);
      const frequency = validateFrequency(goal.type === 'diary' ? DIARY_FREQUENCY : action.frequency);
      if (typeof frequency === 'string') return fail(frequency);
      const nb = normalizeBuilding(action.building, action.look);
      if (typeof nb === 'string') return fail(nb);
      // 建物の見た目はすぐ反映（判定には関わらないため）。ほかの建物に戻したら見た目は消す
      const { look: _old, ...rest } = goal;
      const withBuilding: Goal = { ...rest, ...nb };

      // 今日作った目標は、作り直しと同じなので今日からすぐ反映
      if (goal.createdOn === today) {
        const updated: Goal = {
          ...withBuilding,
          text: [{ from: today, value: text }],
          frequency: [{ from: today, value: frequency }],
        };
        return { ok: true, save: dropInvalidCheck(replaceGoal(save, updated), goal.id, today), note: '変更しました' };
      }

      // 文章の変更は翌日から（今日の判定を変えないため）
      const tomorrow = addDays(today, 1);
      const nextMonday = addDays(weekStart(today), 7);
      const notes: string[] = [];
      let updated: Goal = withBuilding;
      if (!sameText(textOn(goal, tomorrow), text)) {
        updated = { ...updated, text: upsertTimed(updated.text, tomorrow, text) };
        notes.push(goal.type === 'diary' ? '名前・文字数の変更は明日から反映されます' : '名前・ラインの変更は明日から反映されます');
      }
      // 頻度の変更：週N回が関わるとき（今の頻度か新しい頻度が週N回）は、週の集計を崩さないよう来週の月曜から。
      // それ以外は翌日から。予定されていた変更は新しい変更で置き換える
      const involvesWeekly = frequencyOn(goal, today)?.kind === 'weekly' || frequency.kind === 'weekly';
      const from = involvesWeekly ? nextMonday : tomorrow;
      const planned = goal.frequency[goal.frequency.length - 1]?.value ?? null;
      if (!sameFrequency(planned, frequency)) {
        const kept = updated.frequency.filter(f => f.from <= today);
        if (sameFrequency(frequencyOn(goal, today), frequency)) {
          // 今の頻度を選び直した＝予定していた変更の取り消し
          updated = { ...updated, frequency: kept };
          notes.push('予定していた頻度の変更を取り消しました');
        } else {
          updated = { ...updated, frequency: upsertTimed(kept, from, frequency) };
          notes.push(involvesWeekly ? '頻度の変更は来週の月曜から反映されます' : '頻度の変更は明日から反映されます');
        }
      }
      return { ok: true, save: replaceGoal(save, updated), note: notes.join('。') || '変更しました' };
    }

    case 'archiveGoal': {
      const goal = goalById(action.goalId);
      if (!goal || goal.archivedFrom !== null) return fail('この目標はすでに削除されています');
      const archivedFrom = goal.createdOn === today ? today : addDays(today, 1);
      return {
        ok: true,
        save: dropInvalidCheck(replaceGoal(save, { ...goal, archivedFrom }), goal.id, today),
        note: archivedFrom === today ? '削除しました' : '明日から対象外になります（記録は残ります）',
      };
    }

    case 'upgrade': {
      const goal = goalById(action.goalId);
      if (!goal || !isActive(goal, today)) return fail('この建物は建て替えできません');
      const sim = simulate(save, today);
      const st = sim.buildings[goal.id];
      if (!st) return fail('建物が見つかりません');
      const cost = R.upgradeCost(st.level);
      if (cost === null) return fail('これ以上レベルを上げられません');
      if (isFadedNow(save, sim, goal)) {
        return fail(st.level === 0
          ? 'がれきを再建するには、まず担当の目標を1回達成してください'
          : 'さびれている建物は、担当の目標を達成するまで建て替えできません');
      }
      if (sim.coins < cost) return fail(`コインが足りません（あと${cost - sim.coins}枚）`);
      return {
        ok: true,
        save: { ...save, upgrades: [...save.upgrades, { date: today, goalId: goal.id }] },
        note: st.level === 0 ? '再建しました！' : undefined,
      };
    }

    case 'buyFacility': {
      const def = R.FACILITIES[action.kind];
      if (!def) return fail('その施設はありません');
      if (save.facilities.some(f => f.id === action.id)) return fail('同じIDの施設がすでにあります');
      const sim = simulate(save, today);
      if (sim.facilities[action.kind] >= def.max) return fail(`${def.label}は${def.max}つまでです`);
      if (sim.coins < def.coins) return fail(`コインが足りません（あと${def.coins - sim.coins}枚）`);
      if (def.morale > 0 && sim.morale - def.morale < R.MORALE_SPEND_FLOOR) {
        return fail(`住民が疲れてしまうので建てられません（やる気が${R.MORALE_SPEND_FLOOR + def.morale}以上必要）`);
      }
      return {
        ok: true,
        save: { ...save, facilities: [...save.facilities, { id: action.id, kind: action.kind, date: today }] },
        note: `${def.label}を建てました！効果は明日から`,
      };
    }

    case 'paintTerrain': {
      if (!isValidCell(action.x, action.y)) return fail('そこには置けません');
      if (action.kind !== null && !TERRAIN[action.kind]) return fail('その地形はありません');
      const now = currentTerrain(save.terrainLog).get(cellKey(action.x, action.y)) ?? null;
      if (now === action.kind) return fail(action.kind === null ? 'そこには何も置いていません' : `もう${TERRAIN[action.kind].label}です`);
      // 上限を超えても「消す」はできるようにする（置けなくなっても、元に戻せるように）
      const limit = action.kind === null ? TERRAIN_HARD_MAX_LOG : TERRAIN_MAX_LOG;
      if (save.terrainLog.length >= limit) return fail('地形の記録がいっぱいです（これ以上は置けません）');
      if (action.kind !== null) {
        const cost = TERRAIN[action.kind].coins;
        const sim = simulate(save, today);
        if (sim.coins < cost) return fail(`コインが足りません（あと${cost - sim.coins}枚）`);
      }
      return { ok: true, save: { ...save, terrainLog: [...save.terrainLog, { date: today, x: action.x, y: action.y, kind: action.kind }] } };
    }

    case 'talkResident': {
      if (!validResident(action.resident)) return fail('その住民はいません');
      const talked = save.talks[today] ?? [];
      if (talked.includes(action.resident)) return fail('今日はもう話しかけました');
      return { ok: true, save: { ...save, talks: { ...save.talks, [today]: [...talked, action.resident] } } };
    }

    case 'giveGift': {
      const def = GIFTS[action.kind];
      if (!def) return fail('その贈り物はありません');
      if (!validResident(action.resident)) return fail('その住民はいません');
      if (save.gifts.some(g => g.id === action.id)) return fail('同じIDの贈り物がすでにあります');
      if (save.gifts.some(g => g.date === today && g.resident === action.resident)) return fail('この住民には今日もう贈り物をしました（また明日）');
      const sim = simulate(save, today);
      if (sim.coins < def.coins) return fail(`コインが足りません（あと${def.coins - sim.coins}枚）`);
      const name = residentName(save.residentNames, action.resident);
      return {
        ok: true,
        save: { ...save, gifts: [...save.gifts, { id: action.id, date: today, resident: action.resident, kind: action.kind }] },
        note: `${name}に${def.label}をあげました`,
      };
    }

    case 'renameResident': {
      if (!validResident(action.resident)) return fail('その住民はいません');
      const name = action.name.trim();
      if ([...name].length > RESIDENT_NAME_MAX) return fail(`名前は${RESIDENT_NAME_MAX}文字以内にしてください`);
      const names = { ...save.residentNames };
      if (name) names[String(action.resident)] = name;
      else delete names[String(action.resident)];
      return { ok: true, save: { ...save, residentNames: names } };
    }

    case 'holdEvent': {
      const def = EVENTS[action.kind];
      if (!def) return fail('その行事はありません');
      if (save.events.some(e => e.id === action.id)) return fail('同じIDの行事がすでにあります');
      if (def.season !== seasonOf(today)) return fail(`${def.label}は今の季節には開けません`);
      if (save.events.some(e => e.kind === action.kind && seasonKey(e.date) === seasonKey(today))) return fail(`${def.label}はこの季節にもう開きました`);
      const sim = simulate(save, today);
      if (sim.coins < def.coins) return fail(`コインが足りません（あと${def.coins - sim.coins}枚）`);
      return {
        ok: true,
        save: { ...save, events: [...save.events, { id: action.id, kind: action.kind, date: today }] },
        note: `${def.label}を開きました！`,
      };
    }

    case 'addTodo': {
      if (save.todos.some(t => t.id === action.id)) return fail('同じIDのToDoがすでにあります');
      if (save.todos.filter(t => t.doneOn === null).length >= R.MAX_OPEN_TODOS) return fail(`未完了のToDoは${R.MAX_OPEN_TODOS}件までです`);
      const v = normalizeTodo(action.title, action.due);
      if (typeof v === 'string') return fail(v);
      const todo: Todo = { id: action.id, title: v.title, due: v.due, createdOn: today, doneOn: null };
      return { ok: true, save: { ...save, todos: [...save.todos, todo] } };
    }

    case 'editTodo': {
      const todo = todoById(action.id);
      if (!todo) return fail('ToDoが見つかりません');
      const v = normalizeTodo(action.title, action.due);
      if (typeof v === 'string') return fail(v);
      return { ok: true, save: replaceTodo(save, { ...todo, title: v.title, due: v.due }) };
    }

    case 'toggleTodo': {
      const todo = todoById(action.id);
      if (!todo) return fail('ToDoが見つかりません');
      if (todo.doneOn === null) return { ok: true, save: replaceTodo(save, { ...todo, doneOn: today }) };
      // 取り消せるのは今日完了したものだけ（前日分を戻して今日に付け直し、1日の上限をすり抜けるのを防ぐ）
      if (todo.doneOn !== today) return fail('完了を取り消せるのは、今日完了したToDoだけです');
      return { ok: true, save: replaceTodo(save, { ...todo, doneOn: null }) };
    }

    case 'deleteTodo': {
      const todo = todoById(action.id);
      if (!todo) return fail('ToDoが見つかりません');
      if (todo.doneOn !== null) return fail('完了したToDoは消せません（7日たつと自動で隠れます）');
      return { ok: true, save: { ...save, todos: save.todos.filter(t => t.id !== action.id) } };
    }

    case 'addAssignment': {
      if (save.assignments.some(a => a.id === action.id)) return fail('同じIDの課題がすでにあります');
      const goal = goalById(action.goalId);
      if (!goal || !acceptsAssignments(goal, today)) return fail('この目標には課題を追加できません');
      if (save.assignments.filter(a => a.doneOn === null).length >= R.MAX_OPEN_ASSIGNMENTS) {
        return fail(`未完了の課題は${R.MAX_OPEN_ASSIGNMENTS}件までです`);
      }
      const v = normalizeAssignment(action.title, action.due, today);
      if (typeof v === 'string') return fail(v);
      const a: Assignment = { id: action.id, goalId: goal.id, title: v.title, due: v.due, createdOn: today, doneOn: null };
      return { ok: true, save: { ...save, assignments: [...save.assignments, a] } };
    }

    case 'editAssignment': {
      const a = save.assignments.find(x => x.id === action.id);
      if (!a) return fail('課題が見つかりません');
      if (a.doneOn !== null) return fail('完了した課題は編集できません');
      // 期限当日・期限を過ぎた課題は内容だけ直せる（その日に期限を延ばして罰を逃れる抜け道を防ぐ）
      const locked = a.due <= today;
      if (locked && action.due !== a.due) return fail('期限当日・期限を過ぎた課題は、期限を変更できません');
      const v = locked ? normalizeAssignment(action.title, today, today) : normalizeAssignment(action.title, action.due, today);
      if (typeof v === 'string') return fail(v);
      return { ok: true, save: replaceAssignment(save, { ...a, title: v.title, due: locked ? a.due : v.due }) };
    }

    case 'toggleAssignment': {
      const a = save.assignments.find(x => x.id === action.id);
      if (!a) return fail('課題が見つかりません');
      if (a.doneOn === null) {
        // チェックと同じく、前日の分まではさかのぼって完了にできる（日付の区切りをまたいで付け忘れたとき用）
        const date = action.date ?? today;
        if (date !== today && date !== yesterday) return fail('完了にできるのは今日か前日だけです');
        if (date < save.startDate || date < a.createdOn) return fail('登録した日より前には完了にできません');
        const late = date > a.due;
        const sameDay = !isRegisteredBefore(a, date);
        return {
          ok: true,
          save: replaceAssignment(save, { ...a, doneOn: date }),
          note: late
            ? 'お疲れさまでした（期限後のため、コインはありません）'
            : sameDay
              ? 'お疲れさまでした（登録した当日の完了はコインの対象外です。次は前もって登録しておきましょう）'
              : undefined,
        };
      }
      // 取り消せるのは今日完了したものだけ（確定した日のコインや罰を変えないため）
      if (a.doneOn !== today) return fail('完了を取り消せるのは、今日完了した課題だけです');
      return { ok: true, save: replaceAssignment(save, { ...a, doneOn: null }) };
    }

    case 'deleteAssignment': {
      const a = save.assignments.find(x => x.id === action.id);
      if (!a) return fail('課題が見つかりません');
      if (a.doneOn !== null) return fail('完了した課題は消せません（7日たつと自動で隠れます）');
      if (a.due <= today) return fail('期限当日・期限を過ぎた課題は消せません（完了にすることはできます）');
      return { ok: true, save: { ...save, assignments: save.assignments.filter(x => x.id !== a.id) } };
    }

    case 'addWeeklyAssignment': {
      if (save.weeklyAssignments.some(w => w.id === action.id)) return fail('同じIDの毎週の課題がすでにあります');
      const goal = goalById(action.goalId);
      if (!goal || !acceptsAssignments(goal, today)) return fail('この目標には課題を追加できません');
      if (save.weeklyAssignments.length >= R.MAX_WEEKLY_ASSIGNMENTS) return fail(`毎週の課題は${R.MAX_WEEKLY_ASSIGNMENTS}件までです`);
      const title = normalizeAssignmentTitle(action.title);
      if (typeof title !== 'string') return fail(title.error);
      const isDay = (d: number) => Number.isInteger(d) && d >= 0 && d <= 6;
      if (!isDay(action.issueDay) || !isDay(action.dueDay)) return fail('曜日を選んでください');
      const w: WeeklyAssignment = {
        id: action.id, goalId: goal.id, title, issueDay: action.issueDay, dueDay: action.dueDay, createdOn: today, issuedThrough: today,
      };
      // 今週すでに出ていて締切がまだ先の分は、今日登録したものとして追加する（当日の完了はコインの対象外）
      const current = { ...weeklyInstance(w, lastIssueDate(w.issueDay, today), false), createdOn: today };
      // 締切の日に担当の目標が「課題があるときだけ」でなければ足さない（切り替え前の週の分で罰を受けないように）
      const addCurrent = current.due > today && !save.assignments.some(a => a.id === current.id) && isAssignmentGoalOn(goal, current.due);
      return {
        ok: true,
        save: {
          ...save,
          weeklyAssignments: [...save.weeklyAssignments, w],
          assignments: addCurrent ? [...save.assignments, current] : save.assignments,
        },
      };
    }

    case 'deleteWeeklyAssignment': {
      if (!save.weeklyAssignments.some(w => w.id === action.id)) return fail('毎週の課題が見つかりません');
      return { ok: true, save: { ...save, weeklyAssignments: save.weeklyAssignments.filter(w => w.id !== action.id) } };
    }

    case 'setPlacements': {
      const entries = Object.entries(action.placements);
      for (const [key, p] of entries) {
        if (!/^(goal|fac|house):.+$/.test(key)) return fail('動かせない物です');
        const ok = Number.isInteger(p.col) && Number.isInteger(p.block) && p.col >= 0 && p.col <= R.PLACE_MAX_COL && p.block >= 0 && p.block < R.PLACE_MAX_BLOCKS;
        if (!ok) return fail('そこには置けません');
      }
      const placements = { ...save.placements };
      for (const [key, p] of entries) placements[key] = { col: p.col, block: p.block };
      if (Object.keys(placements).length > R.PLACE_MAX_ITEMS) return fail('動かした物が多すぎます。「自動で並べ直す」を使ってください');
      return { ok: true, save: { ...save, placements } };
    }

    case 'resetPlacements':
      return { ok: true, save: { ...save, placements: {} } };

    case 'setDayStartHour': {
      const h = action.hour;
      if (!Number.isInteger(h) || h < 0 || h > R.MAX_DAY_START_HOUR) return fail(`区切り時刻は0〜${R.MAX_DAY_START_HOUR}時にしてください`);
      return { ok: true, save: { ...save, dayStartHour: h } };
    }

    case 'markSummarySeen': {
      const upTo = action.upTo < yesterday ? action.upTo : yesterday;
      const seen = save.summarySeenDate === null ? upTo : maxDate(save.summarySeenDate, upTo);
      return { ok: true, save: { ...save, summarySeenDate: seen } };
    }

    case 'markBackup':
      return { ok: true, save: { ...save, lastBackupDate: today } };
  }
}

/**
 * 別タブの保存とぶつかったとき用：最新のデータ（base）に、まだ保存できていない操作を順に重ね直す。
 * 重ねられなくなった操作（例：別タブで同じ目標が消された）は捨て、その数を返す。
 */
export function rebaseActions(base: SaveData, actions: Action[], today: GameDate): { save: SaveData; dropped: number } {
  let save = base;
  let dropped = 0;
  for (const a of actions) {
    const r = applyAction(save, a, today);
    if (r.ok) save = r.save;
    else dropped += 1;
  }
  return { save, dropped };
}

export function applyAction(save: SaveData, action: Action, today: GameDate): ActionResult {
  const result = apply(save, action, today);
  if (!result.ok) return result;
  // 操作のたびに、今日までに出る毎週の課題を課題リストに足す
  const next = issueWeeklyAssignments(result.save, today);
  return { ...result, save: { ...next, lastSeenDate: maxDate(next.lastSeenDate, today) } };
}
