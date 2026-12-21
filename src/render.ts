/**
 * TeX → SVG (MathJax 3) → PNG (resvg). No terminal or OpenCode dependencies, so it can be tested on its own.
 */
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { initWasm, Resvg } from "@resvg/resvg-wasm"
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js"
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js"
import { TeX } from "mathjax-full/js/input/tex.js"
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js"
import { mathjax } from "mathjax-full/js/mathjax.js"
import { SVG } from "mathjax-full/js/output/svg.js"
import { GRAY_TOKEN } from "./tikz"

export { GRAY_TOKEN }

/** Size of one terminal cell in pixels. */
export type CellSize = { width: number; height: number }

export type FormulaOptions = {
  /** Fill colour for the formula, as `#rrggbb`. */
  color: string
  /** Terminal cell size in pixels. */
  cell: CellSize
  /** Font size relative to the terminal font: 1 matches the text around it. */
  scale: number
  /** Supersampling factor for the PNG, for when the terminal's pixel size is a guess. */
  density: number
  /**
   * Opaque background as `#rrggbb`. Sixel has no partial transparency, so antialiased edges on a transparent
   * background turn jagged; painting the terminal's background colour keeps them smooth.
   */
  background?: string
  /**
   * The colour that white stands for, as `#rrggbb`: the theme's background. TikZ pictures are drawn for white paper;
   * their greys become mixes of `color` (for black) and `paper` (for white). Defaults to white.
   */
  paper?: string
}

export type Formula = {
  png: Uint8Array
  /** Size of the image in terminal cells. */
  columns: number
  rows: number
}

export class TexError extends Error {}

// ---------------------------------------------------------------------------------------------------------------
// MathJax

// `noerrors` and `noundefined` draw errors into the formula; TerTex shows the source instead.
const PACKAGES = AllPackages.filter((name: string) => name !== "noerrors" && name !== "noundefined")

let converter: ((tex: string, display: boolean) => string) | undefined

function mathjaxConverter() {
  if (converter) return converter
  const adaptor = liteAdaptor()
  // MathJax measures characters its fonts lack (umlauts, CJK, 𝟙, …) through the DOM, which the lite adaptor does not
  // have: it reports zero width and the formula overlaps. Measure them with resvg instead.
  // `SVG.measureTextNode` asks for the width in em of a <text> whose font-size is in thousandths of an em.
  adaptor.nodeSize = (node: any, em = 1) => {
    const text = adaptor.textContent(node)
    const size = Number.parseFloat(adaptor.getAttribute(node, "font-size") ?? "") || 1000
    return [measureText(text, size, adaptor.getAttribute(node, "font-family") ?? "", node) / em, 0]
  }
  RegisterHTMLHandler(adaptor)
  const input = new TeX({
    packages: PACKAGES,
    formatError: (_jax: unknown, error: Error) => {
      throw new TexError(error.message)
    },
  })
  const output = new SVG({ fontCache: "none" })
  const document = mathjax.document("", { InputJax: input, OutputJax: output })
  converter = (tex, display) => {
    // Each formula is independent: forget \label names and \newcommand definitions from earlier formulas.
    input.parseOptions.tags.reset()
    const node = document.convert(tex, { display, em: 16, ex: 8, containerWidth: 80 * 16 })
    return adaptor.innerHTML(node)
  }
  return converter
}

export type Svg = {
  svg: string
  /** Width and height of the formula in em. */
  width: number
  height: number
}

/** Typesets TeX with MathJax. Throws `TexError` for TeX that does not parse. */
/** Width of table rules and frames in thousandths of an em, as in MathJax's stylesheet. */
const TABLE_LINE = 70

/**
 * Applies MathJax's stylesheet rules for table rules and frames (`|` columns, `\hline`, `\begin{array}`). MathJax's
 * SVG output leaves them to CSS, which resvg doesn't have. Without it, a frame `<rect>` inherits the formula's fill
 * and becomes a solid block over the table, and rules inherit `stroke-width="0"` and vanish. A thickness other than
 * the default arrives as `stroke-thickness`, in em, which is not an SVG attribute.
 */
export function styleTableLines(svg: string): string {
  return svg.replace(
    /<(line|rect)(\s[^>]*?\bdata-(?:line|frame)="[^"]*"[^>]*?)(\/?)>/g,
    (_, tag: string, attributes: string, close: string) => {
      const style = /\bclass="mjx-(dashed|dotted)"/.exec(attributes)?.[1] ?? "solid"
      const thickness = /\bstroke-thickness="([\d.]+)"/.exec(attributes)
      const width = thickness ? Number(thickness[1]) * 1000 : TABLE_LINE
      let added = ` fill="none" stroke-width="${width}"`
      if (style === "dashed") added += ` stroke-dasharray="${2 * width}"`
      if (style === "dotted") added += ` stroke-linecap="round" stroke-dasharray="0,${2 * width}"`
      const kept = attributes.replace(/\s(?:fill|stroke-width|stroke-thickness|stroke-dasharray|stroke-linecap)="[^"]*"/g, "")
      return `<${tag}${kept}${added}${close}>`
    },
  )
}

export function texToSvg(tex: string, display = true): Svg {
  const source = tex.trim()
  if (!source) throw new TexError("Empty formula")
  const svg = styleTableLines(mathjaxConverter()(source, display))
  if (svg.includes("<merror") || svg.includes('data-mml-node="merror"')) throw new TexError("MathJax error")
  const viewBox = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg)
  if (!viewBox) throw new TexError("MathJax returned no viewBox")
  // The viewBox is in thousandths of an em.
  return { svg, width: Number(viewBox[3]) / 1000, height: Number(viewBox[4]) / 1000 }
}

// ---------------------------------------------------------------------------------------------------------------
// resvg

/** System fonts for `\text{…}` characters that MathJax's own fonts lack (umlauts, CJK, …). */
const SYSTEM_FONTS = [
  "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
  "/System/Library/Fonts/Supplemental/Times New Roman Italic.ttf",
  "/System/Library/Fonts/Supplemental/STIXTwoMath.otf",
  "/System/Library/Fonts/Supplemental/STIXGeneral.otf",
  "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/TTF/DejaVuSerif.ttf",
  "C:\\Windows\\Fonts\\times.ttf",
  "C:\\Windows\\Fonts\\arialuni.ttf",
]

let fonts: Uint8Array[] = []
let ready: Promise<void> | undefined

/** Loads the resvg WebAssembly module and fallback fonts. Safe to call more than once. */
export function initRasterizer(): Promise<void> {
  ready ??= (async () => {
    const require = createRequire(import.meta.url)
    const wasm = readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm"))
    await initWasm(wasm)
    fonts = SYSTEM_FONTS.filter((path) => existsSync(path)).map((path) => new Uint8Array(readFileSync(path)))
    widths.clear()
  })().catch((error) => {
    ready = undefined
    throw error
  })
  return ready
}

const FONT_OPTIONS = () => ({
  fontBuffers: fonts,
  loadSystemFonts: false,
  defaultFontFamily: "Times New Roman",
  serifFamily: "Times New Roman",
  sansSerifFamily: "Arial Unicode MS",
  monospaceFamily: "Arial Unicode MS",
})

const widths = new Map<string, number>()

/** Advance width of `text` at font size `size`, in the same units. Without resvg it falls back to an estimate. */
function measureText(text: string, size: number, family: string, node: any): number {
  if (!text) return 0
  const style = [node?.attributes?.["font-weight"], node?.attributes?.["font-style"]].join(" ")
  const key = `${family}|${style}|${text}`
  let width = widths.get(key)
  if (width === undefined) {
    width = ready && fonts.length > 0 ? inkWidth(text, family, style) : estimateWidth(text)
    widths.set(key, width)
  }
  return width * size
}

/** Width of `text` in em, from the ink resvg draws plus a little side bearing; spaces count a quarter em. */
function inkWidth(text: string, family: string, style: string): number {
  const SIZE = 1000
  const spaces = (text.match(/\s/g) ?? []).length
  const visible = text.replace(/\s/g, "")
  if (!visible) return spaces * 0.25
  const escaped = visible.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  const weight = /bold/.test(style) ? ' font-weight="bold"' : ""
  const italic = /italic/.test(style) ? ' font-style="italic"' : ""
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE * (visible.length + 2)}" height="${SIZE * 2}">` +
    `<text x="${SIZE / 2}" y="${SIZE * 1.4}" font-size="${SIZE}"${family ? ` font-family="${family}"` : ""}${weight}${italic}>` +
    `${escaped}</text></svg>`
  try {
    const resvg = new Resvg(svg, { font: FONT_OPTIONS() })
    try {
      const box = resvg.getBBox()
      if (!box) return estimateWidth(text)
      const width = box.width / SIZE + 0.08 + spaces * 0.25
      box.free()
      return width
    } finally {
      resvg.free()
    }
  } catch {
    return estimateWidth(text)
  }
}

function estimateWidth(text: string): number {
  let width = 0
  for (const char of text) width += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/u.test(char) ? 1 : 0.55
  return width
}

/** Rasterises an SVG at the given pixel size. `initRasterizer()` must have finished. */
export function svgToPng(svg: string, width: number): Uint8Array {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    font: FONT_OPTIONS(),
    shapeRendering: 2,
    textRendering: 1,
  })
  try {
    const image = resvg.render()
    try {
      return image.asPng()
    } finally {
      image.free()
    }
  } finally {
    resvg.free()
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Layout

/** The terminal font's size as a share of the cell height. */
const FONT_TO_CELL = 0.75

export type Layout = {
  columns: number
  rows: number
  /** Image size in pixels, before supersampling. */
  width: number
  height: number
  /** Formula size and offset inside the image, in pixels. */
  formulaWidth: number
  formulaHeight: number
  top: number
}

/** Fits a formula of `width` × `height` em onto whole terminal cells. */
export function layout(width: number, height: number, cell: CellSize, scale: number): Layout {
  const em = cell.height * FONT_TO_CELL * scale
  const formulaWidth = Math.max(1, width * em)
  const formulaHeight = Math.max(1, height * em)
  const columns = Math.max(1, Math.ceil(formulaWidth / cell.width))
  const rows = Math.max(1, Math.ceil(formulaHeight / cell.height))
  return {
    columns,
    rows,
    width: columns * cell.width,
    height: rows * cell.height,
    formulaWidth,
    formulaHeight,
    top: (rows * cell.height - formulaHeight) / 2,
  }
}

/** Places MathJax's SVG left-aligned and vertically centred on a canvas of whole cells, in the given colour. */
export function frame(svg: string, box: Layout, color: string, background?: string): string {
  const inner = svg
    .replace(/^<svg\b/, `<svg x="0" y="${box.top.toFixed(2)}"`)
    .replace(/\swidth="[^"]*"/, ` width="${box.formulaWidth.toFixed(2)}"`)
    .replace(/\sheight="[^"]*"/, ` height="${box.formulaHeight.toFixed(2)}"`)
    .replace(/\sstyle="[^"]*"/, "")
    .replaceAll("currentColor", color)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `width="${box.width}" height="${box.height}" viewBox="0 0 ${box.width} ${box.height}" color="${color}">` +
    (background ? `<rect width="${box.width}" height="${box.height}" fill="${background}"/>` : "") +
    `${inner}</svg>`
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Colours

/** `amount` of `#rrggbb` colour `a` over `b`. */
export function mix(a: string, b: string, amount: number): string {
  const channels = (color: string) => [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16))
  const [x, y] = [channels(a), channels(b)]
  return `#${x
    .map((value, i) => Math.round(value * amount + y[i]! * (1 - amount)))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`
}

/** Replaces grey placeholders with mixes of the text colour (black) and the paper colour (white). */
export function paintGrays(svg: string, color: string, paper = "#ffffff"): string {
  if (!svg.includes(GRAY_TOKEN)) return svg
  return svg.replace(new RegExp(`${GRAY_TOKEN}(\\d+)`, "g"), (_, level: string) =>
    mix(color, paper, 1 - Number(level) / 255),
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Cache

const CACHE_LIMIT = 200
const cache = new Map<string, Formula>()

/**
 * Lays out an SVG `width` × `height` em in size on whole terminal cells and rasterises it to PNG. Results are cached
 * under `key` and the options; `make` runs on a miss. `initRasterizer()` must have finished.
 */
export function renderSvg(key: string, make: () => Svg, options: FormulaOptions): Formula {
  const id = JSON.stringify([key, options])
  const hit = cache.get(id)
  if (hit) {
    // Refresh its place in the LRU order.
    cache.delete(id)
    cache.set(id, hit)
    return hit
  }
  const svg = make()
  const box = layout(svg.width, svg.height, options.cell, options.scale)
  const png = svgToPng(
    frame(paintGrays(svg.svg, options.color, options.paper), box, options.color, options.background),
    Math.round(box.width * options.density),
  )
  const formula = { png, columns: box.columns, rows: box.rows }
  cache.set(id, formula)
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
  return formula
}

/**
 * Typesets display math into a PNG that covers whole terminal cells. Results are cached. `initRasterizer()` must have
 * finished. Throws `TexError` for TeX that does not parse.
 */
export function renderFormula(tex: string, options: FormulaOptions): Formula {
  return renderSvg(`tex:${tex}`, () => texToSvg(tex, true), options)
}
