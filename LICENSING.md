# Licensing

What covers which files in this repository.

## The code

Copyright (c) 2026 PrettyFlyAIGuy.

harNES's code is under the GNU General Public License, version 3 only. The text is in [LICENSE](LICENSE). It covers every file that is not listed below.

**Additional permission under section 7 of the GPL, version 3.** You may combine the code with the art and sounds in this repository, and convey the result, without those parts coming under the GPL. This gives you no license to the art or sounds themselves.

## The characters, art, manual, name and logo

The GPL does not cover these. [LICENSE-ART](LICENSE-ART) says what you may do with them.

- **Characters:** the picture data in `src/renderer/assets/`
- **Manual:** its words and pictures in `docs/booklet/`
- **Other art:** `docs/readme/img/`
- **Name and logo:** the harNES name, its wordmark, the h_ badge and the app icon in `build/`

The same goes for the characters, art, manual and trailer on https://harnes.app, whose files are not in this repository.

## Under their owners' terms

- **The Claude and OpenAI names and logos** belong to Anthropic and OpenAI. They are drawn in `src/renderer/components/HarnessMark.tsx` and appear in screenshots and the trailer.
- **The X and GitHub logos** belong to X and GitHub. They are drawn in `src/renderer/about.html`.
- **Sounds made with ElevenLabs** are under ElevenLabs' terms and not the GPL. In the app: REVIEW VERDICT and LOW CTX (`src/features/sound/assets/verdict.ogg` and `lowhp.ogg`, and their copies in `src/features/sound/files.generated.ts`). On harnes.app: back, click, footstep, move, page turn and press start.
- **Fonts and libraries** keep their own licenses. See [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt), and the license files beside the fonts.
- **Electron and Chromium**, which the app runs on, bring their own: `LICENSE.electron.txt` and `LICENSES.chromium.html`.

The app carries all of these files. In Finder, right-click harNES, choose Show Package Contents, and open Contents, then Resources.

harNES is an independent project and is not affiliated with Nintendo, Apple, Anthropic or OpenAI.
