import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { copyFence } from "../src/block"
import { GRAY_TOKEN, paintGrays } from "../src/render"
import {
  buildDocument,
  createTikzEngine,
  findTex,
  isTikz,
  sandboxAvailable,
  sandboxProfile,
  texError,
  tikzSvg,
} from "../src/tikz"

describe("which blocks are TikZ", () => {
  test("tikz fences, and latex or tex fences with a picture", () => {
    expect(isTikz("tikz", "\\draw (0,0) -- (1,1);")).toBe(true)
    expect(isTikz("latex", "\\begin{tikzpicture}\\draw (0,0);\\end{tikzpicture}")).toBe(true)
    expect(isTikz("tex", "\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}")).toBe(true)
    expect(isTikz("latex", "\\frac{a}{b}")).toBe(false)
    expect(isTikz("math", "\\begin{tikzpicture}\\end{tikzpicture}")).toBe(false)
    expect(isTikz(undefined, "\\begin{tikzpicture}\\end{tikzpicture}")).toBe(false)
  })
})

describe("the document", () => {
  test("wraps a bare picture, with the dvisvgm driver before the class", () => {
    const doc = buildDocument("\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}")
    const lines = doc.split("\n")
    expect(lines[0]).toBe("\\def\\pgfsysdriver{pgfsys-dvisvgm.def}")
    expect(lines[1]).toStartWith("\\documentclass")
    expect(doc).toContain("\\begin{document}\n\\begin{tikzpicture}")
    expect(doc).toEndWith("\\end{document}\n")
    // Heavy packages only when used.
    expect(doc).not.toContain("pgfplots")
    expect(doc).not.toContain("tikz-cd")
  })

  test("loads packages the source uses", () => {
    expect(buildDocument("\\begin{tikzcd} A \\end{tikzcd}")).toContain("\\usepackage{tikz-cd}")
    expect(buildDocument("\\begin{tikzpicture}\\begin{axis}\\addplot {x};\\end{axis}\\end{tikzpicture}")).toContain(
      "\\usepackage{pgfplots}",
    )
    expect(buildDocument("\\begin{circuitikz}\\end{circuitikz}")).toContain("\\usepackage{circuitikz}")
  })

  test("moves leading preamble lines before \\begin{document}", () => {
    const doc = buildDocument("\\usepackage{xcolor}\n\\usetikzlibrary{mindmap}\n\\begin{tikzpicture}\\end{tikzpicture}")
    expect(doc.indexOf("\\usetikzlibrary{mindmap}")).toBeLessThan(doc.indexOf("\\begin{document}"))
    expect(doc.indexOf("\\begin{tikzpicture}")).toBeGreaterThan(doc.indexOf("\\begin{document}"))
  })

  test("keeps a TikZJax-style document, adding the class it lacks", () => {
    const doc = buildDocument("\\usepackage{circuitikz}\n\\begin{document}\n\\begin{circuitikz}\\end{circuitikz}\n\\end{document}")
    expect(doc.match(/\\begin\{document\}/g)).toHaveLength(1)
    expect(doc).toContain("\\documentclass")
    const full = buildDocument("\\documentclass{article}\n\\begin{document}\nx\n\\end{document}")
    expect(full.match(/\\documentclass/g)).toHaveLength(1)
    expect(full).toStartWith("\\def\\pgfsysdriver")
  })
})

describe("dvisvgm's SVG", () => {
  const raw = `<?xml version='1.0' encoding='UTF-8'?>
<svg version='1.1' xmlns='http://www.w3.org/2000/svg' width='99.626pt' height='49.813pt' viewBox='-10 -40 99.626 49.813'>
<g fill='#000' stroke='#000'><path d='M0 0H50' fill='none'/></g><g fill='#ccc'><path d='M0 0H1'/></g>
<g fill='#fff'><path d='M0 0H10V-10H0Z'/></g><g stroke='#f00'><path d='M0 0L20-20' fill='none'/></g></svg>`

  test("is sized in em of TeX's 10 pt and gets a double-quoted root", () => {
    const svg = tikzSvg(raw)
    expect(svg.width).toBeCloseTo(10, 3)
    expect(svg.height).toBeCloseTo(5, 3)
    expect(svg.svg).toStartWith("<svg ")
    expect(svg.svg).toContain('width="99.626" height="49.813" viewBox="-10 -40 99.626 49.813"')
    expect(svg.svg).not.toContain("<?xml")
  })

  test("greys become tokens, colours stay, and reading its own output back changes nothing", () => {
    const svg = tikzSvg(raw)
    expect(svg.svg).toContain(`fill="${GRAY_TOKEN}0"`)
    expect(svg.svg).toContain(`stroke="${GRAY_TOKEN}0"`)
    expect(svg.svg).toContain(`fill="${GRAY_TOKEN}204"`)
    expect(svg.svg).toContain(`fill="${GRAY_TOKEN}255"`)
    expect(svg.svg).toContain("stroke='#f00'")
    const again = tikzSvg(svg.svg)
    expect(again.width).toBeCloseTo(svg.width, 9)
    expect(again.svg.match(new RegExp(GRAY_TOKEN, "g"))!.length).toBe(svg.svg.match(new RegExp(GRAY_TOKEN, "g"))!.length + 1)
  })

  test("greys are painted between the text colour and the paper", () => {
    expect(paintGrays(`fill="${GRAY_TOKEN}0"`, "#e0e0e0", "#101010")).toBe('fill="#e0e0e0"')
    expect(paintGrays(`fill="${GRAY_TOKEN}255"`, "#e0e0e0", "#101010")).toBe('fill="#101010"')
    expect(paintGrays(`fill="${GRAY_TOKEN}204"`, "#ffffff", "#000000")).toBe('fill="#333333"')
  })
})

describe("errors and copying", () => {
  test("the first TeX error with where it stopped", () => {
    const log = "This is pdfTeX\n! Undefined control sequence.\nl.7 \\draw \\foo\n                (0,0);\n"
    expect(texError(log)).toBe("Undefined control sequence. (at \\draw \\foo)")
    expect(texError("nothing here")).toBe("LaTeX failed")
  })

  test("copies as a fence when there is room, else the folded source", () => {
    expect(copyFence("tikz", "\\draw (0,0);\n\\draw (1,1);", 4)).toBe("```tikz\n\\draw (0,0);\n\\draw (1,1);\n```")
    expect(copyFence("tikz", "\\draw (0,0); % a\n\\draw (1,1);", 1)).toBe("\\draw (0,0); \\draw (1,1);")
    expect(copyFence("tikz", "a\nb\nc", Infinity)).toBe("```tikz\na\nb\nc\n```")
  })
})

describe("the sandbox profile", () => {
  test("denies the network and the home folder, allows the build folder and TeX's folders", () => {
    const profile = sandboxProfile({ read: ["/usr/local/texlive/2026", '/odd "path"'], write: ["/Users/x/Library/texlive"] })
    expect(profile).toContain("(deny network*)")
    expect(profile).toMatch(/\(deny file-read\* \(subpath "\/Users"\)/)
    expect(profile).toContain('(allow file-read* (subpath (param "BUILD")) (subpath "/usr/local/texlive/2026")')
    expect(profile).toContain('(subpath "/odd \\"path\\"")')
    expect(profile).toContain('(deny file-write* (subpath "/"))')
    expect(profile).toContain('(allow file-write* (subpath (param "BUILD"))')
  })
})

// ---------------------------------------------------------------------------------------------------------------
// With the real TeX, sandboxed. Skipped where TeX or the sandbox is missing.

const live = findTex() !== undefined && sandboxAvailable()
const cacheDir = mkdtempSync(join(tmpdir(), "tertex-tikz-cache-"))
afterAll(() => rmSync(cacheDir, { recursive: true, force: true }))

describe.if(live)("compiling with TeX", () => {
  const engine = createTikzEngine({ cacheDir, timeout: 4000 })!

  test("is sandboxed", () => {
    expect(engine.sandboxed).toBe(true)
  })

  test("a tikzpicture and a tikzcd become SVG, cached on disk", async () => {
    const picture = buildDocument("\\begin{tikzpicture}\\draw[->] (0,0) -- (2,0) node[right] {$x$};\\end{tikzpicture}")
    const result = await engine.compile(picture)
    expect("svg" in result).toBe(true)
    if ("svg" in result) expect(result.svg.width).toBeGreaterThan(2)
    const cd = await engine.compile(buildDocument("\\begin{tikzcd} A \\arrow[r, \"f\"] & B \\end{tikzcd}"))
    expect("svg" in cd).toBe(true)
    expect(readdirSync(cacheDir).filter((name) => name.endsWith(".svg")).length).toBe(2)
    // A new engine finds it on disk without compiling.
    expect(createTikzEngine({ cacheDir })!.lookup(picture)).toBeDefined()
  }, 20_000)

  test("compiles each document once, however often it is asked for", async () => {
    const doc = buildDocument("\\begin{tikzpicture}\\draw (0,0) circle (1);\\end{tikzpicture}")
    const [a, b] = [engine.compile(doc), engine.compile(doc)]
    expect(a).toBe(b)
    await a
  }, 20_000)

  test("reports TeX errors", async () => {
    const result = await engine.compile(buildDocument("\\begin{tikzpicture}\\draw \\nosuchmacro;\\end{tikzpicture}"))
    expect("error" in result && result.error).toStartWith("Undefined control sequence.")
  }, 20_000)

  test("can't read files in the home folder", async () => {
    const home = process.env.HOME!
    for (const read of [`\\input{${home}/.zshrc}`, "\\input{~/.zshrc}", `\\newread\\r\\openin\\r=${home}/.zshrc \\ifeof\\r\\errmessage{blocked}\\else\\errmessage{opened}\\fi`]) {
      const result = await engine.compile(buildDocument(`\\begin{tikzpicture}\\node {${read}};\\end{tikzpicture}`))
      expect("error" in result).toBe(true)
      if ("error" in result) expect(result.error).not.toContain("opened")
    }
  }, 30_000)

  test("can't run commands or write outside its folder", async () => {
    const marker = join(tmpdir(), `tertex-sandbox-${process.pid}`)
    await engine.compile(buildDocument(`\\immediate\\write18{touch ${marker}-a}\\begin{tikzpicture}\\draw (0,0);\\end{tikzpicture}`))
    await engine.compile(
      buildDocument(
        `\\newwrite\\f\\immediate\\openout\\f=${marker}-b.tex\\immediate\\write\\f{x}\\immediate\\closeout\\f\\begin{tikzpicture}\\draw (0,0);\\end{tikzpicture}`,
      ),
    )
    expect(existsSync(`${marker}-a`)).toBe(false)
    expect(existsSync(`${marker}-b.tex`)).toBe(false)
  }, 30_000)

  test("stops TeX that runs too long", async () => {
    const quick = createTikzEngine({ cacheDir: false, timeout: 1000 })!
    const result = await quick.compile(buildDocument("\\def\\x{\\x}\\x"))
    expect("error" in result && result.error).toContain("took longer")
  }, 20_000)
})
