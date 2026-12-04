import { Client, type Room } from '@colyseus/sdk';
import { Room as LkRoom, RoomEvent, Track, createLocalAudioTrack, type RemoteTrack } from 'livekit-client';
import { ONLINE } from '@smashhole/shared';
import { endpoint } from './net/session.ts';
import { esc } from './ui.ts';

// "Who's online" panel for multiplayer: everyone on the server, pick one, text or voice chat them.

type OnlineView = { users: Map<string, { nickname: string }> };
type Call = { with: string; state: 'calling' | 'ringing' | 'live'; lk?: LkRoom };

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
let room: Room | undefined;
let selected = '';
let call: Call | undefined;
let note = '';
const logs = new Map<string, { mine: boolean; text: string }[]>();
const unread = new Set<string>();

const users = () => (room?.state as OnlineView | undefined)?.users;
const nick = (id: string) => users()?.get(id)?.nickname ?? 'Someone';

/** Join the online room. Failure is quiet: the game works without it. */
export async function goOnline(nickname: string, password: string) {
  try {
    room = await new Client(endpoint).joinOrCreate(ONLINE.room, { nickname, password });
  } catch (e) { console.warn('Online list unavailable:', e); return; }
  $('#online-btn').hidden = false;
  room.onStateChange(() => {
    if (call && !users()?.has(call.with)) endCall('They went offline.');
    if (selected && !users()?.has(selected)) selected = '';
    render();
  });
  room.onMessage(ONLINE.chat, (m: { from: string; text: string }) => {
    push(m.from, false, m.text);
    if (selected !== m.from || $('#online').hidden) unread.add(m.from);
    render();
  });
  room.onMessage(ONLINE.call, (m: { from?: string; with?: string; token?: string; url?: string; error?: string }) => {
    if (m.error) { endCall(m.error); return; }
    if (m.token && m.url && call?.with === m.with) { void connectVoice(m.url, m.token); return; }
    if (!m.from) return;
    if (call?.with === m.from) { call.state = 'live'; render(); return; } // they answered our call
    if (call) { room?.send(ONLINE.hangup, { to: m.from }); return; } // busy
    call = { with: m.from, state: 'ringing' };
    selected = m.from;
    $('#online').hidden = false;
    render();
  });
  room.onMessage(ONLINE.hangup, (m: { from: string }) => { if (call?.with === m.from) endCall(call.state === 'calling' ? `${nick(m.from)} didn't pick up.` : 'Call ended.'); });

  $('#online-btn').onclick = (e) => { const p = $('#online'); p.hidden = !p.hidden; if (!p.hidden && selected) unread.delete(selected); render(); (e.currentTarget as HTMLElement).blur(); };
  $('#online').onclick = (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.user) { selected = b.dataset.user; unread.delete(selected); note = ''; }
    else if (b.dataset.act === 'text') $('#online-text').focus();
    else if (b.dataset.act === 'call') startCall(selected);
    else if (b.dataset.act === 'accept' && call) { room?.send(ONLINE.call, { to: call.with }); call.state = 'live'; }
    else if (b.dataset.act === 'hangup' && call) { room?.send(ONLINE.hangup, { to: call.with }); endCall(''); }
    else if (b.dataset.act === 'close') $('#online').hidden = true;
    render();
  };
  $<HTMLFormElement>('#online-say').onsubmit = (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('#online-text');
    const text = input.value.trim().slice(0, 300);
    if (!text || !selected) return;
    room?.send(ONLINE.chat, { to: selected, text });
    push(selected, true, text);
    input.value = '';
    render();
  };
  render();
}

function push(id: string, mine: boolean, text: string) {
  const log = logs.get(id) ?? [];
  log.push({ mine, text });
  logs.set(id, log.slice(-100));
}

function startCall(id: string) {
  if (!id || call) return;
  call = { with: id, state: 'calling' };
  note = '';
  room?.send(ONLINE.call, { to: id });
}

async function connectVoice(url: string, token: string) {
  const c = call;
  if (!c) return;
  const lk = (c.lk = new LkRoom());
  lk.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => { if (track.kind === Track.Kind.Audio) document.body.append(track.attach()); });
  lk.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => track.detach().forEach((el) => el.remove()));
  try {
    await lk.connect(url, token);
    await lk.localParticipant.publishTrack(await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true }));
  } catch (e) {
    room?.send(ONLINE.hangup, { to: c.with });
    endCall(`Voice failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function endCall(why: string) {
  void call?.lk?.disconnect();
  call = undefined;
  note = why;
  render();
}

function render() {
  const all = users();
  if (!room || !all) return;
  const others = [...all.entries()].filter(([id]) => id !== room!.sessionId);
  $('#online-btn').textContent = `👥 ${others.length} online${unread.size ? ' •' : ''}`;
  const panel = $('#online');
  if (panel.hidden) return;
  const list = others.length
    ? `<ul>${others.map(([id, u]) => `<li><button class="${id === selected ? '' : 'ghost'}" data-user="${esc(id)}" aria-pressed="${id === selected}">${esc(u.nickname)}${unread.has(id) ? ' •' : ''}${call?.with === id ? ' 🎙' : ''}</button></li>`).join('')}</ul>`
    : '<p class="dim">Nobody else is online right now.</p>';
  const who = !selected ? '<p class="dim">Pick a player to chat or call.</p>'
    : `<h3>${esc(nick(selected))}</h3>${
      call?.with === selected
        ? call.state === 'ringing' ? '<p>Incoming voice call…</p><div class="row"><button data-act="accept">Accept</button><button class="ghost" data-act="hangup">Decline</button></div>'
          : `<p>${call.state === 'calling' ? 'Calling…' : '🎙 In a voice call'}</p><button class="ghost" data-act="hangup">Hang up</button>`
        : `<div class="row"><button data-act="text" class="ghost">💬 Text chat</button><button data-act="call"${call ? ' disabled title="You are already in a call"' : ''}>🎙 Voice chat</button></div>`}`;
  panel.querySelector('.online-list')!.innerHTML = list;
  panel.querySelector('.online-who')!.innerHTML = who + (note ? `<p class="dim">${esc(note)}</p>` : '');
  const log = panel.querySelector('.online-log')!;
  log.innerHTML = (logs.get(selected) ?? []).map((l) => `<li class="${l.mine ? 'me' : ''}">${esc(l.text)}</li>`).join('');
  log.scrollTop = log.scrollHeight;
  $('#online-say').hidden = !selected;
}
