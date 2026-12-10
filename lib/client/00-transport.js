    // Browser credentials belong to the Host cookie jar. Never cache or copy
    // launch tokens, and never replay a write after an authentication failure.
    function hostFetch(url, init = {}) {
      return fetch(url, { ...init, credentials: 'same-origin', cache: 'no-store' })
    }

    function hostHttpError(response, payload = {}) {
      const hint = response.status === 401
        ? '（被信任栅栏拒绝：登录已失效，请从当前 DSH 的入口重新打开页面）'
        : response.status === 403 ? '（被信任栅栏拒绝：请在 App 内打开这一页，并检查宿主信任的地址）' : ''
      // 后端已经给了 error 时先摆它：否则界面上的第一眼永远是「HTTP 4xx」，
      // 真正的原因被挤到后面，读起来也重复（2026-12-10，用户 m01368）。
      const why = typeof payload.error === 'string' ? payload.error.trim() : ''
      const err = new Error(why
        ? `${why} —— HTTP ${response.status}${hint}`
        : `HTTP ${response.status}${hint}`)
      err.payload = payload
      err.status = response.status
      return err
    }

    async function jget(path) {
      const r = await hostFetch(API + path, { headers: { accept: 'application/json' } })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw hostHttpError(r, j)
      return j
    }

    async function jpost(path, body) {
      const r = await hostFetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-fish-webui': '1' },
        body: JSON.stringify(body == null ? {} : body),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw hostHttpError(r, j)
      return j
    }
