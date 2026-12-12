import { attach } from './runtime.mjs';

var root = typeof globalThis !== 'undefined'
  ? globalThis
  : typeof window !== 'undefined'
    ? window
    : typeof self !== 'undefined'
      ? self
      : undefined;

var Pong = attach(root);

export default Pong;
export { Pong };
