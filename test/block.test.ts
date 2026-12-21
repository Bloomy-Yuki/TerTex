import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import * as core from "@opentui/core"
import {
  CodeRenderable,
  ImageRenderable,
  MarkdownRenderable,
  TextRenderable,
  SyntaxStyle,
  createMarkdownCodeBlockRenderer,
  type Renderable,
} from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import type { TikzEngine, TikzResult } from "../src/tikz"
import { tikzSvg } from "../src/tikz"
import {
  copyText,
  createMathBlockRenderer,
  formulaImageClass,
  graphicsAvailable,
  imageSupport,
  registrationStep,
  mix,
  selectionTouches,
} from "../src/block"
import { initRasterizer } from "../src/render"

let setup: TestRendererSetup | undefined

beforeAll(() => initRasterizer())
afterEach(async () => {
  await setup?.dispose()
  setup = undefined
})

function find<T>(node: Renderable, type: abstract new (...args: any[]) => T): T[] {
  const found: T[] = node instanceof type ? [node as T] : []
  for (const child of node.getChildren()) found.push(...find(child as Renderable, type))
  return found
}

let backgroundCalls = 0

async function show(
  content: string,
  capabilities: Parameters<typeof setRendererCapabilities>[1],
  resolution?: { width: number; height: number },
  extra: Partial<Parameters<typeof createMathBlockRenderer>[2]> = {},
) {
  setup = await createTestRenderer({ width: 80, height: 30 })
  const { renderer } = setup
  setRendererCapabilities(renderer, capabilities)
  // The pixel size normally comes from the terminal's answer to CSI 14 t.
  if (resolution) (renderer as unknown as { _resolution: unknown })._resolution = resolution
  backgroundCalls = 0
  const math = createMathBlockRenderer(core, renderer, {
    color: () => "#ffffff",
    background: () => {
      backgroundCalls++
      return "#101010"
    },
    highlight: () => "#404040",
    scale: 1,
    protocol: "auto",
    ...extra,
  })
  const markdown = new MarkdownRenderable(renderer, {
    content,
    syntaxStyle: SyntaxStyle.fromStyles({ default: {} }, renderer.nativeScene),
    extensions: ["math"],
    renderBlock: createMarkdownCodeBlockRenderer({ math, latex: math, tikz: math }),
    width: "100%",
  })
  renderer.root.add(markdown)
  await setup.renderOnce()
  await setup.flush()
  return { renderer, markdown, setup }
}

describe("display math", () => {
  test("becomes a Kitty image in a terminal with Kitty graphics", async () => {
    const { renderer, markdown } = await show("Before\n\n$$\n\\hat N = \\frac{Mn}{m}\n$$\n\nAfter\n", {
      kitty_graphics: true,
    })
    expect(graphicsAvailable(core, renderer, "auto")).toBe(true)
    const images = find(markdown, ImageRenderable)
    expect(images).toHaveLength(1)
    await images[0]!.loadPromise
    expect(images[0]!.loadError).toBeNull()
    expect(images[0]!.effectiveProtocol).toBe("kitty")
    expect(images[0]!.width).toBeGreaterThan(3)
  })

  test("becomes an opaque Sixel image in a Sixel terminal (xterm.js with the image add-on)", async () => {
    const { renderer, markdown } = await show("$$\n\\sum_{i=1}^n i = \\frac{n(n+1)}{2}\n$$\n", { sixel: true }, {
      width: 800,
      height: 600,
    })
    expect(graphicsAvailable(core, renderer, "auto")).toBe(true)
    const images = find(markdown, ImageRenderable)
    expect(images).toHaveLength(1)
    await images[0]!.loadPromise
    expect(images[0]!.effectiveProtocol).toBe("sixel")
    expect(backgroundCalls).toBe(1)
  })

  test("Kitty images keep a transparent background", async () => {
    await show("$$\nx^2\n$$\n", { kitty_graphics: true })
    expect(backgroundCalls).toBe(0)
  })

  test("Sixel without a pixel size is not enough", async () => {
    setup = await createTestRenderer({ width: 80, height: 30 })
    setRendererCapabilities(setup.renderer, { sixel: true, kitty_graphics: false })
    expect(graphicsAvailable(core, setup.renderer, "auto")).toBe(false)
  })

  test("```latex fences are typeset too", async () => {
    const { markdown } = await show("```latex\n\\int_0^1 x\\,dx\n```\n", { kitty_graphics: true })
    expect(find(markdown, ImageRenderable)).toHaveLength(1)
  })

  test("broken TeX falls back to the source", async () => {
    const { markdown } = await show("$$\n\\frac{1}{\n$$\n", { kitty_graphics: true })
    expect(find(markdown, ImageRenderable)).toHaveLength(0)
    expect(find(markdown, CodeRenderable).length).toBeGreaterThan(0)
  })

  test("a block that is still streaming shows its source", async () => {
    const { markdown } = await show("$$\n\\frac{a}{b}", { kitty_graphics: true })
    expect(find(markdown, ImageRenderable)).toHaveLength(0)
  })

  test("terminals without graphics are detected", async () => {
    setup = await createTestRenderer({ width: 80, height: 30 })
    setRendererCapabilities(setup.renderer, { kitty_graphics: false, sixel: false })
    expect(graphicsAvailable(core, setup.renderer, "auto")).toBe(false)
  })
})

describe("copying", () => {
  test("block.ts takes OpenTUI's classes from the plugin and imports only types itself", () => {
    // OpenCode gives its OpenTUI to the entry file only. A class from TerTex's own copy gets renderable numbers that
    // clash with OpenCode's, and clicks on a formula then land on one of OpenCode's boxes.
    const source = readFileSync(new URL("../src/block.ts", import.meta.url), "utf8")
    const imports = [...source.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"@opentui\/core"/gms)]
    expect(imports.length).toBeGreaterThan(0)
    for (const match of imports) expect(match[1]).toBe("type ")
  })

  test("formulas are built on the ImageRenderable they are given", async () => {
    const { markdown } = await show("$$\nx\n$$\n", { kitty_graphics: true })
    const [image] = find(markdown, formulaImageClass(core))
    expect(image).toBeInstanceOf(ImageRenderable)
  })

  const box = { x: 10, y: 5, width: 8, height: 3 }

  test("a selection touches the formula's cells in reading order", () => {
    // Inside, in either direction.
    expect(selectionTouches({ x: 12, y: 6 }, { x: 12, y: 6 }, box)).toBe(true)
    expect(selectionTouches({ x: 0, y: 9 }, { x: 0, y: 2 }, box)).toBe(true)
    // Ends before the formula on its first row, or starts after it on its last.
    expect(selectionTouches({ x: 0, y: 2 }, { x: 9, y: 5 }, box)).toBe(false)
    expect(selectionTouches({ x: 18, y: 7 }, { x: 5, y: 9 }, box)).toBe(false)
    // Rows above or below.
    expect(selectionTouches({ x: 0, y: 0 }, { x: 70, y: 4 }, box)).toBe(false)
    // Passes through a row of the formula from the left margin.
    expect(selectionTouches({ x: 40, y: 5 }, { x: 0, y: 7 }, box)).toBe(true)
  })

  test("copies as $$ display math with the delimiters on their own lines when there is room", () => {
    expect(copyText("\\frac{a}{b}", 3)).toBe("$$\n\\frac{a}{b}\n$$")
    expect(copyText("a &= b \\\\\n\nc &= d", 5)).toBe("$$\na &= b \\\\\nc &= d\n$$")
  })

  test("never returns more lines than the image has rows", () => {
    expect(copyText("x^2", 1)).toBe("$$ x^2 $$")
    expect(copyText("a \\\\\nb", 2)).toBe("$$ a \\\\\nb $$")
    const folded = copyText("a % note\nb\nc\nd\ne", 2)
    expect(folded.split("\n")).toHaveLength(2)
    expect(folded).toBe("$$ a b c\nd e $$")
    // An escaped percent sign is TeX, not a comment.
    expect(copyText("50\\% \\\\\nx", 1)).toBe("$$ 50\\% \\\\ x $$")
  })

  test("mixes colours", () => {
    expect(mix("#ffffff", "#000000", 0.25)).toBe("#404040")
    expect(mix("#102030", "#102030", 0.5)).toBe("#102030")
  })

  test("dragging across a formula copies its TeX between the text around it", async () => {
    const { renderer, markdown, setup } = await show("Before\n\n$$\n\\hat N = \\frac{Mn}{m}\n$$\n\nAfter\n", {
      kitty_graphics: true,
    })
    const [image] = find(markdown, formulaImageClass(core))
    expect(image).toBeDefined()
    await image!.loadPromise
    const plain = image!.source
    await setup.mockMouse.drag(0, 0, 5, image!.y + image!.height + 1)
    await setup.renderOnce()
    const text = renderer.getSelection()?.getSelectedText() ?? ""
    expect(text).toContain("Before")
    expect(text).toContain("\\hat N = \\frac{Mn}{m}")
    expect(text).toContain("$$")
    expect(text.indexOf("Before")).toBeLessThan(text.indexOf("\\hat N"))
    // Highlighted while selected, plain again once the selection is cleared.
    expect(image!.hasSelection()).toBe(true)
    expect(image!.source).not.toBe(plain)
    renderer.clearSelection()
    expect(image!.hasSelection()).toBe(false)
    expect(image!.source).toBe(plain)
  })

  test("double-clicking a formula selects all of it", async () => {
    const { renderer, markdown, setup } = await show("$$\nE = mc^2\n$$\n", { kitty_graphics: true })
    const [image] = find(markdown, formulaImageClass(core))
    await setup.mockMouse.doubleClick(image!.x + 1, image!.y)
    // The selection ends inside the image, so nothing below it can collide: the full source, delimiters on their own lines.
    expect(renderer.getSelection()?.getSelectedText()).toBe("$$\nE = mc^2\n$$")
  })
})

/** dvisvgm-style output: single quotes, a viewBox in big points, black and white fills, one red stroke. */
const DVISVGM = `<?xml version='1.0' encoding='UTF-8'?>
<svg version='1.1' xmlns='http://www.w3.org/2000/svg' width='99.626pt' height='49.813pt' viewBox='-10 -40 99.626 49.813'>
<g id='page1'><g fill='#000' stroke='#000'><path d='M0 0H50' fill='none'/></g>
<g fill='#fff'><path d='M0 0H10V-10H0Z'/></g><g stroke='#f00'><path d='M0 0L20-20' fill='none'/></g></g></svg>`

/** A TikZ engine that answers from a fixed result, after the test releases it. */
function stubEngine(result: () => TikzResult) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const engine: TikzEngine = {
    tools: { latex: "/bin/latex", dvisvgm: "/bin/dvisvgm" },
    sandboxed: true,
    lookup: () => undefined,
    compile: async () => {
      await gate
      return result()
    },
  }
  return { engine, release }
}

describe("tikz blocks", () => {
  const source = "```tikz\n\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\end{tikzpicture}\n```\n"

  test("show their source while compiling, then the picture", async () => {
    const { engine, release } = stubEngine(() => ({ svg: tikzSvg(DVISVGM) }))
    const { markdown, setup } = await show(source, { kitty_graphics: true }, undefined, { tikz: engine, paper: () => "#101010" })
    const FormulaImage = formulaImageClass(core)
    const [code] = find(markdown, CodeRenderable)
    expect(code).toBeDefined()
    expect(code!.visible).toBe(true)
    expect(find(markdown, FormulaImage)).toHaveLength(0)

    release()
    await setup.waitFor(() => find(markdown, FormulaImage).length === 1)
    await setup.renderOnce()
    const [image] = find(markdown, FormulaImage)
    expect(image!.width).toBeGreaterThan(5)
    expect(code!.visible).toBe(false)
    // Copies as the fence.
    await setup.mockMouse.doubleClick(image!.x + 1, image!.y)
    expect(setup.renderer.getSelection()?.getSelectedText()).toBe(
      "```tikz\n\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\end{tikzpicture}\n```",
    )
  })

  test("show the first TeX error under the source", async () => {
    const { engine, release } = stubEngine(() => ({ error: "Undefined control sequence. (at \\foo)" }))
    const { markdown, setup } = await show(source, { kitty_graphics: true }, undefined, {
      tikz: engine,
      errorColor: () => "#ff0000",
    })
    release()
    await setup.waitFor(() => find(markdown, TextRenderable).some((text) => text.plainText.startsWith("TikZ:")))
    const error = find(markdown, TextRenderable).find((text) => text.plainText.startsWith("TikZ:"))
    expect(error!.plainText).toBe("TikZ: Undefined control sequence. (at \\foo)")
    expect(find(markdown, CodeRenderable)[0]!.visible).toBe(true)
  })

  test("a compiled picture shows at once", async () => {
    const engine: TikzEngine = {
      tools: { latex: "/bin/latex", dvisvgm: "/bin/dvisvgm" },
      sandboxed: true,
      lookup: () => ({ svg: tikzSvg(DVISVGM) }),
      compile: () => Promise.reject(new Error("not called")),
    }
    const { markdown } = await show(source, { kitty_graphics: true }, undefined, { tikz: engine })
    expect(find(markdown, formulaImageClass(core))).toHaveLength(1)
    expect(find(markdown, CodeRenderable)).toHaveLength(0)
  })

  test("stay source without TeX, and a latex fence with a picture is TikZ, not math", async () => {
    const { markdown } = await show(source, { kitty_graphics: true })
    expect(find(markdown, formulaImageClass(core))).toHaveLength(0)
    expect(find(markdown, CodeRenderable)).toHaveLength(1)
    await setup?.dispose()
    const latex = await show("```latex\n\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}\n```\n", { kitty_graphics: true })
    expect(find(latex.markdown, formulaImageClass(core))).toHaveLength(0)
  })
})

describe("registration", () => {
  test("image support is yes, pending until the pixel size is known (Sixel), or no", async () => {
    setup = await createTestRenderer({ width: 80, height: 30 })
    const { renderer } = setup
    setRendererCapabilities(renderer, { kitty_graphics: true, sixel: false })
    expect(imageSupport(core, renderer, "auto")).toBe("yes")
    setRendererCapabilities(renderer, { kitty_graphics: false, sixel: true })
    expect(imageSupport(core, renderer, "auto")).toBe("pending")
    ;(renderer as unknown as { _resolution: unknown })._resolution = { width: 800, height: 600 }
    expect(imageSupport(core, renderer, "auto")).toBe("yes")
    setRendererCapabilities(renderer, { kitty_graphics: false, sixel: false })
    expect(imageSupport(core, renderer, "auto")).toBe("no")
  })

  test("a resize makes a Sixel terminal pending again, and that keeps TerTex registered", async () => {
    const { renderer, setup: current } = await show("$$\nx^2\n$$\n", { sixel: true }, { width: 800, height: 600 })
    expect(imageSupport(core, renderer, "auto")).toBe("yes")
    current.resize(60, 30)
    // OpenTUI forgets the pixel size on resize and asks the terminal again.
    expect(renderer.resolution).toBeNull()
    expect(imageSupport(core, renderer, "auto")).toBe("pending")
    expect(registrationStep("pending", true)).toBe("keep")
  })

  test("steps", () => {
    expect(registrationStep("yes", false)).toBe("register")
    expect(registrationStep("yes", true)).toBe("keep")
    expect(registrationStep("no", true)).toBe("unregister")
    expect(registrationStep("no", false)).toBe("keep")
    expect(registrationStep("pending", false)).toBe("recheck")
    expect(registrationStep("pending", true)).toBe("keep")
  })
})
