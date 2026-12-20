/**
 * The Markdown code-block renderer, separate from the plugin so it can be tested against a bare OpenTUI renderer.
 *
 * This file imports only types from `@opentui/core`. The classes come in as `core` from the plugin's entry file.
 */
import type * as Core from "@opentui/core"
import type {
  CliRenderer,
  ImageRenderableOptions,
  MarkdownCodeBlockRenderer,
  RenderContext,
  Selection,
} from "@opentui/core"
import { renderFormula, TexError, type CellSize } from "./render"

/**
 * The parts of OpenTUI that TerTex uses at runtime. They must be OpenCode's own copy, which OpenCode gives the
 * plugin's entry file (`tui.ts`); the same import here resolved to TerTex's `node_modules` copy instead. A second copy
 * numbers its renderables separately, so OpenCode's mouse hit test took a formula for one of its own boxes: clicks
 * on a formula went to that box and a formula could not start a selection.
 */
export type OpenTUI = Pick<typeof Core, "ImageRenderable" | "resolveImageRenderProtocol">

export type Protocol = "auto" | "kitty" | "sixel"

export type BlockOptions = {
  /** Formula colour as `#rrggbb`, read for every block so theme changes apply. */
  color: () => string
  /** Background as `#rrggbb` for Sixel images, which have no partial transparency; undefined when unknown. */
  background: () => string | undefined
  /** Background as `#rrggbb` for a formula inside the mouse selection; undefined draws no highlight. */
  highlight: () => string | undefined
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
export function graphicsAvailable(core: OpenTUI, renderer: CliRenderer, protocol: Protocol): boolean {
  return core.resolveImageRenderProtocol(protocol, renderer.capabilities, renderer.resolution !== null) !== "blocks"
}

/** `amount` of `#rrggbb` colour `a` over `b`. */
export function mix(a: string, b: string, amount: number): string {
  const channels = (color: string) => [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16))
  const [x, y] = [channels(a), channels(b)]
  return `#${x
    .map((value, i) => Math.round(value * amount + y[i]! * (1 - amount)))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`
}

type Point = { x: number; y: number }
type Box = { x: number; y: number; width: number; height: number }

/**
 * Whether a mouse selection from `anchor` to `focus` reaches any cell of `box`. Selections run in reading order like
 * text: the first row from the start column to the right edge, whole rows in between, the last row up to the end.
 */
export function selectionTouches(anchor: Point, focus: Point, box: Box): boolean {
  if (box.width <= 0 || box.height <= 0) return false
  const forward = anchor.y < focus.y || (anchor.y === focus.y && anchor.x <= focus.x)
  const [start, end] = forward ? [anchor, focus] : [focus, anchor]
  const top = Math.max(box.y, start.y)
  const bottom = Math.min(box.y + box.height - 1, end.y)
  const right = box.x + box.width - 1
  for (let row = top; row <= bottom; row++) {
    const from = row === start.y ? start.x : -Infinity
    const to = row === end.y ? end.x : Infinity
    if (from <= right && to >= box.x) return true
  }
  return false
}

/** Removes a TeX `%` comment, which would swallow whatever is joined onto its line. */
function stripComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++
    else if (line[i] === "%") return line.slice(0, i).trimEnd()
  }
  return line
}

/**
 * The TeX as `$$…$$` display math in at most `rows` lines. OpenTUI assembles copied text by screen row, so a formula
 * must not return more lines than its image is tall, or its extra lines would merge with the rows below it.
 */
export function copyText(tex: string, rows: number): string {
  const lines = tex.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "")
  if (lines.length === 0) return ""
  const limit = Math.max(1, Math.floor(rows))
  if (lines.length + 2 <= limit) return ["$$", ...lines, "$$"].join("\n")
  // Too tall for the delimiters on lines of their own: put them beside the TeX and fold lines together if needed.
  let body = lines.map(stripComment).filter((line) => line.trim() !== "")
  if (body.length > limit) {
    const size = Math.ceil(body.length / limit)
    const folded: string[] = []
    for (let i = 0; i < body.length; i += size) {
      folded.push(
        body
          .slice(i, i + size)
          .map((line, j) => (j === 0 ? line : line.trim()))
          .join(" "),
      )
    }
    body = folded
  }
  body[0] = `$$ ${body[0]!.trimStart()}`
  body[body.length - 1] = `${body[body.length - 1]} $$`
  return body.join("\n")
}

export type FormulaImageOptions = ImageRenderableOptions & {
  /** The formula's TeX, without delimiters. */
  tex: string
  /** Called when the formula enters or leaves the mouse selection. */
  onSelect?: (selected: boolean) => void
}

function defineFormulaImage(Base: typeof Core.ImageRenderable) {
  /**
   * A typeset formula. It takes part in mouse selection as a whole and copies as its TeX, so dragging across it, or
   * double-clicking it, puts `$$…$$` source on the clipboard instead of nothing.
   */
  return class FormulaImage extends Base {
    readonly tex: string
    #selected = false
    readonly #onSelect?: (selected: boolean) => void

    constructor(ctx: RenderContext, options: FormulaImageOptions) {
      const { tex, onSelect, ...image } = options
      super(ctx, image)
      this.tex = tex
      this.#onSelect = onSelect
      this.selectable = true
    }

    override shouldStartSelection(x: number, y: number): boolean {
      return this.selectable && x >= this.x && x < this.x + this.width && y >= this.y && y < this.y + this.height
    }

    override onSelectionChanged(selection: Selection | null): boolean {
      const selected =
        !!selection?.isActive &&
        selectionTouches(selection.anchor, selection.focus, {
          x: this.x,
          y: this.y,
          width: this.width,
          height: this.height,
        })
      if (selected !== this.#selected) {
        this.#selected = selected
        this.#onSelect?.(selected)
        this.requestRender()
      }
      return selected
    }

    override hasSelection(): boolean {
      return this.#selected
    }

    override getSelectedText(): string {
      return this.#selected ? copyText(this.tex, this.height) : ""
    }
  }
}

export type FormulaImageClass = ReturnType<typeof defineFormulaImage>
export type FormulaImage = InstanceType<FormulaImageClass>

const formulaClasses = new WeakMap<typeof Core.ImageRenderable, FormulaImageClass>()

/** The formula renderable built on `core`'s `ImageRenderable`, one class per OpenTUI copy. */
export function formulaImageClass(core: OpenTUI): FormulaImageClass {
  let FormulaImage = formulaClasses.get(core.ImageRenderable)
  if (!FormulaImage) {
    FormulaImage = defineFormulaImage(core.ImageRenderable)
    formulaClasses.set(core.ImageRenderable, FormulaImage)
  }
  return FormulaImage
}

export function createMathBlockRenderer(
  core: OpenTUI,
  renderer: CliRenderer,
  options: BlockOptions,
): MarkdownCodeBlockRenderer {
  const FormulaImage = formulaImageClass(core)
  return (block, node) => {
    // `session.markdown: source` shows every Markdown marker; show the TeX too.
    if (!node.conceal) return node.defaultRender()
    // Typeset once the closing delimiter arrives; until then the source streams in as usual.
    if (!block.closed) return node.defaultRender()
    const sixel =
      core.resolveImageRenderProtocol(options.protocol, renderer.capabilities, renderer.resolution !== null) === "sixel"
    const base = {
      color: options.color(),
      scale: options.scale,
      ...cellSize(renderer),
    }
    let formula
    try {
      formula = renderFormula(block.text, { ...base, ...(sixel ? { background: options.background() } : {}) })
    } catch (error) {
      if (!(error instanceof TexError)) console.error("[tertex]", error)
      return node.defaultRender()
    }
    const plain = formula.png
    const image: FormulaImage = new FormulaImage(renderer, {
      tex: block.text,
      source: plain,
      width: formula.columns,
      height: formula.rows,
      maxWidth: "100%",
      flexShrink: 0,
      marginTop: 1,
      fit: "fit",
      protocol: options.protocol,
      onSelect(selected) {
        const highlight = selected ? options.highlight() : undefined
        if (!highlight) {
          if (image.source !== plain) image.source = plain
          return
        }
        try {
          // Same TeX and cell size, so the same number of cells: only the background changes.
          image.source = renderFormula(block.text, { ...base, background: highlight }).png
        } catch (error) {
          console.error("[tertex]", error)
        }
      },
    })
    return image
  }
}
