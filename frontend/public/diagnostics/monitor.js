/* First-party, metadata-only monitoring. No request/response bodies or credentials are collected. */
(function () {
  'use strict';
  if (window.__tuhuiDiagnostics || !window.fetch) return;
  var nativeFetch = window.fetch.bind(window);
  var pending = [], failures = 0, sending = false, stopped = false, sent = 0, quotaStart = Date.now();
  var session, memoryKey = 'tuhui-diagnostic-pending-v1', sessionKey = 'tuhui-diagnostic-session-v1';
  var last = Object.create(null), previousBuild = '', latestBuild = '';
  var routeWords = 'api auth user-auth login logout me admin config public site-config runtime-status health generate tasks lookup batch status images videos gallery assets agent sessions messages events companion chat attachments chat-attachments skills prompt feedback platforms suite-packs'.split(' ');
  var categories = 'network_error timeout offline auth_expired permission_denied rate_limited server_error http_error slow_request script_error resource_error chunk_error bootstrap_error stream_error storage_error stale_build self_test'.split(' ');
  function uuid() { return window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var n = Math.random() * 16 | 0; return (c === 'x' ? n : (n & 3 | 8)).toString(16); }); }
  try { session = sessionStorage.getItem(sessionKey); if (!/^[a-f0-9-]{36}$/i.test(session || '')) { session = uuid(); sessionStorage.setItem(sessionKey, session); } previousBuild = sessionStorage.getItem('tuhui-diagnostic-build-v1') || ''; var saved = JSON.parse(sessionStorage.getItem(memoryKey) || '[]'); if (Array.isArray(saved)) pending = saved.filter(function (e) { return e && e.event && e.expires > Date.now(); }).slice(-20); } catch (_) { session = uuid(); }
  function save() { try { sessionStorage.setItem(memoryKey, JSON.stringify(pending.slice(-20))); } catch (_) { /* storage itself may be the failure */ } }
  function page() { var p = location.pathname; return ['/', '/login', '/workspace', '/agent', '/video', '/gallery', '/mask-edit', '/image-compress', '/admin/dashboard', '/diagnostics/'].indexOf(p) >= 0 ? p : '/other'; }
  function route(value) { try { var u = new URL(value, location.origin); if (u.origin !== location.origin) return ''; if (u.pathname.indexOf('/assets/') === 0) return '/assets/:file'; if (u.pathname.indexOf('/api/') !== 0 || /^\/api\/(?:diagnostics|admin\/connection-diagnostics)(?:\/|$)/.test(u.pathname)) return ''; return '/' + u.pathname.split('/').filter(Boolean).slice(0, 7).map(function (s) { return routeWords.indexOf(s) >= 0 ? s : ':id'; }).join('/'); } catch (_) { return ''; } }
  function build() { var scripts = document.querySelectorAll('script[type="module"][src]'); for (var i = 0; i < scripts.length; i++) { var m = scripts[i].src.match(/\/assets\/(index-[A-Za-z0-9_-]+)\.js/); if (m) return m[1]; } return previousBuild || 'development'; }
  function context() { return { session: session, page: page(), build: build(), online: navigator.onLine }; }
  function report(category, details) {
    if (categories.indexOf(category) < 0) return;
    details = details || {};
    if (Date.now() - quotaStart > 600000) { quotaStart = Date.now(); sent = 0; last = Object.create(null); }
    var key = category + '|' + route(details.route || '') + '|' + (details.status || 0);
    if (Date.now() - (last[key] || 0) < 30000 || sent >= 40) return;
    last[key] = Date.now(); sent++;
    var event = context(); event.category = category; event.route = route(details.route || '');
    event.status = Math.max(0, Math.min(599, Number(details.status) || 0)); event.durationMs = Math.max(0, Math.min(600000, Number(details.durationMs) || 0));
    event.requestId = /^[a-f0-9-]{36}$/i.test(details.requestId || '') ? details.requestId : '';
    pending.push({ event: event, expires: Date.now() + 1800000 }); pending = pending.slice(-20); save();
  }
  function flush() {
    pending = pending.filter(function (e) { return e.expires > Date.now(); });
    if (sending || !pending.length || !navigator.onLine || failures >= 3) return Promise.resolve(false);
    var batch = pending.slice(0, 10); sending = true;
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (controller) controller.abort(); }, 7000);
    return nativeFetch('/api/diagnostics/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', cache: 'no-store', keepalive: true, signal: controller ? controller.signal : undefined, body: JSON.stringify({ events: batch.map(function (e) { return e.event; }) }) }).then(function (r) {
      if (!r.ok) throw new Error('telemetry_unavailable');
      pending = pending.filter(function (e) { return batch.indexOf(e) < 0; }); failures = 0; save(); return true;
    }).catch(function () { failures++; return false; }).finally(function () { clearTimeout(timer); sending = false; });
  }
  function classify(status) { return status === 401 ? 'auth_expired' : status === 403 ? 'permission_denied' : status === 429 ? 'rate_limited' : status >= 500 ? 'server_error' : 'http_error'; }
  window.fetch = function (input, init) {
    var url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    var safe = route(url), start = performance.now(), options = init;
    if (safe) {
      try { options = Object.assign({}, init); var headers = new Headers(init && init.headers || (input && input.headers) || {}); headers.set('X-Diagnostic-Session', session); headers.set('X-Diagnostic-Build', build()); options.headers = headers; } catch (_) { options = init; }
    }
    return nativeFetch(input, options).then(function (response) {
      var duration = performance.now() - start;
      if (safe && response.status >= 400) report(classify(response.status), { route: url, status: response.status, durationMs: duration, requestId: response.headers.get('x-request-id') });
      else if (safe && duration > 30000) report('slow_request', { route: url, status: response.status, durationMs: duration, requestId: response.headers.get('x-request-id') });
      return response;
    }, function (error) {
      if (safe && (!error || error.name !== 'AbortError')) report(navigator.onLine ? 'network_error' : 'offline', { route: url, durationMs: performance.now() - start });
      throw error;
    });
  };
  if (window.XMLHttpRequest) {
    var open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send, info = new WeakMap();
    XMLHttpRequest.prototype.open = function () { info.set(this, { url: String(arguments[1] || ''), safe: route(String(arguments[1] || '')) }); return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      var xhr = this, data = info.get(xhr), start = performance.now(), aborted = false, failed = false;
      if (data && data.safe) {
        try { xhr.setRequestHeader('X-Diagnostic-Session', session); xhr.setRequestHeader('X-Diagnostic-Build', build()); } catch (_) { /* keep the original request usable */ }
        xhr.addEventListener('abort', function () { aborted = true; }, { once: true });
        xhr.addEventListener('timeout', function () { failed = true; report('timeout', { route: data.url, durationMs: performance.now() - start }); }, { once: true });
        xhr.addEventListener('error', function () { failed = true; report(navigator.onLine ? 'network_error' : 'offline', { route: data.url, durationMs: performance.now() - start }); }, { once: true });
        xhr.addEventListener('loadend', function () { if (aborted || failed) return; var status = xhr.status, duration = performance.now() - start, id = ''; try { id = xhr.getResponseHeader('x-request-id') || ''; } catch (_) { /* no readable headers */ } if (status >= 400) report(classify(status), { route: data.url, status: status, durationMs: duration, requestId: id }); else if (duration > 30000) report('slow_request', { route: data.url, status: status, durationMs: duration, requestId: id }); }, { once: true });
      }
      return send.apply(this, arguments);
    };
  }
  window.addEventListener('error', function (event) {
    var target = event.target;
    if (target && target !== window && (target.tagName === 'SCRIPT' || target.tagName === 'LINK')) { report('resource_error', { route: target.src || target.href }); return; }
    report(/chunk|dynamically imported module|module script/i.test(event.message || '') ? 'chunk_error' : 'script_error');
  }, true);
  window.addEventListener('unhandledrejection', function (event) { var reason = event.reason; if (reason && reason.name === 'AbortError') return; report(/chunk|dynamically imported module|module script/i.test(reason && reason.message || '') ? 'chunk_error' : 'script_error'); });
  window.addEventListener('offline', function () { report('offline'); });
  window.addEventListener('online', function () { failures = 0; void flush(); });
  var heartbeat = null, probeFailures = 0;
  function schedule() { clearTimeout(heartbeat); if (!stopped && !document.hidden) heartbeat = setTimeout(probe, Math.min(300000, 60000 * Math.pow(2, probeFailures))); }
  function probe() {
    if (document.hidden) { schedule(); return; }
    if (!navigator.onLine) { report('offline'); schedule(); return; }
    var controller = new AbortController(), start = performance.now(), timer = setTimeout(function () { controller.abort(); }, 8000);
    nativeFetch('/api/diagnostics/ping', { signal: controller.signal, cache: 'no-store', credentials: 'omit' }).then(function (r) { if (!r.ok) throw new Error('probe_failed'); return r.json(); }).then(function (data) {
      latestBuild = data.frontendBuild; var current = build();
      if (current !== 'development' && current !== latestBuild) report('stale_build');
      probeFailures = 0;
    }).catch(function (e) { probeFailures++; report(e && e.name === 'AbortError' ? 'timeout' : 'network_error', { route: '/api/diagnostics/ping', durationMs: performance.now() - start }); }).finally(function () { clearTimeout(timer); schedule(); });
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden) { clearTimeout(heartbeat); void flush(); } else { failures = 0; schedule(); } });
  window.addEventListener('pagehide', function () { void flush(); });
  var flushTimer = setInterval(function () { if (!document.hidden) void flush(); }, 5000);
  function ready() { previousBuild = build(); if (location.pathname.indexOf('/diagnostics') !== 0 && previousBuild !== 'development') { try { sessionStorage.setItem('tuhui-diagnostic-build-v1', previousBuild); } catch (_) {} } schedule(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true }); else ready();
  window.__tuhuiDiagnostics = { report: report, flush: flush, context: context, markReady: function () { /* Compatibility with already published app bundles. */ }, latestBuild: function () { return latestBuild; }, recent: function () { return pending.map(function (e) { return e.event; }); }, stop: function () { stopped = true; clearTimeout(heartbeat); clearInterval(flushTimer); } };
})();
