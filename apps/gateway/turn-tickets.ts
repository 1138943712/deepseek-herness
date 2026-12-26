interface Slot<T> {
  expires: number
  started: boolean
  taken: boolean
  wake?: () => void
  value?: T
}

/** 单实例内用随机标识交接一条消息。兑换和登记各限一次，兑换结束只保留无正文的占位。 */
export function turnTickets<T>(now=Date.now, capacity=512) {
  const slots = new Map<string,Slot<T>>()
  function sweep() {
    const time = now()
    for (const [marker,slot] of slots) {
      if (slot.expires>time) continue
      slots.delete(marker)
      slot.wake?.()
    }
  }
  function reserve(marker:string) {
    const found = slots.get(marker)
    if (found) {
      if (found.expires<=now()) throw Error('本轮已失效')
      return found
    }
    if (slots.size>=capacity) sweep()
    if (slots.size>=capacity) throw Error('等待中的消息过多')
    const slot:Slot<T> = {expires:now()+60000,started:false,taken:false}
    slots.set(marker,slot)
    return slot
  }
  async function register(marker:string, create:()=>Promise<T>) {
    const slot = reserve(marker)
    if (slot.started) throw Error('本轮已登记')
    slot.started = true
    try {
      const value = await create()
      if (slot.expires>now() && (!slot.taken || slot.wake)) slot.value = value
    } catch (error) {
      slot.taken = true
      throw error
    } finally {
      slot.wake?.()
    }
  }
  async function take(marker:string, signal:AbortSignal, timeout:number) {
    signal.throwIfAborted()
    const slot = reserve(marker)
    if (slot.taken) throw Error('本轮已失效')
    slot.taken = true
    try {
      if (slot.value===undefined) {
        await new Promise<void>(resolve=>{
          const timer = setTimeout(resolve,timeout)
          slot.wake = () => { clearTimeout(timer); resolve() }
          signal.addEventListener('abort',slot.wake,{once:true})
        })
      }
      signal.throwIfAborted()
      if (slot.value===undefined || slot.expires<=now()) throw Error('本轮已失效')
      return slot.value
    } finally {
      if (slot.wake) signal.removeEventListener('abort',slot.wake)
      delete slot.wake
      delete slot.value
    }
  }
  return {register,take,sweep}
}
