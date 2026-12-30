import type { Job, Model } from './contract';

/** What people read about a fill. */
export const unfinished = (j: Job): boolean => j.state === 'waiting' || j.state === 'working';
export const title = (j: Job): string => j.prompt || (j.reference ? 'Fill in from a photo' : 'Remove');
export const short = (text: string, most = 60): string => (text.length > most ? `${text.slice(0, most - 3).trimEnd()}...` : text);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const span = (seconds: number): string => (seconds < 55 ? `${Math.max(1, Math.ceil(seconds / 10)) * 10}\u00a0s` : `${Math.round(seconds / 60)}\u00a0min`);
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** The usual time from here: shorter when the model is still loaded. */
export function usual(m: Model, loaded: string | null): string {
  const t = m.id === loaded ? m.warm ?? m.cold : m.cold ?? m.warm;
  return !m.ready ? `${m.name}, not installed` : t == null ? m.name : `${m.name}, about ${span(t)}`;
}

/** "drawing 3 of 8, about 2 min left" */
export function brief(j: Job, now: number): string {
  if (j.state !== 'working' || j.started == null || j.estimate == null) return lower(j.phase);
  const left = j.estimate - (now - j.started);
  return `${lower(j.phase)}, ${left > 0 ? `about ${span(left)} left` : 'taking longer than usual'}`;
}
/** The line under the prompt in the list. */
export function detail(j: Job, now: number): string {
  const { estimate, started } = j;
  switch (j.state) {
    case 'waiting': return [j.phase, j.ahead ? `${j.ahead} ahead` : '', estimate == null ? '' : `then about ${span(estimate)}`].filter(Boolean).join(', ');
    case 'working': {
      if (started == null) return j.phase;
      const gone = Math.max(0, now - started);
      return `${j.phase}, ${clock(gone)}${estimate == null ? ' so far' : gone > estimate ? ', taking longer than usual' : ` of about ${span(estimate)}`}`;
    }
    case 'done': return started != null && j.finished != null ? `Took ${span(j.finished - started)}` : 'Done';
    case 'failed': return j.error || 'It stopped without saying why.';
    case 'cancelled': return 'Cancelled';
  }
}
