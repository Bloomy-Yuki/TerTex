import { beforeAll, describe, expect, test } from "bun:test"
import { frame, initRasterizer, layout, renderFormula, texToSvg, TexError } from "../src/render"

const PNG = [0x89, 0x50, 0x4e, 0x47]
const options = { color: "#e0e0e0", cell: { width: 16, height: 34 }, scale: 1, density: 1 }

function pngSize(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

beforeAll(() => initRasterizer())

describe("texToSvg", () => {
  test("typesets display math and reports its size in em", () => {
    const svg = texToSvg("\\frac{a}{b}")
    expect(svg.svg.startsWith("<svg")).toBe(true)
    expect(svg.width).toBeGreaterThan(0.3)
    expect(svg.height).toBeGreaterThan(1)
  })

  test("supports AMS environments and extension packages", () => {
    for (const tex of [
      "\\boxed{x}",
      "\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}",
      "\\begin{cases} 1 & x > 0 \\\\ 0 & \\text{sonst} \\end{cases}",
      "\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}",
      "\\mathbb{R} \\cancel{x} \\ce{H2O} \\bra{\\psi}",
    ]) {
      expect(() => texToSvg(tex)).not.toThrow()
    }
  })

  test("throws TexError for broken or unknown TeX", () => {
    expect(() => texToSvg("\\frac{1}{")).toThrow(TexError)
    expect(() => texToSvg("\\notacommand x")).toThrow(TexError)
    expect(() => texToSvg("   ")).toThrow(TexError)
  })

  test("macros do not leak from one formula into the next", () => {
    texToSvg("\\newcommand{\\foo}{x} \\foo")
    expect(() => texToSvg("\\label{a} x")).not.toThrow()
    expect(() => texToSvg("\\label{a} y")).not.toThrow()
  })

  test("measures characters MathJax's fonts lack", () => {
    const plain = texToSvg("\\text{fur}").width
    const umlaut = texToSvg("\\text{für}").width
    expect(Math.abs(umlaut - plain)).toBeLessThan(0.15)
  })
})

describe("layout", () => {
  test("covers whole cells and centres the formula vertically", () => {
    const box = layout(2, 1.5, { width: 10, height: 20 }, 1)
    expect(box.columns).toBe(Math.ceil((2 * 15) / 10))
    expect(box.rows).toBe(Math.ceil((1.5 * 15) / 20))
    expect(box.width).toBe(box.columns * 10)
    expect(box.height).toBe(box.rows * 20)
    expect(box.top).toBeCloseTo((box.height - 1.5 * 15) / 2)
  })

  test("scale grows the formula", () => {
    expect(layout(4, 2, { width: 10, height: 20 }, 2).columns).toBeGreaterThan(
      layout(4, 2, { width: 10, height: 20 }, 1).columns,
    )
  })
})

describe("frame", () => {
  test("recolours currentColor", () => {
    const svg = texToSvg("x")
    const framed = frame(svg.svg, layout(svg.width, svg.height, { width: 10, height: 20 }, 1), "#123456")
    expect(framed).not.toContain("currentColor")
    expect(framed).toContain("#123456")
  })
})

describe("background", () => {
  test("paints an opaque background when asked", () => {
    const svg = texToSvg("x")
    const box = layout(svg.width, svg.height, { width: 10, height: 20 }, 1)
    expect(frame(svg.svg, box, "#ffffff", "#101010")).toContain('fill="#101010"')
    expect(frame(svg.svg, box, "#ffffff")).not.toContain("<rect")
  })
})

describe("renderFormula", () => {
  test("returns a PNG that exactly covers its cells", () => {
    const formula = renderFormula("\\sum_{i=1}^n x_i", options)
    expect(Array.from(formula.png.slice(0, 4))).toEqual(PNG)
    expect(pngSize(formula.png)).toEqual({ width: formula.columns * 16, height: formula.rows * 34 })
  })

  test("supersamples by density", () => {
    const formula = renderFormula("\\sqrt{2}", { ...options, density: 2 })
    expect(pngSize(formula.png).width).toBe(formula.columns * 16 * 2)
  })

  test("caches identical requests", () => {
    expect(renderFormula("e^{i\\pi}", options)).toBe(renderFormula("e^{i\\pi}", options))
  })
})
