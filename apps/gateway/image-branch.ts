import { digest } from './memory-store.ts'

/** 单图沿用旧摘要。额外成品只有服务端可以分配序号，序号同时绑定指纹和每一类模型用量。 */
export function imageUsageKey(kind:'image-prompt'|'image-vision'|'image-quality',event:string,outputNo:number) {
  return outputNo===1 ? digest(kind,event) : digest(kind,event,String(outputNo))
}

export function outputFingerprint(fingerprint:string,outputNo:number) {
  return outputNo===1 ? fingerprint : digest('image-output-v1',fingerprint,String(outputNo))
}
