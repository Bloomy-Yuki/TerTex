/**
 * Server part: tells the model how this terminal shows math, so it puts real formulas in display blocks, which
 * TerTex typesets, and keeps inline math short, since inline math stays one row of Unicode text. When TeX is
 * installed it also offers ```tikz blocks for diagrams.
 * Disable with the plugin option `"hint": false`; `"tikz": false` drops only the TikZ part. As in the TUI part, TikZ
 * counts as available only where TeX can be sandboxed, unless `"tikz": "unsandboxed"`.
 */
import { Plugin } from "@opencode/plugin"
import { findTex, sandboxAvailable } from "./tikz"

export const HINT = [
  "Math rendering: the user's terminal typesets display math with MathJax.",
  "Put every formula with fractions, sums, integrals, roots, binomials, matrices, cases, aligned equations or",
  "stacked sub- and superscripts in a display block: `$$` on its own line, the TeX, then `$$` on its own line.",
  "Any MathJax LaTeX works there (\\boxed, aligned, cases, pmatrix, \\text, …).",
  "Inline math (`$…$`) is flattened to one row of Unicode text, so keep it to short expressions such as $x_i$,",
  "$n \\ge 1$ or $\\hat N$. Do not put math in code fences unless the user asks for LaTeX source.",
].join(" ")

export const TIKZ_HINT = [
  "Diagrams: the terminal also compiles TikZ with LaTeX and shows it as an image.",
  "For a figure, graph, commutative diagram, plot or circuit, write a ```tikz code block holding a tikzpicture",
  "(or tikzcd, or circuitikz); no \\documentclass or \\begin{document} is needed.",
  "tikz-cd, pgfplots, circuitikz and chemfig load when used, as do common TikZ libraries (arrows.meta, calc,",
  "positioning, shapes, decorations, patterns, matrix, automata, …); put \\usepackage or \\usetikzlibrary lines",
  "at the top of the block for anything else. Draw in the default colour, which shows as the terminal's text",
  "colour, and add colours only where they carry meaning. Keep pictures under about 12 cm wide.",
].join(" ")

export default Plugin.define({
  id: "tertex",
  async setup(context) {
    if (context.options.hint === false) return
    const texbin = typeof context.options.texbin === "string" ? context.options.texbin : undefined
    const tikz =
      context.options.tikz !== false &&
      findTex(texbin) !== undefined &&
      (sandboxAvailable() || context.options.tikz === "unsandboxed")
    const text = tikz ? `${HINT}\n${TIKZ_HINT}` : HINT
    await context.session.hook("context", (event) => {
      event.system.push({ type: "text", text })
    })
  },
})
