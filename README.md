# TerTex

Typeset LaTeX math with MathJax in the [OpenCode](https://opencode.ai) terminal UI.

OpenCode's TUI draws math as Unicode text: `\frac{a}{b}` becomes `a/b`, and commands it doesn't know, such as
`\boxed`, stay raw source. TerTex replaces this for display math. Each `$$…$$` block is typeset with MathJax and drawn as an
image through the Kitty graphics protocol or Sixel, so fractions, sums, matrices, `aligned`, `cases`, `\boxed`,
`\mathbb`, `mhchem` and the rest of MathJax's TeX look the way they do in a browser or in Obsidian.

## What it renders

| Markdown                                  | TerTex                                    |
| ----------------------------------------- | ----------------------------------------- |
| `$$ … $$` and `\[ … \]` display math      | MathJax image                             |
| ```` ```math ````, ```` ```latex ````, ```` ```tex ```` fences | MathJax image                 |
| inline `$…$` and `\(…\)`                  | unchanged: OpenCode's one-row Unicode     |

Inline math can't be an image: OpenCode's inline math hook can only return one row of text. TerTex's server part
asks the model to put any formula with real structure in a display block and keep inline math short.

The formula is drawn in the theme's text colour at the terminal's font size, on whole cells. A block shows its source
while it streams in and becomes an image once its closing `$$` arrives. TeX that doesn't parse stays as source.

## Requirements

- OpenCode 2.5 or later (the V2 TUI).
- A terminal with the Kitty graphics protocol or Sixel:
  - Kitty graphics: [Ghostty](https://ghostty.org), [Kitty](https://sw.kovidgoyal.net/kitty/), [WezTerm](https://wezfurlong.org/wezterm/)
  - Sixel (less tested): WezTerm, foot, iTerm2, mlterm, Windows Terminal 1.22+, and Obsidian with
    [Terminal-Tertex](https://github.com/Bloomy-Yuki/Terminal-Tertex)

In other terminals TerTex steps aside and OpenCode's Unicode renderer stays in charge. Those include Terminal.app,
xterm.js terminals without an image add-on (VS Code, Obsidian's stock Terminal plugin) and tmux, where OpenTUI can't
place Kitty images. So the plugin is safe to keep installed everywhere.

### Inside Obsidian

Obsidian's Terminal plugin is built on xterm.js, which shows no images until its image add-on is loaded.
[Terminal-Tertex](https://github.com/Bloomy-Yuki/Terminal-Tertex) is a fork that loads it. It installs as a
separate plugin (`.obsidian/plugins/terminal-tertex/`); enable it instead of Terminal. OpenCode then detects Sixel,
and TerTex draws formulas on the terminal's background colour, because Sixel has no partial transparency.

## Install

```sh
git clone https://github.com/Bloomy-Yuki/TerTex.git ~/TerTex
cd ~/TerTex
npm install        # or: bun install
```

Add the folder to `plugins` in your global `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": ["/Users/you/TerTex"]
}
```

OpenCode picks up config changes live. Start `opencode` in a supported terminal and run `/tertex` to check the status.

## Options

Use the object form to pass options:

```jsonc
{
  "plugins": [
    {
      "package": "/Users/you/TerTex",
      "options": { "scale": 1.1, "hint": true }
    }
  ]
}
```

| Option     | Default  | Meaning                                                                                  |
| ---------- | -------- | ---------------------------------------------------------------------------------------- |
| `scale`    | `1`      | Formula size relative to the terminal font (0–4)                                         |
| `protocol` | `"auto"` | `"kitty"` or `"sixel"` to force an image protocol                                        |
| `always`   | `false`  | Register even when the terminal reports no image support (formulas then use Unicode blocks) |
| `hint`     | `true`   | Tell the model to use display blocks for structured math. `false` turns this off          |

## How it works

- **Server part** (`src/index.ts`): a `context` session hook appends a short note to the system prompt telling the
  model how this terminal shows math.
- **TUI part** (`src/tui.ts`, `src/block.ts`): registers Markdown code-block renderers for `math` (where OpenTUI files
  `$$` and `\[` blocks) and `latex`. These replace OpenCode's built-in Unicode renderer for those blocks. TerTex
  registers them only while `resolveImageRenderProtocol` reports Kitty or Sixel, and re-checks when the terminal's
  capabilities change.
- **Rendering** (`src/render.ts`): [MathJax 3](https://www.mathjax.org) (`mathjax-full`, all TeX packages) produces
  an SVG. [resvg](https://github.com/linebender/resvg) (WebAssembly) rasterises it to a PNG covering whole terminal
  cells. OpenTUI's `ImageRenderable` then sends the PNG. Results are cached.
- Characters missing from MathJax's fonts (umlauts in `\text{}`, CJK, `\mathbb 1`) are drawn with system fonts
  (Times New Roman, STIX Two, Arial Unicode on macOS; DejaVu on Linux). resvg measures them, because MathJax can't
  measure text outside a browser.

## Development

```sh
bun install
bun test           # renderer and OpenTUI integration tests
npx tsc --noEmit   # typecheck
```

OpenCode watches local plugin folders, so edits reload in a running TUI.

## License

MIT
