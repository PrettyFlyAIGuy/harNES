# Themes

harNES comes with DARK, LIGHT and HANDHELD. The themes in this folder are extras, and there's room for yours.

| Theme | File | Picture |
|---|---|---|
| VW-01, a mall at night | [vw-01.json](vw-01.json) | [vw-01.png](vw-01.png) |

## Put one on

1. Download the theme's `.json` file.
2. Put it in `~/.harnes/systems`. Make the folder if it isn't there.
3. Restart harNES and pick the theme in CONFIG ▸ APPEARANCE ▸ THEME.

## Send yours

Open a pull request that adds two files here and a row in the table above:

- `your-theme.json`, with an `id` and a `name` that nobody here has used yet. [EXTENDING.md](../EXTENDING.md#a-theme-without-writing-code) explains the colors.
- `your-theme.png`, one picture of harNES wearing it. Take it on the demo board (`npm run demo`), so none of your own projects are in it.

Before you send it, check that you can read the quiet text and tell WORKING, HELP and DONE apart.
