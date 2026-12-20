/**
 * Server part: tells the model how this terminal shows math, so it puts real formulas in display blocks, which
 * TerTex typesets, and keeps inline math short, since inline math stays one row of Unicode text.
 * Disable with the plugin option `"hint": false`.
 */
import { Plugin } from "@opencode/plugin"

export const HINT = [
  "Math rendering: the user's terminal typesets display math with MathJax.",
  "Put every formula with fractions, sums, integrals, roots, binomials, matrices, cases, aligned equations or",
  "stacked sub- and superscripts in a display block: `$$` on its own line, the TeX, then `$$` on its own line.",
  "Any MathJax LaTeX works there (\\boxed, aligned, cases, pmatrix, \\text, …).",
  "Inline math (`$…$`) is flattened to one row of Unicode text, so keep it to short expressions such as $x_i$,",
  "$n \\ge 1$ or $\\hat N$. Do not put math in code fences unless the user asks for LaTeX source.",
].join(" ")

export default Plugin.define({
  id: "tertex",
  async setup(context) {
    if (context.options.hint === false) return
    await context.session.hook("context", (event) => {
      event.system.push({ type: "text", text: HINT })
    })
  },
})
