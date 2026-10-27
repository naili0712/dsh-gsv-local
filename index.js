/**
 * dsh-gsv-local —— 本机 GPT-SoVITS 发声。
 *
 * 干三件事，全部绑在 DSH 自己的生命周期上：
 *   1. DSH 起来 → 静默拉起 api_v2.py（窗口隐藏），已经活着就复用
 *   2. 在 9881 开一个 OpenAI 兼容的 /v1/audio/speech，翻译成 GPT-SoVITS 的 /tts
 *   3. DSH 关掉 → 一并把引擎杀掉，显存还回去
 *
 * 为什么需要翻译层：GPT-SoVITS 只说 /tts（自己的参数名），DSH 侧的 TTS 客户端
 * 只会说 OpenAI 的 /audio/speech。两套方言之间没有现成的桥。
 */

import { spawn, execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

const DEFAULTS = {
  // 空 = 必须由配置填。仓库里不留任何人的本机路径。
  runtimeDir: '',
  pythonExe: 'runtime/python.exe',
  engineScript: 'api_v2.py',
  configRel: 'GPT_SoVITS/configs/tts_infer_v5turbo.yaml',
  // refAudio / promptText 留空时，自动用包内自带的默认音色（开箱即用）。
  refAudio: '',
  promptText: '',
  // 内置音色：ja（默认）｜ female ｜ male。填了 refAudio 就忽略它。
  voice: '',
  promptLang: 'ja',
  textLang: 'ja',
  enginePort: 9880,
  proxyPort: 9881,
  bootTimeoutMs: 180000,
}

/**
 * 包内自带三段参考音频（压缩存放，启动时解压到 ~/.dsh/gsv-local/voices/）。
 * 这样陌生人 clone 下来就能说话，不必先自己录一段 8–10 秒的参考。
 *
 * 为什么是 .wav.gz 而不是 zip：Node 自带 zlib，gunzip 一行搞定，
 * 不引依赖也不手写 zip 解析。wav 是 PCM，压缩率本来就只有 7% 左右。
 *
 * 来源与许可见 assets/default-voice/NOTICE.md —— 三段都不是真人录音。
 */
const BUILTIN_VOICES = {
  ja: { gz: 'ja.wav.gz', text: 'ja.txt' },
  female: { gz: 'female.wav.gz', text: 'female.txt' },
  male: { gz: 'male.wav.gz', text: 'male.txt' },
}
const FALLBACK_VOICE = 'ja'

/** 把内置音色解压到用户目录，返回 { refAudio, promptText }；拿不到就返回 null。 */
export function materializeBuiltinVoice(name) {
  const pick = BUILTIN_VOICES[name] ? name : FALLBACK_VOICE
  const spec = BUILTIN_VOICES[pick]
  const srcDir = join(HERE, 'assets', 'default-voice')
  const gzPath = join(srcDir, spec.gz)
  if (!existsSync(gzPath)) return null

  const outDir = join(homedir(), '.dsh', 'gsv-local', 'voices')
  const wavPath = join(outDir, `${pick}.wav`)
  try {
    const wav = gunzipSync(readFileSync(gzPath))
    // 幂等：已经解压过且大小一致就不重复写盘
    if (!existsSync(wavPath) || readFileSync(wavPath).length !== wav.length) {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(wavPath, wav)
    }
  } catch {
    return null
  }

  const txtPath = join(srcDir, spec.text)
  const promptText = existsSync(txtPath) ? readFileSync(txtPath, 'utf8').trim() : ''
  return { refAudio: wavPath, promptText }
}

/**
 * 语音开关的持久化。存在用户目录，不写进仓库，也不受插件升级影响。
 * 只记一个布尔值：enabled。缺省（文件不存在 / 读坏了）都按「开」处理，
 * 因为插件装上的默认意图就是想让它说话。
 */
const PREFS_DIR = join(homedir(), '.dsh', 'gsv-local')
const PREFS_FILE = join(PREFS_DIR, 'prefs.json')

function readPrefs() {
  try {
    const raw = JSON.parse(readFileSync(PREFS_FILE, 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function writePrefs(patch) {
  try {
    const next = { ...readPrefs(), ...patch }
    mkdirSync(PREFS_DIR, { recursive: true })
    writeFileSync(PREFS_FILE, JSON.stringify(next, null, 2), 'utf8')
    return next
  } catch {
    return null
  }
}

/** 端口通不通。 */
function probe(port, timeout = 800) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (ok) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(ok)
    }
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
    socket.setTimeout(timeout, () => done(false))
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 连它自己的孩子一起杀：api_v2 会起 worker，光 kill 父进程会留孤儿。 */
function killTree(pid) {
  if (!pid) return
  try {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
  } catch {
    /* 已经死了就算了 */
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function json(res, code, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length })
  res.end(body)
}

export const inject = ['webServer']

export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...(config || {}) }
  const runtimeDir = cfg.runtimeDir
  const pythonPath = join(runtimeDir, cfg.pythonExe)
  const scriptPath = join(runtimeDir, cfg.engineScript)

  // 开箱即用：refAudio / promptText 留空时，用包内自带的默认音色。
  // 显式填了就一律以配置为准 —— 不覆盖用户自己的参考音频。
  let refAudio = cfg.refAudio
  let promptText = cfg.promptText
  if (!refAudio || !promptText) {
    const builtin = materializeBuiltinVoice(cfg.voice || FALLBACK_VOICE)
    if (builtin) {
      if (!refAudio) refAudio = builtin.refAudio
      if (!promptText) promptText = builtin.promptText
      ctx.logger?.info?.(`[gsv-local] 使用内置音色：${cfg.voice || FALLBACK_VOICE}`)
    } else {
      ctx.logger?.warn?.('[gsv-local] 没找到内置音色，且 refAudio/promptText 未填 —— 这次念不出声')
    }
  }

  let child = null
  let proxy = null
  let disposed = false
  // 语音开关：持久化在用户目录，默认开。关掉时连引擎一起停，把显存还回去。
  let enabled = readPrefs().enabled !== false
  // 同一时刻只允许一次启动，避免连点两次把引擎拉起来两份。
  let starting = null
  const routesOff = []
  const debugLog = []

  function pushLog(entry) {
    try {
      debugLog.push({ at: new Date().toISOString(), ...entry })
      if (debugLog.length > 80) debugLog.shift()
    } catch {
      /* ignore */
    }
  }

  /** 引擎没起就起，起了就等它可服务。返回人话状态。 */
  async function ensureEngine() {
    if (await probe(cfg.enginePort)) return { started: false, reason: '已在运行，直接复用' }
    if (!existsSync(pythonPath)) return { started: false, error: `运行时不存在：${pythonPath}` }
    if (!existsSync(scriptPath)) return { started: false, error: `引擎脚本不存在：${scriptPath}` }

    child = spawn(
      pythonPath,
      [cfg.engineScript, '-a', '127.0.0.1', '-p', String(cfg.enginePort), '-c', cfg.configRel],
      { cwd: runtimeDir, windowsHide: true, stdio: 'ignore', detached: false },
    )
    child.once('exit', () => {
      child = null
    })

    const deadline = Date.now() + cfg.bootTimeoutMs
    while (Date.now() < deadline && !disposed) {
      if (await probe(cfg.enginePort)) return { started: true, reason: '已启动并加载完成' }
      await sleep(1000)
    }
    return { started: true, error: `等待 ${cfg.bootTimeoutMs} ms 仍未就绪` }
  }

  /** 开关打开时才允许拉引擎；并发调用共用同一次启动。 */
  async function startEngine() {
    if (!enabled) return { skipped: true, reason: '语音已关闭' }
    if (starting) return starting
    starting = ensureEngine()
    try {
      return await starting
    } finally {
      starting = null
    }
  }

  /** 关语音时把引擎收掉，显存还回去。只杀自己拉起来的那份。 */
  function stopEngine() {
    if (child && child.pid) {
      killTree(child.pid)
      ctx.logger?.info?.('[gsv-local] 语音关闭，引擎已停止')
      child = null
      return true
    }
    ctx.logger?.info?.('[gsv-local] 语音关闭；引擎不是本插件拉起的，未强杀')
    return false
  }

  /** 当前状态，给浏览器半身的开关读。 */
  async function currentState() {
    const up = await probe(cfg.enginePort)
    return {
      enabled,
      // 关了就是 off —— 哪怕 9880 上还有别人拉起的引擎在跑，对用户来说语音就是关的
      engine: enabled ? (up ? 'ready' : 'starting') : 'off',
      voice: cfg.voice || FALLBACK_VOICE,
      enginePort: cfg.enginePort,
      proxyPort: cfg.proxyPort,
    }
  }

  /** OpenAI 兼容的 /v1/audio/speech → GPT-SoVITS /tts。 */
  function startProxy() {
    const server = createServer(async (req, res) => {
      try {
        const url = req.url || '/'

        if (url.startsWith('/health')) {
          const up = await probe(cfg.enginePort)
          return json(res, 200, {
            ok: true,
            enabled,
            engine: up ? 'ready' : enabled ? 'starting' : 'off',
            enginePort: cfg.enginePort,
          })
        }

        if (!url.startsWith('/v1/audio/speech')) {
          return json(res, 404, { error: 'only /v1/audio/speech and /health are served here' })
        }
        if (!enabled) return json(res, 503, { error: 'voice disabled' })
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' })

        const raw = await readBody(req)
        let body = {}
        try {
          body = raw.length ? JSON.parse(raw.toString('utf8')) : {}
        } catch {
          return json(res, 400, { error: 'body is not JSON' })
        }

        const text = String(body.input ?? body.text ?? '').trim()
        if (!text) return json(res, 400, { error: 'missing input' })

        const payload = {
          text,
          text_lang: cfg.textLang,
          ref_audio_path: refAudio,
          prompt_text: promptText,
          prompt_lang: cfg.promptLang,
          media_type: 'wav',
          speed_factor: typeof body.speed === 'number' && body.speed > 0 ? body.speed : 1.0,
        }

        const upstream = await fetch(`http://127.0.0.1:${cfg.enginePort}/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const buf = Buffer.from(await upstream.arrayBuffer())
        if (!upstream.ok) {
          res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' })
          return res.end(buf)
        }
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': buf.length })
        res.end(buf)
      } catch (error) {
        json(res, 500, { error: String((error && error.message) || error) })
      }
    })

    server.on('error', (error) => {
      ctx.logger?.warn?.(`[gsv-local] 代理端口 ${cfg.proxyPort} 起不来：${error.message}`)
    })
    server.listen(cfg.proxyPort, '127.0.0.1')
    return server
  }

  /** 把一段文字合成为 wav。代理路由和网页路由共用。 */
  async function synthesize(text, speed) {
    if (!enabled) throw new Error('语音已关闭')
    const payload = {
      text,
      text_lang: cfg.textLang,
      ref_audio_path: refAudio,
      prompt_text: promptText,
      prompt_lang: cfg.promptLang,
      media_type: 'wav',
      speed_factor: typeof speed === 'number' && speed > 0 ? speed : 1.0,
    }
    const upstream = await fetch(`http://127.0.0.1:${cfg.enginePort}/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const buf = Buffer.from(await upstream.arrayBuffer())
    if (!upstream.ok) throw new Error(buf.toString('utf8').slice(0, 400) || `engine ${upstream.status}`)
    return buf
  }

  ctx.effect(() => {
    disposed = false

    if (enabled) {
      void startEngine().then((result) => {
        if (result.error) ctx.logger?.warn?.(`[gsv-local] ${result.error}`)
        else ctx.logger?.info?.(`[gsv-local] 引擎${result.started ? '启动' : '复用'}：${result.reason}`)
      })
    } else {
      ctx.logger?.info?.('[gsv-local] 语音开关是关的，这次不拉引擎（显存留给你）')
    }

    proxy = startProxy()

    // 同源路由：浏览器半身不用跨端口，省掉 CORS
    // 读会话需要 sessions 服务，注册路由需要 webServer，两者都等就绪再挂。
    ctx.inject(['webServer', 'sessions'], (httpCtx) => {
      const offLatest = httpCtx.webServer.register({
        kind: 'exact',
        path: '/dsh-gsv-local/latest-message',
        handler: async (req, res) => {
          try {
            const url = new URL(req.url ?? '/', 'http://dsh-gsv-local')
            const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
            if (!sessionId) return json(res, 400, { error: 'missing sessionId' })
            const store = httpCtx.sessions
            const session = typeof store?.get === 'function' ? store.get(sessionId) : undefined
            if (!session || typeof session.deriveMessages !== 'function') {
              return json(res, 404, { error: `session not found: ${sessionId}` })
            }
            const messages = session.deriveMessages()
            for (let i = messages.length - 1; i >= 0; i--) {
              const msg = messages[i]
              if (!msg || msg.role !== 'assistant' || !Array.isArray(msg.content)) continue
              const text = msg.content
                .filter((b) => b && (b.type === 'text' || b.kind === 'text') && typeof b.text === 'string')
                .map((b) => b.text)
                .join('\n')
                .trim()
              if (text) return json(res, 200, { text: text.slice(0, 8000) })
            }
            return json(res, 404, { error: 'no assistant text' })
          } catch (error) {
            return json(res, 500, { error: String((error && error.message) || error) })
          }
        },
      })

      const offTts = httpCtx.webServer.register({
        kind: 'exact',
        path: '/dsh-gsv-local/tts',
        handler: async (req, res) => {
          if (req.method !== 'POST') return json(res, 405, { error: 'POST only' })
          if (!enabled) return json(res, 503, { error: '语音已关闭' })
          try {
            const raw = await readBody(req)
            let body = {}
            try {
              body = raw.length ? JSON.parse(raw.toString('utf8')) : {}
            } catch {
              return json(res, 400, { error: 'body is not JSON' })
            }
            const text = String(body.input ?? body.text ?? '').trim()
            if (!text) return json(res, 400, { error: 'missing input' })
            const buf = await synthesize(text, body.speed)
            res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': buf.length })
            res.end(buf)
          } catch (error) {
            return json(res, 500, { error: String((error && error.message) || error) })
          }
        },
      })

      const offState = httpCtx.webServer.register({
        kind: 'exact',
        path: '/dsh-gsv-local/state',
        handler: async (req, res) => {
          try {
            return json(res, 200, await currentState())
          } catch (error) {
            return json(res, 500, { error: String((error && error.message) || error) })
          }
        },
      })

      const offEnabled = httpCtx.webServer.register({
        kind: 'exact',
        path: '/dsh-gsv-local/enabled',
        handler: async (req, res) => {
          if (req.method !== 'POST') return json(res, 405, { error: 'POST only' })
          try {
            const raw = await readBody(req)
            let body = {}
            try {
              body = raw.length ? JSON.parse(raw.toString('utf8')) : {}
            } catch {
              return json(res, 400, { error: 'body is not JSON' })
            }
            const want = body.enabled !== false
            enabled = want
            writePrefs({ enabled })
            ctx.logger?.info?.(`[gsv-local] 语音开关 → ${want ? '开' : '关'}`)
            if (!want) stopEngine()
            else void startEngine()
            return json(res, 200, { ok: true, ...(await currentState()) })
          } catch (error) {
            return json(res, 500, { error: String((error && error.message) || error) })
          }
        },
      })

      const offLog = httpCtx.webServer.register({
        kind: 'exact',
        path: '/dsh-gsv-local/log',
        handler: async (req, res) => {
          if (req.method === 'POST') {
            try {
              const raw = await readBody(req)
              const entry = raw.length ? JSON.parse(raw.toString('utf8')) : {}
              pushLog(entry)
            } catch {
              /* 坏记录直接丢 */
            }
            return json(res, 200, { ok: true })
          }
          return json(res, 200, { entries: debugLog })
        },
      })

      routesOff.push(() => {
        try {
          offLatest?.()
          offLog?.()
          offTts?.()
          offState?.()
          offEnabled?.()
        } catch {
          /* ignore */
        }
      })
    })

    return () => {
      disposed = true
      for (const off of routesOff.splice(0)) {
        try {
          off()
        } catch {
          /* ignore */
        }
      }
      try {
        proxy?.close()
      } catch {
        /* ignore */
      }
      proxy = null
      if (child && child.pid) killTree(child.pid)
      child = null
    }
  })
}
