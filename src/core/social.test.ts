// v0.14 住民との交流（名前・好感度・お願い・贈り物）のテスト
import { describe, expect, it } from 'vitest';
import { applyAction, type ActionResult } from './actions';
import { dateRange } from './date';
import { simulate } from './simulate';
import {
  defaultResidentName, FAVORITE_GIFT, GIFTS, heartLevel, personalityOf, REQUEST_COINS, requestFor, residentName,
} from './social';
import type { SaveData } from './types';
import { day, goal, save, withChecks } from './testUtils';
import { parseSave } from '../storage/schema';

const daily = { kind: 'daily' } as const;
function ok(r: ActionResult): SaveData {
  if (!r.ok) throw new Error(`失敗: ${r.error}`);
  return r.save;
}
const rich = (patch: Partial<SaveData> = {}) =>
  withChecks(save([goal('a', daily), goal('b', daily)], { socialFrom: day(0), ...patch }), Array.from({ length: 10 }, (_, i) => [i, 'a', 'ideal'] as [number, string, 'ideal']));

describe('名前', () => {
  it('自動の名前は住民ごとに違い、変えた名前が優先。空にすると元に戻る', () => {
    expect(new Set(Array.from({ length: 80 }, (_, i) => defaultResidentName(i))).size).toBe(80);
    let s = ok(applyAction(rich(), { type: 'renameResident', resident: 3, name: ' おたま ' }, day(10)));
    expect(residentName(s.residentNames, 3)).toBe('おたま');
    s = ok(applyAction(s, { type: 'renameResident', resident: 3, name: '' }, day(10)));
    expect(residentName(s.residentNames, 3)).toBe(defaultResidentName(3));
    expect(applyAction(s, { type: 'renameResident', resident: 3, name: 'あ'.repeat(9) }, day(10)).ok).toBe(false);
  });
});

describe('好感度', () => {
  it('話しかけるのは1人1日1回 +1', () => {
    let s = ok(applyAction(rich(), { type: 'talkResident', resident: 2 }, day(10)));
    expect(applyAction(s, { type: 'talkResident', resident: 2 }, day(10)).ok).toBe(false);
    s = ok(applyAction(s, { type: 'talkResident', resident: 2 }, day(11)));
    expect(simulate(s, day(11)).affinity[2]).toBe(2);
  });

  it('贈り物はコインを使い、好きな物なら2倍。1人に1日1回', () => {
    const r = [0, 1, 2, 3].find(i => FAVORITE_GIFT[personalityOf(i)] === 'flowers')!;
    const base = simulate(rich(), day(10)).coins;
    const s = ok(applyAction(rich(), { type: 'giveGift', id: 'g', resident: r, kind: 'flowers' }, day(10)));
    const sim = simulate(s, day(10));
    expect(sim.coins).toBe(base - GIFTS.flowers.coins);
    expect(sim.affinity[r]).toBe(GIFTS.flowers.affinity * 2);
    expect(applyAction(s, { type: 'giveGift', id: 'h', resident: r, kind: 'letter' }, day(10)).ok).toBe(false);
    expect(applyAction(save([goal('a', daily)]), { type: 'giveGift', id: 'g', resident: 0, kind: 'flowers' }, day(0)).ok).toBe(false);
  });

  it('♥の段階', () => {
    expect([0, 9, 10, 29, 30, 150].map(heartLevel)).toEqual([0, 0, 1, 1, 2, 5]);
  });
});

describe('毎日のお願い', () => {
  it('日付で決まり、かなえられるものの中から選ぶ', () => {
    expect(requestFor(day(0), 5, [{ kind: 'todo', target: 2 }])).toMatchObject({ kind: 'todo', target: 2 });
    expect(requestFor(day(0), 5, [])).toBeNull();
    expect(requestFor(day(0), 0, [{ kind: 'todo', target: 2 }])).toBeNull();
    const r = requestFor(day(3), 7, [{ kind: 'todo', target: 2 }])!;
    expect(r.resident).toBeLessThan(7);
    expect(requestFor(day(3), 7, [{ kind: 'todo', target: 2 }])).toEqual(r);
  });

  it('かなえるとお礼のコインと好感度。数え始める日より前の分はなし', () => {
    // ToDo を毎日2つ片づける（ToDoのお願いなら必ずかなう）
    const todos = dateRange(day(0), day(9)).flatMap((d, i) => [0, 1].map(k => ({ id: `t${i}-${k}`, title: 't', due: null, createdOn: d, doneOn: d })));
    const all = withChecks(save([goal('a', daily), goal('b', daily)], { socialFrom: day(0), todos }),
      dateRange(day(0), day(9)).flatMap((_, i) => [[i, 'a', 'ideal'], [i, 'b', 'ideal']] as Array<[number, string, 'ideal']>));
    const sim = simulate(all, day(10));
    // 目標をすべて理想で達成し、ToDoも2つ片づけているので、どのお願いでもかなう
    expect(sim.days.every(d => d.requestDone === true)).toBe(true);
    const later = simulate({ ...all, socialFrom: day(5) }, day(10));
    expect(sim.coins - later.coins).toBe(REQUEST_COINS * 5);
    expect(Object.values(sim.affinity).reduce((a, b) => a + b, 0)).toBe(30);
  });

  it('今日のお願いと進み具合を返す。休養日はお願いなし', () => {
    expect(simulate(rich(), day(10)).request).not.toBeNull();
    expect(simulate(rich({ restDays: [day(10)] }), day(10)).request).toBeNull();
  });
});

describe('データの移行', () => {
  it('v9 → v10：お礼は最後に開いた日から数える', () => {
    const { residentNames: _n, talks: _t, gifts: _g, socialFrom: _f, ...v9 } = save([goal('a', daily)], { lastSeenDate: day(20) });
    expect(parseSave({ ...v9, schemaVersion: 9 })).toMatchObject({ ok: true, migratedFrom: 9, save: { socialFrom: day(20), gifts: [], talks: {}, residentNames: {} } });
  });
});
