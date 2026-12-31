<img src="build/icon.png" width="96" alt="">

# Carnet

A notepad for Windows 11 (and Linux) that stays close to the official Notepad and adds formatting: bold, headings, lists,
checklists, tables, code blocks, spoilers, highlighting, collapsible dividers and groups, links and files shown as
buttons, and a French / English spell checker. It can also write what you say, and correct, rephrase or translate a
text, with models that run on your computer. Markdown files (`.md`) open with their formatting and stay `.md` files.

The interface is available in English and French (Settings › Language).

## Install

Download **Carnet-Setup-x.y.z.exe** from the [latest release](../../releases/latest) and run it.
The application is not signed, so Windows shows a warning (choose "More info", then "Run anyway").
Later updates are installed from the application itself.

On Linux (x64), download the **.deb** package (Debian, Ubuntu) or, on other systems, the **.AppImage** file (make it
executable, then run it; it needs FUSE 2, often a package named `libfuse2`). This version is newer and less tested than
the Windows one. There is no macOS version yet.

Uninstalling Carnet does not remove the files downloaded for the dictation and the correction: delete them first in
Settings › Dictation And Writing.

## Privacy and security

- No account, no statistics, no telemetry. Documents stay on the computer.
- Carnet connects to the Internet in three cases only:
  - to read the title and icon of a web page linked in a document (can be turned off in the settings);
  - to ask GitHub whether a newer version exists (can be turned off in the settings);
  - to download, after a click, an update or the files of the dictation (682 MB) and of the correction and
    translation (4.3 GB). They come from GitHub, npm and Hugging Face, and their checksums are verified.
- The installers are built by GitHub from the code in this repository
  ([release.yml](.github/workflows/release.yml)), not on a personal computer.
- The spell checker, the dictation, the correction and the translation work offline: neither your voice nor your
  text is sent anywhere.

## Build

Node.js 24 or later, on Windows or Linux:

```
npm ci
npm start        # run the application
npm run dist     # create the installer or the packages in release/
```

## Third-party components

See [THIRD-PARTY.md](THIRD-PARTY.md).
