import Pong from 'ponglib';
import { usePong } from 'ponglib/react';

const reading = usePong();
const live = (globalThis as { Pong?: typeof Pong }).Pong;
const tier = live ? live.tier : null;
const essential = tier == null || tier === 'minimal' || tier === 'offline';
const heavy = tier === 'full' && reading.bps > 0 && reading.rtt >= 0 && Pong.sampleCount >= 0;

export { essential, heavy };
