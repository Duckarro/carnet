# Changelog

## 1.4.0

- Dictation: click the microphone (or press Ctrl+Shift+D), speak, and Carnet writes. It works in English and French,
  is free and unlimited, and your voice never leaves your computer. The first use downloads a 682 MB model.
- Correct and Rephrase: right-click a selection or a paragraph to fix its mistakes or say it differently. Links and
  formatting are kept, the changed words are highlighted, and one click undoes everything. It is free, unlimited, and
  runs on your computer. The first use downloads a 4.3 GB model; a graphics card is recommended.
- Translate: in the same menu, turn a selection or a paragraph into one of 14 languages, on your computer too and with
  the same model. Bold text, links and spoilers stay on the right words.
- Carnet is now available for Linux: a `.deb` package and an `.AppImage` file. It is newer and less tested than the
  Windows version.
- Paste recognizes Markdown: text copied as Markdown is pasted with its formatting, any other text as it is.
  Ctrl+Shift+V always pastes plain text.
- The window can be moved by grabbing the whole free part of the tab bar and the menu bar.
- "Quote" is now in the "Format" menu, and the "Paragraph" menu is called "Lists".
- Labels have a capital on every word ("Save As"). A setting brings back the previous style.
- New setting "Recent Files". When it is off, the list is hidden and forgotten.
- "Show in File Explorer" has an open folder icon.
- Markdown files (`.md`) now open with their formatting: headings, lists, check lists, tables, code, quotes, links.
  They are still saved as `.md`, and only the parts you change are rewritten. The status bar switches between the
  formatted view and the Markdown source, and a setting opens them as text by default.
- Search also finds the text shown on links, and the document outline shows it. The outline lists all six heading levels.
- Every icon now has a version drawn for small sizes, so the icons of the menus and the toolbar are no longer blurry.
  Several icons have a new look.
- New "Icons" page in the settings: replace the small or the large version of any icon with your own PNG or SVG
  file. Carnet follows the file, so the icon changes everywhere each time you save it. Shift + click saves an icon of
  Carnet to start from.
- New, simpler application icon that stays sharp in the taskbar. The icons of `.carnet` and text files match it.
- Code blocks: typing a quote, a backtick or an opening bracket over selected text now puts the pair around it instead
  of replacing it, like in VS Code.
- New setting "Auto unfold when searching". When it is off, searching skips what is inside collapsed groups, dividers
  and code blocks instead of opening them.
- New "Changelog" button next to the update button and in the settings: see what an update changes before installing it.
- The installer and the application now follow the display language of Windows: French, or English for every other
  language. This also applies to copies already installed, unless a language was chosen in the settings.
- Printing: long lines are no longer cut, in code blocks or when word wrap is off, and files over 3 MB are printed whole.
- Printing: collapsed groups and dividers are printed with their content. The zoom, search highlights and on-screen
  buttons no longer show on paper.
- Pasting from Word, LibreOffice and Google Docs: lists stay lists, check lists keep their boxes, and blank lines are no
  longer doubled.
- Pasting from Excel and Word: no more extra empty row or line, and a merged cell is pasted as its text.
- Selecting, coloring and undoing in very large tables freezes the window far less.

## 1.3.0

- Tables: insert them from a grid, move rows and columns by dragging, resize columns, merge cells, sort, and choose
  colors, borders, striped rows and headers.
- Tables can be copied to and pasted from spreadsheets, and converted from and to text.
- New highlighter icons.

## 1.2.1

- Each release is now published once, with all its files.

## 1.2.0

- First public version.
- Carnet can update itself: a button appears when a new version is available, and nothing is downloaded without a click.
