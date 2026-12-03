// v0.15 療養日・やる気の立て直し・入出金のテスト
import { describe, expect, it } from 'vitest';
import { applyAction, type ActionResult } from './actions';
import { dateRange } from './date';
import * as R from './rules';
import { simulate } from './simulate';
import type { CheckLevel, SaveData } from './types';
import { day, goal, save, withChecks } from './testUtils';
import { parseSave } from '../storage/schema';

const daily = { kind: 'daily' } as const;
function ok(r: ActionResult): SaveData {
  if (!r.ok) throw new Error(`失敗: ${r.error}`);
  return r.save;
}
const checks = (from: number, to: number, id: string, level: CheckLevel) =>
  Array.from({ length: to - from + 1 }, (_, i) => [from + i, id, level] as [number, string, CheckLevel]);

describe('療養日', () => {
  it('寝込んでいた日を療養日にすると、やる気が下がらず、さびれもしない', () => {
    // 6日間なにもしない → やる気が大きく下がる。療養日にすれば下がらない
    const base = save([goal('a', daily)]);
    const lazy = simulate(base, day(6));
    const sick = simulate({ ...base, sickDays: dateRange(day(0), day(5)) }, day(6));
    expect(lazy.morale).toBeLessThan(R.MORALE_INITIAL - 20);
    expect(sick.days[5]!.moraleAfter).toBe(R.MORALE_INITIAL);
    expect(sick.morale).toBe(R.MORALE_INITIAL + R.VISIT_BONUS); // 明けた今日はお見舞い
    expect(sick.buildings.a?.misses).toBe(0);
    expect(sick.days.every(d => d.kind === 'sick')).toBe(true);
  });

  it('療養が明けた日はお見舞いで +5、明けてから3日間はやる気が下がらない', () => {
    const s = save([goal('a', daily)], { sickDays: [day(0), day(1)] });
    const r = simulate(s, day(6));
    expect(r.days[2]?.bonus.visit).toBe(R.VISIT_BONUS);
    expect(r.days[2]!.moraleAfter).toBe(R.MORALE_INITIAL + R.VISIT_BONUS);
    expect(r.days[4]!.moraleAfter).toBe(R.MORALE_INITIAL + R.VISIT_BONUS); // 何もしなくても下がらない
    expect(r.days[5]!.moraleAfter).toBeLessThan(R.MORALE_INITIAL + R.VISIT_BONUS); // 4日目からは下がる
  });

  it('療養日が締切の課題は罰にならず、週N回の回数は療養した日数ぶん減る', () => {
    const asg = { kind: 'assignments' } as const;
    const a = { id: 'x', goalId: 's', title: 'x', due: day(2), createdOn: day(0), doneOn: null };
    const r = simulate(save([goal('s', asg)], { assignments: [a], sickDays: [day(2)] }), day(3));
    expect(r.days[2]?.overdue).toEqual([]);
    // 週3回の目標：4日療養した週は ceil(3×3/7)=2回
    const w = save([goal('w', { kind: 'weekly', times: 3 })], { sickDays: [day(0), day(1), day(2), day(3)] });
    const wr = simulate(withChecks(w, [[4, 'w', 'ideal'], [5, 'w', 'ideal']]), day(7));
    expect(wr.days[6]?.weekly[0]).toMatchObject({ count: 2, times: 2, delta: 6 });
  });

  it('14日前までさかのぼれ、直近30日で14日まで。休養日・未来の日は不可。チェックできない', () => {
    let s = save([goal('a', daily)]);
    expect(applyAction(s, { type: 'setSick', date: day(-1), sick: true }, day(20)).ok).toBe(false); // 開始日より前
    expect(applyAction(s, { type: 'setSick', date: day(5), sick: true }, day(20)).ok).toBe(false); // 15日前
    expect(applyAction(s, { type: 'setSick', date: day(21), sick: true }, day(20)).ok).toBe(false); // 未来
    for (let i = 7; i <= 20; i++) s = ok(applyAction(s, { type: 'setSick', date: day(i), sick: true }, day(20)));
    expect(applyAction(s, { type: 'setSick', date: day(6), sick: true }, day(20)).ok).toBe(false); // 15日目
    expect(applyAction(s, { type: 'setCheck', date: day(20), goalId: 'a', level: 'ideal' }, day(20)).ok).toBe(false);
    s = ok(applyAction(s, { type: 'setSick', date: day(20), sick: false }, day(20)));
    expect(applyAction(s, { type: 'setCheck', date: day(20), goalId: 'a', level: 'ideal' }, day(20)).ok).toBe(true);
    const rested = save([goal('a', daily)], { restDays: [day(3)] });
    expect(applyAction(rested, { type: 'setSick', date: day(3), sick: true }, day(4)).ok).toBe(false);
  });
});

describe('やる気の立て直し（v0.15 のルール）', () => {
  // やる気を低くしてから比べる：最初の6日は何もしない（50 → 低い）
  const lowThen = (patch: Partial<SaveData>, entries: Array<[number, string, CheckLevel]>) =>
    withChecks(save([goal('a', daily), goal('b', daily)], patch), entries);

  it('やる気が低いときは、下がる量が半分・上がる量が1.5倍', () => {
    const oldR = simulate(lowThen({}, []), day(10));
    const newR = simulate(lowThen({ moraleRulesFrom: day(0) }, []), day(10));
    const lowDayOld = oldR.days.find(d => d.moraleBefore < R.RECOVERY_THRESHOLD && d.kind === 'normal')!;
    const lowDayNew = newR.days.find(d => d.date === lowDayOld.date)!;
    expect(lowDayNew.moraleBefore - lowDayNew.moraleAfter).toBeLessThan(lowDayOld.moraleBefore - lowDayOld.moraleAfter);
  });

  it('全部を最低ライン以上でやれば復興ボーナス +3（全部理想なら +5）', () => {
    const minAll = [...checks(7, 7, 'a', 'min'), ...checks(7, 7, 'b', 'min')];
    const r = simulate(lowThen({ moraleRulesFrom: day(0) }, minAll), day(8));
    expect(r.days[7]?.bonus.recovery).toBe(R.RECOVERY_MIN_BONUS);
    const old = simulate(lowThen({}, minAll), day(8));
    expect(old.days[7]?.bonus.recovery).toBe(0);
    const ideal = simulate(lowThen({ moraleRulesFrom: day(0) }, [...checks(7, 7, 'a', 'ideal'), ...checks(7, 7, 'b', 'ideal')]), day(8));
    expect(ideal.days[7]?.bonus.recovery).toBe(R.RECOVERY_BONUS);
  });

  it('やる気が低いとき、何か1つでもやった日が3日続くと +5', () => {
    const r = simulate(lowThen({ moraleRulesFrom: day(0) }, checks(7, 9, 'a', 'min')), day(10));
    expect(r.days[9]?.bonus.streak).toBe(R.STREAK_BONUS);
    expect(r.days[8]?.bonus.streak).toBe(0);
  });

  it('数え始める日より前の計算は変わらない', () => {
    const s = lowThen({}, checks(7, 9, 'a', 'min'));
    const a = simulate(s, day(10));
    const b = simulate({ ...s, moraleRulesFrom: day(10) }, day(10));
    expect(b.days.map(d => d.moraleAfter)).toEqual(a.days.map(d => d.moraleAfter));
  });
});

describe('入出金', () => {
  it('日ごとの入出金の内訳が、コインの増減と合う', () => {
    let s = withChecks(save([goal('a', daily)], { taxFrom: day(0) }), checks(0, 9, 'a', 'ideal'));
    s = ok(applyAction(s, { type: 'upgrade', goalId: 'a' }, day(9)));
    const r = simulate(s, day(10));
    const net = r.days.reduce((sum, d) => sum + Object.values(d.ledger.income).reduce((a, b) => a + b, 0) - Object.values(d.ledger.spend).reduce((a, b) => a + b, 0), 0);
    expect(net).toBe(r.coins);
    expect(r.days[9]?.ledger.spend.upgrade).toBe(R.UPGRADE_COST[0]);
    expect(r.days[0]?.ledger.income.goals).toBe(R.COINS.ideal);
    expect(r.days[0]!.ledger.income.tax).toBeGreaterThan(0);
  });
});

describe('データの移行', () => {
  it('v10 → v11：療養日は空、新しいルールは最後に開いた日から', () => {
    const { sickDays: _s, moraleRulesFrom: _m, ...v10 } = save([goal('a', daily)], { lastSeenDate: day(30) });
    expect(parseSave({ ...v10, schemaVersion: 10 })).toMatchObject({ ok: true, migratedFrom: 10, save: { sickDays: [], moraleRulesFrom: day(30) } });
  });
});
