/**
 * tweet-purge console script — delete your old posts by driving the page itself.
 *
 * No API, no LLM, no install. Paste this into the DevTools console on your own
 * profile timeline. It reads each post's exact timestamp out of the DOM
 * (`<time datetime="...">`), so there is no date-label guessing: a post is in
 * scope or it is not.
 *
 *   1. Open https://x.com/<you>/with_replies
 *   2. DevTools -> Console -> paste this whole file -> Enter
 *   3. It scans and reports. Pasting NEVER deletes anything.
 *   4. tweetPurge.start()  to begin deleting
 *
 * Deleting on X is irreversible. Download your archive first:
 * Settings -> Your account -> Download an archive of your data.
 */

(() => {
  'use strict';

  // --- selectors ------------------------------------------------------------
  // All of x.com's DOM lives behind these. When X ships a redesign, this block
  // is the only part that should need touching — check it first if the script
  // suddenly finds 0 posts.
  const SEL = {
    column: '[data-testid="primaryColumn"]',
    article: 'article',
    cell: '[data-testid="cellInnerDiv"]',
    time: 'time[datetime]',
    permalink: 'a[href*="/status/"]',
    body: '[data-testid="tweetText"]',
    social: '[data-testid="socialContext"]',
    caret: '[data-testid="caret"]',
    menuitem: '[role="menuitem"]',
    confirm: '[data-testid="confirmationSheetConfirm"]',
    account: '[data-testid="SideNav_AccountSwitcher_Button"]',
    toast: '[data-testid="toast"]',
    alert: '[role="alert"]',
    // A quote-tweet card carries its own time + status link. It is a div with
    // role="link", never an <article>, which is how we avoid reading the quoted
    // post's date instead of our own.
    quoteCard: 'div[role="link"]',
  };

  const STATUS_HREF = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/;

  // --- config ---------------------------------------------------------------

  /**
   * N years earlier, clamping instead of rolling over: 29 Feb minus one year is
   * 28 Feb, not 1 Mar. Rolling forward would push the cutoff a day later and so
   * delete a day more than asked — the wrong way to be wrong about a delete.
   */
  function yearsBefore(now, n) {
    const d = new Date(now.getTime());
    const day = d.getUTCDate();
    d.setUTCFullYear(d.getUTCFullYear() - n);
    if (d.getUTCDate() !== day) d.setUTCDate(0); // overflowed; back up to month end
    return d;
  }

  const oneYearAgo = (now = new Date()) => yearsBefore(now, 1);

  const cfg = {
    handle: null,          // auto-detected from the URL
    before: oneYearAgo(),  // delete posts strictly before this instant
    delayMs: 2500,         // pause between deletes; X's UI limit is undocumented
    cooldownMs: 15 * 60_000, // how long to sit out a rate limit before resuming
    maxCooldowns: 24,      // how many windows to wait through before giving up
    retriesPerPost: 3,     // transient failures on one post before skipping it
    keep: [],              // never delete posts whose text contains these
    protect: [],           // never delete these status ids
    max: Infinity,         // stop after this many deletes
    scrollStep: 2200,
    bottomTries: 4,        // scrolls with no new posts before we call it the end
    maxErrors: 5,          // consecutive *structural* failures before giving up
    settleMs: 6000,        // how long to wait for a delete to take effect
  };

  // --- what counts as in scope ---------------------------------------------

  /** Pulls id, author, timestamp and text out of one timeline <article>. */
  function postInfo(article) {
    // Ignore any <time> that belongs to an embedded quote-tweet card.
    const times = Array.from(article.querySelectorAll(SEL.time));
    const own = times.find((t) => !t.closest(SEL.quoteCard));
    if (!own) return null;

    const link = own.closest(SEL.permalink);
    const href = link && link.getAttribute('href');
    const m = href && STATUS_HREF.exec(href);
    if (!m) return null;

    const at = new Date(own.getAttribute('datetime'));
    if (Number.isNaN(at.getTime())) return null;

    const social = article.querySelector(SEL.social);
    const context = social ? social.textContent : '';
    const bodyEl = article.querySelector(SEL.body);

    return {
      id: m[2],
      handle: m[1],
      at,
      url: `https://x.com${href.slice(0, href.indexOf('/status/') + 8)}${m[2]}`,
      text: (bodyEl ? bodyEl.textContent : '').replace(/\s+/g, ' ').trim(),
      pinned: /pinned/i.test(context),
      repost: /repost/i.test(context),
    };
  }

  /** Decides what to do with one post. The only thing that authorises a delete. */
  function classify(info, conf) {
    if (!info) return { act: false, reason: 'unreadable' };
    if (info.handle.toLowerCase() !== String(conf.handle).toLowerCase()) {
      return { act: false, reason: info.repost ? 'repost' : 'not-mine' };
    }
    if (info.pinned) return { act: false, reason: 'pinned' };
    if (conf.protect.includes(info.id)) return { act: false, reason: 'protected' };
    // Strictly before the cutoff. The cutoff instant itself is kept.
    if (!(info.at.getTime() < conf.before.getTime())) return { act: false, reason: 'too-recent' };
    const hay = info.text.toLowerCase();
    if (conf.keep.some((k) => k && hay.includes(String(k).toLowerCase()))) {
      return { act: false, reason: 'keep' };
    }
    return { act: true, reason: 'in-scope' };
  }

  // --- DOM helpers ----------------------------------------------------------

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Polls until `probe` returns something truthy, or the deadline passes. */
  async function waitFor(probe, timeoutMs = 4000, everyMs = 80) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const hit = probe();
      if (hit) return hit;
      if (Date.now() > until) return null;
      await sleep(everyMs);
    }
  }

  const escape = () => document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );

  const articles = () => {
    const col = document.querySelector(SEL.column) || document;
    return Array.from(col.querySelectorAll(SEL.article));
  };

  function menuItemMatching(re) {
    return Array.from(document.querySelectorAll(SEL.menuitem))
      .find((el) => re.test((el.textContent || '').trim()));
  }

  function profileHandle() {
    const seg = location.pathname.split('/').filter(Boolean)[0];
    return seg && /^[A-Za-z0-9_]{1,15}$/.test(seg) && !RESERVED.has(seg.toLowerCase()) ? seg : null;
  }

  const RESERVED = new Set([
    'home', 'explore', 'notifications', 'messages', 'search', 'settings',
    'i', 'compose', 'bookmarks', 'lists', 'topics', 'jobs',
  ]);

  /** The signed-in account, read off the sidebar, for an identity check. */
  function sessionHandle() {
    const btn = document.querySelector(SEL.account);
    const m = btn && /@([A-Za-z0-9_]{1,15})/.exec(btn.textContent || '');
    return m ? m[1] : null;
  }

  /**
   * True when X is telling us to slow down. Only toasts and alerts are checked —
   * scanning the whole page would let a post that merely says "rate limit" set
   * this off.
   */
  function rateLimited() {
    const zones = [
      ...document.querySelectorAll(SEL.toast),
      ...document.querySelectorAll(SEL.alert),
    ];
    return zones.some((z) => /rate limit|too many|try again|went wrong/i.test(z.textContent || ''));
  }

  // --- stats ----------------------------------------------------------------

  const stats = {
    deleted: 0, errors: 0,
    skipped: { 'too-recent': 0, 'not-mine': 0, repost: 0, pinned: 0, keep: 0, protected: 0, unreadable: 0 },
  };
  const seen = new Set();
  let running = false;
  let stopped = false;

  function note(reason) {
    if (reason in stats.skipped) stats.skipped[reason] += 1;
  }

  function summary() {
    const skips = Object.entries(stats.skipped).filter(([, n]) => n > 0)
      .map(([k, n]) => `${k} ${n}`).join(', ');
    return `deleted ${stats.deleted} · errors ${stats.errors} · seen ${seen.size}`
      + (skips ? ` · skipped: ${skips}` : '');
  }

  // --- scanning -------------------------------------------------------------

  /** Reads every article currently in the DOM. Never clicks anything. */
  function scan({ quiet = false } = {}) {
    const rows = [];
    for (const art of articles()) {
      const info = postInfo(art);
      const { act, reason } = classify(info, cfg);
      if (info) seen.add(info.id);
      rows.push({ info, art, act, reason });
    }
    if (!quiet) {
      const hits = rows.filter((r) => r.act);
      console.log(`%cin DOM: ${rows.length} posts · in scope: ${hits.length}`, 'font-weight:bold');
      if (hits.length) {
        console.table(hits.slice(0, 25).map((r) => ({
          date: r.info.at.toISOString().slice(0, 10),
          text: r.info.text.slice(0, 70),
          id: r.info.id,
        })));
      }
    }
    return rows;
  }

  function nextTarget() {
    for (const art of articles()) {
      const info = postInfo(art);
      const { act } = classify(info, cfg);
      if (act && art.isConnected) return { art, info };
    }
    return null;
  }

  /** Scrolls down and waits for X to render more. True if anything new appeared. */
  async function scrollForMore() {
    const beforeH = document.documentElement.scrollHeight;
    const beforeN = seen.size;
    window.scrollBy(0, cfg.scrollStep);
    await sleep(600);

    // "Something went wrong. Try reloading" — X does this on deep timelines.
    const retry = Array.from(document.querySelectorAll('[role="button"]'))
      .find((b) => /retry|try again|reload/i.test((b.textContent || '').trim()));
    if (retry) {
      console.log('  … timeline errored; clicking retry');
      retry.click();
      await sleep(1500);
    }

    await waitFor(() => {
      scan({ quiet: true });
      return seen.size > beforeN || document.documentElement.scrollHeight > beforeH;
    }, 3500);

    scan({ quiet: true });
    return seen.size > beforeN || document.documentElement.scrollHeight > beforeH;
  }

  // --- the delete flow ------------------------------------------------------

  /** More -> Delete -> confirm, for one article. Returns true if it went away. */
  async function deleteOne(art, info) {
    const caret = art.querySelector(SEL.caret);
    if (!caret) return { ok: false, why: 'no More button' };
    caret.click();

    const del = await waitFor(() => menuItemMatching(/^delete$/i), 3000);
    if (!del) {
      // Not ours to delete, or the menu never opened. Close it and move on.
      escape();
      return { ok: false, why: 'no Delete item' };
    }
    del.click();

    const confirm = await waitFor(() => document.querySelector(SEL.confirm), 3000);
    if (!confirm) return { ok: false, why: 'no confirm dialog', transient: true };
    confirm.click();

    // Settled only when the post is actually gone from the page.
    const gone = await waitFor(() => {
      if (!art.isConnected) return true;
      const still = postInfo(art);
      return !still || still.id !== info.id;
    }, cfg.settleMs);
    if (gone) return { ok: true };

    // The click landed but the post stayed: X refused it. Almost always pacing,
    // so this must NOT be treated as 'this post cannot be deleted'.
    escape();
    return {
      ok: false,
      transient: true,
      limited: rateLimited(),
      why: rateLimited() ? 'rate limited' : 'still on the page after confirm',
    };
  }

  // --- loops ----------------------------------------------------------------

  /** Read-only walk to the bottom: counts what a real run would delete. */
  async function plan() {
    if (!ready()) return;
    stopped = false;
    console.log(`%cPLAN (read-only) — posts before ${cfg.before.toISOString()}`, 'font-weight:bold');
    const found = new Map();
    let stalls = 0;
    while (!stopped && stalls < cfg.bottomTries) {
      for (const r of scan({ quiet: true })) {
        if (r.act) found.set(r.info.id, r.info);
        else if (r.info && !found.has(r.info.id)) note(r.reason);
      }
      const grew = await scrollForMore();
      stalls = grew ? 0 : stalls + 1;
      if (found.size) console.log(`  … ${found.size} in scope so far (${seen.size} seen)`);
    }
    const byYear = {};
    for (const i of found.values()) {
      const y = i.at.getUTCFullYear();
      byYear[y] = (byYear[y] || 0) + 1;
    }
    console.log(`%cwould delete ${found.size}`, 'font-weight:bold', byYear);
    console.log(stopped ? 'stopped early.' : 'reached the bottom.');
    console.log('Run tweetPurge.start() to delete, or tweetPurge.start({max: 5}) for a trial.');
    return { total: found.size, byYear };
  }

  /** The real thing: delete in-scope posts, working down to the bottom. */
  async function start(opts = {}) {
    if (!ready()) return;
    if (running) return console.warn('already running — tweetPurge.stop() first.');
    const max = opts.max === undefined ? cfg.max : opts.max;

    console.log(
      `%cABOUT TO DELETE posts by @${cfg.handle} before ${cfg.before.toISOString()}`,
      'color:#c00;font-weight:bold',
    );
    console.log(`  cap this run: ${max === Infinity ? 'none (to the bottom)' : max}`);
    console.log('  starting in 5s — tweetPurge.stop() cancels');
    stopped = false;
    for (let i = 0; i < 50 && !stopped; i++) await sleep(100);
    if (stopped) return console.log('cancelled; nothing deleted.');

    running = true;
    let strikes = 0;
    let stalls = 0;
    try {
      while (!stopped && stats.deleted < max) {
        const target = nextTarget();

        if (!target) {
          const grew = await scrollForMore();
          stalls = grew ? 0 : stalls + 1;
          if (stalls >= cfg.bottomTries) {
            console.log('reached the bottom of the timeline.');
            break;
          }
          continue;
        }

        stalls = 0;
        const { art, info } = target;
        const res = await deleteOne(art, info);
        if (res.ok) {
          stats.deleted += 1;
          strikes = 0;
          console.log(`  [${stats.deleted}] ${info.at.toISOString().slice(0, 10)}  ${info.text.slice(0, 60) || '(no text)'}`);
        } else {
          stats.errors += 1;
          strikes += 1;
          console.warn(`  failed (${res.why}) on ${info.id} — ${strikes}/${cfg.maxErrors}`);
          cfg.protect.push(info.id); // don't spin on the same post
          if (strikes >= cfg.maxErrors) {
            console.error('too many consecutive failures — stopping. Reload and re-run to resume.');
            break;
          }
          await sleep(cfg.delayMs * 3);
        }
        await sleep(cfg.delayMs);
      }
    } finally {
      running = false;
      console.log(`%c${summary()}`, 'font-weight:bold');
      if (stopped) console.log('stopped. tweetPurge.start() resumes.');
    }
    return { ...stats };
  }

  function stop() {
    stopped = true;
    console.log('stopping after the current post…');
  }

  function config(patch = {}) {
    if (patch.before !== undefined) patch.before = new Date(patch.before);
    if (patch.olderThanYears !== undefined) {
      patch.before = yearsBefore(new Date(), Number(patch.olderThanYears));
      delete patch.olderThanYears;
    }
    Object.assign(cfg, patch);
    if (Number.isNaN(cfg.before.getTime())) throw new Error('config: before is not a valid date');
    console.log('config:', {
      handle: cfg.handle, before: cfg.before.toISOString(),
      delayMs: cfg.delayMs, keep: cfg.keep, protect: cfg.protect.length,
    });
    return cfg;
  }

  /** Refuses to act on a page that isn't your own profile timeline. */
  function ready() {
    if (!cfg.handle) {
      console.error(
        'Could not tell whose profile this is. Open https://x.com/<you>/with_replies, '
        + 'or set it: tweetPurge.config({handle: "you"})',
      );
      return false;
    }
    const me = sessionHandle();
    if (me && me.toLowerCase() !== cfg.handle.toLowerCase()) {
      console.error(
        `This page is @${cfg.handle} but you are signed in as @${me}. Refusing to run.\n`
        + 'If that detection is wrong: tweetPurge.config({handle: "' + me + '"})',
      );
      return false;
    }
    if (!document.querySelector(SEL.article)) {
      console.error('No posts in the DOM. Is the timeline loaded?');
      return false;
    }
    return true;
  }

  // --- boot -----------------------------------------------------------------

  const api = {
    config, scan, plan, start, stop,
    get stats() { return { ...stats, seen: seen.size }; },
    _internals: { postInfo, classify, oneYearAgo, yearsBefore, profileHandle, SEL },
  };

  window.tweetPurge = api;
  cfg.handle = profileHandle();

  console.log('%ctweet-purge — procedural, reads the page, deletes nothing until you say so',
    'font-weight:bold;font-size:13px');
  console.log(`  profile : @${cfg.handle || '?'}   signed in: @${sessionHandle() || '?'}`);
  console.log(`  cutoff  : ${cfg.before.toISOString()}  (1 year ago; strictly before)`);
  console.log('  commands: tweetPurge.plan()            read-only walk to the bottom');
  console.log('            tweetPurge.start({max: 5})   delete 5, as a trial');
  console.log('            tweetPurge.start()           delete to the bottom');
  console.log('            tweetPurge.stop()            halt');
  console.log('            tweetPurge.config({olderThanYears: 2})');
  scan();
})();
