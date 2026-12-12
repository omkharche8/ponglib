# Pong

Pong is most useful when the path to your server is slow and the page has one button plus a pile of media. The button stays in the first HTML. The film, the gallery, and the extra library wait. That button can be Buy, Get tickets, Order, Send, or Join.

It times responses the page was already sending and holds the heavy files until that path is fast enough. On a fast path the tier is `full` and those files load. A speed-test median, including a mobile median around 100 Mbps, is already `full`. Pong does not make that visit smaller.

The cutoffs are defaults: 1.2 Mbps and 700 ms to first byte for `full`, 600 kbps and 2.5 s to first byte for `lean`. They are not a measurement of the public internet. One script tag. No speed test, no account, no beacon.

The same split is any button. The label and the few words it needs stay. The heavy media waits.

| The button | Stays in the first HTML | Waits |
|---|---|---|
| Buy | Name, price, one small picture | Film, reviews, recommendations |
| Get tickets | Date, price | Trailer, photo gallery, other shows |
| Order | The dish, the price | Chef video, reviews, suggestions |
| Send | The message | Attachment previews, extra panes |
| Join | The class title | Intro video, the chat history |

Same slow connection, two copies of the shop. Without Pong, the video, the reviews, and the recommendations load, and Buy sits there. With Pong, Buy works, and those parts wait.

<p align="center">
  <img src="docs/pong-buy-works.svg" alt="Time until Buy works on a 400 kbps connection. Without Pong, 2.9 seconds. With Pong, 0.9 seconds." width="100%">
</p>

<p align="center">
  <img src="https://github.com/omkharche8/pong/raw/main/pongvsnopong.gif" alt="Same slow connection. Without Pong, a product video buffers and Buy stays dead. With Pong, Buy works, and the video, reviews, and recommendations are skipped." width="100%">
</p>

## How it works

1. Put `pong.js` in the page. There is no setup call.
2. Pong times responses the page was already sending. It uses the number of bytes and how long the transfer took. It does not fetch a test file of its own.
3. From those responses it chooses a tier and sets `<html data-pong="...">`, then fires `pong:change`.
4. Mark a heavy image or script with `data-pong-src` and, for a responsive image, `data-pong-srcset`. Pong copies those onto `src` and `srcset` when the tier is high enough, including if the tier climbs later. Anything else branches on the tier in your own code.
5. The tier can move during the visit. Two weak responses move it down, and you stop starting new heavy work. Three agreeing responses, held for 800 ms, move it up. That later event is when you load something you skipped at the start.
6. Before the first usable response there is no tier. The essential page has to work in that moment too.

The tier is the recent path to the servers that actually answered. A fast phone in front of a slow origin still comes out `lean` or `minimal`. Pong reads [Resource Timing](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming): bytes and time, from traffic the page already sends. It does not read `navigator.connection` unless you opt in. Firefox and Safari have no such API. That is a normal visit.

## Add it

Copy `pong.js` onto your site and put it in the document head:

```html
<script src="/pong.js"></script>
```

`async` and `defer` are fine. If the script arrives after some files have already loaded, Pong reads the timing entries the browser kept.

Until the first usable response, `Pong.tier` is `null` and `<html>` has no `data-pong` attribute. Build the essential page for that moment. If the document reaches `load` with no usable sample, gated assets are released and the attribute stays absent. `explain()` then says: “No reliable measurement. Gated assets were released on load.” A usable sample before `load` still chooses the tier and copies only what that tier allows. The attribute is either absent or one of `minimal`, `lean`, `full`, and `offline`. Absent means there is not enough evidence yet, including when `pong.js` never loads. The button and the words it needs have to work in that case.

Adapting an app that already has URLs in the HTML is a fixed procedure. Follow [ADAPT.md](ADAPT.md). The short version: put `pong.js` in the document head, leave the essential action in the first HTML, and move every heavy URL onto `data-pong-src` or `data-pong-srcset`. An import inside the application bundle runs after that bundle has already downloaded.

## The tiers

| Tier | When Pong chooses it | What you load |
|---|---|---|
| `null` | No usable sample yet | Essential UI only. This is the start of every visit. |
| `minimal` | Slower than 600 kbps | Essential UI, and at most one small image. No prefetch, no second library. |
| `lean` | At least 600 kbps, and below 1.2 Mbps or with recent transport failures above 10% | Smaller images, lazy content below the fold. No autoplay video, no heavy library. |
| `full` | At least 1.2 Mbps, and recent transport failures at or below 10% | Hero media, prefetch, non-critical JavaScript. |
| `offline` | Two of the page’s own requests failed inside 5 seconds, and 1.5 seconds passed with no success | Withhold optional assets. The page already on screen stays. |

Rates are **bits** per second. `Pong.bps` is a bit rate. Divide by 1,000,000 for Mbps. Time to first byte is recorded and printed. It does not choose the tier. A fast pipe with a slow server stays `full`. A high-latency path that still moves a large body quickly also reads as fast, because the tier is the transfer, not the wait before the first byte.

The name `offline` is the withhold state. Pong does not know whether the device is offline. This tier means optional assets are withheld because your own requests keep failing. A connectivity message belongs in the app. `navigator.onLine` is a hint only. Do not use `data-pong` to show that message. If existing code branches on `data-pong === "offline"` to show a banner or to queue writes, change that now.

`fullRtt` and `leanRtt` are still accepted so an older config object parses. They are ignored.

Downgrades happen on two weak responses, with no pause. Upgrades wait for three agreeing responses and 800 ms, so one fast file cannot mark a slow path as `full`. When the path drops mid-visit, stop starting expensive work and leave the main action running. Leave a module that is already running if tearing it down would throw away the person’s place. Cancel what has not started.

On `minimal` and on `null`, keep the button and leave the heavy media off. `null` is the start of every visit. On `lean`, a smaller image can start. On `full`, the film and the extra library can start.

Those cutoffs are the defaults in the source. The browser harness further down is a separate run on a shaped local server. It does not inject `navigator.connection`. A blank Chromium page on this machine reported `effectiveType` `4g`, `downlink` 10, and `rtt` 0. That is the API on the machine, not the shaped server. `downlink` is capped at 10, so 10 is the ceiling of the field. Pong does not read it unless `seedFromConnectionApi` is on. In the product-first run below, the 400 kbps path finished `minimal`.

A product-first comparison on the same server, Chromium 160.0.8195.19, three cold trials, 12 December 2026, asks for the 24 KB product before any optional file. The other page then fetches the four optional files from script. Buy-ready is the moment the button text changes, after the product body arrives. Tier time is when the tier was first named. Asset bytes do not include `pong.js` (13,445 bytes), which the Pong page loads from the head. These charts do not include native lazy loading or click-to-load. `npm run bench` is that five-arm run, on a local Playwright browser. CI runs the unit tests and the counterexamples. It does not launch that browser bench.

| Path | Product, no Pong | Product, with Pong | Buy, no Pong | Buy, with Pong | Tier named | Asset bytes, no Pong | Asset bytes, with Pong |
|---|---|---|---|---|---|---|---|
| 5 Mbps, 40 ms | 244 ms | 91 ms | 244 ms | 91 ms | `full` at 91 ms | 466,944 | 466,944 |
| 750 kbps, 100 ms | 1,420 ms | 374 ms | 1,421 ms | 374 ms | `lean` at 375 ms | 466,944 | 155,648 |
| 400 kbps, 400 ms | 2,865 ms | 902 ms | 2,866 ms | 902 ms | `minimal` at 902 ms | 466,944 | 24,576 |

Numbers are medians. At 5 Mbps both pages move the same bytes and the tier is `full`. At 750 kbps the film and the recommendations stay off. At 400 kbps only the product is fetched.

<p align="center">
  <img src="docs/pong-product-ready.svg" alt="Time until the product is ready. At 5 Mbps, 244 ms without Pong and 91 ms with Pong. At 750 kbps, 1,420 ms and 374 ms. At 400 kbps, 2,865 ms and 902 ms." width="100%">
</p>

<p align="center">
  <img src="docs/pong-bytes.svg" alt="How much of the shop downloads. At 5 Mbps both pages move 456 KB. At 750 kbps, 456 KB without Pong and 152 KB with Pong. At 400 kbps, 456 KB and 24 KB." width="100%">
</p>

[Ookla’s Speedtest Global Index](https://www.speedtest.net/global-index) for October 2026 puts the global mobile median at 112.85 Mbps and 24 ms. A path that fast is `full`. Pong helps on the visit whose path to your server is slow, including a fast phone in front of a slow origin. The [2025 Web Almanac](https://almanac.httparchive.org/en/2025/page-weight) puts the median mobile home page at 2.56 MB. At a steady 0.4 Mbps, sending all of that is about 51 seconds of transfer.

## Use the tier

The first HTML is the product working: search, the form, the article, the checkout button, the one small image that makes the page understandable. A person on a slow path uses that markup. So does a person in the first second, before any sample exists.

A `<script src="charts.js">` in the HTML is requested immediately, before Pong has spoken. A hero video in the HTML is the same. Keep those URLs in the branch below.

### CSS

The attribute is on `<html>`, and it is set before the `pong:change` event.

```css
/* Essential layout is the base. No attribute means the script has not classified yet, or it never loaded. */

.extras,
.charts { display: none; }

[data-pong="lean"] .extras,
[data-pong="full"] .extras { display: block; }

[data-pong="full"] .charts { display: block; }
```

Hiding an element does not stop a request that is already in the HTML. Use this for things you reveal. Use the script below for things you fetch.

### Let the script start the heavy part

Leave the URL off `src` and `srcset`. Pong copies `data-pong-src` onto `src`, `data-pong-srcset` onto `srcset`, and `data-pong-sizes` onto `sizes` when the tier is at least `data-pong-min`. The default minimum is `full`. A later upgrade starts anything still waiting. A downgrade does not remove a URL that already started.

```html
<script src="/pong.js"></script>
<img data-pong-src="/hero-medium.jpg" data-pong-srcset="/hero-medium.jpg 800w, /hero-large.jpg 1600w" data-pong-sizes="100vw" data-pong-min="lean" alt="">
<script data-pong-src="/charts.js" data-pong-min="full"></script>
```

`img`, `video`, `audio`, `iframe`, and `script` use `src`. A `source` inside `picture` uses `srcset`. A stylesheet uses `href` on a `link`. Nodes added later are picked up from that added subtree. A `srcset` left in the HTML is still requested. Take it out and put the list on `data-pong-srcset`. A `poster` left on a video is still requested. Pong does not copy a poster, so remove that URL from the HTML.

### Branch yourself when the markup is not enough

```html
<script src="/pong.js"></script>
<script>
  var chartsStarted = false;

  function apply(tier) {
    if (tier === 'full') startCharts();
    if (tier === 'offline') withholdOptional();
  }

  apply(window.Pong ? Pong.tier : null);
  if (window.Pong) Pong.on(function (change) { apply(change.tier); });

  function startCharts() {
    if (chartsStarted) return;
    chartsStarted = true;
    var script = document.createElement('script');
    script.src = '/charts.js';
    script.async = true;
    document.body.appendChild(script);
  }

  function withholdOptional() {
    /* stop starting optional work; the status line is the app's own connectivity check */
  }
</script>
```

`offline` here means `explain().withheld` is true. It is not a banner.

`apply` runs once for the tier that already exists, then again on every change. If the visit begins on `minimal`, charts stay unloaded. If a later change reaches `full`, the same function loads them. `chartsStarted` keeps that from happening twice. `Pong.on` returns an unsubscribe function. An error inside a listener is swallowed, so one bad callback cannot stop classification.

The same branch as a dynamic import:

```js
var heavy = null;
function startCharts() {
  if (heavy) return;
  heavy = import('/charts.js').then(function (mod) { mod.mount('#charts'); });
}
```

### Writes

Send the write when the person asks. If the request fails, the app decides what to tell them. Pong does not queue writes and does not read `sessionStorage`.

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

## Check it on your page

Pong has no page of its own to open. The check is the app you put it in.

1. Add the script tag.
2. Open the page and look at `<html data-pong>` and, in the console, `Pong.tier`.
3. In the browser’s network panel, turn on a slow throttle and reload with the cache disabled.

A cached file has `transferSize` 0, and Pong ignores it. The page also needs one real response whose encoded body is at least 8 KB, such as an API payload, a script, or an image. A tiny HTML document alone never leaves `null`. If `pong.js` never arrives, there is still no attribute, and the essential markup is the whole interface.

What you are checking is your own branch:

- With the throttle on, the attribute becomes `minimal` or `lean`. The main action still works. The heavy script or video never starts.
- With the throttle off, on a normal path to your server, it becomes `full`, and that heavy work starts.
- With no attribute yet, the essential page still works.

A local server with no throttle usually reads `full`, because the path is the same machine. Chromium does not finish a Resource Timing entry for a `fetch` whose body is left unread, so `response.json()`, `response.blob()`, or `response.arrayBuffer()` has to run on the fetches you were already making. Those calls are what your app does with the body anyway.

## What a sample is

`Pong.bps` is the median bit rate of the last five usable responses. `Pong.rtt` is the median time to first byte, in milliseconds (`responseStart` minus `startTime`). It is diagnostic only and is not used for tiers. It is not a round trip. Both stay 0 until the first sample.

A response is usable when all of these are true:

- the browser could see its size (same-origin, or the server sent `Timing-Allow-Origin`)
- its encoded body is at least 8 KB (`encodedBodySize`, the compressed size). `decodedBodySize` is ignored. If the encoded size is missing, Pong uses `transferSize`. `transferSize` of 0 is a cache hit and is ignored
- it has a real response start and end
- a slow transfer does not waive the 8 KB floor

Overlapping responses are one pipe. Six images at once are summed across the time they shared, so each slow-looking file is not its own sample. Responses that do not overlap stay separate.

Tiny files are ignored on purpose, including slow ones. A 2 KB script can look like a very fast path and pin the page on `full`. If your only large responses are under 8 KB of encoded body, lower `minBytes` knowing that tradeoff:

```html
<script src="/pong.js" data-config='{"minBytes":2000}'></script>
```

Or, before the script runs:

```html
<script>window.PONG_CONFIG = { minBytes: 2000, fullBps: 1500000 };</script>
<script src="/pong.js"></script>
```

`Pong.configure({ fullBps: 1500000 })` updates a live session. `Pong.config` is a copy. Changing the copy does nothing.

Leave `seedFromConnectionApi` off. It defaults to `false`. Turning it on copies `navigator.connection.effectiveType` only while Pong still has no samples. That field is not a measurement of the path to your server. The browser harness does not inject one.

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
Pong.explain()     // { tier, bps, rtt, samples, ignored, text }
Pong.version
```

`window` also receives `pong:change`. The event’s `detail` is `{ tier, prev, bps, rtt, t, reason, samples, loss, withheld }`. `rtt` is time to first byte, diagnostic only, not used for tiers. `loss` is the current transport-failure ratio. `withheld` is true when the tier is the withhold state. `reason` is `first`, `timing`, `offline`, or `online`. `connection-api` only appears if you turned the seed on.

`Pong.explain().text` is the sentence to read when the tier looks wrong. It names the tier, the median, and how many responses were ignored because they were cached, too small, cross-origin, or unfinished. `ignored` is the same counts.

`support.connectionApi` is `false` in Firefox and Safari. That is the normal case. `support.resourceTiming` is the signal those browsers use. `support.onLine` means `navigator.onLine` exists. That flag does not choose a tier.

TypeScript definitions ship as `pong.d.ts`. With the script tag, `Pong` is the global. The npm package name is `ponglib`, because `pong` and `pong.js` are already other projects. The global and the script file stay `Pong` and `pong.js`.

```bash
npm install ponglib
```

Copy `node_modules/ponglib/pong.js` into the site and load it from the document head. That script runs before the application bundle. Import the package where the app reads the tier, and apply the tier that already exists before subscribing. A listener alone misses a tier that landed first.

```html
<script src="/pong.js"></script>
```

```js
import 'ponglib';

function apply(tier) {
  if (tier === 'full') loadHeavy();
  if (tier === 'offline') withholdOptional();
}

apply(Pong.tier);
Pong.on(function (change) { apply(change.tier); });
```

In React 18, `usePong()` from `ponglib/react` returns `{ tier, bps, rtt }`. The server snapshot and the first client render are `{ tier: null, bps: 0, rtt: 0 }`. Render the essential tree on every tier. Render a heavy child only when `tier` allows it. React is an optional peer dependency. The core package does not import it.

The orders for editing an existing app are in [ADAPT.md](ADAPT.md). The published package ships `pong.js`, `pong.mjs`, `pong.d.ts`, `react.mjs`, `react.d.ts`, `src/`, `ADAPT.md`, `README.md`, `LICENSE`, `docs/pong-buy-works.svg`, `docs/pong-product-ready.svg`, and `docs/pong-bytes.svg`. It has no runtime dependencies. The demo clip stays in the git repository and is not part of the npm tarball.

## What it will not do

- It will not download a probe image, script, or beacon. The only extra request is opt-in, and it is a URL the page already loaded.
- It will not report the result to a server. Nothing leaves the page.
- It will not rewrite an image or script that already has a URL. `data-pong-src` and `data-pong-srcset` are the opt-in. You still choose everything else from the tier.
- It will not throw because `navigator.connection`, `PerformanceObserver`, `fetch`, or `document` is missing. With no document, `Pong.tier` stays `null` and the essential page stands on its own. That covers server rendering, workers, and old engines.
- It will not treat a warm cache as a slow connection. Cached responses add no sample. A return visit that only hits cache stays on the essential UI until some uncached response arrives with at least 8 KB of encoded body. An API response you were already sending is the right sample. Do not add a dummy request just to feed Pong.
- It will not treat `navigator.onLine` as a failed path or as proof that the path is back. The withhold tier is two recent transport failures and 1.5 seconds with no success. One new usable response leaves it. A failure that started while the browser reported offline does not count toward loss.
- It does nothing useful when every sample is already in `full`. The four rate and time cutoffs are defaults, not a study of real networks.

## Limits worth knowing

**Cross-origin files without `Timing-Allow-Origin` are invisible.** Size and timing come back as zeros and Pong skips them. Same-origin files work with no header. A CDN has to send `Timing-Allow-Origin: *` (or your origin) or those files teach Pong nothing. A page whose every asset is an opaque third-party URL will stay on `null`.

**The first seconds are blind.** The tier stays `null` until a large enough response finishes. The essential HTML has to be enough for that window.

**An HTTP error that comes back as a response is not a transport failure.** A 404 or a 500 does not change the tier and does not clear a loss state that is already there. Fetch rejections and XHR status 0 do. CORS failures, ad blockers, and other client-side failures can look the same as a dropped connection, because the page never sees a status. An image `error` event is not counted: a missing file and a dropped connection fire the same event, and Pong will not guess.

**The tier is the transfer.** A path that waits a long time for the first byte and then moves a large body quickly is `full` when the body is large enough to measure. Latency stays in `explain()` as a diagnostic.

**A single sample cannot exceed 50 Mbps.** Combined with the median, one tiny fast file cannot own the tier.

**A quiet page stays where it is until something new arrives.** If you opt in, Pong will refetch one URL the page already loaded, once per poor tier, after 12 seconds with no sample. It reads that body so the browser records the timing. It will not invent a test file, and it will not refetch anything larger than 256 KB.

```html
<script src="/pong.js" data-pong-recheck></script>
```

```js
Pong.configure({ recheck: true });
```

## Browser support

| Browser | What Pong uses |
|---|---|
| Firefox | Resource Timing only. No connection API exists. This is a primary path, and it is part of `npm run test:browser`. |
| Safari and iOS WebKit | The same timing path. Resource Timing has been there since Safari 11.1. There is no connection API. Playwright's WebKit was measured on this machine. |
| Chromium | Resource Timing. `navigator.connection` is reported on `support` when the browser has it, and is not allowed to set the tier. A missing API stays missing. |
| Server render, worker, very old engine | The script does not throw. `tier` stays `null`. Ship the essential UI and you are done. |

The classic file is `pong.js` (a script tag, and `require`). The module is `pong.mjs`.

## Harness readings

These rows are from `npm run test:browser` on one machine, not a calibration of the defaults above. A local server writes a 24 KB body at a fixed bit rate, with a time-to-first-byte delay. The page requests that body one at a time for 10 seconds and reads each body. One profile sends four bodies at once through a shared 750 kbps pipe. Firefox is the timing-only engine. Chromium is run again with `navigator.connection` removed. The harness does not inject `effectiveType` or `downlink`. The "settle" column is the poll that already shows the expected tier, which is later than the history row that first named it.

Chromium and WebKit in this table were measured on this machine on 12 December 2026. Firefox would not relaunch in that pass, so the Firefox column is the earlier run from the same machine and the same day. WebKit reported no connection API.

| Profile | Shape | Result | Firefox | Chromium | WebKit |
|---|---|---|---|---|---|
| fast | 5 Mbps, 40 ms | `full` | 1 response, 254 ms | 2 responses, 264 ms | 1 response, 135 ms |
| 3g | 750 kbps, 100 ms | `lean` | 1 response, 514 ms | 2 responses, 825 ms | 1 response, 379 ms |
| slow3g | 400 kbps, 400 ms | `minimal` | 1 response, 1.1 s | 2 responses, 1.9 s | 1 response, 0.9 s |
| flaky | 2 Mbps, about 15% failed | `lean`, and it did not enter `full` | 2 responses, 433 ms | 3 responses, 536 ms | 2 responses, 280 ms |
| drop | fast, then slow 3G from request 9 | `full`, then `minimal` | 3.3 s | 4.2 s | 3.2 s |
| offline | fast, then offline at 3 s | `offline` | about 0.2 s after the cut | at 3.0 s | at 3.0 s |
| recovery | offline at 2.5 s, online at 6 s | back to `full` within 4 responses | yes | yes, at 6.3 s | yes, at 6.3 s |
| parallel | 4 requests share 750 kbps | `lean` | not in that run | 12 responses, 3.6 s | 12 responses, 3.7 s |

On the shared pipe, the first finished file still looks like a fraction of the path (`minimal`, about 188 kbps in Chromium and about 375 kbps in WebKit). Once the overlapping transfers are folded together, the median is about 746 kbps and the tier settles on `lean`.

Chromium with `navigator.connection` removed matched fast, 3G, slow 3G, and the shared pipe.

A steady profile must stay on its tier once it arrives. One 88 Mbps sample injected into a 750 kbps stream must not move the tier to `full`. The gzipped classic build must stay under 5 KB. The library must add no request of its own unless `recheck` is on.

## Develop

```bash
npm install
npm test    # build, unit tests, size budget, TypeScript consumer

npx playwright install chromium firefox webkit
npm run test:browser
# optional: PONG_ENGINE=chromium,webkit npm run test:browser

npm run test:compare
# product-first Chromium comparison, three cold trials
# writes test/results/compare-chromium.json

npm run bench
# five arms, seven profiles, five trials, local Playwright Chromium
# writes test/results/bench-chromium.json
# node test/table.mjs prints the markdown table from that file
```

The browser harness table earlier on this page is the 12 December measurement. Its offline row used the browser `offline` event. That event no longer chooses a tier. The row is the old run, not a new measurement.

WebKit is included when Playwright can launch it. If it cannot, the run writes `test/results/webkit-skipped.json`.

`src/classify.mjs` is the pure tier math and has no DOM. `src/runtime.mjs` is the observers and the `fetch` / `XMLHttpRequest` failure counting. `npm run build` writes `pong.js` and `pong.mjs` from those files. The fetch and XHR wrappers count transport failures only: a rejected fetch, and an XHR whose status is 0. An HTTP status that arrives as a response is not a failure. An image `error` event is not a failure. A failure is tagged with the online state from when the request started. A failure that started while the browser reported offline is ignored by the loss ratio. The browser's `online` and `offline` events do not choose the tier.

## License

MIT. See [LICENSE](LICENSE).
