import { execFileSync } from 'node:child_process'

const commit = execFileSync('git', ['rev-parse', 'HEAD:upstream/deepseek-harness'], {encoding:'utf8'}).trim()
const check = `
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readdirSync, readFileSync, realpathSync} from 'node:fs'
import {readClientBuildRecord} from '/opt/dsh/scripts/client-build-environment.ts'
const record = readClientBuildRecord('/opt/dsh')
assert.equal(record.environment.DSH_CLIENT_COMMIT_HASH, process.argv[1].slice(0,7))
const resolve = createRequire('/opt/dsh/packages/bundle/web-app/package.json').resolve
assert.equal(realpathSync(resolve('@deepseek-ai/dsh-web-frontend/package.json')), '/opt/dsh/apps/web/package.json')
const running = readdirSync('/proc').some(pid => {
  if (!/^\\d+$/.test(pid)) return false
  try {
    const cmd = readFileSync('/proc/' + pid + '/cmdline','utf8').split('\\0')
    return cmd[1] === '/opt/dsh/apps/cli/lib/bin.js' && cmd[2] === 'web'
  } catch { return false }
})
assert.ok(running)
console.log(record.environment.DSH_CLIENT_COMMIT_HASH,record.artifacts.fileCount,record.artifacts.sha256)
`
for (const web of ['web-a','web-b']) {
  const result = execFileSync('docker', ['compose','exec','-T',web,'node','--input-type=module','-e',check,commit],
    {encoding:'utf8', timeout:30_000})
  console.log(web, result.trim())
}
