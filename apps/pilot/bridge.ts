import { createConnection, createServer, type Socket } from 'node:net'

// 仅透传到预设的套接字。HTTP、WebSocket 和签名登录均由官方 Web 处理。
function pipe(client: Socket, upstream: Socket) {
  const close = () => {
    client.destroy()
    upstream.destroy()
  }
  for (const socket of [client, upstream]) {
    socket.on('error', close)
    socket.once('close', close)
  }
  client.pipe(upstream).pipe(client)
}

export function localWebRelay() {
  return createServer(client => pipe(client, createConnection(3080, '127.0.0.1')))
}
