/**
 * Shaping server for the harness.
 * Bandwidth is applied on the body of /blob, so Firefox and Chromium see the same limit.
 * Static files are not shaped: the measurement is the workload, not the harness.
 */

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BODY = 24576;

export const PROFILES = {
  fast: { bps: 5000000, latency: 40, loss: 0 },
  '3g': { bps: 750000, latency: 100, loss: 0 },
  slow3g: { bps: 400000, latency: 400, loss: 0 },
  flaky: { bps: 2000000, latency: 80, loss: 0.15 },
  drop: { bps: 5000000, latency: 40, loss: 0, switchAt: 9, next: { bps: 400000, latency: 400, loss: 0 } },
  cut: { bps: 5000000, latency: 40, loss: 1 },
  serverSlow: { bps: 5000000, latency: 40, think: 900, loss: 0 },
  lossy: { bps: 2000000, latency: 80, loss: 0.01, reset: true },
  cached: { bps: 5000000, latency: 40, loss: 0, cache: true },
  tiny: { bps: 5000000, latency: 40, loss: 0 }
};

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function shouldFail(shape, n) {
  if (!shape.loss) return false;
  if (shape.loss >= 1) return true;
  if (shape.reset) return n % Math.round(1 / shape.loss) === 0;
  return n === 1 || n % 7 === 0;
}

function createPipe() {
  const pipe = { jobs: [], timer: null, last: 0, bps: 0 };
  function credit(now) {
    if (!pipe.jobs.length) {
      pipe.last = now;
      return;
    }
    if (!pipe.last) pipe.last = now;
    const dt = now - pipe.last;
    pipe.last = now;
    if (dt <= 0) return;
    const share = ((pipe.bps / 8) * (dt / 1000)) / pipe.jobs.length;
    for (const job of pipe.jobs) job.credit += share;
  }
  function finish(job) {
    try {
      job.res.write(job.rest);
      job.res.end();
    } catch (err) { /* client went away */ }
    job.done();
  }
  function pump() {
    if (pipe.timer) {
      clearTimeout(pipe.timer);
      pipe.timer = null;
    }
    const now = Date.now();
    credit(now);
    const stay = [];
    for (const job of pipe.jobs) {
      if (job.credit >= job.need) finish(job);
      else stay.push(job);
    }
    pipe.jobs = stay;
    if (!pipe.jobs.length) {
      pipe.last = 0;
      return;
    }
    const rate = (pipe.bps / 8) / pipe.jobs.length;
    let soon = Infinity;
    for (const job of pipe.jobs) {
      const ms = (job.need - job.credit) / rate * 1000;
      if (ms < soon) soon = ms;
    }
    pipe.timer = setTimeout(pump, Math.max(5, Math.min(soon, 5000)));
  }
  return {
    enqueue(res, shape, rest) {
      credit(Date.now());
      pipe.bps = shape.bps;
      const job = { res: res, rest: rest, need: rest.length, credit: 0, done: function () {} };
      pipe.jobs.push(job);
      return new Promise((resolve) => {
        job.done = resolve;
        pump();
      });
    }
  };
}

async function writeBody(res, shape, pipe, size) {
  // One delay between the first byte and the rest, so responseEnd - responseStart
  // is the transfer time. Chunked spins get coalesced by the socket and look instant.
  // Concurrent bodies share one pipe, so four overlapping files each look slower
  // than the path, and the client has to add them back together.
  var bytes = size || BODY;
  try { if (res.socket) res.socket.setNoDelay(true); }
  catch (err) { /* already closed */ }
  await sleep(shape.latency + (shape.think || 0));
  try {
    res.write(Buffer.alloc(1, 7));
    await pipe.enqueue(res, shape, Buffer.alloc(bytes - 1, 7));
  } catch (err) {
    /* client went away */
  }
}

function blobSize(url) {
  var asked = Number(url.searchParams.get('bytes'));
  if (!asked || asked !== asked) return BODY;
  asked = Math.round(asked);
  if (asked < 1024 || asked > 524288) return BODY;
  return asked;
}

function send(res, status, type, body, extra) {
  const headers = Object.assign({
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Timing-Allow-Origin': '*'
  }, extra || {});
  res.writeHead(status, headers);
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2048) {
        reject(new Error('body'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

var ASSETS = [
  { name: 'hero', bytes: 81920, min: 'lean' },
  { name: 'reviews', bytes: 49152, min: 'lean' },
  { name: 'recommendations', bytes: 49152, min: 'full' },
  { name: 'film', bytes: 262144, min: 'full' }
];

function assetUrl(asset) {
  return '/blob?name=' + asset.name + '&bytes=' + asset.bytes;
}

var ARMS = {
  eager: 'eager',
  deferred: 'deferred',
  lazy: 'lazy',
  click: 'click',
  pong: 'pong',
  'pong-critical': 'pong-critical'
};

export function benchPage(arm, bytes) {
  var chosen = ARMS[arm] || 'eager';
  var product = '/blob?name=product&bytes=' + (bytes || 24576);
  var head = (chosen === 'pong' || chosen === 'pong-critical') ? '<script src="/pong.js"></script>' : '';
  function url(asset) {
    var size = bytes || asset.bytes;
    return '/blob?name=' + asset.name + '&bytes=' + size;
  }
  var body = '';
  ASSETS.forEach(function (asset) {
    var src = url(asset);
    if (chosen === 'lazy') {
      if (asset.name === 'film') {
        body += '<video id="film" width="640" height="360" preload="none" src="' + src + '"></video>';
      } else {
        body += '<img id="' + asset.name + '" width="800" height="400" alt="" loading="lazy" fetchpriority="low" src="' + src + '">';
      }
      return;
    }
    if (chosen === 'pong' || (chosen === 'pong-critical' && asset.name !== 'hero')) {
      if (asset.name === 'film') {
        body += '<video id="film" width="640" height="360" data-pong-src="' + src + '" data-pong-min="' + asset.min + '"></video>';
      } else {
        body += '<img id="' + asset.name + '" width="800" height="400" alt="" data-pong-src="' + src + '" data-pong-min="' + asset.min + '">';
      }
      return;
    }
    if (chosen === 'pong-critical' && asset.name === 'hero') {
      body += '<img id="hero" width="800" height="400" alt="" src="' + src + '">';
      return;
    }
    if (asset.name === 'film') body += '<video id="film" width="640" height="360"></video>';
    else body += '<img id="' + asset.name + '" width="800" height="400" alt="">';
  });
  var script = '' +
    'try{new PerformanceObserver(function(list){var entries=list.getEntries();var i;for(i=0;i<entries.length;i++){if(!window.__lcp||entries[i].startTime>window.__lcp)window.__lcp=entries[i].startTime;}}).observe({type:"largest-contentful-paint",buffered:true});}catch(e){}' +
    'function land(){window.__productMs=Math.round(performance.now());document.getElementById("buy").textContent="Added";window.__buyMs=Math.round(performance.now());}' +
    'function optional(){var nodes=["hero","reviews","recommendations"];var i;for(i=0;i<nodes.length;i++){var el=document.getElementById(nodes[i]);if(el&&!el.getAttribute("src")&&el.dataset.url)el.src=el.dataset.url;}var film=document.getElementById("film");if(film&&!film.getAttribute("src")&&film.dataset.url)film.src=film.dataset.url;}' +
    'function finish(){var resources=performance.getEntriesByType("resource");var bytes=0;var before=0;var i;for(i=0;i<resources.length;i++){var row=resources[i];if(row.name.indexOf("/blob")<0&&row.name.indexOf("/pong.js")<0)continue;bytes+=row.transferSize||0;if(window.__productMs==null||row.startTime<=window.__productMs)before+=row.transferSize||0;}window.__bytes=bytes;window.__bytesBefore=before;window.__requests=resources.length;window.__tier=window.Pong?Pong.tier:null;window.__tierMs=(window.Pong&&Pong.history&&Pong.history[0])?Pong.history[0].t:null;window.__tierBefore=!!(window.__tierMs!=null&&window.__productMs!=null&&window.__tierMs<=window.__productMs);window.__lcpMs=window.__lcp==null?null:Math.round(window.__lcp);window.__done=true;}';
  if (chosen === 'eager') {
    script += 'fetch("' + product + '").then(function(res){return res.arrayBuffer();}).then(land);optional();';
  } else if (chosen === 'deferred') {
    script += 'fetch("' + product + '").then(function(res){return res.arrayBuffer();}).then(function(){land();optional();});';
  } else if (chosen === 'click') {
    script += 'fetch("' + product + '").then(function(res){return res.arrayBuffer();}).then(function(){land();document.getElementById("more").disabled=false;document.getElementById("play").disabled=false;});' +
      'window.__clicks=0;document.getElementById("more").addEventListener("click",function(){window.__clicks+=1;["reviews","recommendations"].forEach(function(id){var el=document.getElementById(id);if(el&&el.dataset.url)el.src=el.dataset.url;});});' +
      'document.getElementById("play").addEventListener("click",function(){window.__clicks+=1;var film=document.getElementById("film");if(film&&film.dataset.url){film.src=film.dataset.url;film.play&&film.play().catch(function(){});}});';
  } else {
    script += 'fetch("' + product + '").then(function(res){return res.arrayBuffer();}).then(land);';
  }
  script += 'var quiet=0;var cap=setTimeout(finish,25000);setInterval(function(){if(window.__done)return;if(window.__productMs==null)return;if(' + (chosen === 'click' ? 'window.__clicks<2' : 'false') + ')return;var rows=performance.getEntriesByType("resource");var i;for(i=0;i<rows.length;i++){if(rows[i].responseEnd<=0){quiet=0;return;}}quiet+=1;if(quiet>=3){clearTimeout(cap);finish();}},400);';
  if (chosen === 'eager' || chosen === 'deferred' || chosen === 'click') {
    body = body.replace(/<(img|video) id="([^"]+)"/g, function (all, tag, id) {
      var asset = null;
      var i;
      for (i = 0; i < ASSETS.length; i++) if (ASSETS[i].name === id) asset = ASSETS[i];
      if (!asset) return all;
      return '<' + tag + ' id="' + id + '" data-url="' + url(asset) + '"';
    });
  }
  var controls = chosen === 'click'
    ? '<button id="more" type="button" disabled>Load reviews</button><button id="play" type="button" disabled>Play film</button>'
    : '';
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Bench</title><link rel="icon" href="data:,">' + head + '</head><body><button id="buy" type="button">Buy</button>' + controls + body + '<script>' + script + '</script></body></html>';
}

function comparePage(mode) {
  var product = '/blob?name=product&bytes=24576';
  var head = mode === 'with' ? '<script src="/pong.js"></script>' : '';
  var gates = '';
  var follow = '';
  if (mode === 'with') {
    gates = ASSETS.map(function (asset) {
      return '<link rel="prefetch" data-pong-src="' + assetUrl(asset) + '" data-pong-min="' + asset.min + '">';
    }).join('');
  } else {
    follow = ASSETS.map(function (asset) {
      return 'fetch("' + assetUrl(asset) + '").then(function(res){return res.arrayBuffer();}).catch(function(){});';
    }).join('');
  }
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Compare</title><link rel="icon" href="data:,">' + head + '</head><body><button id="buy" type="button">Buy</button>' + gates + '<script>' +
    'fetch("' + product + '").then(function(res){return res.arrayBuffer();}).then(function(){' +
    'window.__productMs=Math.round(performance.now());' +
    'document.getElementById("buy").textContent="Added";' +
    'window.__buyMs=Math.round(performance.now());' +
    'window.__essentialMs=window.__productMs;' +
    '});' +
    follow +
    'setTimeout(function(){window.__done=true;window.__tier=window.Pong?Pong.tier:null;' +
    'window.__tierMs=(window.Pong&&Pong.history&&Pong.history[0])?Pong.history[0].t:null;},15000);' +
    '</script></body></html>';
}

export function start(options) {
  const opts = options || {};
  const state = {
    profile: PROFILES[opts.profile] ? opts.profile : 'fast',
    blobs: 0,
    requests: []
  };

  const pipe = createPipe();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    state.requests.push(url.pathname);
    try {
      if (req.method === 'POST' && url.pathname === '/shape') {
        const json = JSON.parse(await readBody(req));
        if (!PROFILES[json.profile]) {
          send(res, 400, 'application/json', '{"error":"unknown profile"}');
          return;
        }
        state.profile = json.profile;
        state.blobs = 0;
        send(res, 200, 'application/json', JSON.stringify({ profile: state.profile }));
        return;
      }
      if (url.pathname === '/shape') {
        send(res, 200, 'application/json', JSON.stringify({ profile: state.profile }));
        return;
      }
      if (url.pathname === '/blob') {
        state.blobs += 1;
        let shape = PROFILES[state.profile];
        if (shape.switchAt && state.blobs >= shape.switchAt) shape = shape.next;
        if (shouldFail(shape, state.blobs)) {
          if (shape.reset) {
            res.destroy();
            return;
          }
          send(res, 503, 'text/plain', 'nope');
          return;
        }
        var size = blobSize(url);
        var cache = shape.cache ? 'public, max-age=600' : 'no-store';
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(size),
          'Cache-Control': cache,
          'Timing-Allow-Origin': '*'
        });
        await writeBody(res, shape, pipe, size);
        return;
      }
      if (url.pathname === '/bench') {
        var arm = url.searchParams.get('arm') || 'eager';
        var asked = Number(url.searchParams.get('bytes'));
        send(res, 200, 'text/html; charset=utf-8', benchPage(arm, asked > 0 ? asked : 0));
        return;
      }
      if (url.pathname === '/compare') {
        var mode = url.searchParams.get('mode') === 'with' ? 'with' : 'without';
        send(res, 200, 'text/html; charset=utf-8', comparePage(mode));
        return;
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (url.pathname === '/pong.js') {
        send(res, 200, 'text/javascript; charset=utf-8', readFileSync(join(root, 'pong.js')));
        return;
      }
      if (url.pathname === '/test') {
        send(res, 200, 'text/html; charset=utf-8', readFileSync(join(root, 'test/page.html')));
        return;
      }
      send(res, 404, 'text/plain', 'not found');
    } catch (err) {
      if (!res.headersSent) send(res, 500, 'text/plain', 'error');
      else res.destroy();
    }
  });

  return new Promise((resolve) => {
    server.listen(opts.port || 0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port: port,
        origin: 'http://127.0.0.1:' + port,
        state: state,
        close: () => new Promise((done) => server.close(() => done()))
      });
    });
  });
}
