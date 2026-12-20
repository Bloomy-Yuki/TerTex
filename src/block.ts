/**
 * The Markdown code-block renderer, separate from the plugin so it can be tested against a bare OpenTUI renderer.
 */
import {
  ImageRenderable,
  resolveImageRenderProtocol,
  type CliRenderer,
  type MarkdownCodeBlockRenderer,
} from "@opentui/core"
import { renderFormula, TexError, type CellSize } from "./render"

export type Protocol = "auto" | "kitty" | "sixel"

export type BlockOptions = {
  /** Formula colour as `#rrggbb`, read for every block so theme changes apply. */
  color: () => string
  /** Background as `#rrggbb` for Sixel images, which have no partial transparency; undefined when unknown. */
  background: () => string | undefined
  scale: number
  protocol: Protocol
}

/** Cell size to assume until the terminal reports its pixel size; images are supersampled meanwhile. */
const FALLBACK_CELL: CellSize = { width: 10, height: 20 }

export function cellSize(renderer: CliRenderer): { cell: CellSize; density: number } {
  const resolution = renderer.resolution
  const columns = renderer.terminalWidth
  const rows = renderer.terminalHeight
  if (!resolution || !columns || !rows || resolution.width <= 0 || resolution.height <= 0) {
    return { cell: FALLBACK_CELL, density: 2 }
  }
  return { cell: { width: resolution.width / columns, height: resolution.height / rows }, density: 1 }
}

/** Whether the terminal can show images with `protocol`, rather than as Unicode quadrant blocks. */
export function graphicsAvailable(renderer: CliRenderer, protocol: Protocol): boolean {
  return resolveImageRenderProtocol(protocol, renderer.capabilities, renderer.resolution !== null) !== "blocks"
}

export function createMathBlockRenderer(renderer: CliRenderer, options: BlockOptions): MarkdownCodeBlockRenderer {
  return (block, node) => {
    // `session.markdown: source` shows every Markdown marker; show the TeX too.
    if (!node.conceal) return node.defaultRender()
    // Typeset once the closing delimiter arrives; until then the source streams in as usual.
    if (!block.closed) return node.defaultRender()
    const sixel =
      resolveImageRenderProtocol(options.protocol, renderer.capabilities, renderer.resolution !== null) === "sixel"
    let formula
    try {
      formula = renderFormula(block.text, {
        color: options.color(),
        scale: options.scale,
        ...cellSize(renderer),
        ...(sixel ? { background: options.background() } : {}),
      })
    } catch (error) {
      if (!(error instanceof TexError)) console.error("[tertex]", error)
      return node.defaultRender()
    }
    return new ImageRenderable(renderer, {
      source: formula.png,
      width: formula.columns,
      height: formula.rows,
      maxWidth: "100%",
      flexShrink: 0,
      marginTop: 1,
      fit: "fit",
      protocol: options.protocol,
    })
  }
}
