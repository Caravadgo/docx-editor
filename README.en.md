# DOCX editor for writers

**Русская версия:** [README.md](README.md)

A self-contained `.docx` editor for people who work with long texts. One `index.html` file holds the entire editor: no server, no internet, no accounts. Files are opened and saved locally; nothing leaves your machine.

**Download:** [Releases](https://github.com/Caravadgo/docx-editor/releases/latest) — ready-made builds for Linux, Windows and Android.

![Editor on a desktop](docs/screenshot.png)

<table>
  <tr>
    <td align="center"><img src="docs/mobile-reading.jpg" width="180" alt="Reading mode"><br><sub>Reading mode</sub></td>
    <td align="center"><img src="docs/mobile-chapters.jpg" width="180" alt="Chapter list"><br><sub>Chapter list</sub></td>
    <td align="center"><img src="docs/mobile-menu.jpg" width="180" alt="Menu"><br><sub>Menu</sub></td>
    <td align="center"><img src="docs/mobile-spellcheck.jpg" width="180" alt="Spell check"><br><sub>Spell check</sub></td>
  </tr>
</table>

## Features

- Opens `.docx`, `.txt`, `.md`, `.fb2`; saves to `.docx`; exports to FB2 and EPUB.
- Chapters are detected from document headings: a chapter list with jump-to-section navigation. When heading styles are lost (common after conversion), chapters are found from the text pattern ("Глава 40. …", "Пролог", "Эпилог" and the like), and failing that from formatting: centred, bold, larger than body text.
- Precise caret restore for every file: the paragraph index and the exact offset inside it are saved, so on reopening the cursor lands between the same letters.
- Bookmarks: a jump list of places in the book, Ctrl+B or the 🔖 button; anchored to paragraphs, stored on the device and shared across file copies.
- Spell checking: Russian Spelling Dictionary 1.0.9 (575,000+ entries, MPL-2.0) and a 49,000-word English dictionary, running in a separate worker.
- Search and replace, undo and redo.
- The draft is saved on the device automatically: after closing or a crash your edits can be restored.
- On launch the editor reopens the last document exactly as it was last saved.
- Reading mode, font size, light and dark themes.
- The header collapses when you scroll down and comes back when you scroll up.
- Menu on the ⋮ button in the header; on Android also a swipe from the left edge of the screen.
- Keyboard shortcuts (Ctrl+S, Ctrl+O, Ctrl+F, Ctrl+M, Ctrl+Z/Y), a first-run hint and an About dialog.
- LitRes text preparation, paragraph-by-paragraph fragment copying, character and word counters.
- PDF export on the desktop: “File → Save as PDF…” or Ctrl+P — A4 with the same margins, without the editor UI.

Four platforms are supported: Linux (AppImage), Windows (a single self-extracting `.exe`), Android (a WebView wrapper) and a Chrome extension (Manifest V3). The web version is the same `index.html` opened in a browser.

## For writers

The editor is built for books and long manuscripts that live in `.docx`, not for two-page memos.

**Working with a manuscript.** Chapters come from heading styles, and when conversion has stripped them — from paragraph markup ("Chapter 40. …", "Prologue", "Epilogue") and from formatting: centred, bold, larger than the body text. The caret returns exactly between the same letters you left it, separately for each file. Bookmarks are tied to paragraphs and shared between copies of a file on the device — handy for marking places to revise and scenes to come back to.

**Editing without surprises.** Font, size, colour and other run properties survive editing: they are not reset to plain text while typing and do not leak onto neighbouring words. Bold can be removed even inside a heading — the editor writes an explicit "not bold" instead of deleting the setting, which used to bring the weight back from the style. Paragraphs with images, links, footnotes and fields open read-only: their XML is never rewritten, so the layout stays intact, and `[image]`, `[footnote]`, `[object]` stand in for them. Saving verifies DOCX integrity: a file Word opens can be saved, while a broken archive, truncated XML or a package without `document.xml` cannot.

**Preparing for publication.** "Prepare for LitRes" removes the title and table of contents, headers, footers and page numbers, page breaks, emoji and invisible characters, sets first-line indents, assigns the "Heading 1" style to chapters and drops orphaned package parts. Fragments are copied paragraph by paragraph, and on the desktop you can save to A4 PDF with the same margins and no editor UI. Spell checking runs offline: a 575,000-word Russian dictionary and a 49,000-word English one in a separate worker, so typing in a long manuscript stays responsive.

**What it does not do.** No cloud and no syncing between devices: files stay local and have to be moved by hand. Links, images, footnotes and tracked revisions cannot be edited inside the editor — they are protected from changes. There is no collaborative editing or commenting either.

## Repository layout

```
index.html          application source (also the web version)
desktop/            Electron wrapper: main.js, preload.js, package.json, icons
android/            Android project (WebView, no Gradle): manifest, Java, resources, assets
extension/          Chrome extension (Manifest V3), generated by build.mjs
fastlane/           F-Droid listing, icon, screenshots and changelog
tools/              build scripts
docs/               screenshots
licenses/           third-party license texts
```

Important: `android/app/src/main/assets/docx-editor.html` is a copy that must match the root `index.html`; after editing the source, update it as well. `desktop/main.js` is the Electron process, not a copy of the app. `extension/index.html`, `extension/app.js` and `extension/vendor/jszip.js` are generated from `index.html` by `node extension/build.mjs`.

## Building

### Linux (AppImage)

Requirements: no Node.js needed; you do need an unpacked Electron for Linux and [appimagetool](https://github.com/AppImage/appimagetool).

```bash
# 1. the app inside Electron
mkdir -p AppDir/usr/lib/docx-editor/resources
cp -a electron/* AppDir/usr/lib/docx-editor/
mv AppDir/usr/lib/docx-editor/electron AppDir/usr/lib/docx-editor/docx-editor
mkdir -p AppDir/usr/lib/docx-editor/resources/app
cp index.html desktop/{main.js,sync.js,preload.js,package.json,icon.png} \
   AppDir/usr/lib/docx-editor/resources/app/

# 2. AppRun, .desktop and icons
cp desktop/AppRun AppDir/AppRun && chmod +x AppDir/AppRun
# --no-zygote and --no-sandbox in AppRun are required: on squashfs the Chromium zygote
# fails to start and the window closes ~10 seconds after launch.

# 3. packaging
ARCH=x86_64 appimagetool AppDir docx-editor-x86_64.AppImage
```

### Windows (single `.exe`)

Uses the 7-Zip SFX module (`7zS.sfx`) and an LZMA archive:

```bash
cd win-app && 7z a -t7z -m0=lzma:d=32m -mx=9 ../payload.7z .
printf ';!@Install@!UTF-8!\nTitle="DOCX editor"\nRunProgram="docx-editor.exe"\n;!@InstallEnd@!\n' > config.txt
cat 7zS.sfx config.txt payload.7z > docx-editor-win-x64.exe
```

### Android

The Android project is built without Gradle, directly with the SDK tools:

```bash
KEYSTORE=release.keystore tools/build-android.sh
# → build/docx-editor-1.3.21-android.apk
```

The version comes from `AndroidManifest.xml`; the script refuses to build if
`desktop/package.json` or `extension/manifest.json` disagree with it. The signing
key and passwords are not kept in the repository. Release order is described in
[RELEASING.md](RELEASING.md).

### Chrome extension

```bash
node extension/build.mjs      # regenerates extension/ from index.html
```

`chrome://extensions` → enable developer mode → "Load unpacked" → the `extension/`
folder. The toolbar button opens the editor in a separate window with no address
bar; `Alt+Shift+D` does the same.
### Samsung devices

On Samsung phones the system file picker may return its result after the activity has been recreated, when the WebView is still loading; a document passed immediately is lost and the editor stays empty. Since 1.2.4 the file waits for `onPageFinished` before being handed to the editor. Picker errors are shown in a dialog, and the URI is checked for readability before reading.

## License

The code is distributed under the **GNU General Public License v3.0 or later** — see [LICENSE](LICENSE). The bundled dictionary is MPL-2.0, Electron and Chromium are MIT/BSD; the full list and texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Support

The project is free, with no ads and no trackers. If the editor saved you time — [support the author on Boosty](https://boosty.to/silas_kraven).
