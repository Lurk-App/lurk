> **Vorschau.** Lurk {{version}} ist eine frühe Version zum Ausprobieren, noch nicht für jeden Tag.
> Bis Version 1.0 bleibt die macOS-App die aktuelle Version von Lurk.
>
> **Preview.** Lurk {{version}} is an early version to try out, not yet for everyday use. Until
> version 1.0, the macOS app remains the current version of Lurk.

| System                         | Datei / File                             |
| ------------------------------ | ---------------------------------------- |
| macOS, Apple-Chip / Apple chip | `Lurk-{{version}}-mac-arm64.dmg`         |
| Windows (x64)                  | `Lurk-{{version}}-win-x64.exe`           |
| Linux (x64)                    | `Lurk-{{version}}-linux-x86_64.AppImage` |

Die SHA-256-Prüfsummen aller Dateien stehen in `SHA256SUMS.txt`. – The SHA-256 checksums of all
files are in `SHA256SUMS.txt`.

## Der erste Start

Lurk ist noch nicht signiert. Deshalb fragt das System beim ersten Start nach:

- **macOS:** Ziehe „Lurk Preview“ aus dem Fenster der DMG-Datei in „Programme“ und öffne es. macOS
  lehnt den ersten Start ab. Öffne dann Systemeinstellungen → Datenschutz & Sicherheit und wähle
  „Dennoch öffnen“. Die Vorschau steht neben der macOS-App „Lurk“, ersetzt sie nicht und hat ihre
  eigenen Daten.
- **Windows:** SmartScreen meldet „Der Computer wurde durch Windows geschützt“. Wähle „Weitere
  Informationen“ und dann „Trotzdem ausführen“.
- **Linux:** Mache die Datei ausführbar (`chmod +x Lurk-*.AppImage`) und starte sie. Manche Systeme
  erlauben ihr Chromiums Sandbox nicht, zum Beispiel Ubuntu 24.04. Dort läuft Lurk ohne diesen Schutz:
  [was das heißt und woran du es erkennst (englisch)](https://github.com/Lurk-App/lurk/blob/v{{version}}/SECURITY.md#the-appimage-on-linux-sometimes-without-chromiums-sandbox).

## The first start

Lurk is not signed yet, so the system asks on the first start:

- **macOS:** Drag "Lurk Preview" from the DMG window into "Applications" and open it. macOS
  refuses the first start. Then open System Settings → Privacy & Security and choose "Open
  Anyway". The preview sits beside the macOS app "Lurk", does not replace it, and has its own data.
- **Windows:** SmartScreen says "Windows protected your PC". Choose "More info", then "Run
  anyway".
- **Linux:** Make the file executable (`chmod +x Lurk-*.AppImage`) and start it. Some systems do not
  allow it Chromium's sandbox, Ubuntu 24.04 for example. There Lurk runs without this protection:
  [what that means and how to tell](https://github.com/Lurk-App/lurk/blob/v{{version}}/SECURITY.md#the-appimage-on-linux-sometimes-without-chromiums-sandbox).

Lurk ist ein unabhängiges, inoffizielles Projekt, nicht mit Twitch, Kick oder YouTube verbunden. –
Lurk is an independent, unofficial project, not affiliated with Twitch, Kick or YouTube.

## Lizenz und Quelltext

Lurk ist freie Software unter der GPL-3.0-or-later, ohne Gewährleistung. Der Quelltext dieser Version:
<https://github.com/Lurk-App/lurk/tree/v{{version}}>. Der Lizenztext und die Hinweise zu allem, was
von anderen stammt, liegen in der App als `LICENSE.txt` und `THIRD_PARTY_NOTICES.txt`. Wo ein Text
noch fehlt, steht es dabei.

## Licence and source

Lurk is free software under the GPL-3.0-or-later, without any warranty. The source of this version:
<https://github.com/Lurk-App/lurk/tree/v{{version}}>. The text of the licence and the notices of
everything from others lie in the app as `LICENSE.txt` and `THIRD_PARTY_NOTICES.txt`. Where a text is
still missing, the file says so.

## Änderungen / Changes
