import { useSyncExternalStore } from 'react';
import Pong from './pong.mjs';
import { createPongStore } from './src/react-store.mjs';

var store = createPongStore(Pong);

export function usePong() {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}
