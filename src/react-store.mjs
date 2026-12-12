/**
 * Snapshot for usePong. The server value is a stable empty reading so the
 * first client paint matches the HTML that was served.
 */

export function createPongStore(pong) {
  var empty = { tier: null, bps: 0, rtt: 0 };
  var current = empty;

  function getSnapshot() {
    var tier = pong.tier;
    var bps = pong.bps;
    var rtt = pong.rtt;
    if (tier == null && !bps && !rtt) return empty;
    if (current !== empty && current.tier === tier && current.bps === bps && current.rtt === rtt) return current;
    current = { tier: tier, bps: bps, rtt: rtt };
    return current;
  }

  function getServerSnapshot() {
    return empty;
  }

  function subscribe(onChange) {
    return pong.on(function () { onChange(); });
  }

  return {
    subscribe: subscribe,
    getSnapshot: getSnapshot,
    getServerSnapshot: getServerSnapshot
  };
}
