// 住民との交流の画面：今日のお願い（今日の画面）と、住民のくわしい情報（街の画面）
import { useState, type FormEvent } from 'react';
import type { Action } from '../core/actions';
import type { GameDate } from '../core/date';
import {
  affinityLine, FAVORITE_GIFT, GIFT_ORDER, GIFTS, HEART_LEVELS, heartLevel, PERSONALITY_LABEL, personalityOf, REQUEST_COINS,
  requestText, residentName, RESIDENT_NAME_MAX, TREASURES,
} from '../core/social';
import type { SimResult } from '../core/simulate';
import type { SaveData } from '../core/types';
import { residentLook, residentMood } from '../render/residents';
import { SpriteImg } from './SpriteImg';

function ResidentFace({ index, morale, scale = 3 }: { index: number; morale: number; scale?: number }) {
  const look = residentLook(index);
  return <SpriteImg name={`res_${residentMood(index, morale)}_0`} scale={scale} variant={{ swap: look.swap, swapKey: look.key }} />;
}

function Hearts({ affinity }: { affinity: number }) {
  const level = heartLevel(affinity);
  const next = HEART_LEVELS[level];
  return (
    <span className="hearts" aria-label={`好感度 ${affinity}`}>
      {'♥'.repeat(level)}<span className="hearts-off">{'♡'.repeat(HEART_LEVELS.length - level)}</span>
      <span className="hint">　{affinity}{next !== undefined ? ` / 次の♥まで ${next - affinity}` : '（最大）'}</span>
    </span>
  );
}

/** 今日の画面：今日のお願い */
export function RequestCard({ save, sim }: { save: SaveData; sim: SimResult }) {
  const r = sim.request;
  if (!r) return null;
  const name = residentName(save.residentNames, r.resident);
  return (
    <section className={`request-card${r.done ? ' done' : ''}`}>
      <ResidentFace index={r.resident} morale={sim.morale} />
      <div>
        <div className="request-head">
          今日のお願い<span className="hint">　{name}（{PERSONALITY_LABEL[personalityOf(r.resident)]}）</span>
        </div>
        <p className="request-text">「{requestText(r)}」</p>
        <p className="hint">
          {r.done
            ? `かなえました！お礼 +${REQUEST_COINS}コイン・好感度アップ`
            : `いま ${Math.min(r.progress, r.target)} / ${r.target}　お礼：${REQUEST_COINS}コインと好感度`}
        </p>
      </div>
    </section>
  );
}

/** 街の画面：タップした住民のくわしい情報（名前・好感度・贈り物・もらった宝物） */
export function ResidentPanel({ save, sim, today, index, special, dispatch, newId }: {
  save: SaveData; sim: SimResult; today: GameDate; index: number; special: string | null;
  dispatch: (a: Action) => boolean; newId: () => string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const name = residentName(save.residentNames, index);
  const personality = personalityOf(index);
  const affinity = sim.affinity[index] ?? 0;
  const level = heartLevel(affinity);
  const giftedToday = save.gifts.some(g => g.date === today && g.resident === index);
  const isRequester = sim.request?.resident === index;

  const rename = (e: FormEvent) => {
    e.preventDefault();
    if (dispatch({ type: 'renameResident', resident: index, name: draft })) setEditing(false);
  };

  return (
    <section className="building-panel resident-panel">
      <div className="panel-head">
        <ResidentFace index={index} morale={sim.morale} />
        <div className="resident-title">
          {editing ? (
            <form className="todo-form" onSubmit={rename}>
              <input value={draft} maxLength={RESIDENT_NAME_MAX} onChange={e => setDraft(e.target.value)} placeholder="空にすると元の名前" aria-label="住民の名前" autoFocus />
              <button type="submit" className="btn small primary">保存</button>
              <button type="button" className="btn small" onClick={() => setEditing(false)}>やめる</button>
            </form>
          ) : (
            <h2>
              {name}<span className="sub">（{PERSONALITY_LABEL[personality]}）</span>
              <button type="button" className="link small-link" onClick={() => { setDraft(name); setEditing(true); }}>名前を変える</button>
            </h2>
          )}
          <Hearts affinity={affinity} />
        </div>
      </div>
      {special ? <p><strong>{name}の「{special}」！</strong></p> : <p>{name}「{affinityLine(level)}」</p>}
      {isRequester && sim.request && (
        <p className="hint">今日のお願い：「{requestText(sim.request)}」{sim.request.done ? '（かなえました！）' : ''}</p>
      )}
      <p className="hint">その日はじめて話しかけると好感度 +1。お願いをかなえると +3。好きな贈り物は2倍うれしい（★）。</p>

      <div className="gift-row">
        {GIFT_ORDER.map(k => {
          const def = GIFTS[k];
          const fav = FAVORITE_GIFT[personality] === k;
          const reason = giftedToday ? '今日はもうあげました' : sim.coins < def.coins ? `あと${def.coins - sim.coins}コイン` : null;
          return (
            <button
              key={k}
              type="button"
              className="btn small"
              disabled={reason !== null}
              title={reason ?? undefined}
              onClick={() => dispatch({ type: 'giveGift', id: newId(), resident: index, kind: k })}
            >
              {fav ? '★' : ''}{def.label}（{def.coins}）
            </button>
          );
        })}
      </div>
      {giftedToday && <p className="hint">贈り物は1人に1日1回です。また明日！</p>}

      <h3 className="treasure-title">もらった宝物</h3>
      <ul className="treasures">
        {TREASURES[personality].map((t, i) => (
          <li key={t} className={i < level ? '' : 'locked'}>{i < level ? t : `？？？（♥${i + 1}）`}</li>
        ))}
      </ul>
    </section>
  );
}
