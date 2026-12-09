// ダイスダービー — クライアント
const socket = io();

// ===== 状態 =====
let CONST = null; // { FINISH, RED_LINE, INSIDER_LINE, TOKEN_VALUES, HORSES, ODDS, PROPS, CARDS }
let myId = null;
let isHost = false;
let players = [];
let selectedToken = -1;
let myTokens = []; // { value, used }
let myCard = null; // カードid
let myBets = new Set(); // 自分が置いたspotId
let allBets = {};  // spotId -> [{playerId, value}]
let lastResult = null;
let matchPair = null;  // 今レースの一騎打ちの2頭
let isFinalRace = false;
let myHandicap = false;
let draftTimer = null;
let racing = false;
let betsLocked = false;       // 全体締切
let insiderLocked = false;    // インサイダー用締切
let finishCount = 0;

// 馬番の枠色(JRA風) + 文字色
const BIB_COLORS = [
  ['#f2f2f2', '#111'], ['#23252b', '#fff'], ['#e63946', '#fff'],
  ['#1d6ee0', '#fff'], ['#f4c430', '#111'], ['#2a9d4a', '#fff'],
  ['#ff8c00', '#111'], ['#ff6fa5', '#111'], ['#8e44ad', '#fff'],
];
const TYPE_LABEL = { win: '単勝(1着)', place: '2着以内', show: '3着以内' };
const MEDALS = ['🥇', '🥈', '🥉'];
// トラックの描画範囲(%)。狭い画面ではゴール旗がはみ出さないよう手前に寄せる
const TRACK_START = 7;
let trackGoalPct = 88, goalOffsetPx = 40;
let lastPositions = new Array(9).fill(0);
function computeTrackGeometry() {
  const narrow = window.innerWidth <= 860;
  trackGoalPct = narrow ? 78 : 88;
  goalOffsetPx = narrow ? 22 : 40;
}

// ===== DOMヘルパー =====
const $ = (sel) => document.querySelector(sel);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  $('#' + id).classList.add('active');
}
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
function cardById(id) { return CONST.CARDS.find(c => c.id === id); }

// ===== セッション保存(再接続用) =====
const SESSION_KEY = 'dicederby:session';
function saveSession(code, token, name) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ code, token, name })); } catch (e) {}
}
function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
}
function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
}

// ===== サウンド =====
const SFX = {
  ctx: null, on: true,
  init() {
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { this.on = false; }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  },
  tone(freq, dur = 0.08, type = 'square', gain = 0.05, delay = 0) {
    if (!this.on || !this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    o.connect(g); g.connect(this.ctx.destination);
    o.start(t0); o.stop(t0 + dur + 0.02);
  },
  roll() { this.tone(200, 0.05, 'triangle', 0.06); this.tone(280, 0.05, 'triangle', 0.05, 0.05); },
  chip() { this.tone(660, 0.06, 'sine', 0.07); this.tone(880, 0.08, 'sine', 0.06, 0.06); },
  bonus() { [520, 660, 880].forEach((f, i) => this.tone(f, 0.09, 'square', 0.05, i * 0.07)); },
  horn() { this.tone(392, 0.35, 'sawtooth', 0.06); this.tone(311, 0.45, 'sawtooth', 0.06, 0.3); },
  go() { this.tone(523, 0.12, 'square', 0.06); this.tone(784, 0.25, 'square', 0.06, 0.13); },
  fanfare() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, i === 3 ? 0.4 : 0.12, 'square', 0.06, i * 0.12)); },
  coin() { this.tone(988, 0.07, 'square', 0.06); this.tone(1319, 0.18, 'square', 0.06, 0.08); },
  finish(rank) { const base = [1047, 880, 784][rank] || 660; this.tone(base, 0.1, 'square', 0.06); this.tone(base * 1.25, 0.2, 'square', 0.05, 0.1); },
};
document.addEventListener('pointerdown', () => SFX.init(), { once: false });
$('#btn-sound').addEventListener('click', () => {
  SFX.on = !SFX.on;
  $('#btn-sound').textContent = SFX.on ? '🔊' : '🔇';
});

// ライブ勝率の表示切替(自力で予想したい人向け)
$('#btn-odds').addEventListener('click', () => {
  const hidden = document.body.classList.toggle('no-odds');
  $('#btn-odds').classList.toggle('off', hidden);
  toast(hidden ? 'ライブ勝率を隠しました' : 'ライブ勝率を表示します');
});

// ===== ホーム =====
function nameVal() { return $('#name-input').value.trim() || 'プレイヤー'; }
$('#btn-create').addEventListener('click', () => {
  socket.emit('createRoom', { name: nameVal() }, (res) => {
    if (!res.ok) return $('#home-error').textContent = res.error || 'エラー';
    CONST = res.constants; myId = res.playerId;
    saveSession(res.code, res.token, nameVal());
    showScreen('screen-lobby');
  });
});
$('#btn-join').addEventListener('click', () => {
  const code = $('#code-input').value.trim();
  if (!code) return $('#home-error').textContent = '部屋コードを入力してください';
  socket.emit('joinRoom', { code, name: nameVal() }, (res) => {
    if (!res.ok) return $('#home-error').textContent = res.error || 'エラー';
    CONST = res.constants; myId = res.playerId;
    saveSession(res.code, res.token, nameVal());
    showScreen('screen-lobby');
  });
});
$('#code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });

$('#btn-leave').addEventListener('click', () => {
  socket.emit('leaveRoom', {}, () => {
    clearSession();
    myId = null; isHost = false; players = [];
    $('#modal-overlay').classList.add('hidden');
    showScreen('screen-home');
  });
});

// ===== 再接続 =====
let rejoining = false;
const savedName = loadSession();
if (savedName && savedName.name) $('#name-input').value = savedName.name;

socket.on('connect', () => {
  const s = loadSession();
  if (!s || !s.token || rejoining) return;
  rejoining = true;
  socket.emit('rejoinRoom', { code: s.code, token: s.token }, (res) => {
    rejoining = false;
    if (!res.ok) { clearSession(); return; }
    CONST = res.constants; myId = res.playerId;
    if (res.phase === 'lobby') showScreen('screen-lobby');
    toast('部屋に復帰しました');
  });
});

// ===== ロビー =====
socket.on('lobby', (state) => {
  players = state.players;
  isHost = state.hostId === myId;
  $('#lobby-code').textContent = state.code;
  const ul = $('#lobby-players');
  ul.innerHTML = '';
  state.players.forEach(p => {
    const li = el('li', p.connected ? '' : 'dc');
    const dot = el('span', 'p-dot');
    dot.style.background = p.color;
    li.appendChild(dot);
    li.appendChild(el('span', '', p.name + (p.id === myId ? ' (あなた)' : '')));
    if (p.id === state.hostId) li.appendChild(el('span', 'host-tag', 'ホスト'));
    ul.appendChild(li);
  });
  $('#host-controls').classList.toggle('hidden', !isHost);
  $('#guest-wait').classList.toggle('hidden', isHost);
  $('#races-select').value = String(state.racesTotal);
  renderPlayersPanel();
});
$('#races-select').addEventListener('change', () => {
  socket.emit('setRaces', { n: Number($('#races-select').value) }, () => {});
});
$('#btn-start').addEventListener('click', () => {
  socket.emit('startGame', {}, (res) => {
    if (!res.ok) toast(res.error || '開始できません');
  });
});
socket.on('returnedToLobby', () => {
  $('#modal-overlay').classList.add('hidden');
  showScreen('screen-lobby');
});

// ===== トラック構築 =====
function posToPct(pos) {
  const p = Math.min(pos, CONST.FINISH);
  return TRACK_START + (p / CONST.FINISH) * (trackGoalPct - TRACK_START);
}
// ライン・目盛り・馬の位置をまとめて置き直す(画面回転やリサイズにも対応)
function layoutTrack() {
  computeTrackGeometry();
  document.querySelectorAll('#track .tick').forEach((t, idx) => {
    t.style.left = posToPct(idx + 1) + '%';
  });
  const red = document.querySelector('.red-line');
  if (red) red.style.left = posToPct(CONST.RED_LINE) + '%';
  const ins = document.querySelector('.insider-line');
  if (ins) ins.style.left = posToPct(CONST.INSIDER_LINE) + '%';
  const goal = document.querySelector('.goal-line');
  if (goal) goal.style.left = `calc(${trackGoalPct}% + ${goalOffsetPx}px)`;
  lastPositions.forEach((pos, i) => {
    const horse = $('#horse-' + i);
    if (horse) horse.style.left = posToPct(pos) + '%';
  });
}
window.addEventListener('resize', () => {
  if (CONST && $('#screen-race').classList.contains('active')) layoutTrack();
});

function buildTrack() {
  computeTrackGeometry();
  const track = $('#track');
  track.innerHTML = '';
  for (let i = 1; i < CONST.FINISH; i++) track.appendChild(el('div', 'tick'));
  track.appendChild(el('div', 'red-line'));
  track.appendChild(el('div', 'insider-line'));
  track.appendChild(el('div', 'goal-line'));
  CONST.HORSES.forEach((h, i) => {
    const lane = el('div', 'lane');
    lane.id = 'lane-' + i;
    const gate = el('div', 'gate');
    const bib = el('span', 'bib', h.id);
    bib.style.background = BIB_COLORS[i][0];
    bib.style.color = BIB_COLORS[i][1];
    gate.appendChild(bib);
    const gateOdds = el('span', 'odds-mini', '—');
    gateOdds.id = 'gate-odds-' + i;
    gate.appendChild(gateOdds);
    lane.appendChild(gate);

    const horse = el('div', 'horse');
    horse.id = 'horse-' + i;
    const mini = el('span', 'mini-bib', h.id);
    mini.style.background = BIB_COLORS[i][0];
    mini.style.color = BIB_COLORS[i][1];
    horse.appendChild(mini);
    horse.appendChild(el('span', 'horse-emoji', '🏇'));
    horse.appendChild(el('span', 'dust', '💨'));
    lane.appendChild(horse);
    track.appendChild(lane);
  });
  layoutTrack();
}

// ===== 盤面構築 =====
function makeSpot(spotId, multText, penVal, extraCls) {
  const spot = el('div', 'spot' + (extraCls ? ' ' + extraCls : ''));
  spot.dataset.spot = spotId;
  const odds = el('div', 'spot-odds');
  odds.appendChild(el('span', 'mult', multText));
  odds.appendChild(el('span', 'pen', penVal > 0 ? `はずれ-${penVal}` : 'ノーリスク'));
  spot.appendChild(odds);
  spot.appendChild(el('div', 'chips-stack'));
  spot.appendChild(el('span', 'share-badge hidden'));
  spot.addEventListener('click', () => onSpotClick(spot));
  return spot;
}

function buildBoard() {
  const board = $('#board');
  board.innerHTML = '';
  const headCell = el('div', 'board-head');
  headCell.appendChild(el('span', '', '馬番 / '));
  const oddsHead = el('span', 'odds-head-label', '勝率');
  oddsHead.id = 'odds-head';
  headCell.appendChild(oddsHead);
  board.appendChild(headCell);
  ['win', 'place', 'show'].forEach(t => {
    board.appendChild(el('div', 'board-head' + (t === 'win' ? ' type-win' : ''), TYPE_LABEL[t]));
  });
  CONST.HORSES.forEach((h, i) => {
    const label = el('div', 'horse-label');
    label.dataset.odds = String(i);
    const bib = el('span', 'bib', h.id);
    bib.style.background = BIB_COLORS[i][0];
    bib.style.color = BIB_COLORS[i][1];
    label.appendChild(bib);
    const info = el('div', 'hl-info');
    const lo = el('div', 'live-odds');
    lo.appendChild(el('span', 'lo-pct', '—'));
    const bar = el('span', 'lo-bar');
    bar.appendChild(document.createElement('i'));
    lo.appendChild(bar);
    info.appendChild(lo);
    info.appendChild(el('span', 'bonus-note', h.bonus > 0 ? `連続で+${h.bonus}` : 'ボーナス無し'));
    label.appendChild(info);
    board.appendChild(label);
    ['win', 'place', 'show'].forEach(type => {
      const [mult, pen] = CONST.ODDS[i][type];
      board.appendChild(makeSpot(`${i}:${type}`, `×${mult}`, pen));
    });
  });

  // マッチレース(今レースの一騎打ち)
  const match = $('#match-board');
  match.innerHTML = '';
  if (matchPair) {
    matchPair.forEach((h, side) => {
      const spot = makeSpot(`vs:${side}`, `×${CONST.MATCH_ODDS.mult}`, CONST.MATCH_ODDS.pen, 'prop-spot match-spot');
      const head = el('div', 'prop-head');
      const bib = el('span', 'bib', CONST.HORSES[h].id);
      bib.style.background = BIB_COLORS[h][0];
      bib.style.color = BIB_COLORS[h][1];
      head.appendChild(bib);
      head.appendChild(el('span', 'prop-desc', `${CONST.HORSES[matchPair[1 - side]].id}番より上位でゴール`));
      spot.insertBefore(head, spot.firstChild);
      match.appendChild(spot);
    });
  }

  // スペシャルベット
  const props = $('#props-board');
  props.innerHTML = '';
  Object.entries(CONST.PROPS).forEach(([key, p]) => {
    const spot = makeSpot(`prop:${key}`, `×${p.mult}`, p.pen, 'prop-spot');
    const head = el('div', 'prop-head');
    head.appendChild(el('span', 'prop-label', p.label));
    head.appendChild(el('span', 'prop-desc', p.desc));
    spot.insertBefore(head, spot.firstChild);
    props.appendChild(spot);
  });
}

function buildTray(tokens) {
  const me = players.find(p => p.id === myId);
  const color = me ? me.color : '#888';
  myTokens = tokens.map(t => ({ value: t.value, used: !!t.used }));
  selectedToken = myTokens.findIndex(t => !t.used);
  const tray = $('#token-tray');
  tray.innerHTML = '';
  myTokens.forEach((t, i) => {
    const chip = el('div', 'chip', String(t.value));
    chip.style.background = `radial-gradient(circle at 35% 30%, ${color}, ${color} 60%, rgba(0,0,0,.45))`;
    chip.dataset.idx = i;
    chip.addEventListener('click', () => {
      if (myTokens[i].used) return;
      selectedToken = i;
      renderTray();
      SFX.tone(520, 0.05, 'sine', 0.05);
    });
    tray.appendChild(chip);
  });
  renderTray();
}
function renderTray() {
  document.querySelectorAll('#token-tray .chip').forEach((chip, i) => {
    chip.classList.toggle('used', myTokens[i].used);
    chip.classList.toggle('selected', i === selectedToken && !myTokens[i].used);
  });
}
function autoSelectNext() {
  selectedToken = myTokens.findIndex(t => !t.used);
  renderTray();
}

function renderCardPanel() {
  const panel = $('#card-panel');
  if (!myCard) { panel.classList.add('hidden'); return; }
  const c = cardById(myCard);
  panel.classList.remove('hidden');
  panel.innerHTML = '';
  panel.appendChild(el('span', 'card-icon', c.icon));
  const body = el('div', 'card-body');
  body.appendChild(el('div', 'card-name', `あなたの能力: ${c.name}`));
  body.appendChild(el('div', 'card-desc', c.desc));
  const badges = el('div', 'card-badges');
  if (isFinalRace) badges.appendChild(el('span', 'badge badge-final', `🔥 ファイナルレース 的中配当${CONST.FINAL_RACE_BOOST}倍`));
  if (myHandicap) badges.appendChild(el('span', 'badge badge-handi', '🎁 最下位ハンデ チップ+1枚'));
  if (badges.children.length) body.appendChild(badges);
  panel.appendChild(body);
}

function lockedForMe() {
  return myCard === 'insider' ? insiderLocked : betsLocked;
}
function applyLockUI() {
  const lock = lockedForMe();
  document.querySelectorAll('.spot').forEach(s => s.classList.toggle('locked', lock));
}
function updateBetStatusUI() {
  const st = $('#bet-status');
  if (lockedForMe()) {
    st.className = 'bet-closed';
    st.textContent = 'NO MORE BETS';
  } else if (betsLocked && myCard === 'insider') {
    st.className = 'bet-insider';
    st.textContent = '🕵️ インサイダー発動中';
  } else {
    st.className = 'bet-open';
    st.textContent = 'ベット受付中';
  }
}

// ライブ勝率: サーバーが毎ロール、現局面から残りを引き直して推定した値。
// 1着が決まったあとは勝率が100%/0%に固まって意味を失うので、以降は3着以内率を出す
function updateLiveOdds(odds) {
  if (!odds) return;
  const useShow = finishCount >= 1;
  const head = $('#odds-head');
  if (head) head.textContent = useShow ? '3着以内率' : '勝率';
  CONST.HORSES.forEach((h, i) => {
    const win = odds.win[i], show = odds.show[i];
    const val = useShow ? show : win;
    const fmt = v => (v >= 10 ? Math.round(v) + '%' : v.toFixed(1) + '%');
    const text = fmt(val);
    const gate = $('#gate-odds-' + i);
    if (gate) {
      gate.textContent = text;
      gate.classList.toggle('hot', useShow ? val >= 60 : val >= 25);
    }
    const label = document.querySelector(`.horse-label[data-odds="${i}"]`);
    if (label) {
      label.querySelector('.lo-pct').textContent = text;
      label.querySelector('.lo-bar i').style.width = Math.min(100, useShow ? val : val * 2.5) + '%';
      label.title = `いまの勝率 ${fmt(win)} / 3着以内 ${fmt(show)}`;
    }
  });
}

function spotMult(spotId) {
  if (spotId.startsWith('prop:')) return CONST.PROPS[spotId.slice(5)].mult;
  if (spotId.startsWith('vs:')) return CONST.MATCH_ODDS.mult;
  const [h, type] = spotId.split(':');
  return CONST.ODDS[Number(h)][type][0];
}

// 相乗り人数に応じた山分けバッジ
function updateShareBadge(spotId) {
  const spot = document.querySelector(`.spot[data-spot="${CSS.escape(spotId)}"]`);
  if (!spot) return;
  const arr = allBets[spotId] || [];
  spot.classList.toggle('has-bets', arr.length > 0);
  const badge = spot.querySelector('.share-badge');
  if (arr.length > 1) {
    const eff = Math.max(1, Math.ceil(spotMult(spotId) / arr.length));
    badge.textContent = `${arr.length}人で山分け ×${eff}`;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

// マス上のチップ表示を丸ごと再描画(再接続時の復元用)
function renderSpotBets(spotId) {
  const spot = document.querySelector(`.spot[data-spot="${CSS.escape(spotId)}"]`);
  if (!spot) return;
  const stack = spot.querySelector('.chips-stack');
  stack.innerHTML = '';
  (allBets[spotId] || []).forEach(b => {
    const p = players.find(pl => pl.id === b.playerId);
    const c = el('span', 'pc-circle', String(b.value));
    c.style.background = p ? p.color : '#888';
    c.title = p ? p.name : '';
    stack.appendChild(c);
  });
  updateShareBadge(spotId);
}

function onSpotClick(spot) {
  if (!racing) return;
  if (lockedForMe()) return toast('ベットは締め切られました');
  const spotId = spot.dataset.spot;
  if (myBets.has(spotId)) return toast('同じマスには1枚までです');
  if (selectedToken < 0 || myTokens[selectedToken]?.used) return toast('チップがありません');
  const idx = selectedToken;
  socket.emit('placeBet', { spotId, tokenIdx: idx }, (res) => {
    if (!res.ok) return toast(res.error || 'ベットできません');
    myTokens[idx].used = true;
    myBets.add(spotId);
    autoSelectNext();
    SFX.chip();
  });
}

socket.on('betPlaced', (b) => {
  allBets[b.spotId] = [...(allBets[b.spotId] || []), { playerId: b.playerId, value: b.value }];
  const spot = document.querySelector(`.spot[data-spot="${CSS.escape(b.spotId)}"]`);
  if (spot) {
    const c = el('span', 'pc-circle', String(b.value));
    c.style.background = b.color;
    c.title = b.playerName;
    spot.querySelector('.chips-stack').appendChild(c);
    updateShareBadge(b.spotId);
  }
  const p = players.find(pl => pl.id === b.playerId);
  if (p) p.tokensLeft = b.tokensLeft;
  if (b.playerId !== myId) SFX.tone(440, 0.04, 'sine', 0.03);
  renderPlayersPanel();
});

// ===== プレイヤーパネル =====
function renderPlayersPanel() {
  const ul = $('#players-list');
  if (!ul) return;
  ul.innerHTML = '';
  const sorted = [...players].sort((a, b) => b.money - a.money);
  sorted.forEach((p, i) => {
    const li = el('li', (p.id === myId ? 'me ' : '') + (p.connected ? '' : 'dc'));
    const dot = el('span', 'p-dot');
    dot.style.background = p.color;
    li.appendChild(dot);
    const name = el('span', 'p-name', (i === 0 && p.money > 0 ? '👑 ' : '') + p.name);
    li.appendChild(name);
    if (p.card && CONST) {
      const c = cardById(p.card);
      if (c) {
        const icon = el('span', 'p-card', c.icon);
        icon.title = `${c.name}: ${c.desc}`;
        li.appendChild(icon);
      }
    }
    li.appendChild(el('span', 'p-tokens', '●'.repeat(p.tokensLeft ?? 0)));
    li.appendChild(el('span', 'p-money', `$${p.money}`));
    ul.appendChild(li);
  });
}

// ===== バナー/実況 =====
let bannerTimer = null;
function showBanner(html, ms = 1400, red = false) {
  const b = $('#banner');
  b.innerHTML = html;
  b.classList.remove('hidden');
  b.classList.toggle('red', red);
  b.style.animation = 'none';
  void b.offsetWidth;
  b.style.animation = '';
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => b.classList.add('hidden'), ms);
}
function announce(msg) {
  const a = $('#announcer-text');
  a.textContent = '🎤 ' + msg;
  a.style.animation = 'none';
  void a.offsetWidth;
  a.style.animation = '';
}
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function announceRoll(r) {
  const name = CONST.HORSES[r.horse].id + '番';
  if (r.alreadyFinished) return announce(pick([
    `${name}はもうゴール済み！余裕の表情だ！`,
    `出目は${name}…だがもう走り終えている！`,
  ]));
  if (r.newFinish !== null) {
    const rank = r.finishOrder.indexOf(r.newFinish) + 1;
    if (rank === 1) return announce(`${name}、1着でゴールイン！！レースはまだ続く！`);
    if (rank === 2) return announce(`${name}が2着に入った！残るは3着争いだ！`);
    return announce(`${name}が3着！これでレース確定！`);
  }
  if (r.bonus) return announce(pick([
    `${name}、連続の出目で大駆けだ！一気に${r.move}マス！`,
    `信じられない加速！${name}が${r.move}マス伸びる！`,
    `${name}に神風！ボーナス${r.move}マス前進！`,
  ]));
  if (finishCount >= 1) return announce(pick([
    `${r.finishOrder.length === 1 ? '2着' : '3着'}争い！${name}が伸びる！`,
    `${name}、入着なるか！？`,
    `まだ終わらない！${name}が前へ！`,
  ]));
  const leader = Math.max(...r.positions);
  if (r.positions[r.horse] === leader && leader >= CONST.FINISH - 3) return announce(pick([
    `${name}が先頭！ゴールはもう目の前だ！`,
    `逃げ切るか${name}！残りわずか！`,
  ]));
  announce(pick([
    `${name}が前に出る！`,
    `おっと${name}、じわじわ伸びてきた！`,
    `${name}、脚色良し！`,
    `${name}に出目が向いた！`,
    `${name}、ここで一伸び！`,
  ]));
}

// ===== レース進行 =====
socket.on('raceStart', (state) => {
  if (state.raceNo === 1) window.kazoe?.('play'); // 遊ばれた回数
  players = state.players;
  racing = true;
  betsLocked = false;
  insiderLocked = false;
  finishCount = 0;
  myBets = new Set();
  allBets = {};
  lastResult = null;
  lastPositions = new Array(9).fill(0);
  myCard = state.you.card;
  myHandicap = !!state.you.handicap;
  matchPair = state.matchPair;
  isFinalRace = !!state.isFinal;
  clearInterval(draftTimer);
  $('#draft-overlay').classList.add('hidden');
  showScreen('screen-race');
  $('#race-title').textContent = (isFinalRace ? '🔥ファイナル ' : '') + `第${state.raceNo}レース / 全${state.racesTotal}`;
  $('#race-title').classList.toggle('final', isFinalRace);
  $('#bet-status').className = 'bet-open';
  $('#bet-status').textContent = 'ベット受付中';
  $('#modal-overlay').classList.add('hidden');
  ['#die1', '#die2'].forEach(s => {
    const d = $(s);
    d.innerHTML = '<span></span>'.repeat(9);
    d.dataset.v = '';
  });
  $('.roll-total').textContent = '';
  $('.roll-desc').textContent = '出走を待っています…';
  $('.roll-desc').classList.remove('bonus');
  buildTrack();
  buildBoard();
  buildTray(state.you.tokens);
  renderCardPanel();
  renderPlayersPanel();
  updateLiveOdds(state.liveOdds);
  $('#track').classList.add('racing');
  const c = cardById(myCard);
  const extra = isFinalRace ? ' 配当1.5倍のファイナルレースです！' : (state.handicapNames || []).length
    ? ` ${state.handicapNames.join('・')}にはハンデのチップが配られました。` : '';
  announce(`各馬ゲートイン。あなたの能力カードは「${c ? c.name : '-'}」！${extra}`);
  showBanner(isFinalRace
    ? `🔥 ファイナルレース<span class="banner-sub">的中配当 ×1.5</span>`
    : `第${state.raceNo}レース<span class="banner-sub">READY…</span>`, 2400);
  setTimeout(() => { showBanner('GO!!', 1000); SFX.go(); announce('スタートしました！同時にベット受付中！'); }, 2600);
});

// ===== 能力カードのドラフト =====
socket.on('draftStart', (d) => {
  players = d.players;
  isFinalRace = d.isFinal;
  showScreen('screen-race');
  $('#modal-overlay').classList.add('hidden');
  $('#draft-title').textContent = d.isFinal
    ? `🔥 ファイナルレース (第${d.raceNo}レース)`
    : `第${d.raceNo}レース / 全${d.racesTotal}`;
  const box = $('#draft-cards');
  box.innerHTML = '';
  d.options.forEach(id => {
    const c = cardById(id);
    if (!c) return;
    const card = el('div', 'draft-card');
    card.appendChild(el('div', 'dc-icon', c.icon));
    card.appendChild(el('div', 'dc-name', c.name));
    card.appendChild(el('div', 'dc-desc', c.desc));
    card.addEventListener('click', () => {
      if (card.classList.contains('locked')) return;
      socket.emit('pickCard', { cardId: id }, (res) => {
        if (!res.ok) return toast(res.error || '選べませんでした');
        document.querySelectorAll('.draft-card').forEach(x => x.classList.add('locked'));
        card.classList.add('picked');
        SFX.chip();
        $('#draft-status').textContent = 'ほかのプレイヤーを待っています…';
      });
    });
    if (d.picked === id) card.classList.add('picked');
    if (d.picked) card.classList.add('locked');
    box.appendChild(card);
  });
  $('#draft-status').textContent = d.picked ? 'ほかのプレイヤーを待っています…' : '';
  $('#draft-overlay').classList.remove('hidden');
  SFX.go();

  // 残り時間のカウントダウン
  clearInterval(draftTimer);
  let left = Math.ceil((d.msLeft || CONST.DRAFT_MS) / 1000);
  const lead = document.querySelector('.draft-lead');
  const tick = () => {
    lead.textContent = `能力カードを1枚選んでください（残り${left}秒・未選択なら左が自動採用）`;
    if (left-- <= 0) clearInterval(draftTimer);
  };
  tick();
  draftTimer = setInterval(tick, 1000);
});

socket.on('draftProgress', (p) => {
  const st = $('#draft-status');
  if (st && st.textContent) st.textContent = `ほかのプレイヤーを待っています… (${p.picked}/${p.total})`;
});

// 再接続時: レースの現状をまるごと復元
socket.on('raceSync', (s) => {
  players = s.players;
  finishCount = s.finishOrder.length;
  racing = finishCount < 3;
  betsLocked = s.locked;
  insiderLocked = s.insiderLocked;
  myCard = s.you.card;
  myHandicap = !!s.you.handicap;
  allBets = s.bets || {};
  myBets = new Set(Object.keys(allBets).filter(id => allBets[id].some(b => b.playerId === myId)));
  lastPositions = s.positions.slice();
  matchPair = s.matchPair;
  isFinalRace = !!s.isFinal;
  clearInterval(draftTimer);
  $('#draft-overlay').classList.add('hidden');

  showScreen('screen-race');
  $('#race-title').textContent = (isFinalRace ? '🔥ファイナル ' : '') + `第${s.raceNo}レース / 全${s.racesTotal}`;
  $('#race-title').classList.toggle('final', isFinalRace);
  $('#modal-overlay').classList.add('hidden');
  buildTrack();
  buildBoard();
  buildTray(s.you.tokens);
  renderCardPanel();
  renderPlayersPanel();

  // 馬をアニメなしで現在位置へ置き、ゴール済みにはメダルを戻す
  s.positions.forEach((pos, i) => {
    const horse = $('#horse-' + i);
    if (!horse) return;
    horse.style.transition = 'none';
    horse.style.left = posToPct(pos) + '%';
  });
  s.finishOrder.forEach((h, rank) => {
    const horse = $('#horse-' + h), lane = $('#lane-' + h);
    if (horse) {
      horse.appendChild(el('span', 'medal', MEDALS[rank] || ''));
      if (rank === 0) horse.classList.add('winner');
    }
    if (lane) lane.classList.add('done');
  });
  // 復元直後だけアニメを切っているので、少し置いてから戻す
  // (バックグラウンドタブでは requestAnimationFrame が止まるため setTimeout を使う)
  setTimeout(() => {
    s.positions.forEach((_, i) => {
      const horse = $('#horse-' + i);
      if (horse) horse.style.transition = '';
    });
  }, 60);

  Object.keys(allBets).forEach(renderSpotBets);
  updateLiveOdds(s.liveOdds);
  updateBetStatusUI();
  applyLockUI();
  $('#track').classList.toggle('racing', racing);
  announce('レースに復帰しました！');
});

socket.on('hostChanged', ({ hostId }) => {
  isHost = hostId === myId;
  if (isHost) toast('あなたが新しいホストになりました');
  // 結果画面を開いたままなら進行ボタンを出し直す
  if (lastResult && !$('#modal-overlay').classList.contains('hidden')) {
    renderResultFooter(lastResult);
  }
});

socket.on('roll', (r) => {
  SFX.roll();
  ['#die1', '#die2'].forEach((s) => $(s).classList.add('rolling'));
  setTimeout(() => {
    $('#die1').dataset.v = r.d1;
    $('#die2').dataset.v = r.d2;
    ['#die1', '#die2'].forEach((s) => $(s).classList.remove('rolling'));
    $('.roll-total').textContent = r.total;
    const desc = $('.roll-desc');
    const name = CONST.HORSES[r.horse].id + '番';
    desc.textContent = r.alreadyFinished ? `${name} はゴール済み`
      : r.bonus ? `🔥 ${name} 連続ボーナス +${r.move}マス！`
      : `${name} +${r.move}マス`;
    desc.classList.toggle('bonus', r.bonus);
    if (r.bonus) SFX.bonus();
  }, 240);

  // 馬移動
  lastPositions = r.positions.slice();
  finishCount = r.finishOrder.length;
  if (!r.alreadyFinished) {
    const horse = $('#horse-' + r.horse);
    const lane = $('#lane-' + r.horse);
    if (horse) {
      horse.style.left = posToPct(r.positions[r.horse]) + '%';
      horse.classList.remove('burst');
      void horse.offsetWidth;
      horse.classList.add('burst');
    }
    if (lane) {
      lane.classList.remove('flash');
      void lane.offsetWidth;
      lane.classList.add('flash');
    }
  }

  announceRoll(r);
  updateLiveOdds(r.liveOdds);

  // 締切処理
  if (r.justLocked) {
    betsLocked = true;
    if (myCard === 'insider' && !r.insiderLocked) {
      showBanner('ベット締切！<span class="banner-sub">…でもあなたはまだ賭けられる 🕵️</span>', 1800, true);
    } else {
      showBanner('ベット締切！<span class="banner-sub">NO MORE BETS</span>', 1600, true);
    }
    SFX.horn();
  }
  if (r.justInsiderLocked) {
    insiderLocked = true;
    if (myCard === 'insider') {
      showBanner('インサイダーも締切！<span class="banner-sub">NO MORE BETS</span>', 1500, true);
      SFX.horn();
    }
  }
  updateBetStatusUI();
  applyLockUI();

  // ゴール処理
  if (r.newFinish !== null) {
    finishCount = r.finishOrder.length;
    const rank = r.finishOrder.indexOf(r.newFinish);
    const horse = $('#horse-' + r.newFinish);
    const lane = $('#lane-' + r.newFinish);
    setTimeout(() => {
      if (horse) {
        const medal = el('span', 'medal', MEDALS[rank] || '');
        horse.appendChild(medal);
        if (rank === 0) horse.classList.add('winner');
      }
      if (lane) lane.classList.add('done');
      $('#photo-flash').classList.add('snap');
      setTimeout(() => $('#photo-flash').classList.remove('snap'), 600);
      if (rank === 0) {
        showBanner(`${CONST.HORSES[r.newFinish].id}番 1着！<span class="banner-sub">2着・3着争いはまだ続く！</span>`, 2000);
        SFX.fanfare();
      } else {
        SFX.finish(rank);
      }
      if (r.raceDone) {
        showBanner('🏁 レース確定！', 1800);
        racing = false;
      }
    }, 1000);
  }
});

socket.on('raceEnd', (res) => {
  players = res.players;
  racing = false;
  $('#track').classList.remove('racing');
  renderPlayersPanel();
  setTimeout(() => showResult(res), 1600);
});

function spotLabel(spotId, pair) {
  if (spotId.startsWith('prop:')) {
    const p = CONST.PROPS[spotId.slice(5)];
    return p ? `⭐${p.label}` : spotId;
  }
  if (spotId.startsWith('vs:')) {
    const side = Number(spotId.slice(3));
    const mp = pair || matchPair;
    if (!mp) return '🥊マッチレース';
    return `🥊${CONST.HORSES[mp[side]].id}番 が ${CONST.HORSES[mp[1 - side]].id}番 に勝つ`;
  }
  const [h, type] = spotId.split(':');
  return `${CONST.HORSES[Number(h)].id}番 ${TYPE_LABEL[type]}`;
}

function showResult(res) {
  lastResult = res;
  const modal = $('#result-modal');
  modal.innerHTML = '';
  const myDelta = res.betResults.filter(b => b.playerId === myId).reduce((s, b) => s + b.delta, 0);

  if (res.isFinal) {
    const champ = res.standings[0];
    const wb = el('div', 'winner-banner');
    wb.innerHTML = `🏆 優勝 <span class="w-name"></span>`;
    wb.querySelector('.w-name').textContent = champ ? champ.name : '-';
    modal.appendChild(wb);
    spawnConfetti();
    SFX.fanfare();
  } else {
    modal.appendChild(el('h2', '', `第${res.raceNo}レース 結果`));
  }

  const podium = el('div', 'podium');
  [res.top3[1], res.top3[0], res.top3[2]].forEach((h, i) => {
    if (h === undefined) return;
    const rank = i === 1 ? 0 : (i === 0 ? 1 : 2);
    const pod = el('div', 'pod');
    pod.appendChild(el('span', 'pod-rank', MEDALS[rank]));
    const bib = el('span', 'bib', CONST.HORSES[h].id);
    bib.style.background = BIB_COLORS[h][0];
    bib.style.color = BIB_COLORS[h][1];
    pod.appendChild(bib);
    podium.appendChild(pod);
  });
  modal.appendChild(podium);

  if (res.betResults.length) {
    const list = el('div', 'result-bets');
    [...res.betResults].sort((a, b) => b.delta - a.delta).forEach(b => {
      const row = el('div', 'rb');
      const c = el('span', 'pc-circle', String(b.value));
      c.style.background = b.color;
      row.appendChild(c);
      const info = el('div', 'rb-info');
      const line = el('div', '');
      line.appendChild(el('span', '', b.playerName + ' '));
      line.appendChild(el('span', 'rb-spot', spotLabel(b.spotId, res.matchPair) + (b.hit ? ' 的中!' : ' はずれ')));
      info.appendChild(line);
      if (b.notes && b.notes.length) {
        info.appendChild(el('div', 'rb-notes', b.notes.join(' / ')));
      }
      row.appendChild(info);
      row.appendChild(el('span', 'rb-delta ' + (b.delta >= 0 ? 'plus' : 'minus'), (b.delta >= 0 ? '+' : '') + b.delta));
      list.appendChild(row);
    });
    modal.appendChild(list);
  } else {
    modal.appendChild(el('p', 'hint', 'ベットはありませんでした'));
  }

  const st = el('div', 'standings');
  res.standings.forEach((p, i) => {
    const row = el('div', 'st' + (i === 0 ? ' first' : ''));
    row.appendChild(el('span', '', `${i + 1}位`));
    const dot = el('span', 'p-dot');
    dot.style.cssText = `width:12px;height:12px;border-radius:50%;background:${p.color};`;
    row.appendChild(dot);
    row.appendChild(el('span', '', p.name));
    row.appendChild(el('span', 'st-money', `$${p.money}`));
    st.appendChild(row);
  });
  modal.appendChild(st);

  // これまでのレース結果
  if (res.history && res.history.length > 1) {
    const hist = el('div', 'race-history');
    hist.appendChild(el('div', 'rh-title', '📜 これまでのレース'));
    res.history.forEach(h => {
      const row = el('div', 'rh-row');
      row.appendChild(el('span', 'rh-no', `第${h.raceNo}R`));
      const bibs = el('span', 'rh-bibs');
      h.top3.forEach((horse, rank) => {
        const b = el('span', 'bib', CONST.HORSES[horse].id);
        b.style.background = BIB_COLORS[horse][0];
        b.style.color = BIB_COLORS[horse][1];
        b.title = MEDALS[rank];
        bibs.appendChild(b);
      });
      row.appendChild(bibs);
      const top = h.standings[0];
      if (top) row.appendChild(el('span', 'rh-lead', `首位 ${top.name} $${top.money}`));
      hist.appendChild(row);
    });
    modal.appendChild(hist);
  }

  modal.appendChild(el('div', 'result-footer'));
  renderResultFooter(res);

  $('#modal-overlay').classList.remove('hidden');
  if (myDelta > 0) SFX.coin();
}

// ホストが交代しても押せるように、進行ボタンだけ差し替えられるようにしておく
function renderResultFooter(res) {
  const footer = $('#result-modal .result-footer');
  if (!footer) return;
  footer.innerHTML = '';
  if (isHost) {
    const btn = el('button', 'btn btn-gold', res.isFinal ? '🏇 パドックに戻る' : '▶ 次のレースへ');
    btn.addEventListener('click', () => {
      socket.emit(res.isFinal ? 'backToLobby' : 'nextRace', {}, (r) => {
        if (!r.ok) toast('進行できませんでした');
      });
    });
    footer.appendChild(btn);
  } else {
    footer.appendChild(el('p', 'hint', res.isFinal ? 'ホストの操作を待っています…' : '次のレースを待っています…'));
  }
}

// ===== 紙吹雪 =====
function spawnConfetti() {
  const layer = $('#confetti-layer');
  const colors = ['#f4c430', '#e63946', '#40c4ff', '#69f0ae', '#ff6fa5', '#b388ff', '#fff'];
  for (let i = 0; i < 90; i++) {
    const c = el('div', 'confetti');
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = (2.2 + Math.random() * 2) + 's';
    c.style.animationDelay = Math.random() * 0.8 + 's';
    c.style.transform = `rotate(${Math.random() * 360}deg)`;
    layer.appendChild(c);
    setTimeout(() => c.remove(), 5500);
  }
}

// ===== 切断 =====
socket.on('disconnect', () => {
  toast('接続が切れました。復帰を試みています…');
});
