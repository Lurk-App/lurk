# Contributing to Lurk

Thank you for helping. This page covers setting up, the rules every change follows, and how a
change gets merged.

## Set up

You need Node.js 22.13 or newer (`.nvmrc` names the version CI uses).

```bash
npm ci
```

```bash
npm run dev
```

Electron downloads its own binary the first time it starts. To fetch it beforehand:

```bash
node node_modules/electron/install.js
```

## Before you open a pull request

```bash
npm run check
```

```bash
npm run tour
```

`check` runs types, lint, formatting, the notices ([Parts from others](#parts-from-others)) and the
offline tests. `tour` builds the app and clicks through it; look at the screenshots in
`tour/out/<system>/`.

GitHub's log is public, and the tour plays real channels. With `CI` set, `tour/publicLog.ts` writes
the log: a failure shows its step, file and line, the check that failed and that check's message –
never what a page said (expected and received values, locators, the tests' output). Those details
lie in the run's artifact `tour-<system>`. To see on your own machine what the log would say, run
`CI=1 npx playwright test`. For the messages this means:

- Give a check a message when its line does not say enough: `expect(value, 'what is checked')`. Text
  in plain quotes is printed as it stands.
- A message built from values is printed only if it goes through `publicText` (`tour/live.ts`). It
  is for numbers and words of Lurk's own – never for a channel, a title or an address. The one
  exception is the names of hosts from `hostsOf` (`tour/publicLog.ts`), only in steps that lead every
  host to this computer and know no real channel.

CI runs the same on Windows and Linux. Lurk runs on Macs with an Apple chip only, and macOS is
checked on such a Mac: `npm run check` and `npm run tour` before every merge. **A pull request is
merged only when Windows and Linux are green on GitHub and both are green on the Mac.**

## Rules

### Code

- Code, comments, commit messages and contributor docs are in **English**. The interface and the
  website are in German and English.
- TypeScript with `strict` on. Prettier formats, ESLint checks; `npm run format` fixes formatting.
- Comments say _why_, not _what_.
- Logic that does not need Electron goes to `src/shared/` and gets a test in `tests/`.

### Security

Chat messages, titles, channel names and emotes come from strangers. One mistake reaches every
user, so these rules are not up for debate:

- **Text is inserted as text, never as HTML.** No `dangerouslySetInnerHTML`, `innerHTML` or
  `insertAdjacentHTML` – ESLint refuses them.
- The interface has **no Node access**: `sandbox` and `contextIsolation` stay on, and
  `nodeIntegration` stays off.
- The interface reaches the main process only through the typed bridge in `src/preload/`. A new
  capability is a new, narrow function in `src/shared/ipc.ts` – never a generic "send anything"
  channel.
- Requests to Twitch, Kick and YouTube run in the main process.
- No `eval`, no inline scripts. The Content-Security-Policy in `src/main/security.ts` blocks them.
  Loosening it needs a good reason in the pull request.

Found a vulnerability? Please do not open an issue – see [SECURITY.md](SECURITY.md).

### The services

Lurk is unofficial. To keep it that way without trouble:

- No code, logos or assets from Twitch, Kick or YouTube.
- Lurk never works around a login or an integrity check.
- YouTube's embedded player stays unchanged, including its ads – YouTube's rules for embedded
  players forbid changes.
- "Von Twitch übernehmen" uses Lurk's own public Twitch client id (`src/shared/twitchClient.ts`).
  **A fork registers its own** at dev.twitch.tv (client type Public): Twitch may suspend a client id
  that several apps share. Development builds take one from `LURK_TWITCH_CLIENT_ID`; the tour uses
  a made-up one and answers Twitch itself.

## Parts from others

Lurk's installers hold the work of others: packages, Electron, and what electron-builder adds.
`THIRD_PARTY_NOTICES.txt` names it, with the licence texts word for word. `npm run notices` writes
that file from

- `package-lock.json` and the licence files in `node_modules`, and
- `licenses/`: the texts that no package brings, and `parts.json`, the list kept by hand of what no
  package says by itself – what lies inside hls.js and react-dom, in Electron and in each installer –
  with the source and the SHA-256 of every text.

`npm run check` fails when the file no longer fits, and the build stops for code that has no notice.
So **a dependency's update makes the check red**, Dependabot's included. On that branch:

```bash
npm ci
```

```bash
npm run notices
```

- If it writes the file, read what has changed (`git diff THIRD_PARTY_NOTICES.txt`) and commit it.
- If it stops, it names what a person has to look at first; `licenses/parts.json` is the place to
  write down the answer:
  - _A new package:_ look through its built files for code and notices of others. Without any, its
    name goes to `read`; with some, it gets an entry in `bundles`.
  - _A built file that names a source, a licence or a copyright of others:_ the script searches the
    comments of all packages in `read` for the usual words again at every version. Such a package
    moves to `bundles`, with the files that Lurk loads. A notice in other words is not found this
    way, nor is code that somebody copied without a word.
  - _A file with licences of others in a package:_ name it in `excerpts`, with words from the part
    that concerns Lurk. That part is then printed.
  - _Another version or package inside hls.js:_ take the licence, and the NOTICE if there is one,
    from that project's own repository at exactly that version, unchanged, into `licenses/`.
  - _A new licence:_ ask in the pull request whether Lurk may ship it. Only then does it go to
    `knownLicences` in `scripts/notices.mjs`.
  - _Electron:_ look up the Chromium version in Electron's release notes, and whether the app holds
    a library that `LICENSES.chromium.html` does not name. For Windows, the entry on Microsoft's
    `d3dcompiler_47.dll` says which DLLs that page covers, and in which Electron that was read.
  - _Another set of tools in `electron-builder.yml`:_ look up what it puts into the installer, and
    describe that. For the AppImage, `npm run package:check` on Linux says in one run which libraries
    are there, with the SHA-256 of each, and is red until `parts.json` has them all. A library can lie
    there twice, as a file and as a link to it: then both names are the `files` of one part.

`npm run package:check` looks into what `npm run package` has just made: the licences and the notices
are in it, `node_modules` is not, and the notices name every framework of the Mac app, every DLL
beside `Lurk.exe` and every library that the AppImage adds. The AppImage's must be the very files that
`parts.json` describes. CI runs it on Windows and Linux and then starts the packaged app. It does not
package for macOS: when Electron or the packaging changes, run `npm run package:dir` and then the
check on a Mac.

Never edit `THIRD_PARTY_NOTICES.txt` by hand, and never write a licence text from memory. If a text
or a certainty is missing, say so in `missing`: it is then printed for everyone to see. A version that
nobody states but that follows from something goes to `inferredVersion`, and `about` says from what
("By its date it is …"). It is printed as inferred.

## Translations

Each language is a folder in `locales/` with the same files and keys as `locales/en/`.

To add a language:

1. Copy `locales/en/` to `locales/<code>/`, for example `locales/fr/`.
2. Translate the values. Keep the keys and the `{{placeholders}}`.
3. Register the files in `src/renderer/src/i18n.ts` (`resources`).
4. Run `npm test`: it checks that every language has the same keys.

## Reporting a change at Twitch, Kick or YouTube

When a service changes something and Lurk breaks (a stream no longer plays, the chat stays empty,
ads come through), use the issue form "A service changed something". Note the time and the
channel – these changes are often short-lived or regional.

## Releases

GitHub Actions builds every release (`.github/workflows/release.yml`), never a personal computer.

1. In one pull request, set the version and close its changelog section:
   - `npm version 0.1.0 --no-git-tag-version` sets it in `package.json` and `package-lock.json`;
   - in `CHANGELOG.md`, `## [Unreleased]` becomes `## [0.1.0] - <date>`, with a new, empty
     `## [Unreleased]` above it;
   - look for "the version of" after "Missing here:" in `THIRD_PARTY_NOTICES.txt` (a licence text holds
     these words, too): **no release while a part under the LGPL has no version there.** The number at
     the end of a library's file name, as in `libnotify.so.4.0.0`, does not count as its version;
   - look for ", inferred" there, too: for a part under the LGPL, confirm such a version, or ask in the
     pull request whether a preview may go out without that. Before 1.0 all parts under the LGPL are
     confirmed; the others may stay inferred, as those built into the AppImage's start program have no
     file of their own to compare. What confirms a version is the same file, by its SHA-256, in the
     package that the entry names; then it is the part's `version` in `licenses/parts.json`.
     `npm run package:check` confirms none: it compares the AppImage's libraries only with that list.
     It must be green all the same, or the workflow makes no draft.
2. Once that is on `main` and CI is green there, tag the commit and push the tag:

   ```bash
   git tag v0.1.0
   ```

   ```bash
   git push origin v0.1.0
   ```

3. The workflow checks that the tag matches `package.json`, builds the files on macOS (for Macs with
   an Apple chip), Windows and Linux, looks into them (`npm run package:check`), and creates a
   **draft** release with them, `SHA256SUMS.txt`, and the notes from `.github/release-notes.md`
   followed by the version's changelog section. Versions before 1.0 are marked as pre-releases.
4. Read the draft, try the files on the systems you have (the DMG always on a Mac with an Apple
   chip), then publish it.

The files are not signed yet; the notes explain the first start on each system.

## Pull requests

- One topic per pull request. Small is easier to review.
- Say what changes for the user, and how you checked it.
- Screenshots for anything you can see.
- Issues labelled `good first issue` are a good place to start.

By contributing, you agree that your contribution is licensed under GPL-3.0-or-later, like the
rest of Lurk.

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
