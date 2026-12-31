# Changelog

All notable changes to Lurk are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- While a live stream plays, the player asks Twitch for the channel again every minute, as the
  macOS app does: title, category, viewers and uptime stay current without restarting the stream.
- During the ad-break switch, a line under the chat's header says whose chat it is and which
  channel is on screen, as in the macOS app.
- When an ad-blocker rule matches the chat, the chat says so in a line with the rule and stops,
  as in the macOS app, instead of trying to connect again and again; the blocked attempt is counted
  and logged once.
- Settings → Wiedergabe → Video, as in the macOS app: "Bevorzugte Qualität" (Automatisch, Quelle,
  1080p down to 160p, Nur Audio), which a stream starts in, and "Niedrige Latenz bei Live-Streams"
  (on), which can be turned off for the player's own live stream. Both apply from the next stream.
- "Nur Audio" in the player bar's quality menu, last, as in the macOS app, and as the preferred
  quality from a stream's start: the stream's sound alone, from Twitch's audio-only playlist, on a
  dark stage. The second source and the ad-break switch play the picture meanwhile, as in the macOS
  app; chosen while one of them plays, the stream's sound alone follows as soon as the break they
  avoid is over.
- The preferred quality also applies to the channel the ad-break switch shows (720p for
  "Automatisch" and "Nur Audio") and to the channel's clips during skipped ads, as in the macOS app.
- When the ad filter fails and the stream plays on unfiltered, a warning says so for 7 s, as in the
  macOS app.
- The player by keyboard: a key pressed in the picture shows the bar; keyboard focus in the picture
  keeps it open, as it keeps the video's own controls open; a mouse click lets it hide again. A live
  channel's picture is named "Stream von …" for screen readers. Keyboard focus follows the picture:
  during a hidden ad break to the clip or the player, and back to the stream afterwards. Lurk adds
  no single-key shortcuts; the video's own keys stay as they are.
- When a data file could not be used at the start, a notice at the bottom of the window says which data
  is missing and what happens now, for 7 s, with "Im Finder zeigen" (Explorer on Windows, file manager
  on Linux) for the file. After a broken settings.json it says to check "Datenschutz", as the settings
  are back to their defaults. The macOS app says nothing.
- The window opens where it was left, in its size, as in the macOS app – on Windows and Linux also
  maximised, on the display it filled –, as long as that place can be reached on the displays there
  are; the settings window comes back to its place. On Linux under Wayland only the size comes back;
  under X11 the place has not been checked yet.
- Settings → Daten, as in the macOS app: import and export of the subscriptions with their number, the
  folder Lurk keeps its files in, with "Im Finder zeigen", and "Alle Abos entfernen …", which asks first.
- Settings → Wiedergabe → "Sprache der Streams", as in the macOS app: the language of the streams on
  Entdecken and in the categories, the same choice as on those pages.
- "Über Lurk" says in the system's panel that Lurk is an independent, unofficial project, not affiliated
  with Twitch, Kick or YouTube, with the name and the version.
- The window is called like its page, as in the macOS app: the section, the search's term, the
  category or the channel, not only "Lurk".
- The search's suggestions know the subscriptions, as in the macOS app: they are listed at once, before
  Twitch answers, with a heart, and rank higher, as do channels watched for long. The highlight stays on
  its suggestion when the list re-orders (in the macOS app it stays on the row).
- "Alle Ergebnisse" lists the subscriptions whose name holds the term too, before Twitch answers and also
  when it does not. The macOS app shows Twitch's answer alone.
- Kategorien: a search for genres ("Shooter", "RPG") on the right of the filter bar, as in the macOS
  app. The genre called exactly like the text comes first, so that "Shooter" with Return does not choose
  "Egoshooter", as it does there. Screen readers hear "Genre-Filter", not "Tag-Filter".
- A category's page: a search for the tags streamers give, as on Entdecken and in the macOS app.
- The installed app holds the text of Lurk's licence and the notices of everything from others in it
  (LICENSE.txt, THIRD_PARTY_NOTICES.txt; where a text is still missing, the file says so), and the
  release notes name the licence and the source.
- "Lizenzen …" below "Über Lurk" in the menu: Lurk's licence with a button to the source on GitHub, the notices
  and licence texts of everything from others in it (where a text is still missing, it says so), Electron's
  licence, and Chromium's own page in a window of its own. "Über Lurk" names the licence and says that there is no
  warranty. The macOS app shows neither.
- In the contrast themes of Windows, the segmented controls show which part is chosen: on Entdecken, Kategorien and
  a channel's page, for light and dark in the settings, and in "Lizenzen …".

### Changed

- "Verlauf löschen" also deletes the copies of library.json that Lurk put aside, because an old history
  can still stand in them. The question says so before, with their number, and that subscriptions that
  are only there are gone too; a system message says when something could not be deleted, or when old
  copies may still be there because Lurk cannot list its folder. The macOS app leaves the copies.
- With "Wiedergabeverlauf speichern" off, nothing of what was watched stays in Chromium's cache either. Lurk
  empties it when the setting is turned off or on again, whenever it quits while it is off, and at the next
  start when quitting did not get to it. The macOS app keeps its picture cache.
- Lurk for macOS is built for Macs with an Apple chip only; Intel Macs are not supported.
- Categories are named as Twitch names them in Lurk's language, as in the macOS app: in German "Kunst"
  instead of "Art", for some of them.
- The chat stands beside every live channel, as in the macOS app: also while the stream loads,
  beside an offline channel and when the stream fails; it no longer appears late and narrows the
  picture mid-load.
- During the ad-break switch the other channel plays in the quality it was read in, no longer in the
  one chosen in the bar or automatically, and the bar keeps naming the stream's own quality, as in
  the macOS app. A quality chosen in the bar meanwhile applies when the stream returns.
- In fullscreen, during the ad-break switch, the channel badge names the channel in the picture,
  with that channel's own title, kept current while it shows; its ring shows for every live channel.
- Raids are watched once the stream plays, as in the macOS app, no longer beside an offline
  channel. When an ad-blocker rule matches Twitch's raid connection, raids stop for that player
  without a word instead of being tried again every minute; the blocked attempt is counted and
  logged once.
- When a live stream fails, Lurk tries what the macOS app tries, in its order: it hides a break
  that has begun, goes back from the second source to the first, plays on without the ad filter
  (for that channel, also after "Erneut versuchen" and the shield's switch), comes back from the
  ad-break switch's channel, and only then shows the error. A stream whose playlist stops growing
  for 30 s counts as failed; the macOS app gives up after about 9 s, but Lurk waits longer, so that
  a short hiccup at Twitch is not taken for a failure, which while the ad filter is on would blame
  the filter (the picture still stops once what was loaded has played, until Twitch sends more).
  Unlike macOS, a second source that fails at a break is dropped before the break is hidden, and
  opens again only with a new quality or the shield's switch (the macOS app keeps it and can switch
  back to it and loop), a channel of the ad-break switch that failed is not shown again in that
  break, and a break hidden after a failure whose stream can no longer be read, or stops growing,
  ends in the error screen instead of staying hidden.
- The error screen says what Twitch answered, in the macOS app's words – content for subscribers
  only or not in this region, an HTTP status, Twitch's own message, an unexpected answer – or, when
  Twitch did not answer, to check the internet connection, as the lists say, instead of a technical
  English message; when the picture itself fails, it shows the title and "Erneut versuchen" alone.
  A live channel whose stream ended between asking for the channel and opening its playlist shows
  the offline panel instead of "HTTP 404", as in the macOS app.
- Switching the ad blocker while the ad-break switch shows another channel keeps that channel and
  plays it again, as in the macOS app, instead of going back to the chosen channel; the chat's note
  stays.
- Picture-in-picture, from the video's own controls, is the stream's alone: the channel's clip during
  a hidden ad break no longer offers it, and the window keeps the stream's paused picture meanwhile
  (the macOS app shows the clip there). The window stays open while Lurk changes what plays – the
  ad blocker's switch, the quality, "Nur Audio" (the window keeps the last picture while the sound
  plays on), the second source, the ad-break switch, a hidden ad break, the way back from a failed
  second source, the unfiltered start after the filter failed, "Erneut versuchen".
- On Linux the AppImage's menu entry no longer switches Chromium's sandbox off. Where the system does not
  allow that sandbox, Ubuntu 24.04 for example, Lurk still runs without it, and SECURITY.md now says so.
- On Linux the AppImage starts without libfuse2, an old library that newer systems no longer bring.
- The installed app is about 66 MB smaller: packages that it never loaded are no longer in it.

### Fixed

- The search finds channels again, now by their exact name, as in the address twitch.tv/name; capitals and
  a leading "@" do not matter. Since December 2026 Twitch refuses the search for similar names, and Lurk
  does not get around that; subscribed channels are still found by a part of their name. When no channel
  is called exactly so, the suggestions and "Alle Ergebnisse" say it; when Twitch does not answer, they
  say that instead of "Keine Kanäle zu „…“ gefunden" and "0 Kanäle", and without a connection they ask to
  check it. "Alle Ergebnisse" offers "Erneut versuchen", also when only the categories are missing, and
  the suggestions ask again later instead of keeping the failure until Lurk quits. The search field and
  the empty Abos page ask for the exact name.
- In a small window, sort and language left little or nothing of the title of Entdecken and of a
  category's page; they now go below it.
- In a small window, the names of the channel and the category left little or no room for the number of
  viewers under the picture. Now what follows the number gives way first, then the category, then the
  channel's name, and the number last.
- The frame that shows the keyboard's focus was cut off around the channel and the category under the picture;
  now it is whole.
- On Linux, Chromium fetched a spelling dictionary for the system's language from Google, past Lurk's network
  filter, although Lurk checks no spelling; on Windows it did so for a language Windows has no dictionary for.
  Now nothing asks for one.
- A data file that could not be used was taken for missing and written over, and the subscriptions and
  the history were gone. Now a broken library.json, settings.json, eigene-filter.txt or
  werbeblocker.json is set aside under a new name in the data folder, as the macOS app does with its
  library; before library.json or settings.json with single unknown or broken entries, or a file that is
  not in UTF-8, is written for the first time, Lurk keeps a copy; and a file that is there but cannot be
  read, or is a link whose target is not there, is left alone until the next start (the macOS app writes
  over it). While that is library.json,
  Lurk says so instead of importing subscriptions, removing them all or deleting history, positions or
  watch time, which the next start would undo.
- While library.json, settings.json or werbeblocker.json could not be written – a full disk, a locked file –,
  everything a session changed was gone at the next start without a word, and an import reported success.
  Lurk now tries again after 8 s; when that fails too, a notice at the bottom of the window says which data
  it cannot save, with "Im Finder zeigen", once a session for each file. Importing, removing all
  subscriptions, deleting the positions and every reset say when they are not saved yet, and in the library
  they change nothing while the last save has failed. The macOS app only logs it.
- When suggestions appeared under a resting pointer, the highlight jumped to the row below it, and
  Return opened that one; now the pointer marks a row only when it moves.
- A tag longer than 50 characters stood in the context line of Entdecken, but did not filter; the field
  now takes no more than 50.
- The result of an import of subscriptions could get lost when its window was closed before Twitch had
  answered.
- A second click could open the same question or file dialog twice.
- An import took a broken JSON file for a text list, subscribed to every word in it that is a channel's
  name, and reported success – also with the library.json that Lurk had put aside itself. It now says
  that the import failed. JSON with a byte order mark, as Windows' editor can write it, is read as JSON.
- Closed while the settings were open, the main window did not come back when Lurk was started once more,
  nor on macOS with a click on the Dock icon.
- Started once more in the moment one of its windows closed, Lurk could fail instead of opening it again.
- After a tag was chosen or removed with the keyboard, nothing had the focus; now it goes to the
  capsule's × and back to the field.
- In English, three buttons in the settings were capitalised unlike the others ("Reset watch time …").
- In a hidden, minimised or covered window, a stream that plays with the volume at 0, or falls silent for
  more than about half a minute, got only part of its watch time. It now counts from the picture's own
  clock, as in the macOS app, and in full at double speed too.
- A muted live stream came back from a hidden, minimised or covered window as far behind as the window had
  been away, beside a chat that was live, and ad breaks it never showed were counted meanwhile, with wrong
  times. It now goes on at the live edge, and nothing is counted. It still pauses meanwhile, unlike in the
  macOS app: playing on unseen would take about a third of a processor core and keep the display awake.
- A stream or video that was paused played on by itself after an ad break, whether Lurk had hidden the break,
  or gone on from the second source or to another channel and back; so it did after a failure of the stream, and
  when the ad blocker or the ad-break switch was turned off or "Nur Audio" chosen. What the viewer has paused now
  stays paused until the viewer plays it on, unlike in the macOS app. No ad break is hidden, avoided or counted
  meanwhile; one that still runs when the picture reaches it is skipped. With the ad blocker off nothing is taken
  out of the stream: there a break that still runs when the viewer plays on is skipped at once, and one that is
  over by then plays when the picture gets there.
- In a muted picture-in-picture window, an ad break could be noticed up to a minute late.
- A muted stream whose picture failed while its window was hidden, minimised or covered stood still for good
  after the return, and a video at its end went back to its beginning after such a failure.
- An ad break hidden before its window went out of sight could last up to a minute longer than the ads.
- When a stream had ended and its last seconds could no longer be loaded, as after a long time in a hidden
  window, the player blamed the ad blocker or loaded without end. It now asks Twitch again and plays the
  channel's new broadcast, if there is one, or says that the channel is offline. It does so, too, when the
  stream ended in the middle of a hidden ad break, which stayed hidden for ever.
- When the connection to a stream was lost during a hidden ad break, the break stayed hidden for ever.
  The error screen now comes after about 40 seconds; a stream that is back sooner goes on by itself.
- The last changes and up to 30 seconds of watch time were lost when Windows shut down, restarted or
  logged off with Lurk open; Lurk now saves them first (not checked on Windows by hand). A change that
  could not be saved is tried again when Lurk quits.
- After sleep or a network change the raid connection could stay dead without a word, and a raid
  was missed. As in the macOS app, Lurk now notices a connection that has gone quiet and connects
  again, asks again when Twitch refuses the subscription, and follows Twitch's request to connect
  anew at once.
- The rows in "Live aus deinen Abos" did nothing: a click, and "Ansehen", "Kanal öffnen" and
  "Kategorie „…“ öffnen" in their menu, now open the player, the channel and the category again.
- A stream whose playlist or video could not be loaded was started again and again without end,
  and a playlist request that got no answer was given up at once; now a lost request is asked
  again, restarts are limited, and what is left follows the failure order above.
- When a stream's or a video's playlist came but its picture and sound did not, or no playlist came at
  all, the spinner stayed for ever. After 45 s without anything to play Lurk now counts that as a
  failure: a stream follows the failure order above, a video shows the error with "Erneut versuchen",
  after 60 to 80 s if its requests get no answer.
- A video over a slow line was asked for in a quality the line could not carry and stopped again and
  again, as Lurk misjudged the line's speed, and a segment that took more than 30 s never came.
  "Automatisch" now chooses what the line carries, and a chosen quality comes however long it takes; going
  back to a lower one takes effect at once.
- The video of a broadcast that still runs started at its end when its first segment failed once; any
  video started at 0:00 instead of its remembered position when nothing came for the first half minute.
- A video could stand for good after two choices of quality in quick succession, or when a quality got no
  answer and the viewer chose another one meanwhile. It now plays on.
- The video of a broadcast that still runs jumped ahead, often to its end, when Twitch answered with errors for
  half a minute; it now goes on where it was, or shows the error when that lasts. Only a single segment that
  Twitch no longer has is still left out, with its ten seconds; when the next one is missing as well, the error
  shows, too. And the video stood for good when the viewer went back to its very beginning.
- Turning the ad blocker off or on took a video back to where it had started, as "Nur Audio" did at its very
  beginning, and after a jump back over a slow line a change of quality could first load the old place. A
  video at its end, paused there or over, started from the beginning or from where it had started, and "Erneut
  versuchen" after a jump to a place that never came went back to where the video had played before. A video
  now goes on where the viewer is, and one at its end plays its last second again, unless it was paused.
- At a break with the ad filter on, a playlist with nothing but ads could stop the stream; Lurk now
  waits up to 12 s for content, as the macOS app does.
- During a hidden ad break the stream could be started from the keyboard, the picture-in-picture
  window or the system's media keys, and the ad played under the preview; it now stays paused, as in
  the macOS app.
- During the ad-break switch the ad blocker's log named the chosen channel for ads removed from the
  other channel's stream; it now names the channel on screen, as the macOS app does.
- Tab from the video's own controls skipped the player's bar once it had hidden, and the picture's
  focus ring was cut off at its edge.
- Escape did not leave fullscreen while one of the video's own controls had the focus.
- The picture-in-picture window stayed open, with the stream's last picture, after leaving the
  player or opening another channel; it now closes then.

## [0.1.0] - 2026-11-24

Tagged but never released: the first public preview will be 0.9.0, with everything the macOS app
does.

### Added

- Foundation of the cross-platform app: Electron with React and TypeScript, served from its own
  `lurk://app` origin.
- Security baseline: sandboxed interface without Node, strict Content-Security-Policy, a typed
  bridge that answers only the app's own pages, no navigation away from the app, Electron fuses.
- German and English translations.
- The playlist parser, ad filter and pre-roll wait, ported from the macOS app with its test cases.
- Checks on macOS, Windows and Linux for every pull request, with a clicked-through tour and
  screenshots.
- Release builds: a version tag builds the installation files for macOS (Apple chip and Intel),
  Windows and Linux on GitHub Actions and puts them into a draft preview release, with SHA-256
  checksums and notes in German and English. The file names name the system and the architecture.
  On a Mac the preview installs as "Lurk Preview", beside the native macOS app "Lurk".
- The main window: sidebar with search, navigation and settings, page header, title bar per
  system (macOS inset, Windows and Linux with the system's own).
- Search with suggestions from Twitch while typing, keyboard control, and pasted twitch.tv links.
- Appearance: dark, light or like the system, three background tones, seven accent colours or a
  custom one, with a contrast test for every combination.
- The settings window with the tab "Anpassen"; settings are kept in settings.json.
- Translated menus for macOS, Windows and Linux.
- DESIGN.md and PRODUCT.md for all three systems.
- The player for live streams and past broadcasts (VODs): hls.js with Twitch's playlists through
  the main process, the playlist ad filter and the pre-roll wait from the macOS app; quality menu,
  cinema-style fullscreen, info strip, offline and failure views; volume and mute remembered.
- Search opens live channels in the player and plays pasted twitch.tv video links.
- Twitch chat beside the player, anonymous and read-only, with emotes of Twitch, BTTV, 7TV and FFZ;
  switched in the bar, the menu "Wiedergabe" and the settings.
- Raids: a banner while the channel prepares one, and the player goes along when it starts.
- The settings tab "Wiedergabe" (raids and chat).
- Entdecken: live streams by content type (Alle, Spiele, IRL, Musik, Kreativ, E-Sport), sort,
  language and one tag, as tiles with LIVE badge, viewers and uptime.
- Kategorien and a category's page with its live streams; the search's "Alle Ergebnisse" page with
  categories and channels.
- Live preview: a stream tile plays muted after a moment under the pointer (switch in
  "Wiedergabe", off with reduced motion).
- Right-click menus on tiles and channel rows; "Darstellung → Aktualisieren" (⌘R / Ctrl+R).
- Going back shows a list page as it was left.
- A channel's page with its live stream or last broadcast and its videos (past broadcasts,
  highlights, uploads).
- History, grouped by day, with filter and removal; videos continue where they were left, with a
  progress strip on their tiles.
- The settings tab "Datenschutz": keep the history and the positions in videos, or delete them.
- Subscriptions without an account: subscribe on a channel page, in the player, in the search and in
  right-click menus; the Abos page with live and offline channels; "Live aus deinen Abos" and the
  live count in the sidebar; import and export as JSON or text list; notifications when a
  subscribed channel goes live.
- "Von Twitch übernehmen": subscribe to the channels you follow on Twitch. You confirm a code in your
  own browser; Lurk reads only whom you follow, ends the sign-in at Twitch at once and asks before it
  subscribes. Offered on the empty Abos page beside "Streams entdecken" and in the "Übertragen" menu;
  the window comes to the front when Lurk has a question.
- "Fenster schließen" (⌘W / Ctrl+W) in the menu.
- The ad blocker as on macOS, modelled on uBlock Origin: filters in uBlock syntax (servers,
  exceptions, `$important`, request types, `m3u-prune` for playlists), a network filter for every
  request of the app, own filters, statistics and a log; the settings tab "Werbeblocker" and a
  shield in the player with a popover. Switched off, Lurk asks Twitch for the same session as
  twitch.tv and filters nothing.
- Ad breaks while watching: a mid-roll is hidden from the moment playback reaches it, with the
  time left, and the stream goes on at the live edge; a popular clip of the channel plays instead
  of a waiting picture (switch in "Werbeblocker"); when a second Twitch session of the channel is
  ad-free, the stream simply goes on from there, with a short notice.
- The ad-break switch: Lurk counts how long you watch each channel; during a break it shows the
  subscribed channel you watched longest that is ad-free live right now and comes back by itself,
  with "Zurück" and "Bei B bleiben" in a banner; a switch in the player's "…" menu and the settings
  tab "Replay & Werbung" with the ranking by watch time and its reset.

### Changed

- Meta text is 11 px everywhere (the sidebar's live section and the history's time line were 10);
  10 px stays for badges and pills on pictures.

### Fixed

- Videos (VODs) did not play: the ad filter took their untitled segments for ads and kept only a
  live window, and Twitch's video CDN refuses the app's origin. Videos now pass unfiltered, their
  segments come through the main process, and they start at the beginning.
