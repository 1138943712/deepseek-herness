/** 官方 Web 在载入页面时同步读取草稿和最近会话。按登录账号限定缓存视图，保留各自的草稿。 */
export function scopeBrowserCache(account: () => string | null) {
  const prefix = () => {
    const name = account()
    if (!name) throw new DOMException('请先登录', 'SecurityError')
    return 'pilot:' + name + ':'
  }
  function scoped(store: Storage) {
    function keys() {
      const own = prefix()
      return Object.keys(store).filter(key => key.startsWith(own)).map(key => key.slice(own.length))
    }
    const view = {
      get length() { return keys().length },
      key(index: number) { return keys()[index] ?? null },
      getItem(key: string) { return store.getItem(prefix() + key) },
      setItem(key: string, value: string) { store.setItem(prefix() + key, value) },
      removeItem(key: string) { store.removeItem(prefix() + key) },
      clear() { for (const key of keys()) view.removeItem(key) },
    }
    return new Proxy(view, {
      ownKeys: keys,
      getOwnPropertyDescriptor(_, key) {
        if (typeof key !== 'string') return
        const value = view.getItem(key)
        if (value !== null) return { configurable: true, enumerable: true, writable: true, value }
      },
      get(target, key, receiver) {
        if (typeof key === 'string' && !Reflect.has(target, key)) return view.getItem(key) ?? undefined
        return Reflect.get(target, key, receiver)
      },
      set(_, key, value) {
        if (typeof key !== 'string') return false
        view.setItem(key, String(value))
        return true
      },
      deleteProperty(_, key) {
        if (typeof key !== 'string') return false
        view.removeItem(key)
        return true
      },
    })
  }
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    const store = window[name]
    Object.defineProperty(window, name, { value: scoped(store) })
  }
  // 官方设备标识也按账号区分。应用在加载期间只打开本人的数据库。
  const open = window.indexedDB.open.bind(window.indexedDB)
  Object.defineProperty(window.indexedDB, 'open', {
    value: (name: string, version?: number) => open(prefix() + name, version),
  })
  window.addEventListener('storage', event => {
    if (!account() || event.key && !event.key.startsWith(prefix())) event.stopImmediatePropagation()
  }, true)
}
