import { MODES, MUTATOR_IDS, maps, modesConfig, mutatorsConfig, names, pickLine, type Line, type ModeId, type MutatorId, type Rating, type ResultsMsg } from '@smashhole/shared';
import { showAmount } from './settings.ts';
import { currentUnits } from './settingsUi.ts';

// Plain-DOM screens. Every player-supplied string goes through esc().

export interface PlayerView { nickname: string; color: string; car: string; slot: number; ready: boolean; connected: boolean; alive: boolean; life: number; health: number; score: number; wrecks: number; deaths: number; role: string; keep: number; swaps: number; bot: string }
export interface MatchView { players: Map<string, PlayerView>; hostId: string; phase: string; mode: string; round: number; rounds: number; timeLeft: number; arenaScale: number; winnerId: string;
  mapId: string; holderId: string; objOnGround: boolean; objX: number; objZ: number; immune: number; fuse: number; ringsLeft: number; objTimer: number; dropOn: boolean; dropX: number; dropZ: number; filth: string; mutators: string }

export const PALETTE = ['#c8321e', '#1e6fc8', '#f2b705', '#2a9d3c', '#8e3ccb', '#f06b1d', '#e3e3e3', '#1b1b1b'];
const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
function setHtml(el: HTMLElement, html: string) { if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } }
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const modeName = (m: string) => (modesConfig as unknown as Record<string, { name: string } | undefined>)[m]?.name ?? m;
const SCORE_LABEL: Partial<Record<string, string>> = { ctf: 'Seconds', sumo: 'Rounds won', 'wreck-the-world': 'Damage', 'insurance-fraud': 'Claims', taxi: 'Fares' };
const MONEY_MODES = new Set(['wreck-the-world', 'insurance-fraud']);
export const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const scoreText = (st: MatchView, n: number) => (MONEY_MODES.has(st.mode) ? dollars(n) : String(n));
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const sorted = (st: MatchView) => [...st.players.entries()].sort((a, b) => b[1].score - a[1].score || a[1].slot - b[1].slot);

/** The nickname form, over the loading screen. Resolves null when the player goes Back to the mode menu. */
export function showJoin(o: { code?: string; passwordRequired: boolean; error?: string; back: boolean }) {
  const form = $<HTMLFormElement>('#join');
  form.hidden = false;
  $('#loading').classList.add('form');
  $('#code-row').hidden = !!o.code;
  $('#join-back').hidden = !o.back;
  const codeInput = $<HTMLInputElement>('#room-code');
  codeInput.value = '';
  $('#join-title').textContent = o.code ? `Join room ${o.code}` : names.name;
  $('#join-sub').textContent = o.code ? `Welcome to the ${names.mainEvent}.` : `Start a room and send the link, or join a friend's with their code. The ${names.mainEvent} awaits.`;
  $('#join-go').textContent = o.code ? 'Join' : 'Start a room';
  $('#password-row').hidden = !o.passwordRequired;
  $('#join-error').textContent = o.error ?? '';
  const nick = $<HTMLInputElement>('#nickname');
  nick.value = localStorage.getItem('nickname') ?? '';
  $<HTMLInputElement>('#password').value = localStorage.getItem('password') ?? '';
  (nick.value ? $<HTMLButtonElement>('#join-go') : nick).focus();
  return new Promise<{ nickname: string; password: string; code?: string } | null>((resolve) => {
    $('#join-back').onclick = () => { form.hidden = true; resolve(null); };
    form.onsubmit = (e) => {
      e.preventDefault();
      // Two ways out of the form: "Start a room" (ignores the code box) or "Join room" (needs a code).
      const joining = (e.submitter as HTMLElement | null)?.dataset.intent === 'join';
      const code = joining ? codeInput.value.trim().toUpperCase() : '';
      if (joining && !/^[A-Z]{4}$/.test(code)) { $('#join-error').textContent = 'Enter your friend\'s 4-letter room code.'; codeInput.focus(); return; }
      const nickname = nick.value.trim().slice(0, 20);
      const password = $<HTMLInputElement>('#password').value;
      localStorage.setItem('nickname', nickname);
      localStorage.setItem('password', password);
      form.hidden = true;
      resolve({ nickname, password, code: code || undefined });
    };
  });
}

export interface LobbyHandlers { addBot(): void; removeBot(): void; filth(r: Rating): void; mutators(ids: MutatorId[]): void; randomMutators(): void; again(): void; color(c: string): void; car(id: string): void; ready(r: boolean): void; start(mode: ModeId): void; map(id: string): void; mute(id: string): void; micMode(m: 'open' | 'ptt'): void; micTest(on: boolean): void; leave(): void; gallery(): void }
export interface VoiceView { enabled: boolean; error: string; mode: 'open' | 'ptt'; muted: Set<string>; speaking: Set<string>; testing: boolean; level: number }
const voiceIcon = (v: VoiceView | undefined, id: string) => (!v?.enabled ? '' : v.speaking.has(id) ? '<span class="tag talk" aria-label="talking">🔊</span>' : '');
const muteBtn = (v: VoiceView | undefined, id: string, me: string) => (!v?.enabled || id === me ? ''
  : `<button class="ghost mini" data-mute="${esc(id)}" aria-pressed="${v.muted.has(id)}">${v.muted.has(id) ? 'Unmute' : 'Mute'}</button>`);

export interface GarageEntry { id: string; name: string; blurb: string }

/** `solo`: Single player — just your car, the map and a way back to the menu. */
export function renderLobby(st: MatchView, me: string, code: string, h: LobbyHandlers, garage: GarageEntry[], v?: VoiceView, solo = false) {
  const el = $('#lobby');
  el.hidden = st.phase !== 'lobby';
  if (el.hidden) return;
  const mine = st.players.get(me);
  const host = st.hostId === me;
  const link = `${location.origin}/r/${code}`;
  const mapPick = `<select data-act="map" aria-label="Map">${Object.values(maps).filter((m) => m.modes.includes('free-roam')).map((m) => `<option value="${esc(m.id)}"${m.id === st.mapId ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select>`;
  const garageHtml = `<h3>Garage</h3>
    <button class="ghost" data-act="gallery">🚗 ${esc(garage.find((c) => c.id === mine?.car)?.name ?? 'Choose a car')} · change</button>
    <p style="margin:0;opacity:.7;font-size:12px">${esc(garage.find((c) => c.id === mine?.car)?.blurb ?? '')}</p>
    <h3>Paint</h3>
    <div class="swatches">${PALETTE.map((c) => `<button data-color="${c}" style="background:${c}" aria-label="Paint ${c}" aria-pressed="${mine?.color === c}"></button>`).join('')}</div>`;
  const html = solo ? `<h3>Map</h3>${mapPick}${garageHtml}<button class="ghost" data-act="leave">Main menu</button>` : `
    <div class="code"><div><h3>Room code</h3><strong>${esc(code)}</strong></div><button class="ghost" data-act="copy">Copy link</button></div>
    <h3>Drivers (${st.players.size}/8)</h3>
    <ul>${sorted(st).map(([id, p]) => `<li><span class="dot" style="background:${esc(p.color)}"></span><span>${esc(p.nickname)}${id === me ? ' (you)' : ''}</span>
      ${id === st.hostId ? '<span class="tag">host</span>' : ''}${p.bot ? '<span class="tag">bot</span>' : ''}${p.ready ? '<span class="tag ok">ready</span>' : ''}${voiceIcon(v, id)}${muteBtn(v, id, me)}</li>`).join('')}</ul>
    <h3>Voice</h3>
    ${!v ? '<p style="margin:0;opacity:.7">Connecting voice…</p>' : !v.enabled ? `<p style="margin:0;opacity:.7">${esc(v.error || 'Voice is off on this server.')}</p>` : `
      <div class="row"><button class="${v.mode === 'open' ? '' : 'ghost'}" data-mic="open">Open mic</button><button class="${v.mode === 'ptt' ? '' : 'ghost'}" data-mic="ptt">Push to talk (V)</button></div>
      <div class="row"><button class="ghost" data-act="mictest">${v.testing ? 'Stop mic test' : 'Mic test'}</button><meter id="miclevel" min="0" max="0.3" value="0" aria-label="Mic level" ${v.testing ? '' : 'hidden'}></meter></div>
      <p style="margin:0;opacity:.7;font-size:12px">Hold <kbd>T</kbd> for team radio. Nearby drivers hear you in 3D.</p>`}
    ${garageHtml}
    <button data-act="ready" class="${mine?.ready ? 'ghost' : ''}">${mine?.ready ? 'Not ready' : 'Ready up'}</button>
    ${host ? `<h3>Host</h3><div class="row">${mapPick}</div>
      <div class="row"><select data-act="mode" aria-label="Game mode">${MODES.filter((m) => m !== 'free-roam').map((m) => `<option value="${m}">${esc(modeName(m))}</option>`).join('')}</select>
      <button data-act="start">Start</button></div>
      <div class="row"><button class="ghost" data-act="add-bot"${st.players.size >= 8 || maps[st.mapId]?.bots === false ? ' disabled' : ''}>Add bot</button>
      <button class="ghost" data-act="remove-bot"${[...st.players.values()].some((p) => p.bot === me) ? '' : ' disabled'}>Remove bot</button></div>` : '<p style="margin:0;opacity:.7">Waiting for the host to start. Drive around and break stuff.</p>'}
    <h3>Filth level</h3>
    ${host ? `<select data-act="filth" aria-label="Filth level">${(['mild', 'crude', 'filthy'] as const).map((r) => `<option value="${r}"${st.filth === r ? ' selected' : ''}>${r}</option>`).join('')}</select>`
      : `<p style="margin:0;opacity:.7">${esc(st.filth)}</p>`}
    <h3>Mutators</h3>
    <div class="mutators" role="group" aria-label="Mutators">${MUTATOR_IDS.map((id) => `<label title="${esc(mutatorsConfig.mutators[id].blurb)}"><input type="checkbox" data-mut="${id}"${st.mutators.split(',').includes(id) ? ' checked' : ''}${host ? '' : ' disabled'} /> ${esc(mutatorsConfig.mutators[id].name)}</label>`).join('')}</div>
    ${host ? '<button class="ghost" data-act="random-mutators">Random 2</button>' : ''}
    <button class="ghost" data-act="leave">Leave room</button>`;
  // Called every frame: only touch the DOM when something changed, so buttons stay put for hover, focus and clicks.
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  const meter = el.querySelector<HTMLMeterElement>('#miclevel');
  if (meter && v) meter.value = v.level;
  el.onchange = (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.dataset.act === 'car') { h.car(t.value); t.blur(); }
    if (t.dataset.act === 'map') { h.map(t.value); t.blur(); }
    if (t.dataset.act === 'filth') { h.filth(t.value as Rating); t.blur(); }
    if (t.dataset.mut) { h.mutators([...el.querySelectorAll<HTMLInputElement>('input[data-mut]:checked')].map((i) => i.dataset.mut as MutatorId)); t.blur(); }
  };
  el.onclick = (e) => {
    const t = (e.target as HTMLElement).closest('button');
    if (!t) return;
    if (t.dataset.color) h.color(t.dataset.color);
    else if (t.dataset.mute) h.mute(t.dataset.mute);
    else if (t.dataset.mic) h.micMode(t.dataset.mic as 'open' | 'ptt');
    else if (t.dataset.act === 'mictest') h.micTest(!v?.testing);
    else if (t.dataset.act === 'ready') h.ready(!mine?.ready);
    else if (t.dataset.act === 'random-mutators') h.randomMutators();
    else if (t.dataset.act === 'add-bot') h.addBot();
    else if (t.dataset.act === 'remove-bot') h.removeBot();
    else if (t.dataset.act === 'leave') h.leave();
    else if (t.dataset.act === 'gallery') h.gallery();
    else if (t.dataset.act === 'start') h.start($<HTMLSelectElement>('#lobby select[data-act=mode]').value as ModeId);
    else if (t.dataset.act === 'copy') {
      void navigator.clipboard?.writeText(link);
      t.textContent = 'Copied!';
    }
    t.blur(); // keep keyboard for driving
  };
}

/** The one line of mode status under the timer. */
function objective(st: MatchView, me: string) {
  const nick = (id: string) => (id === me ? 'You' : esc(st.players.get(id)?.nickname ?? '???'));
  const playing = [...st.players.values()].filter((p) => p.alive && p.connected);
  switch (st.mode) {
    case 'ctf': return st.holderId ? `🚩 ${nick(st.holderId)}${st.holderId === me ? ' have the flag' : ' has the flag'}` : '🚩 Flag is loose';
    case 'hot-potato': return st.holderId ? `💣 ${nick(st.holderId)}${st.fuse >= 0 ? ` · <span class="timer hot">${st.fuse.toFixed(1)}</span>` : ''}` : '💣 New bomb incoming';
    case 'sumo': return st.ringsLeft > 0 ? `Ring crumbles in <span class="timer ${st.objTimer < 5 ? 'hot' : ''}">${Math.ceil(st.objTimer)}</span>` : 'Last ring standing';
    case 'juggernaut': { const j = [...st.players.entries()].find(([, p]) => p.role === 'jugg'); return j ? `👑 ${nick(j[0])} is the Juggernaut` : ''; }
    case 'wreck-the-world': return `Damage bill: <b>${dollars(st.players.get(me)?.score ?? 0)}</b>`;
    case 'insurance-fraud': return `Claims paid: <b>${dollars(st.players.get(me)?.score ?? 0)}</b> · get hit!`;
    case 'taxi': return st.holderId ? (st.holderId === me ? '🚕 Deliver your fare to the green ring' : `🚕 ${nick(st.holderId)} has a fare`) : '🚕 Passenger waiting on the map';
    case 'infection': { const n = playing.filter((p) => p.role !== 'infected').length; return `☣️ ${n} survivor${n === 1 ? '' : 's'} left`; }
    default: return `${playing.length} alive`;
  }
}

export function renderModeBar(st: MatchView, me: string) {
  const el = $('#modebar');
  el.hidden = st.phase === 'lobby';
  if (el.hidden) return;
  const playing = st.phase === 'playing';
  const timed = st.mode !== 'hot-potato';
  setHtml(el, `<span>${esc(modeName(st.mode))}</span>
    ${st.rounds > 1 ? `<span>Round ${Math.max(1, st.round)}/${st.rounds}</span>` : ''}
    ${playing && timed ? `<span class="timer ${st.arenaScale < 1 ? 'hot' : ''}">${clock(st.timeLeft)}</span>` : ''}
    ${playing ? `<span>${objective(st, me)}</span>` : ''}`);
}

export function killfeed(text: string) {
  const li = document.createElement('li');
  li.textContent = text;
  const ol = $('#killfeed');
  ol.prepend(li);
  while (ol.children.length > 5) ol.lastElementChild!.remove();
  setTimeout(() => li.remove(), 6000);
}

let bannerTimer = 0;
export function banner(text: string, ms = 2500) {
  const el = $('#banner');
  el.textContent = text;
  el.hidden = !text;
  clearTimeout(bannerTimer);
  if (text && ms > 0) bannerTimer = window.setTimeout(() => { el.hidden = true; }, ms);
}

function table(st: MatchView, me: string, v?: VoiceView) {
  return `<table><thead><tr><th>Driver</th><th class="n">${SCORE_LABEL[st.mode] ?? 'Score'}</th><th class="n">Wrecks</th><th class="n">Deaths</th></tr></thead><tbody>
    ${sorted(st).map(([id, p]) => `<tr class="${id === me ? 'me' : ''}"><td><span class="dot" style="display:inline-block;background:${esc(p.color)}"></span> ${esc(p.nickname)}
      ${voiceIcon(v, id)} ${muteBtn(v, id, me)}</td><td class="n">${scoreText(st, p.score)}</td><td class="n">${p.wrecks}</td><td class="n">${p.deaths}</td></tr>`).join('')}</tbody></table>`;
}

export function renderResults(st: MatchView, me: string, res?: ResultsMsg, again?: () => void) {
  const el = $('#results');
  el.hidden = st.phase !== 'results';
  if (el.hidden) return;
  const [winId, win] = sorted(st)[0] ?? [];
  const mine = res?.bills.find((b) => b.id === me);
  const bills = res ? [...(mine ? [mine] : []), ...res.bills.filter((b) => b.id !== me)] : [];
  // Static between score changes, so the replay canvas survives the per-frame call; the countdown is a separate node.
  setHtml(el, `<h2>${win ? `${esc(win.nickname)} wins the ${esc(names.mainEvent)}` : 'Results'}</h2>${table(st, me)}
    ${res?.awards.length ? `<h3>Awards</h3><ul class="awards">${res.awards.map((a) => `<li><span class="dot" style="background:${esc(a.color)}"></span><b>${esc(a.name)}</b> · ${esc(a.nickname)} <small>(${esc(showAmount(a.value, a.unit, currentUnits()).join(' '))})</small><br><i>${esc(a.blurb)}</i></li>`).join('')}</ul>` : ''}
    ${bills.length ? `<h3>Repair bills</h3><div class="bills">${bills.map((b) => `<div class="bill ${b.id === me ? 'me' : ''}"><h4>${esc(b.nickname)}</h4><ul>${b.lines.map((l) => `<li><span>${esc(l.text)}</span><span>${dollars(l.amount)}</span></li>`).join('')}</ul><p><b>Total</b> <b>${dollars(b.total)}</b></p></div>`).join('')}</div>` : ''}
    ${res?.best ? `<h3>Best wreck</h3><p style="margin:0 0 6px">${esc(res.best.text)}</p><canvas id="replay" width="480" height="270" aria-label="Replay of the best wreck"></canvas>` : ''}
    <p class="back" style="opacity:.7;margin:12px 0 0"><span id="results-clock"></span>${winId === me ? ' — try not to let it go to your head' : ''} ${st.hostId === me ? '<button data-act="again" class="ghost mini">Play again</button>' : ''}</p>`);
  $('#results-clock').textContent = `Back to the lobby in ${Math.ceil(st.timeLeft)}s`;
  el.onclick = (e) => { if ((e.target as HTMLElement).closest('button')?.dataset.act === 'again') again?.(); };
}

export function renderScoreboard(st: MatchView, me: string, open: boolean, v?: VoiceView, onMute?: (id: string) => void) {
  const el = $('#scoreboard');
  el.hidden = !open || st.phase === 'results';
  if (!el.hidden) setHtml(el, `<h2>Scores</h2>${table(st, me, v)}`);
  el.onclick = (e) => { const id = (e.target as HTMLElement).closest('button')?.dataset.mute; if (id) onMute?.(id); };
}

/** Who's talking right now (HUD, top-left under the title). */
export function renderTalking(st: MatchView, me: string, v?: VoiceView) {
  const names = v?.enabled ? [...v.speaking].map((id) => (id === me ? 'You' : st.players.get(id)?.nickname)).filter(Boolean) as string[] : [];
  setHtml($('#talking'), names.map((n) => `<li>🎙 ${esc(n)}</li>`).join(''));
}

let moneyTimer = 0;
/** Wreck the World payout pop-up for the local player. */
export function money(amount: number, mult: number) {
  const el = $('#money');
  el.textContent = `+${dollars(amount)}${mult > 1 ? ` ×${mult}` : ''}`;
  el.classList.toggle('pop', false);
  void el.offsetWidth; // restart the animation
  el.classList.toggle('pop', true);
  clearTimeout(moneyTimer);
  moneyTimer = window.setTimeout(() => el.classList.toggle('pop', false), 1300);
}

let claimTimer = 0;
/** Insurance Fraud: a claim form with absurd itemized lines that add up to what you got paid. */
export function claimForm(amount: number, attacker: string, pack: { items: Line[]; stamps: Line[] }) {
  const el = $('#claim');
  const n = 3;
  const lines = Array.from({ length: n }, () => pickLine(pack.items));
  const cuts = Array.from({ length: n }, () => 0.3 + Math.random());
  const sum = cuts.reduce((a, b) => a + b, 0);
  const parts = cuts.map((c) => Math.round((amount * c) / sum));
  parts[n - 1]! += amount - parts.reduce((a, b) => a + b, 0);
  el.innerHTML = `<h4>CLAIM #${Math.floor(Math.random() * 90000 + 10000)} · vs ${esc(attacker)}</h4>
    <ul>${lines.map((l, i) => `<li><span>${esc(l)}</span><span>${dollars(parts[i]!)}</span></li>`).join('')}</ul>
    <span class="stamp">${esc(pickLine(pack.stamps))}</span> <b style="float:right">${dollars(amount)}</b>`;
  el.hidden = false;
  clearTimeout(claimTimer);
  claimTimer = window.setTimeout(() => { el.hidden = true; }, 3500);
}

let captionTimer = 0;
/** The announcer's caption, bottom centre; always shown, so cues work with the sound off. */
export function caption(text: string) {
  const el = $('#caption');
  el.textContent = text;
  el.hidden = !text;
  clearTimeout(captionTimer);
  if (text) captionTimer = window.setTimeout(() => { el.hidden = true; }, 3500);
}
