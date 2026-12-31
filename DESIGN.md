# Design

Mode: **Operate**. Lurk is a tool for watching. Precision and restraint beat show. Each system keeps
its familiar patterns: menus, shortcuts (⌘ on macOS, Ctrl on Windows and Linux), title bars.

This file is the design system for macOS, Windows and Linux. It started from the native macOS app
(`lurk-macos`); where the two differ, this file wins for the cross-platform app. Sections marked
**planned** describe parts that are not built yet and follow the macOS app until they are.

## Scene → appearance

Evening, a computer in front of the TV chair or at the desk, one stream fills the screen. Light
around the picture would distract, so Lurk starts **dark**.

"Lurk anpassen" also offers light mode or following the system, three background tones (Graphit,
Neutral, Nachtblau) and seven accent presets or a custom accent. The video stage always stays dark.

## Colour (restrained)

Neutral graphite with a slight violet tint, plus one accent. Live red is reserved for live status.
All colours live in `src/shared/theme.ts` and reach the interface as CSS variables
(`src/renderer/src/theme/applyTheme.ts`). Pages use the variables only, never a literal colour.

| Token         | CSS variable                             | Graphit dark (light)                | Use                                   |
| ------------- | ---------------------------------------- | ----------------------------------- | ------------------------------------- |
| canvas        | `--canvas`                               | #121016 (#F6F5F9)                   | content background                    |
| sidebar       | `--sidebar`                              | = canvas                            | sidebar, set off by a hairline        |
| surface       | `--surface`                              | #1B1820 (#FFFFFF)                   | panels, chat, info strip, form groups |
| raised        | `--raised`                               | #24202B (#FFFFFF)                   | suggestion panel, popovers, pills     |
| hairline      | `--hairline`                             | white 8 % (black 9 %)               | dividers, borders                     |
| fieldFill     | `--field-fill`                           | white 6 % (black 5 %)               | fields, hover backgrounds             |
| quietFill     | `--quiet-fill`                           | white 14 % (black 10 %)             | "on" without accent                   |
| text          | `--text`                                 | #FFFFFF (#000000)                   | primary text                          |
| textSecondary | `--text-secondary`                       | #ABA4BA (#524B61)                   | secondary text                        |
| textTertiary  | `--text-tertiary`                        | #8C859B (#746D84)                   | small meta text                       |
| accent        | `--accent`                               | #9B6BFF (#7A45F0)                   | selection, primary buttons, focus     |
| live          | `--live`                                 | #FF3B5C                             | LIVE, recording, viewer dot           |
| destructive   | `--destructive`                          | #FF6B6B (#C8282E)                   | reset, delete – never live red        |
| online        | `--online`                               | #30D158 (#1E8E3E)                   | the chat's connected dot              |
| provider      | `--provider-twitch`, `-kick`, `-youtube` | #9146FF, #53FC18 (#2E8B10), #FF0033 | only the 6 px dot in a provider mark  |

- **Tints of the accent:** selection 20 % (`--accent-selected`), highlighted suggestion 28 %
  (`--accent-highlight`), focus ring and focused field border 80 % (`--accent-focus`).
- **Contrast, tested for every tone in light and dark** (`tests/theme.test.ts`): secondary text
  ≥ 7 : 1 and tertiary text ≥ 4.5 : 1 on the canvas and the sidebar; every accent preset ≥ 3 : 1 on
  the canvas and against white button text. A custom accent is darkened until white text on it
  reaches 3 : 1, and is 18 % darker still on light surfaces.
- **Forced colours** (contrast themes on Windows) take every background and shadow away. The segmented control's
  choice would not show then, so it takes the system's own pair for a selection (`Highlight`, `HighlightText`).
  The rest of Lurk has not been looked through for this yet.
- **Sidebar (decided 2026-11-23):** the sidebar has the canvas colour and a hairline on its right
  edge. A tint like the macOS sidebar material pushed small text below the contrast rules above.

## Typography

- **Font:** the system's own (`system-ui`: SF Pro on macOS, Segoe UI on Windows, the desktop's font
  on Linux). SF Pro may not be shipped or used outside Apple systems.
- **Sizes:** page title 28 px bold, tracking −0.4; section 17 px semibold (count 15 px in
  `--text-tertiary`); body 13 px; callout 12 px (context lines, suggestion titles); caption 11 px
  (meta text – DESIGN.md of the macOS app asks for 11–12, so not the 10 pt of macOS captions);
  10 px only for badges and pills on pictures (LIVE, length, viewers, the live count).
- **Numbers:** always with tabular digits, formatted in the interface language.

## Icons

Lucide (ISC licence) instead of SF Symbols, which are licensed for Apple systems only. Icons are
decorative (hidden from screen readers) unless they are the only label of a control.

## Layout

- **Window:** sidebar | content. The sidebar is 260 px wide at first and can be dragged between
  230 and 340 px (also with the arrow keys on its edge). Window at most 1360 × 860 at first,
  never larger than the screen, at least 980 × 620.
  - At the next start, and when it is opened again, the window comes back where it was left, in its
    size, as on macOS; so does the settings window to its place, as on macOS (part 9b, `window.json`,
    `@shared/windowFrame.ts`). The import window and the two of "Lizenzen …" always open centred.
  - Closed while another of Lurk's windows stays open, the main window comes back when Lurk is
    started once more, and on macOS also with a click on the Dock icon.
  - Lurk's own rules for a place that no longer fits (the macOS app leaves this to the system): also
    partly off the screen the window stays where somebody put it, as long as its title bar can be
    reached – 100 px of its width and half of its top 32 px. Otherwise, when its display is gone, say,
    it opens centred on the main display, in its size. Larger than its display, it gets 40 px less
    than that in the direction that does not fit, and opens centred there.
  - Windows and Linux: a maximised window opens maximised on the display it filled, and goes back to the
    size and place it had before. Taken to another display while it was maximised, or maximised there
    within half a second, it goes back to the middle of that one after the next start, smaller where it
    does not fit. A window across two displays counts as on the one that holds most of it, as Windows
    maximises it there (tested as a unit; not checked by hand there). On macOS a zoomed window is a size
    like any other. Fullscreen and minimised do not come back: Lurk then opens as the window was before
    (measured on macOS for fullscreen).
  - Linux under Wayland does not say where a window is, and lets no program place it: there only the
    size comes back. Under X11 the place comes back too, but that has not been checked: the window could
    move by its title bar, which the window manager adds.
- **Window titles** (part 9b): the window is called like the page in front, as on macOS: the section,
  the search's term ("Suche" without one), the category, the channel as Twitch writes it, the player's
  channel or "Kanal – Titel" of a video. The system's lists of windows use it, on Windows and Linux
  also the title bar; on macOS the window itself shows no title.
- **Title bar:**
  - **macOS:** no title. The traffic lights sit inset in a 52 px row; the sidebar toggle sits
    beside them, the back button at the start of the content column.
  - **Windows and Linux:** the system's own title bar. The same row (40 px) sits below it with the
    sidebar toggle and the back button. The menu bar is hidden and shows with Alt.
- **Sidebar:** the search field at the top, then the navigation, then "Live aus deinen Abos",
  "Einstellungen" at the bottom above a hairline.
- **Page header:** title, one line of context and controls on the right (`PageHeader`). No toolbar
  items per page, so nothing collides with the search.
  - Where the controls would leave the title less than 180 px (`--header-text-min`), they stand on the
    right in a line of their own below it (part 9b): on Entdecken and a category's page in a small window.
    In the window's first size everything stands in one line on every page. Lurk's own rule: the macOS
    app keeps the line, and here the smallest window with the widest sidebar left the title of a
    category 1 px.
  - The context line keeps no such room: beside the controls it can end in "…", as on Entdecken in the
    smallest window with the narrowest sidebar (213 of 265 px, measured on macOS, in German). The
    content type, the sort and the language it names stand in the controls as well.
- **Spacing:** page edge 24 px (8 px above the header), 22 px between sections, grids of 14 px.
  The macOS app has no single spacing base; these are its named measures (`tokens.css`).
- **Radii:** 8 px rows and fields, 10 px cards and stages, 12 px floating panels, 16 px sheets,
  6 px bordered controls.

## Components

Built (stage 1, part 2):

- **Navigation:** a `<nav>` landmark with buttons; the selected one carries `aria-current="page"`.
  Rows are 30 px, radius 8, a 14 px icon in a 20 px box (`--text-secondary`, accent when
  selected), label 13 px (semibold when selected). Selected: `--accent-selected`; hover:
  `--field-fill`, 0.15 s. A second click on the selected row returns to its root.
- **Search field** (`SearchInput`, decided 2026-11-23: one shared piece): the sidebar search, the
  tag and genre search of the list pages and the history filter. `--field-fill`, hairline border,
  accent 80 % and an accent symbol while focused, radius 8, height 30 (in a page header 26 and
  radius 6, as the header's buttons); a mini spinner or a clear button at the end.
- **Suggestion panel** (`SuggestionPanel`, decided 2026-11-23: one shared piece): the floating
  panel under the sidebar search and the tag search; it fades in and out (0.18 s) and, faded out,
  leaves the accessibility tree.
- **Search:** a combobox in the sidebar on the shared search field. Suggestions open in a floating panel as a listbox:
  - The order is a pasted twitch.tv link first, then channels (exact match, subscribed, live by
    viewers, viewing time, followers), up to three categories, then "Alle Ergebnisse für „…“". Each of
    these counts for a channel, as on macOS, so a live one that many watch can stand before a
    subscription that is offline.
  - Twitch is asked for one channel, the one called exactly like the text (part 9b, decided 2026-12-24):
    since December 2026 it refuses the channel search without an integrity token, and Lurk does not get
    around that. A space around the name, a leading "@" and capitals do not matter; a text that can be no
    channel's name is asked for the categories alone. Nothing guesses similar names.
  - The exact match counts 1000 for a subscription, as on macOS, but only 450 for any other channel – a
    deliberate deviation: there Twitch's search ranked the names, here every beginning that is typed is
    looked up, and most short ones are some unknown channel's. At "gro" the subscribed Gronkh stands above
    a channel "gro" with some hundred followers, also before his live status is known. A name typed out in
    full still brings its channel to the top: a subscription always, any other channel unless a
    subscription that begins alike is clearly nearer. The channel found is never cut off by the limit of
    six: if need be, it takes the last place.
  - Subscriptions whose name holds the text are there at once (part 9b), as on macOS: with the last
    live status – "Live · viewers · category", else the followers, "Offline" while Lurk has no status
    yet. Twitch is asked after a 220 ms pause in typing; its answer joins them. A channel that is both
    stands there once, with the newer of the two, also after a refresh of the live status that failed.
    An answer is kept for its term while Lurk runs; one in which Twitch left the channels or the
    categories unanswered only for 30 s. After that Lurk asks again once the term stands in the field
    anew or the field gets the focus – not at every key stroke, and never by itself. (The macOS app keeps
    such an answer like any other.)
  - A line below the list, in the place of "Suche …", says what came of the lookup (part 9b). It is no
    suggestion: the arrow keys do not reach it; it is a live region (`role="status"`). It stays while
    Lurk waits for an answer, also for the next term – most beginnings of a name are no channel's, and it
    would go and come back with every letter –, and while the panel fades out; it goes when the answer
    leaves nothing to say, for an empty field and for a pasted link. The macOS app's suggestions say
    nothing.
    - "Kein Kanal heißt genau so." when Twitch answered and no listed channel has the name – not beside a
      subscription called so that Twitch no longer knows (a banned channel). It is no failure and has no
      symbol. "Alle Ergebnisse" has the room to say which name is meant.
    - "Twitch beantwortet die Kanalsuche gerade nicht." when it did not answer for the channel; the
      subscriptions and the categories stay. With nothing for the categories either – no connection, a
      timeout –, the line says what every list page says: "Twitch hat nicht geantwortet. Prüfe die
      Internetverbindung und versuche es noch einmal." Both have the warning symbol, but the colour of
      "Suche …", not `--warning`. That only the categories are missing is told on "Alle Ergebnisse", not
      here.
  - A subscribed channel carries a small filled heart in the accent after its name, also when only
    Twitch listed it, as on macOS; here it has a name for screen readers ("abonniert").
  - ↑/↓ move the highlight with wrap-around, Return opens it (or "Alle Ergebnisse"), Esc clears,
    then leaves. ⌘F / Ctrl+F shows the sidebar and focuses the field.
  - The highlight stays on its suggestion when the open list re-orders, and goes with it when it
    leaves the list. A deliberate deviation: the macOS app keeps the row, whoever stands there then.
    It re-orders the list only when Twitch answers; here the live status and the watch time (every
    30 s) do so too, and Return must open what was marked. For the same reason the pointer marks a row
    only when it moves, not when the list changes under it (measured on macOS); so it is in the tag
    search.
- **Page pieces** (`src/renderer/src/components/`): `Page`, `PageHeader` (title as `<h1>`),
  `HeaderIconButton`, `SectionTitle` (`<h2>`), `EmptyState` (with an optional slot between its
  text and its buttons; its text breaks anywhere, as it may carry Twitch's own message), `Intro`
  (a settings tab's first row and a small window's head: icon 20 in the accent, title `<h1>` 13
  bold, text 12 secondary), `Avatar` (red ring while live), `BoxArt`,
  `FloatingPanel`, `Popover` (a floating panel at its button: below it, right edges aligned, 8
  apart, inside the window; a named `dialog`; Esc, a click outside or Tab past its edge close it),
  `Toast` (a short notice: a capsule on the floating surface with a symbol and the text, at most
  two lines, maybe one action that stays on one line; it rises in, goes after 6 s – 7 for an error –
  and is read out through a live region), `Spinner`, `Icon`. `.fade-toggle` fades a panel in and out (shown with `.is-visible`; hidden, it
  leaves the Tab order and takes no clicks): the suggestion panel, the player's control bar, the
  popover, the toast. `.message-area` centres a message in an area (the player's stage message, the import
  window's phases). `.switch` is the one switch (settings rows, the shield's popover).
- **The window's notices** (part 9b, `shell/windowToasts.ts`): one `Toast` for the whole main window,
  centred on it, 24 px above its bottom edge, over every page and the sidebar, under popovers, in the
  window's light or dark colours, as on macOS. Every source has its own place and its own time; one
  notice shows at a time, in the order hiding, downloads, multiview (as on macOS), data files, and a
  lower one follows while its time still runs. So far only the data files have something to say (see
  "Data files"). Nothing shows, and no time runs, before the window is on the screen; a notice about a data
  file that comes later waits while the system tells Chromium that the window cannot be seen: on macOS,
  with the display on, a hidden, minimised or covered one. On Linux a covered window, and under Wayland
  perhaps a minimised one, probably does not count, so that a notice can go there unseen. (The waiting is
  tested as a unit; Windows and Linux are not checked, and no tour can show it, as under Playwright a page
  always counts as visible.) An error stays 7 s here too, as everywhere in Lurk (the macOS app's window
  notices stay 6 s).
  - With the player on top, its own notices stay on its stage, 74 px above the stage's bottom, as on
    macOS. The window's notice lies below them, over the info strip, so both can show at once and
    neither covers the other. In fullscreen, where the stage ends at the window's edge, the window's
    notice moves down to 16 px, so that two lines of it still end below the stage's notice and the
    banners, whatever the system's font (the macOS app keeps 24 px, where the two can touch); for its
    few seconds it lies over the middle of the video's own controls, as on macOS.
- **Clips are not built yet:** a clip's link shows a header and an `EmptyState` ("Noch nicht da") that
  offers "Auf twitch.tv öffnen".
- **Settings window** (decided 2026-11-23: its own window on all three systems): 600 × 560, tabs
  on top (`tablist`), one grouped form per tab: sections on `--surface`, radius 10, hairlines
  between rows, titles 13 px semibold in `--text-secondary`, explanations 11 px below their control.
  Rows (`settings/form.tsx`): `ToggleRow` (label left, switch right) and `PickerRow` (the macOS menu
  Picker: label left, on the right the list pages' picker button with the chosen value and ⌃⌄ that
  opens a system menu, the choice checked – the button is `MenuPickerButton`, shared with
  `MenuButton`), each with its note below; the label belongs to its control; `ValueRow` (label left,
  value right in `--text-secondary`). At this width the six tabs stand in one line each, in German and
  English (measured on macOS, in German also with Verdana, a wider font).
  - **Anpassen:** appearance as a segmented radio group; seven round accent swatches (24 px, the
    selected with a ring and a check); "Eigene Farbe"; three tone previews (left light, right
    dark); "Auf Standard zurücksetzen …" with a system confirmation dialog. Every change applies
    at once in all windows.
  - **Replay & Werbung** (part 7c, `RotateCcw`, between Wiedergabe and Werbeblocker; replay joins
    in stage 2): "Werbepausen" with the switch "Bei Werbepausen auf einen anderen Abo-Kanal
    wechseln" and its note; "Rangfolge nach Sehzeit": the eight subscriptions watched longest, one
    row each – the place ("1.", 22 wide, right-aligned, secondary), the avatar 22 (red ring while
    live), the name, the watch time right ("unter 1 min", "12 min", "1 h 5 min", tabular,
    secondary); "Noch keine Sehzeit gesammelt …" while none has any; "Sehzeit zurücksetzen …"
    (destructive, off while nothing was counted) with a system confirmation. `.form-empty` is the
    line of a section without entries (here and in the blocker's log).
  - **Werbeblocker** (part 7a, between Replay & Werbung and Datenschutz): the intro, the switch and
    "Während der Werbung Clips des Kanals zeigen" (part 7b; off while the blocker is off),
    "Statistik" (values right, tabular, secondary; reset with a system confirmation),
    "Filterlisten" (the built-in list's rule count, its rules in a disclosure), "Eigene Filter" (a
    monospaced field, 120 high, "Übernehmen" / "Änderungen verwerfen", each problem with its line
    number), "Protokoll" (the newest 50 entries: a symbol, the detail and the rule in one line
    each, shortened in the middle, the time on the right; requests, removed segments, skipped
    breaks and breaks avoided through the second source).
  - **Daten** (part 9b, `HardDrive`, the last tab), in the macOS app's order:
    - "Abos (12)", the number of subscriptions in the section's title: "Abos importieren …", "Als JSON
      exportieren …" and "Als Textliste exportieren …" (the words of the Abos page's "Import/Export";
      the exports are off without a subscription), and what an import takes. A file that begins like
      JSON and is none is refused ("Import fehlgeschlagen …"): it can be the broken library.json Lurk put
      aside (see "Data files"). The macOS app reads such a file as a text list and takes every word in it
      for a channel's name, those of the history's titles too. The result comes as a
      system message, as on the Abos page; the macOS app writes it as a line into the form. A message
      whose window was closed meanwhile (a text list waits for Twitch) stands over the main window, and
      on its own only without that one. A second click while an import runs does nothing in that window,
      nor does one on any other action whose question, system message or file dialog is still open or on
      its way.
    - "Speicherort": the folder's path to copy, whole and over as many lines as it needs (the macOS app:
      at most two, shortened in the middle), and "Im Finder zeigen", which shows library.json.
    - "Alle Abos entfernen …" (destructive, off without a subscription), with a system confirmation that
      names the number and the tip to export first. History, positions and watch time stay, as on macOS.
      For a single one it asks "1 Abo entfernen?" (the macOS app: "Alle 1 Abos entfernen?").
    - While library.json cannot be read, a `.warning-line` with `role="status"` stays at the top and says
      so, and that "Abos importieren …" and "Alle Abos entfernen …" are off (see "Data files").
- **Menus:** translated. macOS: Lurk (Über, Lizenzen, Einstellungen ⌘,, Lurk anpassen ⌥⌘,), Bearbeiten
  (Suchen ⌘F), Darstellung (Seitenleiste ⌃⌘S, Zurück ⌘[, Aktualisieren, Vollbild), Wiedergabe (Chat
  anzeigen ⇧⌘K), Fenster. Windows and Linux: Datei (Einstellungen Ctrl+,, Lurk anpassen Ctrl+Alt+,,
  Fenster schließen, Beenden), Bearbeiten, Darstellung (Seitenleiste Ctrl+Shift+S, Zurück Alt+←,
  Aktualisieren, Vollbild), Wiedergabe (Chat anzeigen Ctrl+Shift+K), Hilfe (Über, Lizenzen). "Aktualisieren"
  (⌘R / Ctrl+R) reloads the list of the page in front, not the window; no developer tools.
  - "Über Lurk" (part 9b; macOS: the Lurk menu; Windows and Linux: Hilfe) opens the system's own panel:
    the name, the version and "Lurk ist ein unabhängiges, inoffizielles Projekt, nicht mit Twitch, Kick
    oder YouTube verbunden.", in the interface's language: the sentence of Lurk's releases, where the
    macOS app says "Nicht mit Twitch verbunden." only. It stands in the copyright line, the one free text
    Electron documents for the panels of all three systems (the panel itself has not been checked by
    hand). Below the copyright a third line names the licence and that there is no warranty (part 9c).
  - "Lizenzen …" (part 9c) stands right below it on all three systems, without a shortcut, and opens the window
    described below. The macOS app has neither.

- **Player** (stage 1, part 3): a black stage over the info strip; it stays dark in light mode
  (`.dark-scope`: every role takes its dark version; the stage's own values are the `--stage-*`
  tokens).
  - The browser's own video controls at the bottom take the place of AVKit's; their fullscreen and
    download buttons are off.
  - Bild-im-Bild (picture-in-picture, part 9a) through the video's own controls – Chromium's button,
    where macOS has AVKit's; Lurk's bar has none, as on macOS. What Lurk changes in the player keeps
    the window, and the stream plays on in it: the shield's switch, a quality, "Nur Audio" and back
    (also chosen on the second source), the switch to the second source ("Werbepause umgangen") and
    from it back to the first at a break of its own, the ad-break switch's channel and the way back,
    a hidden break and its end (also after a failure), the failure order's own new starts (back from
    a failed second source to the first, the unfiltered start after the filter failed), "Erneut
    versuchen" (measured on macOS). Not measured, among others: the ad-break switch going on to
    another channel, the shield while that channel shows, the new starts when it fails (back to the
    stream, or that channel unfiltered) and hls.js's own recovery from a media error. There, too,
    the stream stays in the same video and is attached anew, across which Chromium keeps the window
    in every measured case. With "Nur Audio" the window keeps the last picture while the sound plays
    on, and the error screen leaves it open with the last picture (both measured on macOS; the macOS
    app's window in these cases is not checked). It ends when the
    player is left ("Zurück", a page opened over it) or another channel takes its place ("Bei B
    bleiben", a raid, another channel opened): Chromium alone would keep the window open with the
    stream's last picture (measured on macOS); the macOS app empties its player then (whether AVKit
    closes its window too is not checked). The ad clip has no picture-in-picture of its own. During
    a hidden break the window keeps the stream's paused picture, and a start from its button is
    paused again at once (see "While ads are skipped") – unlike macOS, whose one player shows the
    clip there (or nothing, without one): here each clip plays in a video of its own, and the window
    stays with the stream instead of moving from video to video during the break.
  - By keyboard (part 9a): the video's keys are Chromium's own, where macOS has AVKit's; Lurk adds
    no single-key shortcuts, as the macOS app adds none. On the focused video Space plays and
    pauses, ←/→ seek, ↑/↓ change the volume (measured on macOS); while one of its own controls has
    the focus, Chromium keeps the keys – and the mouse's clicks – from the page (measured on
    macOS). A live channel's video is named „Stream von <Kanal>“ for screen readers – the channel in
    the picture, during the ad-break switch the other one; a past broadcast's is "Video", as the
    page calls it elsewhere. AVPlayerView gets a name from the system.
    Keyboard focus on the picture draws the focus ring inside its edge, as the stage clips anything
    outside. Keyboard focus in the picture follows it: when a hidden break begins, to the clip while
    one plays, else to the stage (its ring drawn over the preview); to the next clip when one ends;
    back to the stream when it shows again; to the stage when the stream fails, and from "Erneut
    versuchen" to the stage until the stream plays. A stream attached anew (the ad-break switch, the
    shield, a quality) keeps it, as Chromium does. Focus elsewhere – the bar, a banner, the chat – is
    never moved.
  - Lurk's bar at the top right, 14 px in: a translucent dark capsule with quality (the system's
    own menu, as on macOS: "Automatisch", every variant of the stream as its master lists them, and
    "Nur Audio" last; a stream starts in the preferred quality of the settings, read at its start as
    on macOS – the variant itself, matched by bandwidth – and the bar then names that level, "480p"
    alone; "Automatisch" adds the level that plays, "Automatisch · 720p60", where macOS says only
    "Auto". A choice here holds for this stream only. During the ad-break switch the bar keeps the
    stream's own quality, as on macOS; a choice made then is kept and applies when the stream
    returns, and the other channel stays – unlike macOS, whose choice restarts the switch: A's
    stream shows its ad for a moment, then the switch moves to the other channel again. Lurk spares
    that back and forth), the chat switch (live), the ad blocker's shield, "…" (Link kopieren, Auf
    twitch.tv öffnen; live also "Bei Werbepausen Kanal wechseln" with a check mark, at once) and
    fullscreen. It shows on mouse movement or a key pressed in the stage and hides 2.5 s later (0.8 s
    after the pointer leaves), never while one of its menus or the shield's popover is open, and
    never while keyboard focus is in the stage: keyboard focus keeps the bar open – on the bar, a
    banner, the video or its own controls, which stay as long as they have it, too –, and so does
    Tab pressed in the stage. In the video's own controls, whose keys never reach the page, the main
    process passes Tab on (Tab alone: Shift+Tab leads away from the bar, which comes after the
    video); so Tab reaches the bar from them, also after a mouse click into them. When Chromium
    hides those controls while the video plays (3 s after the mouse stops), it takes their focus to
    the page's body (measured on macOS); the next Tab goes on from the video, and the bar shows for
    it. A mouse click in the stage lets the bar hide again – not one in the video's own controls
    while they already have the focus, of which the page sees nothing. The one Tab the bar can still
    miss: the first after a mouse click on the controls' last one, once the bar has hidden – the
    page hears it only while Chromium may already be moving the focus on. Unlike macOS, where the
    bar shows on hover only and only Full Keyboard Access reaches it while it shows.
  - "Nur Audio" (part 9a; from the bar, or from the start as the preferred quality) plays the
    stream's audio-only playlist – hls.js leaves it out of a master's levels, so Lurk hands it the
    playlist itself – and the bar says "Nur Audio". The stage stays black under the bar and the
    video's own controls, as on macOS, where AVKit shows no picture for sound alone. The shield's
    switch, a new start after a failure and the end of a hidden break keep it. The second source and
    the ad-break switch's channels play the picture meanwhile, as on macOS: the second source as it
    plays for "Automatisch" (macOS plays its tallest variant there, for both: the one variant its
    background read opened, where Lurk hands hls.js the second source's master as it does the
    first's, so "Automatisch" keeps adapting to the connection there too), the switch's channels in
    720p. Chosen while the stream plays from its second source, it goes back to the first source,
    as on macOS, without a toast and without counting a break: at once when the first source's live
    edge has 8 s of content again (the rule for switching sources), which is the usual case; while
    the first source is still in the break the second source was avoiding, the picture plays on
    until that break is over, and then the sound alone – macOS goes back at once and opens the
    second source anew, so that break shows for a moment until it is hidden. Chosen while the
    ad-break switch shows another channel, the stream returns to its first source, with sound alone;
    so it does when the switch begins while the picture still waits for that break to end (the
    second source reached a break of its own): the switch returns once the first source is clear,
    straight to the sound alone, without the second source's picture in between. A stream without
    an audio-only variant plays automatically, as on macOS.
  - Fullscreen is the cinema layout: no sidebar, no title-bar row, no info strip; the channel badge
    top left while the bar shows (also beside an offline channel; its ring for every live channel,
    as on macOS). During the ad-break switch it names the channel in the picture with that
    channel's own title, and follows it when the switch's minute-by-minute look at the subscribed
    channels brings a new one – unlike macOS, which keeps A's title under B's name. Escape leaves
    it, also from the video's own controls (their keys never reach the page; the main process passes
    Escape on) – a desktop addition: the macOS app has no Escape of its own. Escape that closes the
    video's own "⋮" menu leaves fullscreen with it: the page cannot tell that menu from the rest of
    the video's controls.
  - While ads are skipped (part 7b): a popular clip of the channel (with the player's own controls;
    volume and mute are the stream's; no taller than the preferred quality – up to 1080p for
    "Automatisch" and "Quelle", 360p for "Nur Audio" –, read for each clip as on macOS, so a change
    applies from the next clip), or the preview image dimmed with a spinner, and the banner
    "Vorab-Werbung wird übersprungen" / "Werbung ausgeblendet" bottom left (16 px in, 74 px up) with
    what plays meanwhile and the time left. A mid-roll is hidden from the moment playback reaches
    it; the stream then continues at the live edge. Meanwhile the stream stays paused whatever starts
    it – a key on its controls, the picture-in-picture window, the system's media keys – and is out
    of the Tab order and the accessibility tree (`inert`) under the clip or the preview; on macOS
    the stream is removed meanwhile, so nothing can resume it either. Keyboard focus on the stream
    when the break begins goes to the clip or the stage (see "By keyboard"): Chromium would leave it
    on the `inert` stream, whose keys would still reach it.
  - The second source (part 7b): a second Twitch session of the channel, read in the height of the
    chosen quality, also after a choice in the bar (for "Automatisch" and "Nur Audio" the tallest,
    as on macOS); when it is ad-free while the first shows ads, the stream continues from it, with
    the toast "Werbepause umgangen – derselbe Stream läuft aus einer zweiten Quelle weiter" (bottom
    centre, 74 px up).
  - When playback fails (part 9a, `shared/playbackFailure.ts`): a playlist or segment without an
    answer is asked again like one with a server error (hls.js would give up on it at once); a fatal
    network failure is started again twice in 30 s (after 1 s, then 3 s), a media failure recovered
    twice in 10 s (the second time with the other audio codec). That takes a new media source, as do some
    failures hls.js recovers from by itself, and with it the browser pauses the video. What played goes on
    where it was, or up to 2 s before – also a muted stream once its hidden window is back, which hls.js alone
    would leave paused. What is left runs the macOS app's ladder: a break at the first source's live edge
    (blocker on, no other channel shown) is hidden, as if playback had reached it, and the stream plays anew
    when it is over; on the second source, back to the first, silently; while the filter prunes, the filter
    counts as failed – what plays starts again unfiltered (the macOS app's blockerFailed), and stays so
    for this channel across "Erneut versuchen" and the shield's switch, while hiding and the second source
    go on; the error toast „Werbeblocker konnte diesen Stream nicht filtern – er läuft ungefiltert.“ says so
    (bottom centre like the second source's, the warning symbol in `--warning`, 7 s, once per player and
    channel, not in the blocker's log – as on macOS; on the stage, not among the window's notices); on
    another channel of the ad-break switch, back to the
    stream; otherwise the error screen. For a stream that is over, a new start instead of all this (see
    below) – not when only the second source's session has ended and the first can still be read and goes
    on: then back to the first. At most four new starts after failures in 60 s, then the
    error screen. A filtered playlist with nothing but ads (a fresh filter at a break) is asked
    again every 1.5 s for up to 12 s before hls.js gets it, as the macOS app's gateway waits. A live
    playlist whose last segment does not change for 30 s while the picture should move counts as a
    failure – AVPlayer's rule, which hls.js lacks (it would wait for ever); measured on Twitch's
    playlist as sent, so a break the filter removes never trips it, and not while paused (save until the
    first picture of a new attach, see below), ended or after the window was throttled. It counts while a
    break is hidden, too, or a stream lost there would stay hidden for ever: hls.js asks on, and its fatal
    errors come too far apart to use up the two restarts. Unlike
    macOS: AVPlayer gives up after about 1.5 × the target duration, about 9 s on Twitch (its playlists
    declare 6 s), and Lurk waits 30 s – hls.js plays on from its buffer meanwhile, and a short hiccup at
    Twitch should not end in a failure, which while the filter prunes would blame the filter; the second
    source is dropped before a break is hidden after a failure, and opens again only with a new choice in
    the bar or the shield (the macOS app can switch back to it and loop); a break hidden after a failure
    ends in the error
    screen (the title and "Erneut versuchen") once its first source, read on, can no longer be read
    for 10 s or gets no new segment for 30 s (the stall rule by its reads alone, as hls.js has
    stopped; the macOS app stays hidden for ever); a channel of the switch that failed is left out
    for the rest of that break (the macOS app may pick it again), and while another channel shows,
    its failure never blames the second source.
  - No endless spinner (E33): a stream or a video that gets nothing to play for 45 s has failed, too,
    and goes the same way (a video, which has no ladder, straight to the error screen): no playlist
    since it was attached, or segments that were asked for and have not come – counted from the first of
    them, whether they fail, get no answer or one that never ends –, once the picture has stood for 20 s
    as well. hls.js would go on asking for ever: it leaves a failing live segment out and takes the
    next, it breaks off an answer that does not end and asks anew at the live edge, and its fatal errors
    come too far apart to use up the two restarts. Only segments that were asked for count, never the
    time without one: after a pause a full buffer plays for more than a minute before the next is asked
    for, and none is asked for in a break the filter removes, in a window that was never shown or once a
    stream that is over has been loaded to its end – nothing is wrong there, and an error screen would be
    worse than a spinner. The time counts anew after a pause, a hidden break, a break the filter removes
    (the last segment before it may never have come), sleep, a seek in a video and a quality chosen by hand,
    and only once less than 25 s are left to play: when such a choice finds minutes loaded, hls.js drops the
    segment on its way and asks for the next one much later. 45 s, because near the live edge hls.js gets
    over one bad segment or one quality's missing playlist by itself after 32 to 34 s. The 20 s, because
    after a pause the picture runs far behind the live edge with up to 100 s loaded: hls.js then gives up an
    answer that never ends only when all of that has played, and plays on up to 6 s later (both measured
    2026-12-24 with hls.js 1.7.4).
  - A slow line is no failure (E36): a video's segments hold ten seconds, 10 MB in 1080p, and may take
    minutes. For a video the 45 s therefore count the time a segment loads only once it has failed, and
    then no more than 30 s of it. The main process, which loads them for the page, gives one up when 30 s
    bring less than 300 kB (10 kB/s, a third of what 160p needs), no longer after 30 s in all; a video
    whose segments get no answer shows the error after 60 to 80 s, when the second one is given up, and
    after up to about two minutes when each brings a part and then stops, later when a quality chosen by
    hand is too much for the line (up to about seven minutes for 1080p at 60 kB/s: twice the time the
    part takes, each time up to a minute until it is given up). One alone is no failure, however long it had
    been coming before the line had a gap. hls.js learns how long a segment loaded – told that all of it was
    waiting, it took every line for fast and asked for 1080p at 250 kB/s –, and once a second how much of
    it has come: without that it gave up segments that were nearly there, at 14 to 16 Mbit/s the first one
    in 1080p. What it gives up for a lower quality ends in the main process as well, so that it takes
    nothing of the line. On a steady line "Automatisch" then plays from about 40 kB/s on without a stop
    (measured with 50 ms until the first byte and segments of one size: when their sizes vary it may stand
    for a few seconds, and when the first byte takes long 1080p comes later or needs a faster line, as
    that time counts as loading), and a chosen quality that is too much for the line comes piece by piece.
    Whoever then goes back to a lower one does not wait for the piece on its way: Lurk ends it, where
    hls.js would load it to its end unless more than the segment that plays is loaded. Live streams keep
    the plain 45 s: their segments hold two seconds, and one that takes so long comes when the live edge
    has moved on (measured 2026-12-25 with hls.js 1.7.4 in fake time, 30 kB/s to 6 MB/s).
  - A segment that hls.js broke off is not loading: some of Twitch's videos have an init segment for each
    quality, and when that of a quality the viewer has left fails, or comes only then, hls.js ends whatever
    is loading by now. It asks for that again only once the loader tells it of the end, as its own does;
    Lurk's does so, too, and the video plays on. Before the first segment of a video has come hls.js asks
    for nothing more even so; what it broke off then counts as missing, and the error comes after 45 s.
  - A video starts where it is to start, also when its first segment fails: hls.js takes the video of a
    broadcast that still runs for a live stream and would then go to its end, so Lurk writes the start into
    its playlist (EXT-X-START).
  - A video goes on where the viewer is (E38), whatever starts hls.js again – a lower quality chosen, a
    network restart, "Nur Audio" and back, the ad blocker's switch, "Erneut versuchen": Lurk notes the place
    and names it. By itself hls.js begins at 0 before the first picture, and goes back to where the picture had
    played before as long as the place of a seek back has not come: on a slow line it first loaded a segment
    nobody waited for. "Erneut versuchen" asks the player that failed, as the library remembers only what has
    played, not a place that never came. The beginning of a running broadcast's video is a step of its own: by
    its segments' own times it lies some ms after 0, and for a place before it hls.js loads the end; Lurk moves
    such a seek to it. So is the end: told to start at the playlist's end or after it, hls.js begins at 0, and a
    video is some ms longer than its playlist says. In its last second, ended or not, a video therefore starts
    again one second before its end – and stands there if the viewer had paused it (see below).
  - A fault at Twitch moves nobody (E39), save for the two cases below. Of a live stream hls.js leaves out a
    segment it has asked for often enough, then each of the next at its first failure. For a live stream
    that is right: the live edge moves on. In the video of a broadcast that still runs 40 s of 503 took the
    viewer hours ahead, to the end. While hls.js deals with a segment that failed, such a video therefore
    counts as finished: hls.js asks for the segment again and gives up, Lurk starts it again in place, and
    what lasts ends in the error screen (E33).
  - A segment that Twitch no longer has (4xx) gets no restart, as none would bring it. In the video of a
    broadcast that still runs it is left out once hls.js has asked for it for about 15 s, and costs its ten
    seconds: an error screen would come over a video that can go on (E36). When the next one is missing as
    well, more is wrong than one segment, and the error comes: in a video that plays 45 to 55 s after the
    first failure, in 1080p shortly before the picture runs out; later when Twitch takes its time to answer
    (80 s with 2 s for each answer) or when a low quality chosen by hand has loaded far ahead (about ten
    minutes). In lower qualities more is left to play (720p on "Automatisch": the error after 56 s, with 81 s
    loaded). Known and left as they were: a single such segment ends any other video, on "Automatisch" after
    15 to 25 s and with about half a minute still to play in 1080p, almost two minutes in 720p; in a lower
    quality chosen by hand later (720p: a minute and a half, 360p: nine minutes) and with under a minute left,
    as hls.js then drops the choice and plays off what it had loaded ahead. "Erneut versuchen" runs into the
    segment again. And segments that come but cannot be read are still left out one after the other in a running
    broadcast's video, which then may jump far (on a fast line 6 s of them skipped more than an hour). All
    seen 2026-12-29 with hls.js 1.7.4, in fake time but for the last.
  - A muted live stream nobody can see pauses (`shared/unseenStream.ts`), a deliberate deviation: in the
    macOS app's code nothing pauses it, so it stays live and counts watch time. While a window is hidden,
    minimised or covered, Chromium pauses a video without sound, and again at once whatever starts it; once
    the window is back, it plays on from the old place, minutes behind the chat beside it (measured on
    macOS). Lurk leaves the pause, because playing on would take about a third of a processor core at 720p60
    (29 to 40 %, paused 1.5 %) and keep the display awake behind a minimised window (measured on macOS), and
    goes on at the live edge at the return.
    - Meanwhile no watch time counts, and no ad break is looked for: none is hidden, avoided or counted,
      and the ad-break switch neither comes nor goes. Only a break that was hidden before is still judged,
      each time a playlist of the channel is read: it ends, or the second source or another channel takes
      over, and what plays then pauses, too. (Once the stream has ended and there is no second source, none
      is read any more: its end can show up to a minute late.) Chat, raids and the playlists go on. At the
      return a break at the live edge is hidden or avoided at once. The time for a failure (30, 45 and 20 s,
      see above) does not run meanwhile and begins anew at the return.
    - Only what Chromium itself paused catches up. The viewer's own pause keeps its place, whether it came
      before or meanwhile (a media key), and so does a video. With sound, with the volume at 0 and in
      picture-in-picture the stream plays on unseen (measured on macOS), ad breaks are looked for as in a
      window that can be seen – also each time a playlist is read, as Chromium runs the timers of a page
      without sound once a minute –, and nothing jumps; a pause there is the viewer's own (see below). Less than
      2 s behind, it stays where it is. Whoever was behind on purpose and still played, as some time after a
      pause, is at the live edge after the return, too: also after a few seconds.
    - Under Playwright a page always counts as visible. The tour imitates the window, the pause and the start
      after it; that they come as described needs a look by hand, with the display on (with it off, a hidden
      window counts as visible too). Windows and Linux are not checked.
  - What the viewer has paused stays paused until the viewer plays it on (`shared/viewerPause.ts`), a
    deliberate deviation: the macOS app plays on after every switch and every hidden break. It is the viewer's
    pause whichever way it came (the video's controls, a key, a media key, the picture-in-picture window), and
    never Lurk's own for a hidden break, Chromium's in a window nobody can see, the browser's with a new media
    source, or the end of a video. Whoever opens a stream or video wants it to play; so do "Bei B bleiben",
    "Zurück", "Erneut versuchen" and a raid that is followed.
    - Meanwhile an ad break changes nothing on screen: no second source, no other channel, no hiding, no way
      back from any of them, and no break is announced or counted; only the end that a banner names is kept up
      to date. The ad segments that the filter takes out of the playlists still count, in the totals and in the
      blocker's log, as they really were removed.
    - When the viewer plays on, what is loaded before a break plays first; a break that still runs when the
      picture reaches it is avoided or hidden then, and one that is over by then leaves no trace, as the filter
      has taken it out. Lurk keeps in mind when the break began: the playlist reaches back 30 s only.
    - Where nothing is filtered – the ad blocker is off and the ad-break switch on, or the filter has failed –,
      a break that is over at the live edge before the picture reaches it plays in full, for a viewer who had
      paused as for anyone further behind than the break is long. So a break that runs when the viewer plays on
      is avoided or hidden at once there, at the price of what is loaded before it, unless Twitch has said that
      it lasts until the picture is there.
    - Where the stream or video has to be attached anew – after a failure, or because the viewer switches the
      ad blocker or the ad-break switch off or chooses "Nur Audio" –, it loads, shows its first picture and
      stands there, a video at its place (E38), and the spinner goes. Until that picture is there the time for a
      failure runs as if it played: the failure order goes on, and in the end the error shows. In a break that
      has pushed everything else out of the playlist the filter leaves no picture to show: there the spinner
      goes after about 15 s, and the stage stays dark until the viewer plays on or the break is over. A break it
      failed in stays unsaid until the viewer plays, in a window that can be seen. A new start after the
      stream's end (see below) stays paused as well, and waits out a pre-roll without a word.
    - A pause during a hidden break is not the viewer's, as nothing plays then: the stream goes on after it.
  - Info strip: avatar 42, title 15 semibold, channel and category as links, viewers and "live
    seit" (VODs: length, date, views); the avatar's ring follows the stream. Names and numbers stand in one line,
    as on macOS. Where it is too short, they give way in this order, each with "…": what follows the number (the
    uptime; a video's date and views), the category, the channel's name, and last the number of viewers (a
    video's length). A name keeps 3ch, about a letter and the "…", wide enough to be clicked. Only the smallest
    windows with the chat shown have too little room for that beside a wide sidebar: at 980 px, six digits are whole up
    to a sidebar of about 290 px (277 to 330 by font, language and button; beside the widest from a window of about
    1040 px on), and from about 325 px on only their "…", a part of it or nothing is left. Measured in Chromium 156 on
    macOS in 16 fonts, not in a running Lurk, nor on Windows or Linux.
  - While a stream plays, title, category, viewers and uptime are asked again every 60 s, as on macOS, without
    restarting the stream; a failed answer changes nothing and shows nothing. Offline: avatar 80, "ist gerade
    offline", "Vergangene Übertragungen ansehen" – also for a live channel whose playlist Twitch no
    longer has (404: the stream ended since the channel was asked), as on macOS. A stream that ended while
    it was on plays to its end, and the last picture stands. When its last segments can no longer be loaded,
    as after a window nobody could see for long, Lurk, unlike macOS, starts anew by itself: it asks Twitch
    for the channel and plays the broadcast that is on now, or shows this panel. So it does when the stream
    ended in an ad break that is hidden, once the end Twitch announced for the break has passed (at once
    without one) and unless its other source goes on; a channel the ad-break switch shows plays on until
    "Zurück". It does so once for each broadcast; if that one is over again, the error screen leaves the
    next try to the viewer. Failures: the shared empty state, „Der Stream ließ sich nicht laden“ with
    "Erneut versuchen"; under the title
    what Twitch answered, in the macOS app's words: „Dieser Inhalt ist nur für Abonnenten oder in
    deiner Region nicht verfügbar.“ (403), „Twitch antwortete mit HTTP 500.“ (another status),
    „Twitch meldet: …“ (Twitch's own message), „Unerwartete Antwort von Twitch.“ (an answer Lurk
    cannot read), „Diesen Kanal oder dieses Video gibt es nicht (mehr).“ (none, or no session for
    it); a request without any answer (no connection, a timeout) says „Twitch hat nicht geantwortet.
    Prüfe die Internetverbindung und versuche es noch einmal.“, as every list does. The main process
    and the engine report these as data, the page words them. Unlike macOS, which shows the message
    alone under a yellow triangle: the title stays above it; „Diesen Kanal oder dieses Video gibt es
    nicht (mehr).“ stands for the macOS app's „Nicht gefunden.“ (Lurk's player has said it since
    stage 1, and it says what was not found); no answer is worded as Lurk's lists word it, saying
    what to do, where the macOS app shows the system's message; and a failure of the picture itself
    names no cause, only the title and "Erneut versuchen" (the macOS app shows AVPlayer's message,
    or „Der Stream konnte nicht abgespielt werden.“, which says what the title says; hls.js's error
    names mean nothing to a person).
- **Chat** (part 4): 340 px beside the player for every live channel – also while it loads, beside
  an offline channel, on failure and in fullscreen; never beside a video (as on macOS: the chat,
  its bar button and "Bei Werbepausen Kanal wechseln" follow the target, not the stream, and stay
  when a refresh says the stream ended). On `--surface` with a hairline on its left. Header
  "Chat", `#login` in `--text-tertiary` and the `--online` dot; during the ad-break switch a
  caption line in `--text-secondary` under it, „Chat von A – im Bild gerade B“ (it wraps; the
  hairline runs below both, as on macOS). Rows 13 px with the name bold in the user's colour
  (lifted on dark, darkened on light); system lines (Twitch's notices and Lurk's own) italic in
  `--text-secondary`; emotes of Twitch, BTTV, 7TV and FFZ as 24 px images 7 px below the baseline,
  their name until loaded, still without animation or with reduced motion; paused while the
  pointer is over it or keyboard focus is in it (not after a mouse click), and the pill says which;
  footer "Nur lesen · anonym, ohne Konto". The bar's chat button and "Wiedergabe → Chat anzeigen"
  (⇧⌘K) switch it.
  - The ad blocker: before every connect the chat asks the blocker (while it is on: the built-in
    list and the own filters), as on macOS. When a rule matches, the chat stops: the line
    „Chat-Verbindung vom Werbeblocker gesperrt (‹rule›)“, no status in the header, no retry – also
    not when the filters change or the blocker is switched off; each blocked attempt is counted and
    logged once. The header shows no status after any blocked attempt – unlike macOS, which keeps
    its „Verbinde …“ spinner when a reconnect is blocked (and shows none only on a first connect).
    It asks again when the chat is opened anew: a new player or the player back on top, as on
    macOS, and – unlike macOS – the chat switched off and on, or the setting „Emotes von BTTV, 7TV
    und FFZ anzeigen (Twitch)“ changed (both connect the chat anew). After a dropped connection it
    tries again after 2, 4, 8, 16, then every 30 s (macOS: every 3 s).
- **Banners** bottom left (16 px in, 74 px up), 10 apart, top to bottom as on macOS: ads skipped,
  raid, the ad-break switch. The raid and the switch banner share `.action-banner` (the banner look
  with buttons).
- **Raid banner**: the group symbol in accent, the target's avatar, "Hierbleiben" and the prominent
  "Jetzt mitgehen" (`.button-primary`: accent fill, white label).
  - Raids are watched from the moment the stream plays until the player leaves the channel, as on
    macOS: not beside an offline channel; "Erneut versuchen" and the minute's refresh keep it,
    whatever the refresh says about the stream (a raid ends the stream, and its start must still
    arrive).
  - The connection is watched, as on macOS, and shows nothing: without any sign of life for
    3 × Twitch's keepalive (45 s by default) Lurk connects again – after sleep too, at the next
    look (every 10 s); after a failure it waits 2, 4, 8, 16, 32, then 60 s; when Twitch asks, it
    connects again at once. A refused subscription is asked again twice, 5 s apart; after the third
    refusal the connection stays without one until it is next replaced.
  - Unlike macOS, whose filter never sees this connection, the ad blocker is asked before every
    connect, as for the chat: when a rule matches, raids stop for this player without a word; the
    blocked attempt is counted and logged once.
- **The ad-break switch** (part 7c, live only): during a break Lurk shows the subscribed channel
  watched longest that is ad-free live right now (three are read in the background) and comes back
  once the channel's last 20 s are ad-free. Each channel is read, and shows, in the preferred
  quality as it was when Lurk first read it – 720p for "Automatisch" and "Nur Audio" –, never in the
  one chosen in the bar (as on macOS). Order at a break: the second source, then the switch,
  then hiding; none of them while the viewer has paused what plays (see the player). The banner:
  `ArrowLeftRight` 18 in accent, "Werbepause bei A – du siehst solange B" (13 semibold), "Automatisch
  zurück in ca. 23 s" (12, secondary), "Zurück" (back at once; Lurk then does not switch again in that
  break – unlike macOS, which switches again) and the prominent
  "Bei B bleiben" (B opens in the player). With no clear channel and nothing skipped: `Megaphone`,
  "Werbepause bei A", "Kein Abo-Kanal ist gerade werbefrei live · noch ca. 23 s", no buttons. Info
  strip, chat and history stay A's (the chat says so in its note); only the picture and the cinema
  badge change. The shield's switch keeps B: B plays again, with or without the filter, and the
  banner and the chat's note stay (as on macOS). The blocker's log names the channel whose
  playlist the filter pruned – B while it shows, as on macOS.
- **Watch time** (`shared/watchTime.ts`): 5 s for every 5 s the picture actually plays (the channel on
  screen; never a clip, a hidden break, a pause, a stall, a jump or a preview), live and videos; kept in
  library.json.
  - It follows the picture's own clock, as on macOS, neither a timer nor the time of day. So it counts just
    the same with the volume at 0, with "Nur Audio", in picture-in-picture and in a window nobody can see:
    Chromium runs the timers of a hidden page without sound only once a minute, but goes on reporting the
    picture's place about four times a second (measured on macOS with the picture; that "Nur Audio" does the
    same in a hidden window is inferred, and Windows and Linux are not checked). A muted live stream is
    another matter: it pauses while nobody can see the window (see the player), and nothing counts. At
    double speed the 5 s are the stream's, as on macOS.
  - Whenever the channel on screen changes, a break is hidden, the stream is attached anew, or the player or
    Lurk is closed, less than 5 s are lost: what was counted since the last full 5 s belongs to no channel.
    (On macOS the next 5 s go to the channel on screen at their end.)
  - It counts with "Wiedergabeverlauf speichern" off as well, as on macOS. library.json then still says how
    long which channel was watched, by its number at Twitch, until "Sehzeit zurücksetzen …".
  - Under Playwright a page always counts as visible, so no tour can hide the window; the tour slows the
    page's timers down instead.
- **Settings "Wiedergabe"**: sections "Video", "Entdecken & Kategorien" (language, live preview), "Raids",
  "Chat" and "Mitteilungen", as on macOS – whose "Anbieter" section before "Video" arrives with Kick
  and YouTube. Switches: label left, switch right, note below. An off switch has an edge in
  `--text-tertiary`, so its track stands out from the group.
  - "Video": "Bevorzugte Qualität" as a `PickerRow` with the macOS app's choices and raw values
    (Automatisch, Quelle (beste Qualität), 1080p, 720p, 480p, 360p, 160p, Nur Audio; default
    Automatisch) – a fixed height plays the best variant no taller, else the smallest; "Nur Audio"
    plays the stream's sound alone (see the player). Then the switch "Niedrige Latenz bei
    Live-Streams" (on): Twitch's `fast_bread` for the player's own live session; the second source,
    the ad-break switch's channels and the tile previews always ask for low latency, and the
    player's buffering stays as it is (as on macOS). Both apply from the next stream. Its note is
    only the first sentence of the macOS caption („Weniger Verzögerung zum Streamer, puffert bei
    schwacher Verbindung aber eher.“) – the sentence about Kick and YouTube follows with them.
  - "Entdecken & Kategorien": "Sprache der Streams" as a `PickerRow` (part 9b; "Alle Sprachen" and
    twelve languages), the same choice as "Sprache" in the headers of Entdecken and a category: changed
    in one place, the others follow at once, and the open list loads anew. It changes which streams Lurk
    asks Twitch for on Entdecken (every content type, with a tag as well) and on a category's page. It
    changes neither the categories' list, the search, the subscriptions nor the player, and not the
    language of Lurk itself. (In the macOS app it also chooses clips, schedules, recommendations and
    YouTube's topics; they take it when they arrive here.)
- **List pages** (part 5a: Entdecken, Kategorien, a category, the search's "Alle Ergebnisse"):
  - Header controls: sort and language as a name with a button that opens a system menu (the
    macOS menu picker: "⇅ Sortierung [Viele Zuschauer ⌃⌄]"), then refresh. Filters are kept in
    settings.json; the language is shared by Entdecken, every category and the settings ("Sprache der
    Streams").
  - Filter bar under the header: the content type as a segmented radio group on the left (not on a
    category's page), the tag search on the right (`TagSearchField`: a combobox like the sidebar
    search, 236 px, suggestions after 250 ms, at most eight, the first one marked); what is chosen
    becomes a capsule in `--accent-selected` with × and ends the context line ("… · #Deutsch"). One at
    a time; it stays with another sort, language or content type and while other pages cover this one,
    and is gone with the page, as on macOS. The macOS app's field is 210 px wide; here that cut the
    example "Shooter" in both languages, and 236 px hold it whole, also in a font as wide as Verdana
    (measured on macOS). Where the bar is too narrow for both, the field or the capsule gives way.
    The macOS app shows the field only while Twitch is the chosen provider; Lurk has no other yet.
    - The field and the capsule take each other's place. When a tag is chosen or removed without the
      mouse, the focus goes along: to the capsule's ×, and back to the field. The Return that chose it
      does not remove it again while it is still held.
    - **Entdecken and a category's page** (there since part 9b): the tags streamers give. Twitch
      suggests them, and any text can be one, up to 50 characters. The limit is Lurk's own, the macOS
      app has none: the main process passes on no longer text from the interface, so the field takes
      no more. On a category's page the viewers in the context line stay the whole category's.
    - **Kategorien** (part 9b): the genres of the 100 most watched categories, as Twitch names them in
      the interface language, without IRL and Creative, which are content types. The list then holds
      the genre's categories, also those beyond the 100; with "E-Sport" all of the genre's, as Twitch
      does not say which are played as esports (as on macOS). An unknown genre is refused with the
      system's beep, and the text stays. The genre called exactly like the text is the first
      suggestion, the others follow by name – deliberately not as on macOS, where "Shooter", the
      field's own example, with Return chooses "Egoshooter" once the suggestions are there. When
      Twitch did not answer for the genres, Lurk asks again after every further list, also after
      "Aktualisieren", so that a refresh is enough to make the search work; the macOS app waits for
      another filter. For screen readers and in the tooltip the field, its list and the × are called
      after what works there: "Genre-Filter", "Genre-Vorschläge", "Genre-Filter „Shooter“ entfernen",
      elsewhere "Tag-Filter" and so on. In the macOS app the × says "Tag-Filter entfernen" there too.
  - Twitch is asked in the interface language (part 9b): some categories have a German name there
    ("Kunst", "Musik"), shown wherever a category is named, as on macOS.
  - Stream grid: columns from 270 px, 14 px apart, rows 22 px apart. Category grid: from 140 px,
    rows 20 px apart. Channels in the search: from 300 px, 10 / 4 px apart.
  - Stream tile (a button, no card frame): 16 : 9 picture, radius 10; under the pointer the picture
    scales to 1.03, a shadow appears and a play symbol in a dark 46 px circle. LIVE badge top left
    (`--live`, white 10 px heavy, radius 4); viewers (person icon) bottom left and uptime bottom
    right as dark pills (white 10 px semibold, tabular, radius 5), 8 px from the edges. Below:
    avatar 32, title 13 px semibold on two lines (space kept), channel 12 px secondary, category
    12 px tertiary. Tooltip: the title. Right click: system menu "Ansehen", "Kanal öffnen",
    "Kategorie „…“ öffnen", "Link kopieren", "Auf twitch.tv öffnen".
  - Category tile: 3 : 4 box art with the same lift (no play symbol), name 13 px semibold on one
    line, viewers 12 px secondary. A category's page puts its box art (84 px, radius 8) beside the
    header.
  - Channel row: avatar 42 (red ring while live), name 13 px semibold with LIVE, the live line or
    followers 12 px secondary; padding 8, `--field-fill` under the pointer. A click plays a live
    channel and opens an offline one's page.
  - Loading: a spinner in a 240 px area; failure: the empty state "Laden fehlgeschlagen" with
    "Erneut versuchen"; empty: "Niemand live" / "Keine Kategorie passt zu dieser Auswahl.".
  - "Alle Ergebnisse" (part 9b): its channels are the one called exactly like the term, first, and all
    own subscriptions whose name holds it, live ones first, then by followers – so the page never shows
    fewer than the suggestions it came from. The subscriptions are there before Twitch answers and when it
    does not, below the spinner or the failure, and follow the live status while the page is open. The
    numbers count what the page shows. (The macOS app lists Twitch's answer alone.) When no channel shown
    has the name, "Kein Kanal heißt genau „…“. Gib den Namen so ein, wie er in der Adresse
    twitch.tv/name steht." stands above them, secondary, and not when Twitch owes the answer.
  - "Alle Ergebnisse" when Twitch answers only for the channel or only the categories (part 9b): what is
    missing says so in its place, under its section's title, in the failure view, as the channel page's
    videos do, and the rest stays. It has no number, neither there nor in the header; the channels have
    one only when subscriptions are shown. "Erneut versuchen" asks for both again. When Twitch answered
    neither, one failure view stands for both, with "Prüfe die Internetverbindung …" when nothing came –
    also for a term that is asked for the categories alone. Before the first answer the header counts
    only the subscriptions shown; the macOS app says "0 Kanäle · 0 Kategorien" while it searches.
    Twitch's own message is not shown, as on every list page. Deliberately not as in the macOS app:
    asking several providers, it puts one line with Twitch's English message above the results; missing
    categories it does not mention.
  - Live preview: after 0.65 s on a stream tile it plays the stream muted in a small variant
    (360p or the next above) under the badges and fades in once frames arrive; one at a time,
    stopped by leaving the tile or any page change. Off with the setting or reduced motion.
  - Going back shows the page as it was: the pages of the stack stay mounted, hidden; a player
    another page covers stops.
  - A failed refresh keeps the list, with the failure and "Erneut versuchen" above it until a load
    succeeds.
- **Channel page** (part 5b): avatar 84 (red ring while live) beside the shared page header
  (name, "… Follower · live", the description in up to 3 lines, 620 wide at most) and "Auf
  twitch.tv öffnen". While live a `--surface` card (radius 14 `--radius-banner`, 14 in): the
  picture (440 wide at most) with LIVE, title 17 semibold, the category as a link, viewers and
  uptime, "Jetzt ansehen" (large prominent button); offline the same card with "Offline · zuletzt
  live …". Below "Videos" with a segmented control (Vergangene Übertragungen, Highlights, Uploads)
  and the stream grid of video tiles. ⌘R / Ctrl+R reloads.
- **Video tile:** like the stream tile; the length as a pill bottom right, a progress strip (4 px,
  accent on dark, `--thumb-track`) once a position is remembered; "vor 3 Tagen · … Aufrufe ·
  Kategorie" below the two-line title.
- **History** (part 5b): grouped by day ("Heute", "Gestern", the date) with the count; rows with a
  112 × 63 picture (radius 8; live: the avatar), progress strip, title, "Kanal · Kategorie", LIVE
  (9 px heavy) or a film symbol with the time (11 px); "×" under the pointer or keyboard focus. The
  header has the filter field (200 wide) and the trash button with a system confirmation.
- **Subscriptions** (part 6a, no account): "Abonnieren" with a heart, prominent in the accent;
  "Abonniert" with a filled heart as a plain button (channel page head, the player's info strip); the
  heart alone at the end of a search result row; "Abonnieren / Abo beenden" in the right-click menus. The
  Abos page: live subscriptions as stream tiles, then "Offline" as channel rows (last live first),
  "Import/Export" as a system menu and the refresh button in the header; empty, two ways on ("Streams
  entdecken" and "Von Twitch übernehmen …" – decided 2026-11-24, the Mac has it only in the menu; without
  Lurk's Twitch client "Abos importieren …"); its text names the channel's exact name and its
  twitch.tv link for the field at the top left, where the macOS app sends people to the search that
  Twitch refuses (part 9b). Import and export use the system's file dialogs and tell the result in a
  system message.
- **Sidebar live section:** "Live aus deinen Abos" (caption semibold, tertiary) with at most 20
  rows: avatar 26, name, category, a red dot and the viewers; the row that plays in
  `--accent-selected`. "Abos" carries the number of live subscriptions as a red capsule.
- **Warnings** in a page or a settings tab use `--warning` (orange; readable on canvas and surface), as
  a line with a symbol: `.warning-line`.
- **Notifications** (off by default): "… ist jetzt live", with title and category, when a
  subscribed channel goes live; Lurk asks every two minutes while it runs.
- **Data files** (part 9b; library.json, settings.json, eigene-filter.txt and werbeblocker.json in the
  data folder, read once at the start): what the user collected is not lost because a file cannot be
  used once.
  - Content nobody can make sense of (half a file, an empty one, no JSON): the file is set aside in
    the same folder, byte for byte, as `library-unlesbar-<Unix time>.json`, and Lurk begins without
    it. So does the macOS app with its library; its other files it writes over. Where it can be neither
    renamed nor copied (a full disk, a folder without write permission), it is left alone like one that
    cannot be read.
  - Readable, with single entries Lurk does not know or cannot use (library.json, settings.json), or
    with characters that are no UTF-8 (any of the files, such as own filters saved in Windows-1252):
    the rest stays, and the first write first copies the original to
    `library-sicherung-<Unix time>.json`; without the copy, nothing is written. Deliberately not as on
    macOS, where one broken entry sets the whole library aside: it must not cost all subscriptions.
  - There, but not readable (no permission, in use by another program for longer than 0.1 s, or a link
    whose target is not there, as on a drive that is not mounted): Lurk begins without it and writes
    nothing to it until the next start. A deliberate deviation: the macOS app takes the file for missing
    and writes over it.
  - While library.json is blocked like this, what would be undone at the next start does not claim to
    be done: instead of an import (from a file or from Twitch), "Alle Abos entfernen",
    "Wiedergabeverlauf löschen", "Gemerkte Videopositionen löschen" and "Sehzeit zurücksetzen", a system
    message says why not, and nothing changes. Single changes – subscribing, unsubscribing, removing one
    entry of the history – still work without a word, but only until Lurk quits, as the notice at the
    start has said. The exports still write what this session subscribed to into a file of its own.
  - "Verlauf löschen" (settings tab "Datenschutz" and the page Verlauf) also deletes the copies of
    library.json that Lurk put aside (`library-unlesbar-…`, `library-sicherung-…`): an old history can
    still stand in them, and whoever deletes the history does not want it there. The macOS app leaves
    them. The question says so before, only when there are copies: how many – the one the session's first
    write would still make counts too –, and that subscriptions that are only there are gone as well.
    - library.json is written first, and only when that succeeded the copies go. A system message says
      when it could not be written (then no copy is deleted), or which copy could not be deleted and that
      old history can still stand in it. Where Lurk may write into its folder but not list it, it says
      that old copies may still be there.
    - Only names Lurk itself gives count, and only files directly in the data folder; copies of the other
      data files stay. A link under such a name stays too, as what it leads to is the user's (a broken
      library.json that was a link is set aside as one): the question does not count it, and the system
      message names it like a copy that could not be deleted.
    - It empties Chromium's cache too, and the question says so in one sentence: pieces of streams, clips
      and pictures lie there, with addresses that can name the channel. What is shown again is loaded again,
      and a stream that plays on fills the cache anew.
    - Removing single entries, "Gemerkte Videopositionen löschen", "Sehzeit zurücksetzen" and "Alle Abos
      entfernen …" leave the copies and the cache alone.
  - A write that fails (a full disk, a file locked in the Finder or by another program, no right to write)
    leaves the old file as it was. The newest state stays in memory and is tried again once after 8 s, so
    that a virus scanner or a backup that holds the file for a moment raises no alarm, with the next change
    and when Lurk quits.
    - When the second try fails too, the window says so: which data Lurk cannot save right now, and that the
      latest changes are gone if it also fails when Lurk quits. It is the notice of the start (the warning
      symbol, 7 s, "Im Finder zeigen" for the file), and a deliberate deviation: the macOS app only logs it.
    - Once a session for each file, however often it fails again. When another file follows, the new notice
      names every file that cannot be saved at that moment, as it takes the place of the last one. What
      works again before a window has shown it is not said any more. Only the main window says it: while that
      one is closed, or cannot be seen as far as the system says so (see "The window's notices"), the notice
      waits for it, also with the settings open.
    - An import (from a file or from Twitch), "Alle Abos entfernen …", "Gemerkte Videopositionen löschen",
      "Sehzeit zurücksetzen …", "Statistik und Protokoll zurücksetzen …" and "Auf Standard zurücksetzen …"
      are written at once, and count as done only then. When that fails, the change stays for the session,
      and a system message says that it is not saved yet and when Lurk tries again – in the place of the
      import's result; the import window closes instead of showing "done".
    - While the last save of library.json failed, the actions of this kind in the library first try to save
      once more. When that fails too, a system message says that nothing has changed and what to look for,
      before a file is chosen or a sign-in begins. Not so "Verlauf löschen": it empties the history and the
      cache all the same, and says that the history is not deleted yet.
    - The own filters are not part of this: their tab says at once that nothing was saved, the text stays in
      the field, and Lurk goes on with the old filters. Nor is window.json, which holds nothing to lose.
    - Limitation: a failure that comes only while Lurk quits cannot be shown any more, as the windows are
      gone. What changed since the last save that worked is lost then, and nothing tells the user (only the
      console does, when Lurk was started from a terminal).
    - When Windows shuts down, restarts or logs off, Lurk saves what is pending before its windows go (tested
      as a unit; not checked on Windows by hand).
  - When a file was set aside or cannot be read, the window says so at the start – the macOS app says
    nothing, but a limitation is stated openly here: one notice for all files (an error: the warning
    symbol, 7 s from the moment the window is visible) with which data it is, the file's name when it
    is one, that Lurk begins without it, and whether it was kept under a new name or nothing is saved
    to it until the next start. For the settings it says first that they are back to their defaults and
    to check "Datenschutz": "Wiedergabeverlauf speichern" is on again then. "Im Finder zeigen" ("Im
    Explorer zeigen", "Im Dateimanager zeigen") shows the file – with several the one that matters
    most, those that cannot be read first – and closes the notice.
  - Several files at once can be more than the notice's two lines hold; then its end is cut, and only
    screen readers get the whole text. Measured on macOS, in German: one file always fits, and so does
    every two at 1200 px; at 980 px, the smallest width, some pairs of a file that cannot be read and
    one set aside lose words of the last sentences (the old file was kept under a new name), and most
    texts about three or four files are cut, some of them still at 1200 px. The sentence about the
    settings comes first, so it always shows.
- **Dates** read in numbers, as the macOS app writes them: "vor 1 Tag", not "gestern".
- **Settings "Datenschutz"** (part 5b, a raised hand as its tab symbol): the intro row "Kein Konto, keine Cookies", "Speichern"
  (Wiedergabeverlauf speichern, Position in Videos merken) and "Löschen" (both destructive, off while
  there is nothing to delete). For "Wiedergabeverlauf löschen …" and the page Verlauf's button a copy of
  library.json that Lurk put aside is something to delete, too: both are on with an empty history then
  (see "Data files"). What lies only in Chromium's cache does not count: with an empty history and no such copy
  both stay off, although pictures and pieces of streams can lie there – with "Wiedergabeverlauf speichern" off until
  Lurk quits, after the entries were removed one by one, or after a stream played on.
  - With "Wiedergabeverlauf speichern" off, nothing of what was watched stays in Chromium's cache: Lurk empties the
    whole cache when the setting is turned off and whenever it quits while it is off. A stream that plays goes on, and
    its pieces lie there until then. The macOS app only stops recording; its picture cache stays.
  - It is emptied too when the setting is turned on again, as what was watched meanwhile would stay otherwise. From
    then on only "Verlauf löschen" empties it.
  - Quitting waits for it for 3 s at most, no longer than for the end of a sign-in at Twitch, and both run at the same
    time. What is left goes at the next start, if the setting is still off then; so does everything when Lurk crashed
    or Windows shut down, restarted or logged off. Until then it lies on the disk. The start does not wait for it.
- **Menus in pages** are the system's own (opened by the main process at the button), like the
  macOS app's.
- **"Von Twitch übernehmen"** (part 6b; first in the Abos page's "Import/Export" and on the
  empty Abos page while Lurk's Twitch client id is set): its own window, 480 × 460, not resizable, the system's title bar. On
  top the `Intro` on `--surface` (padding 16, a `--hairline-soft` line below); below it, centred
  like the player's stage message, one phase at a time: preparing and reading (large spinner and a
  line), the code (`EmptyState` with the code in the monospaced font at 28 px bold, "Twitch im
  Browser öffnen" and "Code kopieren", a waiting line in caption tertiary), the question "Follows
  von @… übernehmen?" (Übernehmen / Abbrechen), done ("Fertig") and failed ("Erneut versuchen").
  Return is the default action of the question and of done. Once the browser step is done, the
  window comes to the front with the question (or the refusal, or a failure while reading; not an
  expired code); where the system refuses the focus, the taskbar button flashes or the Dock icon
  bounces once. The sign-in runs in the user's
  browser (device code) – unlike the macOS app, which embeds twitch.tv's login.
- **"Lizenzen …"** (part 9c): its own window, 600 × 560, so that 80 columns of the texts stand in one line; not
  resizable, the system's title bar, one at a time. The head is the import window's: the `Intro` (`Scale`) with the
  GPL and the missing warranty, in sight whatever is chosen below.
  - A `Segmented` as wide as its labels chooses the text: "Lurk" (LICENSE; the window always opens on it),
    "Bausteine" (THIRD_PARTY_NOTICES.txt), "Electron und Chromium" (Electron's own licence). Below it a line with a
    note (caption, secondary) and, on the right, the part's one button, plain; then the text word for word: caption
    in the monospaced font, on the canvas, broken only where a line is longer than the window is wide, to select and
    copy. It scrolls by itself, always starts at the top, and is a Tab stop, so that the keyboard can scroll it; its
    focus ring is drawn inward. Screen readers are told that it is English.
  - "Quelltext auf GitHub öffnen" opens the system browser. The main process knows the address; the page cannot
    name one.
  - "Lizenzen von Chromium …" opens the page that Electron brings (LICENSES.chromium.html, 5.6 MB) as it is, in a
    window of its own in Electron's usual size, resizable. It is a page from others: no bridge, no scripts, a policy
    that lets it load nothing, and none of Lurk's messages to its pages reach it. Its https links open in the system
    browser, its http links do nothing. Its own style sheets are Chromium's and do not load, so every text is open,
    and an empty label at each entry is a Tab stop. If the file is missing, a system message says so and no window
    opens.
- **The shield** (part 7a) sits in the player's bar after the chat switch: `ShieldHalf` in the
  accent while the ad blocker is on, `ShieldOff` in `--text-tertiary` while off; this stream's
  skipped breaks as a small accent capsule on it. It opens a dark `Popover` (340 wide): the
  shield, "Werbeblocker" with one line, the switch; a table "Dieser Stream" / "Insgesamt"
  (Werbepausen, Ausgeblendet, Gesperrte Anfragen); "Filter und Protokoll …" opens the tab. The
  switch restarts the stream in place – bar and popover stay.

Planned (follow the macOS app until built): provider switcher and marks, hiding, scheduled tiles,
the rest of the player bar (replay, clip, recording), logo and launch splash, onboarding,
first-steps card, clip tiles and player, "Für dich" and "Clip-Feed", multiview, "Dein Geschmack",
sidebar recommendations, clip download.

## Motion

- Hover 0.15 s ease-out (`--hover`), overlays and the suggestion panel fade in 0.18 s
  (`--fade`), the "Für dich" push 0.35 s (`--push`, planned).
- With "reduce motion" (`prefers-reduced-motion`), hover changes are instant and fades shorter.
- Nothing moves without a reason.
