import { names } from '@smashhole/shared';
import { createScene } from './scene.ts';
import { connect } from './net.ts';

document.title = names.name;
document.querySelector('#title')!.textContent = names.name;
const status = document.querySelector('#status')!;

createScene(document.querySelector<HTMLCanvasElement>('#scene')!);

connect(localStorage.getItem('nickname') ?? 'Idiot')
  .then((room) => {
    const show = () => { status.textContent = `Connected · room ${room.roomId} · ${room.state.players.size} in room`; };
    room.onStateChange(show);
    show();
  })
  .catch((err: unknown) => { status.textContent = `Server unreachable: ${String(err)}`; });
