/**
 * TUI part: draws display math (`$$…$$`, `\[…\]`, and ```math / ```latex / ```tex fences) as MathJax-typeset images
 * through the Kitty graphics protocol or Sixel. Inline `$…$` keeps OpenCode's built-in Unicode renderer.
 */
import { Plugin } from "@opencode/plugin/tui"
import {
  CliRenderEvents,
  ImageRenderable,
  parseColor,
  resolveImageRenderProtocol,
  type ColorInput,
  type TerminalColors,
} from "@opentui/core"
import { cellSize, createMathBlockRenderer, graphicsAvailable, mix, type OpenTUI, type Protocol } from "./block"
import { initRasterizer } from "./render"

/** OpenCode's OpenTUI, which it gives this entry file only; `block.ts` must build on these classes. */
const core: OpenTUI = { ImageRenderable, resolveImageRenderProtocol }

/** Languages whose blocks TerTex draws. Display math arrives as `math`; OpenCode files ```tex fences under `latex`. */
const LANGUAGES = ["math", "latex"]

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

    const color = () => hex(context.theme.text.base, palette) ?? "#d0d0d0"
    const background = () => hex(context.theme.background.base, palette, "background")
    const render = createMathBlockRenderer(core, renderer, {
      color,
      background,
      // A selected formula sits on a tint of the text colour, like selected text.
      highlight: () => mix(color(), background() ?? (context.themeMode === "light" ? "#ffffff" : "#000000"), 0.3),
      scale: options.scale,
      protocol: options.protocol,
    })

    // Images need Kitty graphics or Sixel. Elsewhere OpenTUI would draw quadrant blocks, which make formulas
    // unreadable, so TerTex steps aside and OpenCode's Unicode renderer takes over again.
    let registrations: Array<() => void> = []
    const sync = () => {
      const on = options.always || graphicsAvailable(core, renderer, options.protocol)
      if (on && registrations.length === 0) {
        for (const language of LANGUAGES) {
          try {
            registrations.push(context.markdown.registerCodeBlockRenderer(language, render))
          } catch (error) {
            console.error("[tertex]", error)
          }
        }
      } else if (!on && registrations.length > 0) {
        for (const unregister of registrations) unregister()
        registrations = []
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
            context.ui.toast.show({
              title: "TerTex",
              message:
                registrations.length > 0
                  ? `Typesetting display math via ${protocol} in ${terminal}. Cell ${cell.width.toFixed(1)}×${cell.height.toFixed(1)} px${density > 1 ? " (estimated)" : ""}, scale ${options.scale}.`
                  : `Off: ${terminal} reports no Kitty graphics or Sixel, so OpenCode's Unicode math is used.`,
              variant: registrations.length > 0 ? "success" : "warning",
              duration: 6000,
            })
          },
        },
      ],
    }))

    return () => {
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
  return { scale, protocol, always: raw.always === true }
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
