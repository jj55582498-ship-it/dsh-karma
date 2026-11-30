window.__ModuleLoader__.load({
  id: 'dsh-karma',
  factory: () => {
    const PACKAGE_NAME = 'dsh-karma'
    const SERVICE_NAME = 'dshKarma'

    const codec = (tag, parse) => ({
      mode: 'strict',
      typeSymbol: `${PACKAGE_NAME}#${tag}`,
      create: () => ({ parse }),
    })
    const jsonResult = codec('Result', (value) => value)

    const DESCRIPTORS = Object.freeze([
      {
        id: `${PACKAGE_NAME}#${SERVICE_NAME}/poll`,
        service: SERVICE_NAME,
        namespace: SERVICE_NAME,
        method: 'poll',
        invocation: { kind: 'direct' },
        result: jsonResult,
        parameters: [],
        cancellation: { parameter: 'signal' },
      },
    ])

    let audioCtx = null
    function playWoodenFish() {
      const Ctx = window.AudioContext || window.webkitAudioContext
      if (!Ctx) return
      try {
        if (!audioCtx) audioCtx = new Ctx()
        const ctx = audioCtx
        const now = ctx.currentTime
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'sine'
        osc.frequency.setValueAtTime(620, now)
        osc.frequency.exponentialRampToValueAtTime(340, now + 0.09)
        gain.gain.setValueAtTime(0.28, now)
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(now)
        osc.stop(now + 0.18)
      } catch { /* ignore */ }
    }

    let toast = null
    let hideTimer = null

    function clearUi() {
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
      if (toast) { toast.remove(); toast = null }
    }

    function showKarmaToast(ev) {
      playWoodenFish()

      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
      if (toast) { toast.remove(); toast = null }

      toast = document.createElement('div')
      toast.setAttribute('role', 'status')
      toast.style.cssText = [
        'position:fixed', 'top:88px', 'right:20px', 'z-index:2147483645',
        'max-width:340px', 'padding:11px 15px', 'border-radius:14px',
        'background:rgba(28,25,23,0.95)', 'color:#fef3c7',
        'border:1px solid rgba(245,158,11,0.55)',
        'box-shadow:0 14px 32px rgba(0,0,0,0.48)',
        'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
        'pointer-events:none',
      ].join(';')

      const head = document.createElement('div')
      head.style.cssText = 'font-size:13.5px;font-weight:800;color:#fbbf24'
      head.textContent = `🪵 咚~ 功德 +${ev.merit ?? 1}（今日 ${ev.todayCount ?? 1} 次 · 累计 ${ev.totalMerit ?? 1}）`

      const reason = document.createElement('div')
      reason.style.cssText = 'margin-top:4px;font-size:11.5px;color:#cbd5e1'
      reason.textContent = `因果：${ev.summary || ''}`

      const sutra = document.createElement('div')
      sutra.style.cssText = 'margin-top:5px;font-size:12px;line-height:1.45;color:#fde68a'
      sutra.textContent = ev.sutra || ''

      toast.append(head, reason, sutra)
      document.body.append(toast)

      hideTimer = setTimeout(() => {
        if (toast) { toast.remove(); toast = null }
      }, 5200)
    }

    return {
      name: PACKAGE_NAME,
      inject: ['remote'],
      async apply(ctx) {
        const remote = ctx.get('remote')
        if (!remote) return
        try {
          await remote.$mount({ package: PACKAGE_NAME, descriptors: DESCRIPTORS })
        } catch {
          return
        }
        const api = ctx.get(`remote.${SERVICE_NAME}`)
        if (!api) return

        const controller = new AbortController()
        let disposed = false
        ctx.effect(() => () => {
          disposed = true
          controller.abort()
          clearUi()
        })

        ;(async () => {
          while (!disposed) {
            try {
              const res = await api.poll(controller.signal)
              if (res && typeof res === 'object' && 'ok' in res && !res.ok) {
                if (!disposed) await new Promise((r) => setTimeout(r, 800))
                continue
              }
              const ev = res && typeof res === 'object' && 'ok' in res ? res.value : res
              if (!ev) {
                if (!disposed) await new Promise((r) => setTimeout(r, 150))
                continue
              }
              showKarmaToast(ev)
            } catch {
              if (!disposed) await new Promise((r) => setTimeout(r, 800))
            }
          }
        })()
      },
    }
  },
})
