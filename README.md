# TerTex

Typeset LaTeX math with MathJax, and TikZ pictures with your TeX installation, in the [OpenCode](https://opencode.ai)
terminal UI.

OpenCode's TUI draws math as Unicode text: `\frac{a}{b}` becomes `a/b`, and commands it doesn't know, such as
`\boxed`, stay raw source. TerTex replaces this for display math. Each `$$…$$` block is typeset with MathJax and drawn as an
image through the Kitty graphics protocol or Sixel, so fractions, sums, matrices, `aligned`, `cases`, `\boxed`,
`\mathbb`, `mhchem` and the rest of MathJax's TeX look the way they do in a browser or in Obsidian.

## What it renders

| Markdown                                  | TerTex                                    |
| ----------------------------------------- | ----------------------------------------- |
| `$$ … $$` and `\[ … \]` display math      | MathJax image                             |
| ```` ```math ````, ```` ```latex ````, ```` ```tex ```` fences | MathJax image                 |
| ```` ```tikz ```` fences, and ```` ```latex ```` fences holding a `tikzpicture`, `tikzcd` or `circuitikz` | TikZ picture, compiled by TeX (see [TikZ](#tikz)) |
| inline `$…$` and `\(…\)`                  | unchanged: OpenCode's one-row Unicode     |

Inline math can't be an image: OpenCode's inline math hook can only return one row of text. TerTex's server part
asks the model to put any formula with real structure in a display block and keep inline math short.

The formula is drawn in the theme's text colour at the terminal's font size, on whole cells. A block shows its source
while it streams in and becomes an image once its closing `$$` arrives. TeX that doesn't parse stays as source.

## TikZ

With TeX Live or MacTeX installed (`latex` and `dvisvgm`), ```` ```tikz ```` blocks become pictures:

````markdown
```tikz
\begin{tikzpicture}
  \draw[->] (0,0) -- (2,0) node[right] {$x$};
  \draw[thick, blue] (0,0) circle (1);
\end{tikzpicture}
```
````

- A bare `tikzpicture`, `tikzcd` or `circuitikz` is enough. `tikz-cd`, `pgfplots`, `circuitikz` and `chemfig` load
  when the source uses them, with common TikZ libraries (`arrows.meta`, `calc`, `positioning`, `shapes`,
  `decorations`, `patterns`, `matrix`, `automata`, …). `\usepackage` and `\usetikzlibrary` lines at the top of the
  block go in the preamble. A block with its own `\begin{document}` (the Obsidian TikZJax style) is kept as it is.
- The picture is drawn for white paper and shown in the theme: black becomes the text colour, white the background,
  greys a mix of the two; colours stay. 10 pt of TeX is the terminal's font size times `scale`.
- The block shows its source while TeX runs (under a second; `pgfplots` a little more) and the picture when it is
  done. Compiled pictures are cached in `~/.cache/tertex/tikz`, so scrolling and restarts don't recompile. If TeX
  fails, the first error shows under the source, e.g. `TikZ: Undefined control sequence. (at \draw \foo)`.
- When TeX is found, the server part also tells the model to use ```` ```tikz ```` blocks for diagrams.

### Sandbox

The TikZ comes from the model, and TeX can read any file: since TeX Live 2026, `openin_any` has no effect, so a
picture could `\input` a private file and draw its contents. TerTex therefore runs `latex` and `dvisvgm`:

- on macOS inside `sandbox-exec`: no network, no reads under `/Users`, `/Volumes` or the home folder except TeX's own
  folders (`TEXMFHOME`, `TEXMFVAR`, `TEXMFCONFIG`) and a fresh build folder, and writes only to those;
- with `-no-shell-escape` (no `\write18`) and `openout_any=p` (no writing outside the build folder);
- with a 10 s limit per step, a size limit on the SVG, and at most two compiles at a time.

On other systems there is no sandbox yet, so TikZ is off unless you set `"tikz": "unsandboxed"`. Without the sandbox,
TeX can read every file you can.

## Copying the TeX

A formula copies as its source. Drag a mouse selection across it, or double-click it, and OpenCode's copy-on-select
puts the TeX on the clipboard as `$$…$$` display math, in place among any text selected around it, ready to paste
into Obsidian or a `.tex` file. A formula inside the selection is highlighted as a whole; it can't be copied in
part. A TikZ picture copies as its ```` ```tikz ```` fence the same way.

When a selection goes on past a formula, the copied source gets no more lines than the image has rows, so a formula
only a row or two tall copies as `$$ x^2 $$`. A selection that ends inside the formula, such as a double-click,
copies the whole source line by line.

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

TerTex has two parts, and each reads its options from a different file. The entry in `opencode.jsonc` loads both
parts, but its options reach only the server part. The terminal part takes its options from
`~/.config/opencode/cli.json`. Add the same folder there in the object form:

```json
{
  "plugins": [
    {
      "package": "/Users/you/TerTex",
      "options": { "scale": 1.5 }
    }
  ]
}
```

| Option     | File             | Default  | Meaning                                                                                     |
| ---------- | ---------------- | -------- | ------------------------------------------------------------------------------------------- |
| `scale`    | `cli.json`       | `1`      | Formula size relative to the terminal font (0–4)                                            |
| `protocol` | `cli.json`       | `"auto"` | `"kitty"` or `"sixel"` to force an image protocol                                           |
| `always`   | `cli.json`       | `false`  | Register even when the terminal reports no image support (formulas then use Unicode blocks) |
| `tikz`     | both             | `"auto"` | `false` turns TikZ off; `"unsandboxed"` allows it where TeX can't be sandboxed (see [Sandbox](#sandbox)) |
| `texbin`   | both             |          | Folder with `latex` and `dvisvgm`, if TerTex doesn't find them on `PATH` or in TeX's usual folders |
| `hint`     | `opencode.jsonc` | `true`   | Tell the model to use display blocks for structured math. `false` turns this off             |

For `hint`, use the object form in `opencode.jsonc`: `{ "package": "/Users/you/TerTex", "options": { "hint": false } }`.
`tikz` and `texbin` in `cli.json` decide whether pictures are drawn; in `opencode.jsonc` they decide whether the
model is told about them. `/tertex` shows the scale the terminal part is using, and where TikZ comes from.

## How it works

- **Server part** (`src/index.ts`): a `context` session hook appends a short note to the system prompt telling the
  model how this terminal shows math.
- **TUI part** (`src/tui.ts`, `src/block.ts`): registers Markdown code-block renderers for `math` (where OpenTUI files
  `$$` and `\[` blocks), `latex` and `tikz`. These replace OpenCode's built-in Unicode renderer for those blocks. TerTex
  registers them only while `resolveImageRenderProtocol` reports Kitty or Sixel, and re-checks when the terminal's
  capabilities change. Sixel also needs the terminal's pixel size, which OpenTUI forgets on every resize and asks for
  again; TerTex keeps its renderers through that gap instead of falling back to Unicode.
- **Rendering** (`src/render.ts`): [MathJax 3](https://www.mathjax.org) (`mathjax-full`, all TeX packages) produces
  an SVG. [resvg](https://github.com/linebender/resvg) (WebAssembly) rasterises it to a PNG covering whole terminal
  cells. OpenTUI's `ImageRenderable` then sends the PNG. Results are cached.
- **TikZ** (`src/tikz.ts`): wraps the block in a `standalone` document with pgf's `dvisvgm` driver, runs `latex` to
  DVI and `dvisvgm --no-fonts` (glyphs as paths) in the sandbox, and turns the greys into theme colours. The block
  renderer returns a box that holds the source (OpenTUI's Markdown keeps a custom renderable that holds the default
  one) and adds the picture when TeX is done.
- **Copying** (`src/block.ts`): each formula is a `FormulaImage`, an `ImageRenderable` that joins OpenTUI's mouse
  selection. When a selection reaches any of its cells it reports its TeX as selected text, no more lines than the
  image has rows so that OpenTUI's row-by-row assembly keeps it in order, and redraws itself on a highlight.
- Characters missing from MathJax's fonts (umlauts in `\text{}`, CJK, `\mathbb 1`) are drawn with system fonts
  (Times New Roman, STIX Two, Arial Unicode on macOS; DejaVu on Linux). resvg measures them, because MathJax can't
  measure text outside a browser.

## Development

```sh
bun install
bun test           # renderer and OpenTUI integration tests
npx tsc --noEmit   # typecheck
```

OpenCode watches local plugin folders, but a running TUI keeps the modules that `tui.ts` imports (`block.ts`,
`render.ts`) cached. After editing those, quit and restart `opencode`.

OpenCode gives its own OpenTUI only to the entry file, `tui.ts`. In `block.ts`, the same import resolves to TerTex's
`node_modules` copy, which numbers renderables separately, so OpenCode's mouse hit test can't find them. `block.ts`
therefore imports only types from `@opentui/core` and gets the classes it needs from `tui.ts`. A test checks this.

The TikZ tests compile real pictures and check the sandbox (reading the home folder, `\write18`, writing outside the
build folder, a TeX loop). They are skipped where TeX or `sandbox-exec` is missing.

## License

MIT
