import type { ImageQuality } from '../../packages/contracts/image-quality.ts'
import type { ImageEngine } from '../../packages/contracts/image-engine.ts'

interface MetricsPortal {
  get<T extends HTMLElement>(id: string, type: new () => T): T
  request(path: string, init?: RequestInit): Promise<unknown>
  record(value: unknown): value is Record<string, unknown>
}

export const imageMetricsStyle = `
#imageMetrics{padding:16px 0;border-bottom:1px solid var(--line)}
#imageMetrics .row{justify-content:space-between}
#imageUsagePeriod{background:white;font:inherit;color:inherit;font-size:13px;padding:4px 8px;border:1px solid var(--line);border-radius:8px}
#imageUsageTotals{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
#imageUsageTotals p{font-size:12px;margin-top:6px;color:var(--muted)}
#imageUsageTotals .usage-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;padding:10px 0 4px}
#imageUsageTotals .usage-stats span{font-size:12px;color:var(--muted)}
#imageUsageTotals .usage-stats strong{display:block;font-weight:600;font-size:17px;color:#17223c}
`

/** 仅展示当前会话的用量和成品质检。单项读取失败不影响出图、下载或继续编辑。 */
export function mountImageMetrics({ get, request, record }: MetricsPortal, quality: typeof ImageQuality, ratios: string[],
  engine: typeof ImageEngine) {
  const panel = get('imagePanel', HTMLDialogElement)
  const body = get('imageMetrics', HTMLElement)
  const heading = document.createElement('div')
  heading.className = 'row'
  const title = document.createElement('h3')
  title.textContent = '我的用量'
  const period = document.createElement('select')
  period.id = 'imageUsagePeriod'
  period.setAttribute('aria-label', '统计周期')
  period.add(new Option('今天', '10'))
  period.add(new Option('本月', '20'))
  period.add(new Option('累计', '30'))
  period.value = '20'
  const totals = document.createElement('div')
  totals.id = 'imageUsageTotals'
  totals.setAttribute('role', 'status')
  heading.append(title, period)
  body.append(heading, totals)
  let requestUsage: AbortController | undefined
  let rows = new AbortController()
  const integer = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  const decimal = (n: unknown): n is string => typeof n === 'string' && /^\d+(?:\.\d+)?$/u.test(n)
  const cny = (amount: string) => '¥' + (amount.includes('.') ? amount.replace(/0+$/u, '').replace(/\.$/u, '') : amount)
  const count = (n: number) => n.toLocaleString('zh-CN')
  function line(text: string) {
    const p = document.createElement('p')
    p.textContent = text
    totals.append(p)
  }

  async function usage() {
    if (!panel.open) return
    requestUsage?.abort()
    requestUsage = new AbortController()
    const { signal } = requestUsage
    totals.replaceChildren()
    line('正在读取用量…')
    try {
      const value = await request('image-tasks/usage?periodCode=' + period.value, { signal })
      if (signal.aborted) return
      if (!record(value) || value.periodCode !== Number(period.value)) throw Error()
      const { attempts, successes, credits, costCny, unknownCredits, unknownCost, modelCalls, inputTokens, outputTokens } = value
      const { localTasks, localSuccesses } = value
      if (!integer(attempts) || !integer(successes) || successes > attempts || !integer(credits) || !decimal(costCny) ||
        !integer(unknownCredits) || unknownCredits > attempts || !integer(unknownCost) || unknownCost > attempts ||
        !integer(modelCalls) || !integer(inputTokens) || !integer(outputTokens)) throw Error()
      const stats = document.createElement('div')
      stats.className = 'usage-stats'
      function stat(label: string, amount: string) {
        const column = document.createElement('span')
        const number = document.createElement('strong')
        number.textContent = amount
        column.append(label, number)
        stats.append(column)
      }
      stat('Grsai 成功 / 提交', count(successes) + ' / ' + count(attempts))
      stat('已知积分', unknownCredits > 0 && unknownCredits === attempts ? '待核对' : count(credits))
      stat('已知金额', unknownCost > 0 && unknownCost === attempts ? '待核对' : cny(costCny))
      totals.replaceChildren(stats)
      const missing = []
      if (unknownCredits) missing.push(unknownCredits + ' 笔积分')
      if (unknownCost) missing.push(unknownCost + ' 笔金额')
      if (missing.length) line(missing.join('、') + '待核对，未计入合计。')
      if (localTasks !== undefined || localSuccesses !== undefined) {
        if (!integer(localTasks) || !integer(localSuccesses) || localSuccesses > localTasks) throw Error()
        if (localTasks) line('本地换背景成功 ' + count(localSuccesses) + ' / 登记 ' + count(localTasks) + ' 次，不计入 Grsai 提交。')
      }
      line('模型调用 ' + count(modelCalls) + ' 次 · 已记录 Token 输入 ' + count(inputTokens) + ' / 输出 ' + count(outputTokens))
    } catch {
      if (signal.aborted) return
      totals.replaceChildren()
      line('暂时无法读取用量，请刷新。')
    }
  }
  period.onchange = usage

  function review(node: HTMLElement, id: string, signal = rows.signal, local = false) {
    const doc = node.ownerDocument
    const bill = doc.createElement('div')
    const note = doc.createElement('div')
    node.style.cssText = 'font-size:12px;line-height:1.6;margin-top:8px;overflow-wrap:anywhere'
    bill.style.opacity = '.8'
    node.replaceChildren(bill, note)
    const labels: Record<number, string> = {
      [quality.Pending]: '等待质检', [quality.Checking]: '质检中', [quality.Passed]: '质检通过',
      [quality.Attention]: '需留意', [quality.Unavailable]: '未能完成质检',
    }
    let timer = 0
    let rounds = 0
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer)
      node.replaceChildren()
      delete node.dataset.statusCode
    }, { once: true })
    async function read() {
      if (signal.aborted || !node.isConnected) return
      try {
        const value = await request('image-tasks/' + id + '/review', { signal })
        if (signal.aborted || !node.isConnected) return
        if (!record(value)) throw Error()
        const { credits, costCny, ratio, statusCode, summary } = value
        if (!(credits === null || integer(credits)) || !(costCny === null || decimal(costCny)) ||
          typeof ratio !== 'string' || !ratios.includes(ratio) ||
          !(statusCode === null || integer(statusCode) && Object.hasOwn(labels, statusCode)) ||
          !(summary === null || typeof summary === 'string' && summary.length <= 600)) throw Error()
        if (local) {
          const { width, height } = value
          if (value.engineCode !== engine.Local || credits !== 0 || costCny !== '0' ||
            !integer(width) || !width || !integer(height) || !height) throw Error()
          // 非标准尺寸的原图可能沿用旧版默认画幅，仅在匹配时显示比例。
          const [w, h] = ratio.split(':').map(Number)
          const aspect = Math.abs(width * h / (height * w) - 1) <= .02 ? ' · ' + ratio : ''
          bill.textContent = width + ' × ' + height + ' 像素' + aspect + ' · Grsai 生图 0 积分'
        } else {
          if (value.engineCode !== undefined && value.engineCode !== engine.Provider) throw Error()
          const points = credits === null ? '积分待核对' : count(credits) + ' 积分'
          bill.textContent = ratio + ' · ' + points + ' · ' + (costCny === null ? '金额待核对' : cny(costCny))
        }
        if (statusCode === null) return
        node.dataset.statusCode = String(statusCode)
        note.textContent = labels[statusCode] + (summary ? ' · ' + summary : '')
        if (statusCode === quality.Pending || statusCode === quality.Checking) {
          if (++rounds < 60) timer = window.setTimeout(read, 4000)
          else note.textContent += '，稍后可在生图面板刷新。'
        }
      } catch {
        if (!signal.aborted) {
          delete node.dataset.statusCode
          bill.textContent = ''
          note.textContent = '暂时无法读取质检与用量。'
        }
      }
    }
    void read()
  }

  function clearRows() {
    rows.abort()
    rows = new AbortController()
  }

  function close() {
    requestUsage?.abort()
    totals.replaceChildren()
    period.value = '20'
  }
  return { review, usage, close, clearRows }
}
