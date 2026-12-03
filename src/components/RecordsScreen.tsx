// 記録：カレンダー（日記・達成度・休養日・療養日）と、週ごと／月ごとの入出金
import { useState } from 'react';
import type { Action } from '../core/actions';
import { addDays, dateRange, diffDays, weekday, weekStart, WEEKDAY_LABELS, type GameDate } from '../core/date';
import { diaryChars, SICK_RETRO_DAYS } from '../core/rules';
import { emptyLedger, type DayResult, type Ledger, type SimResult } from '../core/simulate';
import type { SaveData } from '../core/types';
import { formatDate, formatShort, signed } from '../app/format';

interface Props {
  save: SaveData;
  sim: SimResult;
  today: GameDate;
  dispatch: (a: Action) => boolean;
  onEdit: () => void;
}

const monthStart = (d: GameDate) => `${d.slice(0, 8)}01`;
const addMonths = (first: GameDate, n: number): GameDate => {
  const y = Number(first.slice(0, 4));
  const m = Number(first.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${String(yy).padStart(4, '0')}-${String(mm + 1).padStart(2, '0')}-01`;
};
const monthEnd = (first: GameDate) => addDays(addMonths(first, 1), -1);

export function RecordsScreen({ save, sim, today, dispatch, onEdit }: Props) {
  const [month, setMonth] = useState(() => monthStart(today));
  const [selected, setSelected] = useState<GameDate>(today);
  const dayMap = new Map(sim.days.map(d => [d.date, d]));
  const diaryCount = Object.values(save.diary).filter(t => t.trim() !== '').length;

  return (
    <div className="screen">
      <h1 className="screen-title">記録</h1>
      <Calendar save={save} today={today} month={month} dayMap={dayMap} selected={selected} onSelect={setSelected} onMonth={setMonth} />
      <DayDetail save={save} sim={sim} today={today} date={selected} day={dayMap.get(selected)} dispatch={dispatch} onEdit={onEdit} />
      <p className="hint">これまでに書いた日記：{diaryCount}日分</p>
      <LedgerSection sim={sim} today={today} />
    </div>
  );
}

/** 達成度の色の段階（0〜4）。判定のない日は null */
function levelOf(day: DayResult | undefined): number | null {
  if (!day || day.score === null) return null;
  if (day.score >= 1) return 4;
  if (day.score >= 0.75) return 3;
  if (day.score >= 0.5) return 2;
  if (day.score > 0) return 1;
  return 0;
}

function Calendar({ save, today, month, dayMap, selected, onSelect, onMonth }: {
  save: SaveData; today: GameDate; month: GameDate; dayMap: Map<GameDate, DayResult>; selected: GameDate;
  onSelect: (d: GameDate) => void; onMonth: (m: GameDate) => void;
}) {
  const first = month;
  const last = monthEnd(first);
  const lead = weekday(first); // 月曜はじまり
  const cells: Array<GameDate | null> = [...Array<null>(lead).fill(null), ...dateRange(first, last)];
  const rest = new Set(save.restDays);
  const sick = new Set(save.sickDays);
  const canPrev = first > monthStart(save.startDate);
  const canNext = first < monthStart(today);

  return (
    <section className="card calendar">
      <div className="card-head">
        <button type="button" className="btn icon small" aria-label="前の月" disabled={!canPrev} onClick={() => onMonth(addMonths(first, -1))}>‹</button>
        <h2>{Number(first.slice(0, 4))}年{Number(first.slice(5, 7))}月</h2>
        <button type="button" className="btn icon small" aria-label="次の月" disabled={!canNext} onClick={() => onMonth(addMonths(first, 1))}>›</button>
      </div>
      <div className="cal-grid" role="grid">
        {WEEKDAY_LABELS.map(l => <div key={l} className="cal-head">{l}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={`e${i}`} />;
          const out = d < save.startDate || d > today;
          const lv = levelOf(dayMap.get(d));
          const mark = sick.has(d) ? '療' : rest.has(d) ? '休' : null;
          return (
            <button
              key={d}
              type="button"
              className={`cal-day${d === today ? ' today' : ''}${d === selected ? ' sel' : ''}${out ? ' out' : ''}${lv !== null ? ` lv${lv}` : ''}${sick.has(d) ? ' sick' : ''}`}
              disabled={out}
              onClick={() => onSelect(d)}
              aria-label={formatDate(d)}
            >
              <span className="cal-num">{Number(d.slice(8))}</span>
              {mark && <span className="cal-mark">{mark}</span>}
              {save.diary[d]?.trim() && <span className="cal-diary" aria-label="日記あり">✎</span>}
            </button>
          );
        })}
      </div>
      <p className="hint cal-legend">
        色が濃いほど達成度が高い日。<span className="cal-chip sick">療</span>療養日 <span className="cal-chip">休</span>休養日 ✎日記あり
      </p>
    </section>
  );
}

const KIND_TEXT: Record<DayResult['kind'], string> = { normal: '', rest: '休養日', none: '予定の目標なし', absent: 'おやすみ中（罰は止まっています）', sick: '療養日' };

function DayDetail({ save, sim, today, date, day, dispatch, onEdit }: {
  save: SaveData; sim: SimResult; today: GameDate; date: GameDate; day: DayResult | undefined;
  dispatch: (a: Action) => boolean; onEdit: () => void;
}) {
  const yesterday = addDays(today, -1);
  const diary = save.diary[date]?.trim();
  const isSick = save.sickDays.includes(date);
  const canSick = date >= addDays(today, -SICK_RETRO_DAYS) && date >= save.startDate && date <= today && !save.restDays.includes(date);
  const hasChecks = Object.keys(save.checks[date] ?? {}).length > 0 || !!diary;
  const ledger = day?.ledger ?? (date === today ? sim.todayLedger : null);

  const toggleSick = () => {
    if (isSick) {
      if (window.confirm(`${formatDate(date)}の療養日を取り消しますか？（その日の判定と罰が元に戻ります）`)) dispatch({ type: 'setSick', date, sick: false });
      return;
    }
    const warn = hasChecks ? '\nこの日のチェック・日記の判定（コイン）は無効になります。' : '';
    if (window.confirm(`${formatDate(date)}を療養日にしますか？\nやる気・さびれ・課題の期限切れの罰がなくなります。${warn}`)) dispatch({ type: 'setSick', date, sick: true });
  };

  return (
    <section className="card day-detail">
      <h2>{formatDate(date)}{date === today && <span className="sub">（今日）</span>}</h2>
      {day ? (
        <ul className="day-facts">
          {day.kind === 'normal' && day.score !== null && <li>達成度 {Math.round(day.score * 100)}%</li>}
          {KIND_TEXT[day.kind] && <li>{KIND_TEXT[day.kind]}</li>}
          <li>やる気 {Math.round(day.moraleBefore)} → {Math.round(day.moraleAfter)}（{signed(day.moraleAfter - day.moraleBefore)}）</li>
          {day.bonus.visit > 0 && <li>住民がお見舞いに来てくれました（やる気 +{day.bonus.visit}）</li>}
          {day.bonus.recovery > 0 && <li>復興ボーナス +{day.bonus.recovery}</li>}
          {day.bonus.streak > 0 && <li>続けたボーナス +{day.bonus.streak}</li>}
          {day.recovering && day.kind !== 'sick' && <li>病み上がり（やる気は下がりません）</li>}
          {ledger && <li>コイン：入 +{sumIncome(ledger)}／出 −{sumSpend(ledger)}</li>}
        </ul>
      ) : date === today ? (
        <p className="hint">今日の結果は、明日の朝に決まります。{sim.recoveringToday ? '今日は病み上がりなので、やる気は下がりません。' : ''}</p>
      ) : null}
      {diary ? (
        <>
          <h3 className="day-sub">日記（{diaryChars(diary)}文字）</h3>
          <p className="diary-text">{diary}</p>
        </>
      ) : (
        <p className="hint">この日の日記はありません。</p>
      )}
      <div className="btn-row">
        {(date === today || date === yesterday) && <button type="button" className="btn small" onClick={onEdit}>「今日」画面で日記を書く・直す</button>}
        {canSick && (
          <button type="button" className={`btn small${isSick ? '' : ' ghost'}`} onClick={toggleSick}>
            {isSick ? '療養日を取り消す' : '寝込んでいた日にする（療養日）'}
          </button>
        )}
      </div>
      {!canSick && !isSick && date < addDays(today, -SICK_RETRO_DAYS) && <p className="hint">療養日にできるのは{SICK_RETRO_DAYS}日前までです。</p>}
    </section>
  );
}

const sumIncome = (l: Ledger) => Object.values(l.income).reduce((a, b) => a + b, 0);
const sumSpend = (l: Ledger) => Object.values(l.spend).reduce((a, b) => a + b, 0);

const INCOME_LABEL: Record<keyof Ledger['income'], string> = { goals: '目標・日記', todo: 'ToDo', assignment: '課題', request: 'お願いのお礼', tax: '税収' };
const SPEND_LABEL: Record<keyof Ledger['spend'], string> = { upgrade: '建て替え', facility: '施設', gift: '贈り物', terrain: '地形', event: '行事' };
const INCOME_COLOR: Record<keyof Ledger['income'], string> = { goals: '#8cc56a', todo: '#73a7c6', assignment: '#f2cf6b', request: '#ef9db5', tax: '#e3a96b' };

/** 週ごと・月ごとの入出金 */
function LedgerSection({ sim, today }: { sim: SimResult; today: GameDate }) {
  const [unit, setUnit] = useState<'week' | 'month'>('week');
  const [offset, setOffset] = useState(0);
  const start = unit === 'week' ? addDays(weekStart(today), -7 * offset) : addMonths(monthStart(today), -offset);
  const end = unit === 'week' ? addDays(start, 6) : monthEnd(start);
  const total = emptyLedger();
  const add = (l: Ledger) => {
    for (const k of Object.keys(total.income) as Array<keyof Ledger['income']>) total.income[k] += l.income[k];
    for (const k of Object.keys(total.spend) as Array<keyof Ledger['spend']>) total.spend[k] += l.spend[k];
  };
  for (const d of sim.days) if (d.date >= start && d.date <= end) add(d.ledger);
  if (today >= start && today <= end) add(sim.todayLedger);
  const income = sumIncome(total);
  const spend = sumSpend(total);
  const first = sim.days[0]?.date ?? today;
  const canPrev = start > first;
  const incomeKeys = Object.keys(total.income) as Array<keyof Ledger['income']>;

  return (
    <section className="card ledger">
      <div className="card-head">
        <h2>入出金</h2>
        <div className="seg">
          <button type="button" className={`btn small${unit === 'week' ? ' primary' : ''}`} onClick={() => { setUnit('week'); setOffset(0); }}>週ごと</button>
          <button type="button" className={`btn small${unit === 'month' ? ' primary' : ''}`} onClick={() => { setUnit('month'); setOffset(0); }}>月ごと</button>
        </div>
      </div>
      <div className="card-head">
        <button type="button" className="btn icon small" aria-label="前へ" disabled={!canPrev} onClick={() => setOffset(o => o + 1)}>‹</button>
        <span>{formatShort(start)}〜{formatShort(end)}{offset === 0 ? (unit === 'week' ? '（今週）' : '（今月）') : ''}</span>
        <button type="button" className="btn icon small" aria-label="次へ" disabled={offset === 0} onClick={() => setOffset(o => o - 1)}>›</button>
      </div>
      <p className="ledger-total">入 <strong>+{income}</strong>　出 <strong>−{spend}</strong>　収支 <strong>{signed(income - spend)}</strong></p>
      {income > 0 && (
        <div className="ledger-bar" aria-hidden="true">
          {incomeKeys.filter(k => total.income[k] > 0).map(k => (
            <span key={k} style={{ width: `${(total.income[k] / income) * 100}%`, background: INCOME_COLOR[k] }} />
          ))}
        </div>
      )}
      <table className="ledger-table">
        <tbody>
          <tr><th colSpan={3}>獲得</th></tr>
          {incomeKeys.map(k => (
            <tr key={k}>
              <td><span className="swatch" style={{ background: INCOME_COLOR[k] }} />{INCOME_LABEL[k]}</td>
              <td className="num">+{total.income[k]}</td>
              <td className="num hint">{income > 0 ? `${Math.round((total.income[k] / income) * 100)}%` : '−'}</td>
            </tr>
          ))}
          <tr><th colSpan={3}>支出</th></tr>
          {(Object.keys(total.spend) as Array<keyof Ledger['spend']>).map(k => (
            <tr key={k}>
              <td>{SPEND_LABEL[k]}</td>
              <td className="num">−{total.spend[k]}</td>
              <td className="num hint">{spend > 0 ? `${Math.round((total.spend[k] / spend) * 100)}%` : '−'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">今日の分は、今の時点までの数字です（税収は活動した日の終わりに入ります）。{unit === 'week' ? '週は月曜はじまり。' : ''}{diffDays(end, start) + 1}日分。</p>
    </section>
  );
}
