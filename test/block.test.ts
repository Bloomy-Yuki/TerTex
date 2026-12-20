import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import {
  CodeRenderable,
  ImageRenderable,
  MarkdownRenderable,
  SyntaxStyle,
  createMarkdownCodeBlockRenderer,
  type Renderable,
} from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { createMathBlockRenderer, graphicsAvailable } from "../src/block"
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
) {
  setup = await createTestRenderer({ width: 80, height: 30 })
  const { renderer } = setup
  setRendererCapabilities(renderer, capabilities)
  // The pixel size normally comes from the terminal's answer to CSI 14 t.
  if (resolution) (renderer as unknown as { _resolution: unknown })._resolution = resolution
  backgroundCalls = 0
  const math = createMathBlockRenderer(renderer, {
    color: () => "#ffffff",
    background: () => {
      backgroundCalls++
      return "#101010"
    },
    scale: 1,
    protocol: "auto",
  })
  const markdown = new MarkdownRenderable(renderer, {
    content,
    syntaxStyle: SyntaxStyle.fromStyles({ default: {} }, renderer.nativeScene),
    extensions: ["math"],
    renderBlock: createMarkdownCodeBlockRenderer({ math, latex: math }),
    width: "100%",
  })
  renderer.root.add(markdown)
  await setup.renderOnce()
  await setup.flush()
  return { renderer, markdown }
}

describe("display math", () => {
  test("becomes a Kitty image in a terminal with Kitty graphics", async () => {
    const { renderer, markdown } = await show("Before\n\n$$\n\\hat N = \\frac{Mn}{m}\n$$\n\nAfter\n", {
      kitty_graphics: true,
    })
    expect(graphicsAvailable(renderer, "auto")).toBe(true)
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
    expect(graphicsAvailable(renderer, "auto")).toBe(true)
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
    expect(graphicsAvailable(setup.renderer, "auto")).toBe(false)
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
    expect(graphicsAvailable(setup.renderer, "auto")).toBe(false)
  })
})
