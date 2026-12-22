import './fill.css';
import { implement } from '../../app/commands';
import { openBar } from './Bar';
import { follow } from './jobs';

/** Fill with a prompt. main.tsx loads this only when easel.config.js says `fill: true`; without it nothing here exists. */
implement('edit.promptFill', openBar);
follow();

export { Bar } from './Bar';
export { Status } from './Status';
