# tweet-purge

Delete your own old tweets and replies by driving x.com from the DevTools console.

One file, no install, no dependencies, no API keys, no developer app. It reads each post's
exact timestamp out of the page and clicks through **More → Delete → confirm**, the same
way you would.

**Deleting on X is irreversible.** Get your archive first — it is the only copy of what
you are about to destroy: **Settings → Your account → Download an archive of your data**.

## Use

```
Open https://x.com/<you>/with_replies
DevTools → Console → paste purge-console.js → Enter
```

Pasting only ever **reads**. It reports what it found and waits:

```
tweet-purge — procedural, reads the page, deletes nothing until you say so
  profile : @xerkdot   signed in: @xerkdot
  cutoff  : 2025-11-29T17:42:10.000Z  (1 year ago; strictly before)
  commands: tweetPurge.plan()            read-only walk to the bottom
            tweetPurge.start({max: 5})   delete 5, as a trial
            tweetPurge.start()           delete to the bottom
            tweetPurge.stop()            halt
            tweetPurge.config({olderThanYears: 2})
```

`plan()` scrolls to the bottom without clicking anything and reports the damage by year.
`start()` works down the timeline deleting in-scope posts; it counts down 5 seconds first,
which `stop()` cancels. `start()` again after a reload resumes — the boundary is re-found
by date, so there is no scroll position to lose.

Chrome may make you type `allow pasting` the first time you paste into the console.

## Options

The cutoff defaults to **one year ago, strictly before**. Change it before starting:

```js
tweetPurge.config({ olderThanYears: 2 })
tweetPurge.config({ before: '2026-01-01' })                 // absolute, UTC if bare
tweetPurge.config({ before: '2026-01-01T00:00:00-05:00' })  // local midnight, US Eastern
tweetPurge.config({ keep: ['launch announcement'] })        // never delete posts saying this
tweetPurge.config({ protect: ['1234567890'] })              // never delete these ids
tweetPurge.config({ delayMs: 1500 })                        // slower, if X complains
```

## Why it reads the DOM, not the date label

Every post carries `<time datetime="2021-03-04T18:00:00.000Z">`. That is the exact
instant, so nothing has to be inferred: a post is in scope or it is not.

Working from the *rendered* label (`2h`, `Nov 12`, `Mar 4, 2021`) would mean guessing that
a year-less label means the current year. That guess is wrong once a year, and when it is
wrong it deletes something recent.

The one trap is quote tweets: the embedded quote card carries the **quoted** post's
timestamp and permalink, so reading the first `<time>` in an article would date a fresh
post to whenever the quoted one was written. The script ignores any `<time>` inside a
`div[role="link"]`, which is the quote card.

Pulling the id and author out of the permalink anchor that wraps the `<time>` makes the
author check free: a post is deletable only if its own permalink is `/<you>/status/…`.

## What keeps it safe

- **Pasting cannot delete.** Loading the script only scans. Deleting needs an explicit
  `tweetPurge.start()`, and that waits 5 cancellable seconds before the first click.
- **Identity check.** It reads the signed-in handle off the sidebar and refuses to run if
  it differs from the profile you are on.
- **The date test authorises the delete, not the scroll position.** A timeline that jumps,
  reloads or re-renders mid-run costs time, never correctness.
- **Only your own posts.** The permalink check is what excludes other people's posts in
  your conversations on `/with_replies`, and reposts, whose permalink points at the
  original author.
- **Pinned posts are skipped**, as are `keep` text matches and `protect` ids.
- **A post whose date cannot be read is skipped**, never guessed at.
- **It gives up rather than spinning.** A post it cannot delete is added to `protect` so
  the loop moves on; 5 consecutive failures abort the run.
- **Three clicks, nothing else.** A post's More menu, that menu's Delete item, and the
  confirmation button. There is no code path that posts, follows, blocks or edits
  anything.

## Limits

- **X stops serving old posts on a profile timeline**, often a few thousand back, well
  short of your first post. The script says so when scrolling stalls rather than
  pretending it reached the end. Deleting what it can reach and then reloading often
  shakes more loose, since the timeline re-serves from the newest remaining post.
- **Retweets are skipped, not undone.** The menu offers "Undo repost" rather than
  "Delete", and the script does not click it.
- Likes, bookmarks, DMs, blocks, mutes, lists and your profile are untouched.

## If X ships a redesign

Every selector lives in the `SEL` block at the top of the file. If the script suddenly
finds 0 posts, that block is the only part that should need touching — the two that
matter most are `time[datetime]` for the timestamp and
`[data-testid="confirmationSheetConfirm"]` for the confirm button.

## License

MIT — see [LICENSE](LICENSE). Provided as is, with no warranty of any kind.
Deleting on X cannot be undone, and this script drives a third-party interface
that can change without notice: **you** are responsible for what you run it on.

Not affiliated with, endorsed by, or connected to X Corp. Use it on an account
you own, and read the script before you paste it — that is the whole point of
it being one readable file.
