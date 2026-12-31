# Product

<!-- impeccable:product-schema 1 -->

## Platform

desktop (Electron app for macOS on Apple chips, Windows and Linux)

## Users

People who watch Twitch on a computer and do not want an account or tracking for it. The interface
speaks German and English; more languages can come from the community. The main situation is
**one stream in focus**: a big picture with the chat beside it, often in fullscreen. Controls must
not get in the way of the picture.

## Product Purpose

Watch Twitch without an account and without tracking, like FreeTube does for YouTube.
Subscriptions, history, viewing time and clips stay on the user's computer. Success means opening a
stream, watching it undisturbed, replaying moments and keeping clips without ever logging in.

Lurk is open source (GPL-3.0-or-later) and free, so the community can keep improving it. "Lizenzen …" in
the menu shows its licence, the notices of everything from others in it (where a text is still missing, it says
so), and the way to the source. It is an independent, unofficial project, not affiliated with Twitch, Kick or
YouTube.

## Positioning

- **Private by design:** no login, no cookies, no analytics. Everything stays local. The one sign-in
  there is, for "Von Twitch übernehmen", is optional: it happens in the user's own browser, and Lurk ends
  it once it has read whom the user follows.
- **One app, three systems:** the same features on macOS, Windows and Linux.
- **Ads:** a built-in blocker that reads uBlock Origin filter syntax, and ad-break switching to
  another subscribed channel.
- **Planned, as in the macOS app:** instant replay and local clips without re-encoding; "Für dich" and
  "Clip-Feed"; schedules; Kick and YouTube in the same window; multiview.

## Operating Context

- Mostly in the evening, often in fullscreen.
- Chat is read-only beside the stream.
- Switching channels happens through the subscriptions, the lists of live streams, a channel's exact name
  and pasted links.
- Clips will land as MP4 in the system's videos folder, subfolder `Lurk`.

## Capabilities and Constraints

- **Data:** settings in `settings.json`; subscriptions, history, positions in videos and watch time in
  `library.json`; own filters in `eigene-filter.txt`, the ad blocker's totals in `werbeblocker.json`,
  where the windows were left in `window.json` – readable files, all in Lurk's data folder, which the
  settings name and show ("Daten"). A file
  Lurk cannot use is never written over: it is kept beside the new one (`…-unlesbar-…`,
  `…-sicherung-…`) or left alone; only `window.json`, which holds nothing to lose, is simply written
  anew. The copies of `library.json` go when the user deletes the history: it can still stand in them.
  Until 1.0 the app uses its own folder ("Lurk Preview"); on a Mac, 1.0 takes over the folder and
  settings of the native app.
- **Network:** requests to Twitch, Kick and YouTube run in the main process, never from the
  interface. Lurk plays only playlists it fetched itself (Twitch starts a new session, with its own
  ad schedule, on every fresh request).
- **No paging:** Twitch allows anonymous paging only with an integrity token. Lurk does not get
  around that: a list ends with what Twitch sends first, at most 100 streams, videos or categories, and
  the genre search knows the genres of the 100 most watched categories.
- **Search:** suggestions come from the subscriptions, at once, from the channel called exactly like the
  text and from Twitch's category search; a pasted twitch.tv link to a channel or a video opens directly,
  one to a clip offers twitch.tv until clips are built. Since December 2026 Twitch refuses the search for
  channels without an integrity token, and Lurk does not get around that: it asks for the one channel of
  that name, as the channel's page does, and guesses no similar ones. So the subscriptions are found by a
  part of their name, every other channel by its whole name as in its address. When there is no such
  channel, Lurk says so; when Twitch does not answer, it says that instead.
- **Window place:** the window opens where it was left. On Linux under Wayland only its size comes back,
  because the system lets no program place its windows.
- **Appearance:** dark by default; light and "like the system" are optional, as are the background
  tone and the accent. Contrast is tested for every tone in both modes.
- **Security:** text from outside (chat, titles, names) is only ever inserted as text. The
  interface runs sandboxed without Node, behind a strict Content-Security-Policy.
- **Not supported:** writing in chat, subscriber-only content, Twitch stories (shown to logged-in
  viewers only).
- The stages from here to 1.0 are in the plan that comes with the macOS app; this file grows with
  them.

## Brand Commitments

- Name **Lurk**; logo and app icon: a violet "L" with sunglasses peeking out of green grass on a
  dark violet ground (the founder's artwork).
- Interface in German and English, with clear verbs.
- No logos or assets of Twitch, Kick or YouTube.

## Evidence on Hand

- Feasibility measurements on macOS and Windows (stage 0 report, with the macOS app).
- There are no testimonials, user numbers or other claims; none may be invented.

## Product Principles

1. **The picture has priority.** Controls show up when you need them and get out of the way
   otherwise.
2. **Local and honest.** Every piece of data stays on the user's computer, and every limitation is
   stated openly in the app.
3. **One click to the stream.** Search, live list and subscriptions lead straight to the picture.
4. **Automatic only where it is predictable.** What runs by itself explains what it does, counts
   it, and can be switched off at any time.
5. **At home on every system.** Shortcuts, menus and title bars follow the system Lurk runs on.
