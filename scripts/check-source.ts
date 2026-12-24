import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const folder = 'upstream/deepseek-harness'
function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

try {
  const expected = git('rev-parse', 'HEAD:' + folder)
  const actual = git('-C', folder, 'rev-parse', 'HEAD')
  const marker = readFileSync('Dockerfile', 'utf8').match(/DSH_CLIENT_COMMIT_HASH=([0-9a-f]{40})\b/)?.[1]
  if (!expected || actual !== expected || marker !== actual) throw Error('提交号不一致')
  if (git('-C', folder, 'status', '--porcelain', '--ignored', '--untracked-files=normal')) {
    throw Error('源码目录存在本地更改或生成文件')
  }
  console.log('已核对 DeepSeek Harness 源码 ' + actual)
} catch {
  console.error('源码不完整、版本不符或有额外文件。请先保留本地修改，再检查 git submodule status 和 git submodule update --init --recursive。')
  process.exitCode = 1
}
