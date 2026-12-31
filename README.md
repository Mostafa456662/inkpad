# Inkpad

A tablet-first drawing and study notes app for Mac and Windows.

**[Download the latest version](https://github.com/Mostafa456662/inkpad/releases/latest)**

| Your computer | File to download |
| --- | --- |
| Windows 10 or 11 | the one ending in `Windows.exe` |
| Mac with Apple silicon (M1 or later) | the one ending in `Mac-Apple-Silicon.dmg` |
| Mac with an Intel processor | the one ending in `Mac-Intel.dmg` |

- Pressure-sensitive pen, highlighter, eraser and lasso selection
- The pen's eraser tip and side button erase without switching tools
- Draw a line, circle, ellipse, rectangle, square, triangle, diamond or arrow and hold still: it snaps clean. Keep the pen down to resize and turn it
- Add PDFs and images and write on top of them; each PDF page becomes a page you can annotate
- Take a screenshot from inside the app, or paste one you copied
- Dark and light board; ink adapts so it always stays readable, and white PDF pages turn dark with the board
- Notebooks in folders, nested as deep as you like, saved automatically in `Inkpad` in your home folder
- Export to PDF or PNG

## Main shortcuts

On Windows, use Ctrl for ⌘. Every shortcut can be changed under ⋯ > Keyboard shortcuts.

| Action | Keys |
| --- | --- |
| Undo / redo | ⌘Z / ⌘⇧Z |
| Pen, highlighter, eraser, select | P, H, E, S (hold to borrow a tool, release to go back) |
| Thinner / thicker | [ / ] |
| Colours | 1 to 6 |
| Straight line | Shift while drawing |
| Add a PDF or image | ⌘I, or drag it onto the page |
| Take a screenshot | ⌘⇧S |
| Paste a screenshot, image or drawing | ⌘V |
| Move the page | Space and drag |
| Dark or light board | D |
| Full screen | F |
| Show or hide toolbar | T |
| Notebooks and folders | L |
| New page | N |

## First launch

The app is not signed with a paid developer certificate, so the system warns you once.

- **Mac:** open it, then go to System Settings > Privacy & Security and choose Open Anyway.
- **Windows:** choose More info, then Run anyway.

## Screenshots on a Mac

The first time, macOS asks for permission. Allow Inkpad in System Settings > Privacy & Security > Screen Recording, then reopen it. Pasting with ⌘V needs no permission.

## Credits

PDFs are drawn with [PDF.js](https://mozilla.github.io/pdf.js/) by Mozilla (Apache License 2.0).

## Development

```
npm install
npm start
npm test
npm run dist:mac
```
