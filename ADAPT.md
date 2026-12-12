# Adapt an existing app

Read this before changing the app. Pong reports a tier. It does not decide which part of the app is essential.

The tier is `null` until a usable response finishes. The server tier is `null`. The first paint is the essential page.

## Orders

1. Copy `node_modules/ponglib/pong.js` into the site's public files and add it to the document head:

```html
<script src="/pong.js"></script>
```

An `import` inside the application bundle runs after that bundle, the CSS, and the fonts have already downloaded. The head script is what classifies early. The import is how application code reads the tier.

2. Keep the essential action in the first HTML with its real URL. That is the form, the article, the checkout button, the search box, and one small image. A visit with no `data-pong` attribute must still be able to finish that action.

3. Take every heavy URL out of any attribute or CSS the browser fetches on its own. Fetching attributes include `src`, `srcset`, `href` on a preload or a heavy stylesheet, `imagesrcset`, and `rel="preload"` or `rel="modulepreload"`. A CSS `url()` on a hero is the same. A `poster` left on a video is still fetched, and Pong has no attribute that replaces it, so remove that URL from the HTML. `display: none` does not cancel a URL that is already in the document.

4. Put the heavy URL on `data-pong-src`. Put a responsive list on `data-pong-srcset` and the matching slot sizes on `data-pong-sizes`. Pong copies those onto `src`, `srcset`, and `sizes` when the tier is high enough. It does not remove them if the tier falls.

```html
<img data-pong-src="/hero-medium.jpg" data-pong-srcset="/hero-medium.jpg 800w, /hero-large.jpg 1600w" data-pong-sizes="100vw" data-pong-min="lean" alt="">
<script data-pong-src="/charts.js" data-pong-min="full"></script>
<video data-pong-src="/film.mp4" data-pong-min="full" controls></video>
```

`data-pong-min` is `minimal`, `lean`, or `full`. The default is `full`.

Use `full` for video, a second library, prefetch, and the largest image. Use `lean` for a smaller image and content below the fold. Leave the essential image's real `src` in the HTML. Do not mark that image with `data-pong-src`.

On a `source` inside `picture`, `data-pong-src` and `data-pong-srcset` are copied to `srcset`. On a stylesheet `link`, `data-pong-src` is copied to `href`.

5. In application code, read the tier that already exists, then subscribe. Start each heavy module once.

```js
import 'ponglib';

function apply(tier) {
  if (tier === 'full') startCharts();
  if (tier === 'offline') withholdOptional();
}

apply(Pong.tier);
Pong.on(function (change) { apply(change.tier); });
```

`null`, a missing `data-pong` attribute, and `minimal` all mean the essential page only. `offline` means withhold optional assets because this page’s own requests keep failing. Pong does not know whether the device is offline. Do not show a connectivity banner from `data-pong`, and do not queue writes from this tier. If code already does either of those, change it. Do not unmount the essential page when the tier drops. Do not blank the page while the tier is `null`.

6. In React, the server snapshot is `null`. Render the essential tree on every tier. Render a heavy child only when the tier allows it.

```js
import { usePong } from 'ponglib/react';

function Product() {
  var path = usePong();
  return (
    <main>
      <BuyButton />
      {path.tier === 'full' ? <Reviews /> : null}
    </main>
  );
}
```

`usePong()` needs React 18. The first client render matches the server: `path.tier` is `null`. A later render sees the measured tier.

7. Do not read `navigator.connection`. Do not set `seedFromConnectionApi`. Do not lower `minBytes` because the tier stayed `null`.

8. Check a cold load with the cache disabled.

- Throttled: `<html data-pong>` becomes `minimal` or `lean`. The heavy URLs are absent from the network panel. The essential action works.
- Unthrottled, on a normal path to your own server: the attribute becomes `full`, and the heavy URLs start.
- With no attribute yet, the essential action still works.
- `Pong.explain().text` names a tier. If it says there is no usable sample, stop. Cached responses, encoded bodies under 8 KB, cross-origin responses without `Timing-Allow-Origin`, and a `fetch` whose body was never read do not count. A CDN asset needs `Timing-Allow-Origin: *` or it teaches Pong nothing. Fix that header, or keep using a same-origin response the app already requests. Do not add a probe file.

## Tiers

| Tier | Load |
|---|---|
| `null` | Essential UI only. |
| `minimal` | Essential UI and at most one small image. |
| `lean` | Smaller images and lazy content below the fold. No autoplay video. No heavy library. |
| `full` | Hero media, prefetch, non-critical JavaScript. |
| `offline` | Withhold optional assets. The page already on screen stays. |

Rates are bits per second. `Pong.bps` is a bit rate.
