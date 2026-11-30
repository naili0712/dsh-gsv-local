#!/usr/bin/env node
/**
 * 检查配置是否指向一个真能跑起来的 GPT-SoVITS 运行时。
 *
 * 它不打包、也不替你下载几十 GB 的权重 —— 那是你该决定的事。
 * 唯一会下载的情形是你显式说 --fetch：这时它去问上游 release 有哪些资产，
 * 列给你（或下载你指定的那个）。
 *
 *   node scripts/setup.mjs            # 只检查
 *   node scripts/setup.mjs --fetch    # 列出上游 release 里的资产
 *   node scripts/setup.mjs --fetch 3  # 下载第 3 个资产到 --into 指定目录
 */

import { existsSync, statSync, mkdirSync, createWriteStream } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { argv } from 'node:process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const REPO = 'RVC-Boss/GPT-SoVITS'

/** 从 profile 的 cordis.patch.yml 里读配置；读不到就用空值，交给后面报告缺什么。 */
async function loadConfig() {
  const fallback = {
    runtimeDir: '',
    pythonExe: '',
    configRel: 'GPT_SoVITS/configs/tts_infer_v5turbo.yaml',
    voice: '',
    refAudio: '',
    promptText: '',
    promptLang: 'ja',
    textLang: 'ja',
    enginePort: 9880,
    proxyPort: 9881,
  }
  const candidates = [
    process.env.DSH_PROFILE ? join(process.env.DSH_PROFILE, 'cordis.patch.yml') : '',
    join(process.cwd(), 'cordis.patch.yml'),
  ].filter(Boolean)

  for (const file of candidates) {
    if (!existsSync(file)) continue
    const raw = await import('node:fs').then((fs) => fs.readFileSync(file, 'utf8'))
    const config = {}
    // 只认 id: gsv-local 那一段之后的键，够用即可，不做完整 YAML 解析
    const block = raw.slice(raw.indexOf('gsv-local'))
    for (const [, key, value] of block.matchAll(/^\s+(\w+):\s*'?([^'\n]*)'?/gm)) {
      if (key in fallback) config[key] = key.endsWith('Port') ? Number(value) || fallback[key] : value.trim()
    }
    if (Object.keys(config).length) return { ...fallback, ...config, source: file }
  }
  return { ...fallback, source: '' }
}

function check(config) {
  const rows = []
  const add = (ok, name, detail) => rows.push({ ok, name, detail })

  add(!!config.source, '配置文件', config.source || '没找到 cordis.patch.yml，请手动核对下面的值')

  const dir = config.runtimeDir
  add(!!dir, 'runtimeDir', dir || '未填 —— 指向 GPT-SoVITS 根目录（含 api_v2.py）')
  if (dir) {
    add(existsSync(dir), '目录存在', dir)
    add(existsSync(join(dir, 'api_v2.py')), 'api_v2.py', join(dir, 'api_v2.py'))
    // 解释器：Windows 整合包是 runtime/python.exe，macOS/Linux 通常是自建 venv
    const pythonExe = (config.pythonExe || '').trim()
    const candidates = pythonExe
      ? [pythonExe]
      : [
          join(dir, 'runtime', 'python.exe'),
          join(dir, 'runtime', 'python'),
          join(dir, '.venv', 'bin', 'python'),
          join(dir, 'venv', 'bin', 'python'),
        ]
    const found = candidates.find((candidate) => existsSync(candidate))
    add(!!found, 'Python 解释器', found || `未找到；候选：${candidates.join(' / ')}`)
    const cfgDir = join(dir, 'GPT_SoVITS', 'configs')
    add(existsSync(cfgDir), 'GPT_SoVITS/configs', cfgDir)
    const cfgFile = join(dir, config.configRel || 'GPT_SoVITS/configs/tts_infer_v5turbo.yaml')
    add(existsSync(cfgFile), 'configRel', existsSync(cfgFile) ? cfgFile : `${cfgFile} 不存在`)
  }

  // 参考音色：留空 = 用包内自带的那段（开箱即用）；填了就检查你自己的那份。
  const voice = (config.voice || '').trim() || 'ja'
  const builtinPath = fileURLToPath(new URL(`../assets/default-voice/${voice}.wav.gz`, import.meta.url))
  const hasBuiltin = existsSync(builtinPath)
  const audio = (config.refAudio || '').trim()
  const text = (config.promptText || '').trim()

  if (!audio && !text) {
    add(hasBuiltin, '参考音色', hasBuiltin ? `内置 ${voice}（装上即可说话）` : `内置 ${voice} 缺失，且 refAudio 未填`)
  } else {
    add(!!audio, 'refAudio', audio || '填了 promptText 却没填 refAudio —— 两项必须成对')
    if (audio && existsSync(audio)) {
      const seconds = Number(process.env.GSV_REF_SECONDS || 0)
      const size = Math.round(statSync(audio).size / 1024)
      add(true, '参考音频', `${audio}（${size} KB${seconds ? `，约 ${seconds} 秒` : ''}）`)
    } else if (audio) {
      add(false, '参考音频', `${audio} 不存在`)
    }
    add(!!text, 'promptText', text ? `「${text}」` : '填了 refAudio 却没填 promptText —— 两项必须成对')
  }
  add(true, 'promptLang', config.promptLang || 'ja')
  add(true, 'textLang', config.textLang || 'ja')

  return rows
}

/** 问 GitHub 要 release 资产清单。不猜 URL，只列官方给的。 */
async function listAssets() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { 'User-Agent': 'dsh-gsv-local-setup' },
  })
  if (!res.ok) throw new Error(`GitHub API ${res.status}`)
  const data = await res.json()
  return { tag: data.tag_name, assets: data.assets || [] }
}

async function download(url, into, name) {
  mkdirSync(into, { recursive: true })
  const target = join(into, name)
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`下载失败 ${res.status}`)
  let bytes = 0
  const source = Readable.fromWeb(res.body)
  source.on('data', (chunk) => {
    bytes += chunk.length
    if (bytes % (8 * 1024 * 1024) < chunk.length) process.stdout.write(`\r  ${Math.round(bytes / 1048576)} MB`)
  })
  await pipeline(source, createWriteStream(target))
  process.stdout.write('\r')
  return { target, bytes }
}

async function main() {
  const args = argv.slice(2)
  const config = await loadConfig()

  if (args.includes('--fetch')) {
    console.log('\n问上游要 release 清单…\n')
    const { tag, assets } = await listAssets()
    console.log(`最新版本 ${tag}，共 ${assets.length} 个资产：\n`)
    assets.forEach((asset, index) => {
      console.log(`  [${index + 1}] ${asset.name}  ${Math.round(asset.size / 1048576)} MB`)
    })
    const pick = Number(args[args.indexOf('--fetch') + 1])
    if (Number.isInteger(pick) && pick >= 1 && pick <= assets.length) {
      const asset = assets[pick - 1]
      const into = args.includes('--into') ? args[args.indexOf('--into') + 1] : process.cwd()
      console.log(`\n下载 ${asset.name} → ${resolve(into)}\n`)
      const { target, bytes } = await download(asset.browser_download_url, into, asset.name)
      console.log(`完成：${target}（${Math.round(bytes / 1048576)} MB）`)
      console.log('解压后把 runtimeDir 指到解出来的目录，再跑一次本脚本确认。')
    } else {
      console.log('\n要下载哪个就再跑一次：node scripts/setup.mjs --fetch <序号> --into <目录>')
      console.log('也可以直接去 https://github.com/RVC-Boss/GPT-SoVITS/releases 手动取。')
    }
    return
  }

  console.log('\n检查 dsh-gsv-local 的运行时配置\n')
  const rows = check(config)
  const width = Math.max(...rows.map((r) => r.name.length))
  for (const row of rows) {
    console.log(`  ${row.ok ? '✓' : '✗'}  ${row.name.padEnd(width)}  ${row.detail}`)
  }

  const bad = rows.filter((r) => !r.ok).length
  console.log(bad ? `\n${bad} 项待补。补齐后重启 DSH 即可。` : '\n全部就绪。重启 DSH 就会自动拉起引擎。')
  if (bad) process.exitCode = 1
}

main().catch((error) => {
  console.error(`\n出错了：${error.message}`)
  process.exitCode = 1
})
