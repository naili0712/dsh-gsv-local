/**
 * dsh-gsv-local 的浏览器半身。
 *
 * 它自己在界面上不占位置（渲染 null），只在「一条回复刚结束」那一刻做一件事：
 * 从回复里挑出该说出口的几句，送去本机合成，然后播放。
 *
 * 挑法有两层：
 *   1. 我（模型）可以在回复里写 <!-- speak: 要说的话 --> 直接指定；
 *      写 <!-- silent --> 表示这条整段别念。
 *   2. 没有标记时走规则：砍掉代码块、表格、行内代码、路径、列表符号，
 *      只留正文，并且限长 —— 念不完的话不如不念。
 */

window.__ModuleLoader__.load({
  id: 'dsh-gsv-local',
  factory(require) {
    const React = require('react')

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

      let text = md
      text = text.replace(/```[\s\S]*?```/g, ' ')   // 代码块
      text = text.replace(/~~~[\s\S]*?~~~/g, ' ')
      text = text.replace(/^\s*\|.*$/gm, ' ')       // 表格行
      // 行内代码：中文内容留着念，纯英文标识符（路径、变量名）删掉，
      // 否则会念出一串符号；但直接删又会把句子切成断头句（「的筛选规则…」）
      text = text.replace(/`([^`]*)`/g, (_, code) =>
        /^[\x00-\x7F\s]*$/.test(code) ? ' ' : ` ${code} `,
      )
      text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 链接留文字
      text = text.replace(/^#{1,6}\s*/gm, '')       // 标题井号
      text = text.replace(/^\s*[-*+]\s+/gm, '')     // 列表符号
      text = text.replace(/^\s*>\s?/gm, '')         // 引用符号
      text = text.replace(/[ \t]+/g, ' ')

      // 说出口的该是「总结」，不是转述：取第一段、最多两句、不到八十个字。
      // 三分钟的路径和数字读出来只是噪音，屏幕上留着就够了。
      const paragraphs = text
        .split(/\n\s*\n/)
        .map((p) => p.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
      // 第一段就是我的总结，多短都要念；只有一两个字、或以虚词开头的残句才跳过
      const usable = (p) => p.length >= 3 && !/^(的|地|得|是|而|但|就|也|和|与|把|被)/.test(p)
      const first = paragraphs.find(usable) || paragraphs[0] || ''
      if (!first) return ''
      const sentences = first.split(/(?<=[。！？!?])/).filter((s) => s.trim())
      const said = (sentences.length ? sentences.slice(0, 2).join('') : first).trim()
      return said.slice(0, 80)
    }

    function Narration(props) {
      const session = typeof props.useSession === 'function' ? props.useSession((s) => s) : undefined
      const running = !!(session && session.running)
      const wasRef = React.useRef(running)
      const audioRef = React.useRef(null)

      React.useEffect(() => {
        const was = wasRef.current
        wasRef.current = running
        // 只认 true→false 这一个边沿：回复刚结束
        if (!was || running) return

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
      }, [running, session && session.sessionId])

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

      return null
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        report('client-loaded', { at: Date.now() })
        ctx.inject(['slots'], (scope) => {
          scope.slots.inject('conversation.input.right', () =>
            scope.slots.register(
              { name: 'conversation.input.right', id: 'dsh-gsv-local', order: 999 },
              (props) => React.createElement(Narration, props),
            ),
          )
        })
      },
    }
  },
})
