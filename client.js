/**
 * dsh-gsv-local 的浏览器半身。
 *
 * 界面上只占一个位置：输入框右侧、表情按钮旁边的一个喇叭开关。
 * 点它 = 开/关语音。关掉时这一轮不合成、不播放，服务端也会把引擎停掉。
 *
 * 朗读本身仍然只认一行「〔声〕…」，规则没变：
 *   1. 没有标记时走规则（砍代码块、表格、行内代码、路径），取第一段最多两句；
 *   2. 我（模型）写 <!-- silent --> 表示这条整段别念。
 *
 * 样式一律用 currentColor + 透明背景，不写死颜色 ——
 * dsh-chat-wallpaper 会把底图铺到对话区下面，任何自带底色的按钮都会露馅。
 */

window.__ModuleLoader__.load({
  id: 'dsh-gsv-local',
  factory(require) {
    const React = require('react')

    // 服务端 prefs.json 才是权威；localStorage 只做首帧兜底，避免按钮闪烁。
    const FLAG_KEY = 'dsh-gsv-local.enabled'

    function readFlag() {
      try {
        const v = localStorage.getItem(FLAG_KEY)
        return v === null ? null : v !== '0'
      } catch {
        return null
      }
    }

    function writeFlag(on) {
      try {
        localStorage.setItem(FLAG_KEY, on ? '1' : '0')
      } catch {
        /* 隐私模式下写不进去就只活这一次会话 */
      }
    }

    /** 往宿主上报一步。失败也吞掉，绝不影响对话。 */
    function report(step, detail) {
      try {
        void fetch('/dsh-gsv-local/log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ step, detail: detail === undefined ? null : detail }),
          keepalive: true,
        })
      } catch {
        /* ignore */
      }
    }

    /** 从 markdown 里挑出该说出口的那一段。返回空串表示这条不念。 */
    function pickSpeech(markdown) {
      const md = String(markdown || '')
      if (!md.trim()) return ''

      // 我显式要求整条静音
      if (/<!--\s*silent\s*-->/i.test(md)) return ''

      // 发声语言是日语，所以只念我专门写的那一行「〔声〕…」。
      // 中文正文不能直接喂给它：日语模型会把汉字读成音读，
      // 宁可这一轮不出声，也不念错。
      const voiceLine = md.match(/^[〔\[（(]\s*声\s*[〕\]）)]\s*(.+)$/m)
      if (voiceLine) return voiceLine[1].replace(/\s+/g, ' ').trim().slice(0, 120)
      return '' // 没写发声行 = 这轮不出声
    }

    function SpeakerIcon(props) {
      const off = !!props.off
      return React.createElement(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: 18,
          height: 18,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          focusable: false,
        },
        React.createElement('path', { d: 'M4 9.5v5h3.2L12.5 19V5L7.2 9.5H4z' }),
        off
          ? React.createElement('path', { d: 'M16 9.5l5 5M21 9.5l-5 5' })
          : React.createElement(
              React.Fragment,
              null,
              React.createElement('path', { d: 'M15.8 8.6a4.8 4.8 0 0 1 0 6.8' }),
              React.createElement('path', { d: 'M18.4 6.2a8.2 8.2 0 0 1 0 11.6' }),
            ),
      )
    }

    const BUTTON_STYLE = {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: 30,
      height: 30,
      padding: 0,
      margin: 0,
      border: 'none',
      borderRadius: 8,
      // 不设底色：壁纸插件会把底图铺到下面，透明才融得进去
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
      lineHeight: 0,
      transition: 'opacity .15s ease, background-color .15s ease',
    }

    function GsvLocal(props) {
      const session = typeof props.useSession === 'function' ? props.useSession((s) => s) : undefined
      const running = !!(session && session.running)
      const wasRef = React.useRef(running)
      const audioRef = React.useRef(null)

      // 首帧先用本地缓存放一个值，挂载后再用服务端状态校正。
      const [enabled, setEnabled] = React.useState(() => readFlag() !== false)
      const [engine, setEngine] = React.useState('')
      const [busy, setBusy] = React.useState(false)

      React.useEffect(() => {
        let cancelled = false
        void (async () => {
          try {
            const res = await fetch('/dsh-gsv-local/state')
            if (!res.ok || cancelled) return
            const state = await res.json()
            if (cancelled) return
            if (typeof state.enabled === 'boolean') {
              setEnabled(state.enabled)
              writeFlag(state.enabled)
            }
            if (state.engine) setEngine(state.engine)
          } catch {
            /* 服务端不可达就用本地缓存顶着 */
          }
        })()
        return () => {
          cancelled = true
        }
      }, [])

      // 关掉语音的瞬间，正在放的那句也要停。
      React.useEffect(() => {
        if (enabled) return
        try {
          audioRef.current?.pause?.()
        } catch {
          /* ignore */
        }
        audioRef.current = null
      }, [enabled])

      // 引擎拉起要二十几秒，这段时间得让用户看见「在转」。
      // 只在开着、且还没就绪时轮询；就绪或关闭就停，不做无谓请求。
      React.useEffect(() => {
        if (!enabled || engine === 'ready') return
        let cancelled = false
        let timer = null
        let tries = 0
        const tick = async () => {
          if (cancelled) return
          tries += 1
          try {
            const res = await fetch('/dsh-gsv-local/state')
            if (res.ok) {
              const state = await res.json()
              if (cancelled) return
              if (typeof state.engine === 'string') {
                setEngine(state.engine)
                if (state.engine === 'ready' || state.engine === 'off') return
              }
            }
          } catch {
            /* 网络抖一下不算失败，下个 tick 再试 */
          }
          // 每 2 秒一次，最多 3 分钟 —— 与宿主侧的 bootTimeoutMs 对齐
          if (tries >= 90) return
          timer = setTimeout(tick, 2000)
        }
        timer = setTimeout(tick, 1200)
        return () => {
          cancelled = true
          if (timer) clearTimeout(timer)
        }
      }, [enabled, engine])

      const toggle = React.useCallback(() => {
        if (busy) return
        const next = !enabled
        // 先乐观更新：按钮必须立刻响应，不能等一次往返
        setEnabled(next)
        writeFlag(next)
        // 打开时立刻进入「加载中」，让呼吸点从点击那一刻就开始
        if (next) setEngine('starting')
        setBusy(true)
        void (async () => {
          try {
            const res = await fetch('/dsh-gsv-local/enabled', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ enabled: next }),
            })
            const body = res.ok ? await res.json() : null
            if (body && typeof body.enabled === 'boolean') {
              setEnabled(body.enabled)
              writeFlag(body.enabled)
              if (body.engine) setEngine(body.engine)
            }
            report('toggle', { want: next, status: res.status, engine: body && body.engine })
          } catch (error) {
            // 服务端没接住就退回原值，避免 UI 和后端各说各话
            setEnabled(!next)
            writeFlag(!next)
            report('toggle-error', { message: String((error && error.message) || error) })
          } finally {
            setBusy(false)
          }
        })()
      }, [busy, enabled])

      React.useEffect(() => {
        const was = wasRef.current
        wasRef.current = running
        // 只认 true→false 这一个边沿：回复刚结束
        if (!was || running || !enabled) return

        const sessionId = (session && session.sessionId) || ''
        if (!sessionId) return

        let cancelled = false
        report('edge', { sessionId })
        void (async () => {
          try {
            const latest = await fetch(
              '/dsh-gsv-local/latest-message?sessionId=' + encodeURIComponent(sessionId),
            )
            report('latest', { status: latest.status })
            if (!latest.ok || cancelled) return
            const data = await latest.json()
            const say = pickSpeech(data.text)
            report('picked', { chars: say.length, head: say.slice(0, 40) })
            if (!say || cancelled) return

            const tts = await fetch('/dsh-gsv-local/tts', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ input: say }),
            })
            report('tts', { status: tts.status })
            if (!tts.ok || cancelled) {
              if (!tts.ok) report('tts-error', { body: (await tts.text()).slice(0, 200) })
              return
            }
            const blob = await tts.blob()
            report('blob', { bytes: blob.size })
            if (cancelled) return

            const url = URL.createObjectURL(blob)
            try {
              audioRef.current?.pause?.()
            } catch {
              /* 上一句已经放完 */
            }
            const audio = new Audio(url)
            audioRef.current = audio
            audio.onended = () => URL.revokeObjectURL(url)
            audio.onerror = () => URL.revokeObjectURL(url)
            try {
              await audio.play()
              report('playing', { bytes: blob.size })
            } catch (error) {
              report('play-blocked', { message: String((error && error.message) || error) })
            }
          } catch (error) {
            report('client-error', { message: String((error && error.message) || error) })
          }
        })()

        return () => {
          cancelled = true
        }
      }, [running, session && session.sessionId, enabled])

      React.useEffect(
        () => () => {
          try {
            audioRef.current?.pause?.()
          } catch {
            /* ignore */
          }
        },
        [],
      )

      // 「加载中」只在明确处于 starting 时才算，避免首帧误报
      const loading = enabled && engine === 'starting'
      const label = !enabled
        ? '语音已关，点击开启'
        : loading
          ? '引擎加载中，约 20–30 秒；再点一下可取消'
          : '语音已开，点击关闭'

      return React.createElement(
        'button',
        {
          type: 'button',
          title: label,
          'aria-label': label,
          'aria-pressed': enabled ? 'true' : 'false',
          'aria-busy': loading ? 'true' : 'false',
          'data-gsv-voice': enabled ? 'on' : 'off',
          'data-gsv-engine': loading ? 'starting' : engine || 'idle',
          disabled: busy,
          onClick: toggle,
          style: {
            ...BUTTON_STYLE,
            // 加载中要横向撑开，给「加载中」三个字腾位置
            width: loading ? 'auto' : 30,
            padding: loading ? '0 8px 0 3px' : 0,
            gap: loading ? 4 : 0,
            // 关掉时只降低不透明度，不换颜色 —— 壁纸深浅都能看清
            opacity: busy ? 0.35 : enabled ? 1 : 0.5,
            cursor: busy ? 'default' : 'pointer',
          },
          onMouseEnter: (e) => {
            if (!busy) e.currentTarget.style.backgroundColor = 'rgba(127,127,127,0.14)'
          },
          onMouseLeave: (e) => {
            e.currentTarget.style.backgroundColor = 'transparent'
          },
        },
        React.createElement(SpeakerIcon, { off: !enabled }),
        loading
          ? React.createElement(
              'span',
              {
                style: {
                  fontSize: 12,
                  lineHeight: 1,
                  whiteSpace: 'nowrap',
                  letterSpacing: 0.2,
                  opacity: 0.85,
                },
              },
              '加载中',
            )
          : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        report('client-loaded', { at: Date.now() })
        ctx.inject(['slots'], (scope) => {
          scope.slots.inject('conversation.input.left', () =>
            scope.slots.register(
              // 放在输入框左侧工具行里，表情按钮右边
              { name: 'conversation.input.left', id: 'dsh-gsv-local', order: 999 },
              (props) => React.createElement(GsvLocal, props),
            ),
          )
        })
      },
    }
  },
})
