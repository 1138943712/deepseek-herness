import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { archiveBytes } from '../../packages/contracts/assets.ts'
import { checkFidelity, replaceSolidBackground } from '../../apps/gateway/image-fidelity.ts'

const pink = [252,212,228] as const
const blue = [35,98,226] as const
const width = 200
const height = 160
const white = [255,255,255] as const
const criteria = '只把背景换成淡粉色，其他保持不变'

async function png(pixel: (x:number,y:number)=>readonly number[]) {
  const data = Buffer.alloc(width*height*4)
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const [r,g,b,a=255] = pixel(x,y)
    data.set([r,g,b,a],(y*width+x)*4)
  }
  return sharp(data,{raw:{width,height,channels:4}}).png().toBuffer()
}

function box(color:readonly number[]=blue, w=80, x0=40, background:readonly number[]=white) {
  return png((x,y)=>x>=x0 && x<x0+w && y>=40 && y<120 ? color : background)
}

async function pixels(data:Buffer) {
  const {data:rgb,info}=await sharp(data).removeAlpha().raw().toBuffer({resolveWithObject:true})
  assert.equal(info.width,width)
  assert.equal(info.height,height)
  return (x:number,y:number)=>[...rgb.subarray((y*width+x)*3,(y*width+x)*3+3)]
}

test('不透明图片只替换外部连通底色，保留主体内部像素、镂空和边缘抗锯齿',async()=>{
  const edge = blue.map(v=>Math.round((255+v)/2))
  const input=await png((x,y)=>{
    if(x===39 && y>=40 && y<120) return edge
    if(x>=40 && x<120 && y>=40 && y<120) return x>60 && x<70 && y>65 && y<75 ? white : blue
    if(x>=140 && x<165 && y>=50 && y<100) return [254,211,40]
    return white
  })
  const original=Buffer.from(input)
  const result=await replaceSolidBackground(input,pink)
  assert.ok(result)
  assert.ok(input.equals(original))
  const get=await pixels(result)
  assert.deepEqual(get(0,0),pink)
  assert.deepEqual(get(199,159),pink)
  assert.deepEqual(get(65,70),white)
  assert.deepEqual(get(151,74),[254,211,40])
  for(let y=40;y<120;y++) for(let x=40;x<120;x++)
    assert.deepEqual(get(x,y),x>60 && x<70 && y>65 && y<75 ? white : blue)
  for(const [k,v] of get(39,75).entries()) assert.ok(Math.abs(v-(pink[k]+blue[k])/2)<=2)
  assert.deepEqual(await checkFidelity(criteria,result,input),[])
})

test('有透明背景时按 alpha 混合边缘，半透明蒙层和纯透明空图不当作主体',async()=>{
  const input=await png((x,y)=>[...blue,x<50 || x>150 || y<40 || y>120 ? 0 : x===50 ? 128 : 255])
  const output=await replaceSolidBackground(input,pink)
  assert.ok(output)
  const get=await pixels(output)
  assert.deepEqual(get(0,0),pink)
  assert.deepEqual(get(51,45),blue)
  assert.deepEqual(get(50,45),blue.map((v,i)=>Math.round((v*128+pink[i]*127)/255)))
  for(const a of [0,128]) assert.equal(await replaceSolidBackground(await png(()=>[...blue,a]),pink),undefined)
  const hole=await png((x,y)=>[...blue,x>40 && x<80 && y>50 && y<90 ? 0 : 255])
  assert.equal(await replaceSolidBackground(hole,pink),undefined)
})

test('非 PNG、越界、不支持的底色、复杂前景和渐变背景保守跳过',async()=>{
  const input=await box()
  const oversized=Buffer.from(input)
  oversized.writeUInt32BE(8193,16)
  for(const invalid of [Buffer.from('bad'),input.subarray(0,100),oversized,Buffer.alloc(archiveBytes+1),
    await sharp(input).jpeg().toBuffer(),await png(()=>blue),
    await png((x,y)=>x<80 && y<80 ? blue : white),
    await png((x,y)=>x>40 && x<150 && y>40 && y<120 ? [x,y,0] : white),
    await png((x,y)=>x>40 && x<150 && y>40 && y<120 ? blue : [x,220,150])])
    assert.equal(await replaceSolidBackground(invalid,pink),undefined)
  assert.equal(await replaceSolidBackground(input,[1,1,256]),undefined)
  assert.equal(await replaceSolidBackground(input,[NaN,1,2]),undefined)
  assert.equal(await replaceSolidBackground(input,[1,1.5,2]),undefined)
  assert.equal(await replaceSolidBackground(input,blue),undefined)
})

test('透明度和颜色接近边界时保留纯色主体，处理不同图片时互不串用数据',async()=>{
  const subjects=[blue,[0,161,97] as const]
  const inputs=await Promise.all(subjects.map(color=>box(color)))
  const outputs=await Promise.all(inputs.map((input,i)=>replaceSolidBackground(input,i?white:pink)))
  for(const [i,data] of outputs.entries()) {
    assert.ok(data)
    const get=await pixels(data)
    assert.deepEqual(get(120,20),i?white:pink)
    assert.deepEqual(get(50,50),subjects[i])
  }
})

test('两图对比按要求提示色差、位置、尺寸和轮廓，明确允许的主体改变不误报',async()=>{
  const source=await box()
  const drift=await box([27,97,238],80,40,pink)
  const changed=await checkFidelity(criteria,drift,source)
  assert.match(changed.join(''),/颜色/)
  assert.deepEqual(await checkFidelity('把主体改为亮蓝色',drift,source),[])
  assert.match((await checkFidelity(criteria,await box(blue,80,58,pink),source)).join(''),/位置/)
  assert.match((await checkFidelity(criteria,await box(blue,95,40,pink),source)).join(''),/尺寸/)
  const circle=await png((x,y)=>(x-80)**2+(y-80)**2<40**2?blue:pink)
  assert.match((await checkFidelity(criteria,circle,source)).join(''),/轮廓/)
})

test('场景裂变在可分离的单主体上复核明显色差和轮廓，忽略缩放、移动和指定改动',async()=>{
  const source=await box()
  const changed=await box([231,27,44],48,120,pink)
  const shifted=await png((x,y)=>x>=80 && x<120 && y>=60 && y<100 ? blue : pink)
  const base='参考原图创作，换到新的自然场景'
  assert.deepEqual(await checkFidelity(base,shifted,source,true),[])
  assert.match((await checkFidelity(base,changed,source,true)).join(''),/颜色.*外形/u)
  assert.deepEqual(await checkFidelity('参考原图创作，把主体改成红色长方形',changed,source,true),[])
  assert.deepEqual(await checkFidelity(base,changed,undefined,true),[])
})

test('明确要求正方形时核对矩形主体，画布比例、否定要求和印刷文字不触发',async()=>{
  const text='上方绿色正方形，下方橙色圆形'
  const green=[2,158,84]
  const stretched=await box(green,87)
  assert.match((await checkFidelity(text,stretched)).join(''),/正方形/)
  assert.deepEqual(await checkFidelity(text,await box(green)),[])
  for(const instruction of ['画一张正方形海报','不要画正方形','写上“正方形”','画一个圆形']) {
    assert.deepEqual(await checkFidelity(instruction,stretched),[])
  }
  assert.deepEqual(await checkFidelity(text,Buffer.from('bad')),[])
})
