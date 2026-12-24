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

if (import.meta.main) {
  // 每个入口仅挂接自己的中继卷。端口仅发布到宿主机回环地址。
  createServer(client => pipe(client, createConnection('/run/relay/web.sock')))
    .listen(8080, '0.0.0.0')
}
