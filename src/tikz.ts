/**
 * TikZ: compiles ```tikz blocks with the user's TeX installation (`latex` → DVI → `dvisvgm`) into SVG, sandboxed
 * and cached. No OpenTUI or OpenCode dependencies, so the server part can use `findTex` too.
 *
 * TeX reads any file it is asked to: since TeX Live 2026 `openin_any` has no effect. A picture written by the model
 * could `\input` a private file and draw it. On macOS every TeX run therefore goes through `sandbox-exec` with no
 * network and no reads under the home folder except TeX's own; elsewhere TikZ needs `"tikz": "unsandboxed"`.
 */
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { accessSync, constants, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import type { Svg } from "./render"

/** Prefix of a grey placeholder in an SVG, followed by its level from 0 (black) to 255 (white). */
export const GRAY_TOKEN = "tertex-gray-"

// ---------------------------------------------------------------------------------------------------------------
// Which blocks

const TIKZ_ENVIRONMENT = /\\begin\s*\{(?:tikzpicture|tikzcd|circuitikz)\}/

/** ```tikz fences, and ```latex / ```tex fences that hold a TikZ picture. */
export function isTikz(lang: string | undefined, text: string): boolean {
  const language = (lang ?? "").toLowerCase()
  if (language === "tikz") return true
  return (language === "latex" || language === "tex") && TIKZ_ENVIRONMENT.test(text)
}

// ---------------------------------------------------------------------------------------------------------------
// The document

/** pgf's driver that writes SVG specials, which `dvisvgm` turns into paths without Ghostscript. */
const DRIVER = "\\def\\pgfsysdriver{pgfsys-dvisvgm.def}"
const CLASS = "\\documentclass[tikz,border=2pt]{standalone}"
const LIBRARIES =
  "\\usetikzlibrary{arrows.meta,calc,positioning,shapes,decorations.pathreplacing,decorations.markings," +
  "patterns,intersections,backgrounds,fit,matrix,automata,quotes,angles}"

/** Preamble commands that may lead a TikZJax-style block, before its picture. */
const PREAMBLE_LINE = /^\s*\\(?:usepackage|RequirePackage|usetikzlibrary|usepgfplotslibrary|pgfplotsset|tikzset)\b/

/**
 * A complete LaTeX document for a block's source. A source with its own `\begin{document}` keeps it (TikZJax blocks
 * list `\usepackage` lines and then the document); a bare picture is wrapped. Either way pgf draws through its
 * dvisvgm driver. Packages load only when the source uses them, since pgfplots alone adds most of a second.
 */
export function buildDocument(source: string): string {
  const text = source.replace(/\s+$/, "")
  const packages = ["\\usepackage{amsmath,amssymb}"]
  if (/\\begin\s*\{tikzcd\}/.test(text)) packages.push("\\usepackage{tikz-cd}")
  if (/\\begin\s*\{(?:axis|semilogxaxis|semilogyaxis|loglogaxis|polaraxis)\}|\\addplot/.test(text)) {
    packages.push("\\usepackage{pgfplots}", "\\pgfplotsset{compat=1.18}")
  }
  if (/\\begin\s*\{circuitikz\}|\\ctikzset/.test(text)) packages.push("\\usepackage{circuitikz}")
  if (/\\chemfig\b/.test(text)) packages.push("\\usepackage{chemfig}")
  const preamble = [CLASS, ...packages, LIBRARIES]

  if (/\\begin\s*\{document\}/.test(text)) {
    if (/\\documentclass\b/.test(text)) return `${DRIVER}\n${text}\n`
    return `${DRIVER}\n${preamble.join("\n")}\n${text}\n`
  }
  const lines = text.split("\n")
  let split = 0
  while (split < lines.length && (PREAMBLE_LINE.test(lines[split]!) || lines[split]!.trim() === "")) split++
  return [
    DRIVER,
    ...preamble,
    ...lines.slice(0, split),
    "\\begin{document}",
    ...lines.slice(split),
    "\\end{document}",
    "",
  ].join("\n")
}

// ---------------------------------------------------------------------------------------------------------------
// TeX

export type TexTools = { latex: string; dvisvgm: string }

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** TeX Live's `bin/<platform>` folders, newest year first. */
function texLiveBins(): string[] {
  const root = "/usr/local/texlive"
  try {
    return readdirSync(root)
      .filter((year) => /^\d{4}$/.test(year))
      .sort()
      .reverse()
      .flatMap((year) => {
        try {
          return readdirSync(join(root, year, "bin")).map((platform) => join(root, year, "bin", platform))
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

/**
 * Finds `latex` and `dvisvgm` in `texbin`, or on `PATH` and TeX's usual folders. OpenCode's background service may
 * run without the login shell's `PATH`, which is where MacTeX adds `/Library/TeX/texbin`.
 */
export function findTex(texbin?: string): TexTools | undefined {
  const exe = process.platform === "win32" ? ".exe" : ""
  const folders = texbin
    ? [texbin]
    : [
        ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
        "/Library/TeX/texbin",
        ...texLiveBins(),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
      ]
  for (const folder of folders) {
    const latex = join(folder, `latex${exe}`)
    const dvisvgm = join(folder, `dvisvgm${exe}`)
    if (executable(latex) && executable(dvisvgm)) return { latex, dvisvgm }
  }
  return undefined
}

// ---------------------------------------------------------------------------------------------------------------
// Sandbox

const SANDBOX_EXEC = "/usr/bin/sandbox-exec"

/** Whether TeX runs can be sandboxed here: macOS's `sandbox-exec`. */
export function sandboxAvailable(): boolean {
  return process.platform === "darwin" && executable(SANDBOX_EXEC)
}

/** Folders TeX itself reads and writes: its installation, and the user's TEXMFHOME, TEXMFVAR and TEXMFCONFIG. */
export type TexTrees = { read: string[]; write: string[] }

/** TeX's folders for `tools`, from `kpsewhich`, with MacTeX's defaults if that fails. */
export async function texTrees(tools: TexTools): Promise<TexTrees> {
  const home = homedir()
  // The installation: `<root>/bin/<platform>/latex`, after following MacTeX's /Library/TeX/texbin link.
  let root = dirname(dirname(dirname(tools.latex)))
  try {
    root = dirname(dirname(dirname(realpathSync(tools.latex))))
  } catch {}
  let user = [join(home, "Library", "texmf"), join(home, "Library", "texlive")]
  const kpsewhich = join(dirname(tools.latex), process.platform === "win32" ? "kpsewhich.exe" : "kpsewhich")
  if (executable(kpsewhich)) {
    const result = await run(kpsewhich, ["-expand-var=$TEXMFHOME|$TEXMFVAR|$TEXMFCONFIG"], tmpdir(), 5000, undefined)
      .then((r) => r.stdout.trim().split("|").filter((path) => path.startsWith("/")))
      .catch(() => [])
    if (result.length > 0) user = result
  }
  return { read: [root, ...user], write: user }
}

const quote = (path: string) => `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`

/**
 * A `sandbox-exec` profile: no network; no reads under /Users, /Volumes or the home folder except the build folder
 * (the `BUILD` parameter) and TeX's own folders; writes only there and in TeX's user folders (font caches).
 */
export function sandboxProfile(trees: TexTrees): string {
  const home = homedir()
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    `(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath ${quote(home)}))`,
    `(allow file-read* (subpath (param "BUILD"))${trees.read.map((path) => ` (subpath ${quote(path)})`).join("")})`,
    '(deny file-write* (subpath "/"))',
    `(allow file-write* (subpath (param "BUILD")) (literal "/dev/null")${trees.write.map((path) => ` (subpath ${quote(path)})`).join("")})`,
  ].join("\n")
}

type Run = { code: number | null; stdout: string; stderr: string; timedOut: boolean }

/** Runs `command`, inside `sandbox` (a profile) when given, with the build folder as `cwd`. */
function run(command: string, args: string[], cwd: string, timeout: number, sandbox: string | undefined): Promise<Run> {
  const [program, argv] = sandbox
    ? [SANDBOX_EXEC, ["-p", sandbox, "-D", `BUILD=${cwd}`, command, ...args]]
    : [command, args]
  return new Promise((resolve, reject) => {
    const child = spawn(program, argv, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        // kpathsea's paranoid mode: no absolute paths, no `..`, no dotfiles, for reading and for writing.
        openin_any: "p",
        openout_any: "p",
        shell_escape: "f",
      },
    })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    const limit = 1 << 20
    child.stdout.on("data", (chunk) => {
      if (stdout.length < limit) stdout += chunk
    })
    child.stderr.on("data", (chunk) => {
      if (stderr.length < limit) stderr += chunk
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
    }, timeout)
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut })
    })
  })
}

/** The first TeX error in a log, such as `! Undefined control sequence. \foo`. */
export function texError(log: string): string {
  const lines = log.split("\n")
  const index = lines.findIndex((line) => line.startsWith("! "))
  if (index < 0) return "LaTeX failed"
  let message = lines[index]!.slice(2).trim()
  // TeX shows where it stopped as `l.<line> <text up to the error>`.
  const context = lines.slice(index + 1, index + 8).find((line) => /^l\.\d+/.test(line))
  const at = context?.replace(/^l\.\d+\s*/, "").trim()
  if (at) message += ` (at ${at.length > 60 ? `…${at.slice(-60)}` : at})`
  return message
}

export type TikzResult = { svg: Svg } | { error: string }

/** Largest SVG accepted from dvisvgm. */
const MAX_SVG = 8 << 20

/**
 * Compiles a document in a fresh temporary folder: `latex` without shell escape and with writes kept to that folder
 * (kpathsea's paranoid `openout_any`), then `dvisvgm --no-fonts`, which draws glyphs as paths so no fonts are needed
 * to show it. Both run inside `sandbox` (a `sandbox-exec` profile) when given. Each step has `timeout`.
 */
export async function compileTikz(
  document: string,
  tools: TexTools,
  timeout = 10_000,
  sandbox?: string,
): Promise<TikzResult> {
  // The sandbox matches real paths; macOS's temporary folder sits behind the /var → /private/var link.
  const dir = await realpath(await mkdtemp(join(tmpdir(), "tertex-tikz-")))
  try {
    await writeFile(join(dir, "tikz.tex"), document)
    const latex = await run(
      tools.latex,
      ["-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", "tikz.tex"],
      dir,
      timeout,
      sandbox,
    )
    if (latex.timedOut) return { error: `LaTeX took longer than ${timeout / 1000} s` }
    if (latex.code !== 0) {
      const log = await readFile(join(dir, "tikz.log"), "utf8").catch(() => latex.stdout)
      return { error: texError(log) }
    }
    const dvi = await run(tools.dvisvgm, ["--no-fonts", "--output=tikz.svg", "tikz.dvi"], dir, timeout, sandbox)
    if (dvi.timedOut) return { error: `dvisvgm took longer than ${timeout / 1000} s` }
    const raw = await readFile(join(dir, "tikz.svg"), "utf8").catch(() => undefined)
    if (dvi.code !== 0 || !raw) {
      const reason = `${dvi.stderr}\n${dvi.stdout}`.split("\n").find((line) => /error/i.test(line))
      return { error: reason?.trim() || "dvisvgm failed" }
    }
    if (raw.length > MAX_SVG) return { error: "The picture is too large" }
    return { svg: tikzSvg(raw) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

// ---------------------------------------------------------------------------------------------------------------
// SVG

/** TeX's 10 pt in the big points (1/72 in) of dvisvgm's viewBox: the em that formulas are sized by. */
const BP_PER_EM = (10 * 72) / 72.27

/**
 * Turns dvisvgm's SVG into the shape `render.ts` expects: a root `<svg>` with double-quoted width, height and
 * viewBox and a size in em. Greys, black and white included, become tokens that the rasteriser mixes from the theme's
 * text and background colours, so black lines follow the theme and a `fill=white` label covers what is behind it in
 * the terminal's background. Coloured strokes and fills stay as drawn.
 */
export function tikzSvg(raw: string): Svg {
  const root = /<svg\b[^>]*>/.exec(raw)
  if (!root) throw new Error("dvisvgm returned no SVG")
  const box = /viewBox=['"]\s*([-\d.e]+)[\s,]+([-\d.e]+)[\s,]+([\d.e]+)[\s,]+([\d.e]+)\s*['"]/.exec(root[0])
  if (!box) throw new Error("dvisvgm returned no viewBox")
  const [x, y, width, height] = box.slice(1).map(Number) as [number, number, number, number]
  const end = raw.lastIndexOf("</svg>")
  const inner = raw
    .slice(root.index + root[0].length, end < 0 ? undefined : end)
    .replace(/\b(fill|stroke)=(['"])(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|black|white)\2/g, (match, property, _q, color) => {
      const level = grayLevel(color)
      return level === undefined ? match : `${property}="${GRAY_TOKEN}${level}"`
    })
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="" ` +
    `width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}">` +
    `<g fill="${GRAY_TOKEN}0">${inner}</g></svg>`
  return { svg, width: width / BP_PER_EM, height: height / BP_PER_EM }
}

/** 0–255 for a grey (`#000` is 0, `#fff` 255); undefined for colours with a hue. */
function grayLevel(color: string): number | undefined {
  if (color === "black") return 0
  if (color === "white") return 255
  const hex = color.length === 4 ? color.slice(1).replace(/./g, (c) => c + c) : color.slice(1)
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))
  return r === g && g === b ? r : undefined
}

// ---------------------------------------------------------------------------------------------------------------
// The engine: cache, de-duplication, concurrency

export type TikzEngine = {
  readonly tools: TexTools
  /** Whether TeX runs inside `sandbox-exec`. */
  readonly sandboxed: boolean
  /** A finished result for this document, from memory or the disk cache; undefined until compiled. */
  lookup(document: string): TikzResult | undefined
  /** Compiles the document once, however often it is asked for, and caches the result. */
  compile(document: string): Promise<TikzResult>
}

export type TikzEngineOptions = {
  /** Folder with `latex` and `dvisvgm`; searched for when undefined. */
  texbin?: string
  /** Folder for compiled SVGs; `false` keeps them in memory only. Defaults to `~/.cache/tertex/tikz`. */
  cacheDir?: string | false
  /** Per-step time limit in milliseconds. */
  timeout?: number
  /** Compiles running at once. */
  concurrency?: number
  /** Run TeX without a sandbox where none is available. Off by default: TeX can read any file. */
  unsandboxed?: boolean
}

/** Bump when the document or SVG format changes, so old cache files are not used. */
const FORMAT = "tertex-tikz-1"
const MEMORY_LIMIT = 100

export function defaultCacheDir(): string {
  return join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "tertex", "tikz")
}

/**
 * A TikZ engine, or undefined when `latex` and `dvisvgm` are not installed, or when TeX can't be sandboxed here and
 * `unsandboxed` is not set.
 */
export function createTikzEngine(options: TikzEngineOptions = {}): TikzEngine | undefined {
  const tools = findTex(options.texbin)
  if (!tools) return undefined
  const sandboxed = sandboxAvailable()
  if (!sandboxed && !options.unsandboxed) return undefined
  let profile: Promise<string | undefined> | undefined
  const sandbox = () => (profile ??= sandboxed ? texTrees(tools).then(sandboxProfile) : Promise.resolve(undefined))
  const cacheDir = options.cacheDir === undefined ? defaultCacheDir() : options.cacheDir
  const memory = new Map<string, TikzResult>()
  const pending = new Map<string, Promise<TikzResult>>()
  const limit = Math.max(1, options.concurrency ?? 2)
  let running = 0
  const queue: Array<() => void> = []

  const key = (document: string) => createHash("sha256").update(`${FORMAT}\0${document}`).digest("hex")
  const remember = (id: string, result: TikzResult) => {
    memory.delete(id)
    memory.set(id, result)
    if (memory.size > MEMORY_LIMIT) memory.delete(memory.keys().next().value!)
  }
  const slot = async <T>(task: () => Promise<T>): Promise<T> => {
    if (running >= limit) await new Promise<void>((resolve) => queue.push(resolve))
    running++
    try {
      return await task()
    } finally {
      running--
      queue.shift()?.()
    }
  }

  const lookup = (document: string): TikzResult | undefined => {
    const id = key(document)
    const hit = memory.get(id)
    if (hit) {
      remember(id, hit)
      return hit
    }
    if (!cacheDir) return undefined
    try {
      const result = { svg: tikzSvg(readFileSync(join(cacheDir, `${id}.svg`), "utf8")) }
      remember(id, result)
      return result
    } catch {
      return undefined
    }
  }

  const compile = (document: string): Promise<TikzResult> => {
    const known = lookup(document)
    if (known) return Promise.resolve(known)
    const id = key(document)
    const inflight = pending.get(id)
    if (inflight) return inflight
    const job = slot(async () => {
      const result = await compileTikz(document, tools, options.timeout, await sandbox())
      // Errors stay in memory only, so a fixed TeX installation gets another try after a restart.
      if ("svg" in result && cacheDir) {
        try {
          mkdirSync(cacheDir, { recursive: true })
          // `tikzSvg` reads its own output back unchanged in size and colour tokens.
          writeFileSync(join(cacheDir, `${id}.svg`), result.svg.svg)
        } catch {}
      }
      remember(id, result)
      return result
    }).finally(() => pending.delete(id))
    pending.set(id, job)
    return job
  }

  return { tools, sandboxed, lookup, compile }
}
