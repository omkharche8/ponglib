# Pong

Pong tells a page how much the path to **your** server can carry, using responses the page was already going to request. One script tag. No speed-test download, no account, no beacon, no cookies, no storage.

The point is to keep the essential part of a site fast on a poor path. When the path is generous, load the rest. When it is not, skip the heavy libraries and leave the main action working.

<p align="center">
  <img src="pongvsnopong.gif" alt="Same slow connection. Without Pong, a product video buffers and Buy stays dead. With Pong, Buy works, and the video, reviews, and recommendations are skipped." width="100%">
</p>

Firefox and Safari are the reason it exists. They have no `navigator.connection`. Chromium’s version of that API describes the radio the operating system thinks it has, which in testing still said “4g / 10 Mbps” on a 400 kbps path. Pong does not read that API unless you opt in. The normal path is [Resource Timing](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming): byte size and time, from traffic you already send. That path is the same in Firefox, Safari, and Chromium.

## Add it

Copy `pong.js` onto your site and put it in the document head:

```html
<script src="/pong.js"></script>
```

`async` and `defer` are fine. If the script arrives after some files have already loaded, Pong reads the buffered timing entries.

There is no init call. Until the first usable response, `Pong.tier` is `null` and `<html>` has no `data-pong` attribute. Build the essential page for that moment. Do not treat “not yet” as permission to load everything.

## Build the app around the tier

The initial HTML is the product working. Search, the form, the article, the checkout button, the one small image that makes the page understandable. That markup is what a person on a slow path, and a person in the first second before any sample exists, actually uses.

Heavy files start later, from a branch on the tier. A `<script src="charts.js">` in the HTML is requested immediately, before Pong has spoken. A hero video in the HTML is the same. Put those URLs in the branch.

| Tier | When Pong chooses it | What you load |
|---|---|---|
| `null` | No usable sample yet | Essential UI only. This is the default, including the first second. |
| `minimal` | Slower than 600 kbps, or a round trip over 2.5 s | Essential UI, and at most one small image. No prefetch, no second library. |
| `lean` | At least 600 kbps and a round trip within 2.5 s | Smaller images, lazy content below the fold. No autoplay video, no heavy library. |
| `full` | At least 1.2 Mbps, a round trip within 700 ms, and recent failures at or below 10% | Hero media, prefetch, non-critical JavaScript. |
| `offline` | The browser is offline, or two recent failures and 1.5 s with no success | The page already on screen. Queue writes. Say that the device is offline. |

Rates are **bits** per second. `Pong.bps` is a bit rate. Divide by 1,000,000 for Mbps.

Downgrades happen on two weak responses, with no pause. Upgrades wait for three agreeing responses and 800 ms, so one fast file cannot mark a slow path as `full`. A drop in the middle of a session is the case the library is biased toward: stop starting expensive work while the main action keeps running. Leave a module that is already running if tearing it down would throw away the person’s place. Cancel what has not started.

### CSS

The attribute is on `<html>`, and it is set before the `pong:change` event.

```css
/* Essential layout is the base. No attribute means "not enough evidence yet". */

.extras,
.charts { display: none; }

[data-pong="lean"] .extras,
[data-pong="full"] .extras { display: block; }

[data-pong="full"] .charts { display: block; }
```

Hiding an element does not stop a request that is already in the HTML. Use this for things you reveal, and use the script below for things you fetch.

### One listener

```html
<script src="/pong.js"></script>
<script>
  function apply(tier) {
    if (tier === 'full') startCharts();
    if (tier === 'offline') showOfflineState();
  }

  apply(window.Pong ? Pong.tier : null);
  if (window.Pong) Pong.on(function (change) { apply(change.tier); });

  var chartsStarted = false;
  function startCharts() {
    if (chartsStarted) return;
    chartsStarted = true;
    var script = document.createElement('script');
    script.src = '/charts.js';
    script.async = true;
    document.body.appendChild(script);
  }

  function showOfflineState() {
    document.getElementById('status').textContent = 'You are offline. Changes stay on this device until the connection returns.';
  }
</script>
```

`Pong.on` returns an unsubscribe function. Listener errors are swallowed so one bad callback cannot stop classification.

The same idea as a dynamic import, still only on `full`:

```js
var heavy = null;
function startCharts() {
  if (heavy) return;
  heavy = import('/charts.js').then(function (mod) { mod.mount('#charts'); });
}
```

### Save when the path is down

```js
function save(payload) {
  if (Pong.tier === 'offline') {
    var queued = JSON.parse(sessionStorage.getItem('outbox') || '[]');
    queued.push(payload);
    sessionStorage.setItem('outbox', JSON.stringify(queued));
    return;
  }
  fetch('/save', { method: 'POST', body: JSON.stringify(payload) });
}
```

Pong itself never writes storage. The queue is your data, in your code. Drain it on a later `pong:change` whose tier is not `offline`.

### Images

Keep one small image in the HTML. Point at the large file only after the tier allows it:

```js
function apply(tier) {
  var frame = document.getElementById('hero');
  if ((tier === 'full' || tier === 'lean') && !frame.getAttribute('src')) {
    frame.src = tier === 'full' ? '/hero-large.jpg' : '/hero-medium.jpg';
  }
}
```

## What a tier means

It is the recent path between the page and the servers that actually answered. A fast radio in front of a slow origin is `lean` or `minimal`. That is the useful reading: the next heavy request would wait on that same path. It is the wrong reading for a badge that says “your internet is slow”, and Pong does not ship one.

`Pong.bps` is the median bit rate of the last five usable responses. `Pong.rtt` is the median time to first byte, in milliseconds. Both stay 0 until the first sample.

Read the body of the responses you were already going to use. Chromium does not finish a Resource Timing entry for a `fetch` whose body is left unread, so those responses never become samples. `response.arrayBuffer()`, `response.json()`, and `response.blob()` all close the entry.

A response is usable when all of these are true:

- the browser could see its size (same-origin, or the server sent `Timing-Allow-Origin`)
- it transferred at least 8 KB (`transferSize` of 0 is a cache hit and is ignored)
- it has a real response start and end

Tiny files are ignored on purpose. A 2 KB script on a fast cache can look like tens of megabits and pin the page on `full`. If your only large responses are under 8 KB, lower `minBytes` knowing that tradeoff:

```html
<script src="/pong.js" data-config='{"minBytes":2000}'></script>
```

Or, before the script runs:

```html
<script>window.PONG_CONFIG = { minBytes: 2000, fullBps: 1500000 };</script>
<script src="/pong.js"></script>
```

`Pong.configure({ fullBps: 1500000 })` updates a live session. `Pong.config` is a copy; changing the copy does nothing.

Leave `seedFromConnectionApi` off. It defaults to `false`. Turning it on copies `navigator.connection.effectiveType` only while Pong still has no samples. In measurements, that value was `4g` on every shaped slow path.

## API

```js
Pong.tier          // "full" | "lean" | "minimal" | "offline" | null
Pong.bps           // bits per second, 0 before the first sample
Pong.rtt           // milliseconds to first byte, 0 before the first sample
Pong.sampleCount
Pong.support       // { resourceTiming, connectionApi, onLine }
Pong.history       // up to 500 changes: { t, tier, prev, bps, rtt, reason, samples }
Pong.config
Pong.on(fn)        // fn(change) => unsubscribe
Pong.configure(partial)
Pong.version
```

`window` also receives `pong:change`. `change.detail` is `{ tier, prev, bps, rtt, t, reason, samples }`. `reason` is `first`, `timing`, `offline`, or `online`. `connection-api` only appears if you turned the seed on.

`support.connectionApi` is `false` in Firefox and Safari. That is expected. `support.resourceTiming` is the signal those browsers use. `support.onLine` means `navigator.onLine` exists, not that the device is online. The tier carries the offline state.

TypeScript definitions ship as `pong.d.ts`.

```ts
import Pong from 'pong';

Pong.on((change) => {
  if (change.tier === 'minimal' || change.tier === 'offline' || change.tier === null) return;
  if (change.tier === 'full') loadHeavy();
});
```

The package entry works once this project is what you publish. Until then, the script tag is the integration. Check the name you want on npm before you publish: a one-word name may already belong to someone else. Publishing this tree under your own package name is enough. There are no runtime dependencies.

## What it will not do

- It will not download a probe image, script, or beacon.
- It will not report the result to a server. Nothing leaves the page.
- It will not rewrite your images or choose your bundles. You do that from the tier.
- It will not throw because `navigator.connection`, `PerformanceObserver`, `fetch`, or `document` is missing. With no document, `Pong.tier` stays `null` and the essential page stands on its own. That covers server rendering, workers, and old engines.
- It will not treat a warm cache as a slow connection. Cached responses add no sample. A return visit that only hits cache stays on the essential UI until some uncached response of at least 8 KB arrives. An API response you were already sending is the right sample. Do not add a dummy request just to feed Pong.

## Limits worth knowing

**Cross-origin files without `Timing-Allow-Origin` are invisible.** Size and timing come back as zeros and Pong skips them. Same-origin files work with no header. A CDN has to send `Timing-Allow-Origin: *` (or your origin) or those files teach Pong nothing. Send that header on the responses you already serve. A page whose every asset is an opaque third-party URL will stay on `null`.

**The first seconds are blind.** The tier stays `null` until a large enough response finishes. The essential HTML has to be enough for that window.

**Parallel requests share the pipe.** These defaults were measured with one request at a time. Six images at once can each look slower than the path really is, and the median can drop a tier. Treat a surprise `minimal` on a page that always loads a large parallel batch as this effect. A concurrency correction is deliberately not in v1; it needs its own measurements before it changes the number people branch on.

**A broken URL looks like packet loss.** Failed fetches and failed images count. One recent failure is enough to keep a fast path off `full` for a short while, because the loss cap is 10%. Fix the 404s, or a missing icon will hold the richer UI back.

**A single sample cannot exceed 50 Mbps.** Combined with the median, one tiny fast file cannot own the tier.

## Browser support

| Browser | What Pong uses |
|---|---|
| Firefox | Resource Timing only. No connection API exists. This is a primary path, and it is part of `npm test`. |
| Safari and iOS WebKit | The same timing path. Resource Timing has been there since Safari 11.1. There is no connection API. See the measured table below for whether this machine could run WebKit. |
| Chromium | Resource Timing. `navigator.connection` is reported on `support` and is not allowed to set the tier. |
| Server render, worker, very old engine | The script does not throw. `tier` stays `null`. Ship the essential UI and you are done. |

The classic file is `pong.js` (a script tag, and `require`). The module is `pong.mjs`.

## Measured defaults

Thresholds below are the ones exercised by the harness: a local server writes a 24 KB body at a fixed bit rate, with a time-to-first-byte delay. The page requests that body one at a time for 10 seconds. Firefox is the timing-only engine. Chromium is run again with `navigator.connection` removed, and once more with the API forced to report `4g` / 10 Mbps on a 400 kbps path, to prove the lie does not become the tier.

The numbers below are from this machine on 12 December 2026: Firefox and Chromium, one request at a time, each response body consumed. WebKit did not launch here (the host is missing libraries Playwright needs), so Safari is the same code path and is not yet a measured column. Re-run before you quote a different machine:

```bash
npm install
npx playwright install chromium firefox
npm test
```

WebKit is included when Playwright can launch it. If it cannot, the README and `test/results/webkit-skipped.json` say so, and Safari stays “same code path, not measured here”.

| Profile | Shape | Result | Firefox | Chromium |
|---|---|---|---|---|
| fast | 5 Mbps, 40 ms | `full` | 1 response, 254 ms | 2 responses, 262 ms |
| 3g | 750 kbps, 100 ms | `lean` | 1 response, 514 ms | 2 responses, 830 ms |
| slow3g | 400 kbps, 400 ms | `minimal` | 1 response, 1.1 s | 2 responses, 1.9 s |
| flaky | 2 Mbps, about 15% failed | `lean`, and it did not enter `full` | 2 responses, 433 ms | 3 responses, 543 ms |
| drop | fast, then slow 3G from request 9 | `full`, then `minimal` | 3.3 s | 4.2 s |
| offline | fast, then offline at 3 s | `offline` within 1.5 s | about 0.2 s after the cut | about 0.1 s after the cut |
| recovery | offline at 2.5 s, online at 6 s | back to `full` within 4 responses | yes | yes |

Chromium was also run with `navigator.connection` removed: fast, 3G, and slow 3G matched the table. A second Chromium run forced the connection API to report `4g` and 10 Mbps while the server was on slow 3G. The tier still ended `minimal`.

A steady profile must stay on its tier once it arrives. One 88 Mbps sample injected into a 750 kbps stream must not move the tier to `full`. The gzipped classic build must stay under 3 KB. The library must add no request of its own.

## Develop

```bash
npm test          # unit tests, size budget, then Firefox and Chromium
npm run test:unit # classifier and runtime only
npm run demo      # http://127.0.0.1:4173
```

`src/classify.mjs` is the pure tier math and has no DOM. `src/runtime.mjs` is the observers and the `fetch` / `XMLHttpRequest` failure counting. `npm run build` writes `pong.js` and `pong.mjs` from those files. The fetch and XHR wrappers only count failures. They do not read bodies, and a failure is tagged with the online state from when the request **started**, so an error that began while offline cannot hold the tier down after the connection returns.

## License

MIT. See [LICENSE](LICENSE).
