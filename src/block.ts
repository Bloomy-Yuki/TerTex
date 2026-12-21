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
  Renderable,
  RenderContext,
  Selection,
} from "@opentui/core"
import { renderFormula, renderSvg, TexError, type CellSize, type Formula } from "./render"
import { buildDocument, isTikz, type TikzEngine, type TikzResult } from "./tikz"

export { mix } from "./render"

/**
 * The parts of OpenTUI that TerTex uses at runtime. They must be OpenCode's own copy, which OpenCode gives the
 * plugin's entry file (`tui.ts`); the same import here resolved to TerTex's `node_modules` copy instead. A second copy
 * numbers its renderables separately, so OpenCode's mouse hit test took a formula for one of its own boxes: clicks
 * on a formula went to that box and a formula could not start a selection.
 */
export type OpenTUI = Pick<
  typeof Core,
  "BoxRenderable" | "ImageRenderable" | "TextRenderable" | "resolveImageRenderProtocol"
>

export type Protocol = "auto" | "kitty" | "sixel"

export type BlockOptions = {
  /** Formula colour as `#rrggbb`, read for every block so theme changes apply. */
  color: () => string
  /** Background as `#rrggbb` for Sixel images, which have no partial transparency; undefined when unknown. */
  background: () => string | undefined
  /** Background as `#rrggbb` for a formula inside the mouse selection; undefined draws no highlight. */
  highlight: () => string | undefined
  /** The colour TikZ's white stands for, as `#rrggbb`: the theme's background, or a guess from its mode. */
  paper?: () => string
  /** Colour of the line that reports a TikZ error, as `#rrggbb`. */
  errorColor?: () => string
  /** Compiles ```tikz blocks; undefined leaves them as source. */
  tikz?: TikzEngine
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

/**
 * Whether the terminal can show images: `"yes"`; `"pending"` when it could once its pixel size is known (Sixel needs
 * it, Kitty graphics doesn't); `"no"`. OpenTUI forgets the pixel size on every resize and asks the terminal again,
 * so a Sixel terminal is `"pending"` for a moment after each resize.
 */
export function imageSupport(core: OpenTUI, renderer: CliRenderer, protocol: Protocol): "yes" | "pending" | "no" {
  if (graphicsAvailable(core, renderer, protocol)) return "yes"
  return core.resolveImageRenderProtocol(protocol, renderer.capabilities, true) !== "blocks" ? "pending" : "no"
}

/**
 * What to do with TerTex's renderers given the terminal's image support. A pending pixel size keeps what is there
 * (unregistering would turn every formula back into Unicode and every picture into source) and, when nothing is
 * registered yet, asks to check again later.
 */
export function registrationStep(
  support: "yes" | "pending" | "no",
  registered: boolean,
): "register" | "unregister" | "recheck" | "keep" {
  if (support === "yes") return registered ? "keep" : "register"
  if (support === "no") return registered ? "unregister" : "keep"
  return registered ? "keep" : "recheck"
}

type Point = { x: number; y: number }
type Box = { x: number; y: number; width: number; height: number }

/** The selection's anchor and focus in reading order. */
function ordered(anchor: Point, focus: Point): [Point, Point] {
  const forward = anchor.y < focus.y || (anchor.y === focus.y && anchor.x <= focus.x)
  return forward ? [anchor, focus] : [focus, anchor]
}

/**
 * Whether a mouse selection from `anchor` to `focus` reaches any cell of `box`. Selections run in reading order like
 * text: the first row from the start column to the right edge, whole rows in between, the last row up to the end.
 */
export function selectionTouches(anchor: Point, focus: Point, box: Box): boolean {
  if (box.width <= 0 || box.height <= 0) return false
  const [start, end] = ordered(anchor, focus)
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

/** Joins `lines` into at most `limit` lines, dropping comments and blank lines first. */
function fold(lines: string[], limit: number): string[] {
  const body = lines.map(stripComment).filter((line) => line.trim() !== "")
  if (body.length <= limit) return body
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
  return folded
}

/**
 * The TeX as `$$…$$` display math in at most `rows` lines. OpenTUI assembles copied text by screen row, so a formula
 * must not return more lines than its image is tall when the selection goes on below it, or its extra lines would
 * merge with the rows below. `rows` is `Infinity` when nothing below the image is selected.
 */
export function copyText(tex: string, rows: number): string {
  const lines = tex.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "")
  if (lines.length === 0) return ""
  const limit = Math.max(1, Math.floor(rows))
  if (lines.length + 2 <= limit) return ["$$", ...lines, "$$"].join("\n")
  // Too tall for the delimiters on lines of their own: put them beside the TeX and fold lines together if needed.
  const body = fold(lines, limit)
  if (body.length === 0) return ""
  body[0] = `$$ ${body[0]!.trimStart()}`
  body[body.length - 1] = `${body[body.length - 1]} $$`
  return body.join("\n")
}

/**
 * A code block's source as a ```` ```lang ```` fence in at most `rows` lines (see `copyText`). Without room for the
 * fence lines it is the source alone, folded if needed.
 */
export function copyFence(lang: string, source: string, rows: number): string {
  const lines = source.replace(/\s+$/, "").split("\n")
  const limit = Math.max(1, Math.floor(rows))
  if (lines.length + 2 <= limit) return [`\`\`\`${lang}`, ...lines, "```"].join("\n")
  return fold(lines, limit).join("\n")
}

export type FormulaImageOptions = ImageRenderableOptions & {
  /** The text to copy, in at most `rows` lines (`Infinity` when the selection ends inside the image). */
  copy: (rows: number) => string
  /** Called when the formula enters or leaves the mouse selection. */
  onSelect?: (selected: boolean) => void
}

function defineFormulaImage(Base: typeof Core.ImageRenderable) {
  /**
   * A typeset formula or picture. It takes part in mouse selection as a whole and copies as its source, so dragging
   * across it, or double-clicking it, puts `$$…$$` or the TikZ fence on the clipboard instead of nothing.
   */
  return class FormulaImage extends Base {
    #selected = false
    /** Where the selection ends, in reading order, while the image is in it. */
    #end: Point | undefined
    readonly #copy: (rows: number) => string
    readonly #onSelect?: (selected: boolean) => void

    constructor(ctx: RenderContext, options: FormulaImageOptions) {
      const { copy, onSelect, ...image } = options
      super(ctx, image)
      this.#copy = copy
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
      this.#end = selected && selection ? ordered(selection.anchor, selection.focus)[1] : undefined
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
      if (!this.#selected) return ""
      // A selection that ends inside the image selects nothing below it, so the full source fits.
      const inside = this.#end !== undefined && this.#end.y < this.y + this.height
      return this.#copy(inside ? Infinity : this.height)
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

  /**
   * An image from `draw`, which rasterises on a given background (none for transparent Kitty images). A selected
   * image is redrawn on the highlight; it has the same cells, since only the background changes.
   */
  const image = (draw: (background?: string) => Formula, copy: (rows: number) => string): FormulaImage => {
    const sixel =
      core.resolveImageRenderProtocol(options.protocol, renderer.capabilities, renderer.resolution !== null) === "sixel"
    const first = draw(sixel ? options.background() : undefined)
    const plain = first.png
    const result: FormulaImage = new FormulaImage(renderer, {
      copy,
      source: plain,
      width: first.columns,
      height: first.rows,
      maxWidth: "100%",
      flexShrink: 0,
      marginTop: 1,
      fit: "fit",
      protocol: options.protocol,
      onSelect(selected) {
        const highlight = selected ? options.highlight() : undefined
        if (!highlight) {
          if (result.source !== plain) result.source = plain
          return
        }
        try {
          result.source = draw(highlight).png
        } catch (error) {
          console.error("[tertex]", error)
        }
      },
    })
    return result
  }

  const base = () => ({ color: options.color(), scale: options.scale, ...cellSize(renderer) })
  const withBackground = (background?: string) => (background ? { background } : {})

  /**
   * A TikZ block. A compiled picture shows at once. Otherwise the source shows inside a box while TeX runs in the
   * background, and the picture (or the first TeX error, under the source) joins the box when it is done. OpenTUI's
   * Markdown keeps a custom renderable that holds the block's default one, so the source can stay in the box.
   */
  const tikz = (engine: TikzEngine, lang: string, source: string, defaultRender: () => Renderable | null) => {
    const document = buildDocument(source)
    const picture = (result: Extract<TikzResult, { svg: unknown }>) => {
      const look = base()
      const paper = options.paper?.()
      return image(
        (background) =>
          renderSvg(`tikz:${document}`, () => result.svg, {
            ...look,
            ...(paper ? { paper } : {}),
            ...withBackground(background),
          }),
        (rows) => copyFence(lang, source, rows),
      )
    }
    const known = engine.lookup(document)
    if (known && "svg" in known) return picture(known)

    const box = new core.BoxRenderable(renderer, { width: "100%", flexDirection: "column", flexShrink: 0 })
    const fallback = defaultRender()
    if (fallback) box.add(fallback)
    const finish = (result: TikzResult) => {
      if (box.isDestroyed) return
      if ("svg" in result) {
        let shown: FormulaImage
        try {
          shown = picture(result)
        } catch (error) {
          finish({ error: error instanceof Error ? error.message : String(error) })
          return
        }
        if (fallback) {
          // Hidden renderables still take part in selection; the picture copies the source on its own.
          fallback.visible = false
          fallback.selectable = false
        }
        box.add(shown)
        return
      }
      box.add(
        new core.TextRenderable(renderer, {
          content: `TikZ: ${result.error}`,
          fg: options.errorColor?.() ?? "#e06c75",
          wrapMode: "word",
          flexShrink: 0,
        }),
      )
    }
    if (known) finish(known)
    else engine.compile(document).then(finish, (error) => finish({ error: String(error) }))
    return box
  }

  return (block, node) => {
    // `session.markdown: source` shows every Markdown marker; show the TeX too.
    if (!node.conceal) return node.defaultRender()
    // Typeset once the closing delimiter arrives; until then the source streams in as usual.
    if (!block.closed) return node.defaultRender()

    if (isTikz(block.lang, block.text)) {
      if (!options.tikz) return node.defaultRender()
      return tikz(options.tikz, block.lang || "tikz", block.text, node.defaultRender)
    }

    const look = base()
    try {
      return image(
        (background) => renderFormula(block.text, { ...look, ...withBackground(background) }),
        (rows) => copyText(block.text, rows),
      )
    } catch (error) {
      if (!(error instanceof TexError)) console.error("[tertex]", error)
      return node.defaultRender()
    }
  }
}
