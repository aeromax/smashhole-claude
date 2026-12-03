// Soak test: 8 simulated clients against an in-process server.   node apps/server/src/soak/run.ts [minutes=60] [players=8]
// Cuts a socket every 100 s and redeploys the server once, halfway through. Exits 1 if anything went wrong.
import { soak } from './soak.ts';

const minutes = Number(process.argv[2] ?? 60), players = Number(process.argv[3] ?? 8);
const seconds = minutes * 60;
const r = await soak({ seconds, players, dropEverySeconds: 100, redeployAtSeconds: seconds / 2, log: (l) => console.log(l) });
console.log(JSON.stringify(r, null, 2));
const problems = [...r.errors];
if (r.rssEndMb - r.rssStartMb > 300) problems.push(`memory grew ${r.rssEndMb - r.rssStartMb} MB`);
if (r.loopLagP99Ms > 100) problems.push(`event loop lag p99 ${r.loopLagP99Ms} ms`);
if (r.modesPlayed.length < 9) problems.push(`only ${r.modesPlayed.length} modes played`);
if (r.reconnects < r.drops) problems.push(`${r.drops - r.reconnects} dropped players never reconnected`);
console.log(problems.length ? `SOAK FAILED:\n- ${problems.join('\n- ')}` : 'SOAK OK');
process.exit(problems.length ? 1 : 0);
