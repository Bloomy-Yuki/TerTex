/**
 * TUI part: draws display math (`$$…$$`, `\[…\]`, and ```math / ```latex / ```tex fences) as MathJax-typeset images
 * and ```tikz pictures as images compiled by the user's TeX, through the Kitty graphics protocol or Sixel. Inline
 * `$…$` keeps OpenCode's built-in Unicode renderer.
 */
import { Plugin } from "@opencode/plugin/tui"
import {
  BoxRenderable,
  CliRenderEvents,
  ImageRenderable,
  parseColor,
  resolveImageRenderProtocol,
  TextRenderable,
  type ColorInput,
  type TerminalColors,
} from "@opentui/core"
import {
  cellSize,
  createMathBlockRenderer,
  imageSupport,
  mix,
  registrationStep,
  type OpenTUI,
  type Protocol,
} from "./block"
import { initRasterizer } from "./render"
import { createTikzEngine, findTex, sandboxAvailable } from "./tikz"

/** OpenCode's OpenTUI, which it gives this entry file only; `block.ts` must build on these classes. */
const core: OpenTUI = { BoxRenderable, ImageRenderable, TextRenderable, resolveImageRenderProtocol }

/**
 * Languages whose blocks TerTex draws. Display math arrives as `math`; OpenCode files ```tex fences under `latex`;
 * TikZ comes as `tikz`, or as a `latex` fence holding a picture.
 */
const LANGUAGES = ["math", "latex", "tikz"]

export default Plugin.define({
  id: "tertex.tui",
  async setup(context) {
    const options = readOptions(context.options)
    const renderer = context.renderer

    try {
      await initRasterizer()
    } catch (error) {
      context.ui.toast.show({
        title: "TerTex",
        message: `Could not load the math rasterizer: ${error instanceof Error ? error.message : String(error)}`,
        variant: "error",
      })
      return
    }

    let palette: TerminalColors | undefined
    void renderer
      .getPalette({ timeout: 2000 })
      .then((colors) => {
        palette = colors
      })
      .catch(() => {})

    const tikz = options.tikz
      ? createTikzEngine({ texbin: options.texbin, unsandboxed: options.tikz === "unsandboxed" })
      : undefined

    const color = () => hex(context.theme.text.base, palette) ?? "#d0d0d0"
    const background = () => hex(context.theme.background.base, palette, "background")
    const paper = () => background() ?? (context.themeMode === "light" ? "#ffffff" : "#000000")
    const render = createMathBlockRenderer(core, renderer, {
      color,
      background,
      // A selected formula sits on a tint of the text colour, like selected text.
      highlight: () => mix(color(), paper(), 0.3),
      paper,
      errorColor: () => hex(context.theme.text.feedback?.error ?? "#e06c75", palette) ?? "#e06c75",
      tikz,
      scale: options.scale,
      protocol: options.protocol,
    })

    // Images need Kitty graphics or Sixel. Elsewhere OpenTUI would draw quadrant blocks, which make formulas
    // unreadable, so TerTex steps aside and OpenCode's Unicode renderer takes over again.
    //
    // Sixel also needs the terminal's pixel size, which OpenTUI forgets on every resize and asks for again. That gap
    // must not unregister TerTex: every formula would fall back to Unicode and every picture to its source, and the
    // answer comes without an event to register again on. So while the pixel size is pending, TerTex keeps what it
    // has and, if not registered yet, checks again shortly.
    let registrations: Array<() => void> = []
    let recheck: ReturnType<typeof setTimeout> | undefined
    let rechecks = 0
    const register = () => {
      for (const language of LANGUAGES) {
        try {
          registrations.push(context.markdown.registerCodeBlockRenderer(language, render))
        } catch (error) {
          console.error("[tertex]", error)
        }
      }
    }
    const sync = () => {
      const support = options.always ? "yes" : imageSupport(core, renderer, options.protocol)
      if (support !== "pending") rechecks = 0
      switch (registrationStep(support, registrations.length > 0)) {
        case "register":
          register()
          break
        case "unregister":
          for (const unregister of registrations) unregister()
          registrations = []
          break
        case "recheck":
          // The pixel size usually arrives within a few frames; give up after 5 s.
          if (recheck || rechecks >= 50) break
          rechecks++
          recheck = setTimeout(() => {
            recheck = undefined
            sync()
          }, 100)
          break
      }
    }
    sync()
    renderer.on(CliRenderEvents.CAPABILITIES, sync)
    renderer.on(CliRenderEvents.RESIZE, sync)

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "tertex.status",
          title: "TerTex status",
          group: "TerTex",
          palette: true,
          slash: { name: "tertex" },
          run: () => {
            const { cell, density } = cellSize(renderer)
            const protocol = resolveImageRenderProtocol(
              options.protocol,
              renderer.capabilities,
              renderer.resolution !== null,
            )
            const terminal = renderer.capabilities?.terminal.name || "unknown terminal"
            const tikzStatus = tikz
              ? `TikZ via ${tikz.tools.latex.replace(/[/\\][^/\\]*$/, "")}${tikz.sandboxed ? ", sandboxed" : ", NOT sandboxed"}.`
              : !options.tikz
                ? "TikZ off."
                : !findTex(options.texbin)
                  ? "TikZ off: latex and dvisvgm not found (set the texbin option)."
                  : !sandboxAvailable()
                    ? 'TikZ off: no sandbox for TeX on this system (the tikz option "unsandboxed" allows it).'
                    : "TikZ off."
            context.ui.toast.show({
              title: "TerTex",
              message:
                registrations.length > 0
                  ? `Typesetting display math via ${protocol} in ${terminal}. Cell ${cell.width.toFixed(1)}×${cell.height.toFixed(1)} px${density > 1 ? " (estimated)" : ""}, scale ${options.scale}. ${tikzStatus}`
                  : `Off: ${terminal} reports no Kitty graphics or Sixel, so OpenCode's Unicode math is used.`,
              variant: registrations.length > 0 ? "success" : "warning",
              duration: 6000,
            })
          },
        },
      ],
    }))

    return () => {
      if (recheck) clearTimeout(recheck)
      renderer.off(CliRenderEvents.CAPABILITIES, sync)
      renderer.off(CliRenderEvents.RESIZE, sync)
      for (const unregister of registrations) unregister()
      registrations = []
    }
  },
})

function readOptions(raw: Readonly<Record<string, unknown>>) {
  const scale = typeof raw.scale === "number" && raw.scale > 0 && raw.scale <= 4 ? raw.scale : 1
  const protocol: Protocol = raw.protocol === "kitty" || raw.protocol === "sixel" ? raw.protocol : "auto"
  const texbin = typeof raw.texbin === "string" && raw.texbin.trim() ? raw.texbin.trim() : undefined
  const tikz: "auto" | "unsandboxed" | false = raw.tikz === false ? false : raw.tikz === "unsandboxed" ? "unsandboxed" : "auto"
  return { scale, protocol, always: raw.always === true, tikz, texbin }
}

/**
 * Turns a theme colour into `#rrggbb`. The `system` theme uses the terminal's own colours ("default foreground",
 * palette slots), which only the terminal knows; those come from its palette, undefined until it answers.
 */
function hex(
  color: ColorInput,
  palette: TerminalColors | undefined,
  role: "foreground" | "background" = "foreground",
): string | undefined {
  const rgba = parseColor(color)
  if (rgba.intent === "default") {
    return (role === "foreground" ? palette?.defaultForeground : palette?.defaultBackground) ?? undefined
  }
  if (rgba.intent === "indexed") return palette?.palette[rgba.slot] ?? undefined
  const [r, g, b] = rgba.toInts()
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`
}
