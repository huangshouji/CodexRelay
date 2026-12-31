// Fixed public repository. Never accept a URL, mirror or local path from the UI.
import { createHash } from 'node:crypto'

export const repository = 'huangshouji/CodexRelay'
const api = 'https://api.github.com/repos/' + repository + '/releases/latest'
const maxZip = 16 * 1024 * 1024
export const validVersion = value => typeof value === 'string' &&
  /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value)
export function newer(candidate, current) {
  if (!validVersion(candidate) || !validVersion(current)) return false
  const a = candidate.split('.').map(Number), b = current.split('.').map(Number)
  for (let i=0;i<3;i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

export class UpdateError extends Error {}
export function requireUpdate(ok, message) {
  if (!ok) throw new UpdateError(message)
}
const invalid = '发布信息不完整或不符合要求，请稍后重新检查。'
const integrity = '安装包校验失败，已停止升级。'
export function releaseInfo(data) {
  const version = typeof data?.tag_name === 'string' ? data.tag_name.slice(1) : ''
  requireUpdate(data?.draft === false && data.prerelease === false && data.tag_name === 'v'+version &&
    validVersion(version) && Array.isArray(data.assets),invalid)
  function asset(name, limit) {
    const matches = data.assets.filter(a=>a.name === name)
    const [a] = matches
    const url = 'https://github.com/'+repository+'/releases/download/v'+version+'/'+name
    requireUpdate(matches.length === 1 && a.state === 'uploaded' && a.browser_download_url === url &&
      Number.isSafeInteger(a.size) && a.size > 0 && a.size <= limit && /^sha256:[0-9a-f]{64}$/.test(a.digest),invalid)
    return {name,url,size:a.size,digest:a.digest.slice(7)}
  }
  // Treat release text as untrusted plain text, never as markup or a source of URLs.
  const notes = typeof data.body === 'string' ? data.body.replace(/\r\n?/g,'\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim() : ''
  return {version, notes, zip:asset('CodexRelay-v'+version+'.zip',maxZip), sums:asset('SHA256SUMS',4096)}
}

export function releaseStatus(release, current) {
  const available = newer(release.version,current)
  return {phase:available?'available':'current',latest:release.version,checkedAt:Date.now(),
    ...(available ? {notes:release.notes || '此版本未提供更新说明。'} : {})}
}

async function get(url, limit, asset, request) {
  for (let attempt=0; ;attempt++) {
    try { return await fetchOnce(url,limit,asset,request) }
    catch (err) {
      if (err instanceof UpdateError || attempt) throw err
    }
  }
}

async function fetchOnce(url, limit, asset, request) {
  const signal=AbortSignal.timeout(asset ? 25000 : 10000)
  for (let i=0;i<3;i++) {
    const r=await request(url,{redirect:'manual',credentials:'omit',signal,
      headers:{'User-Agent':'CodexRelay-Updater',Accept:asset?'application/octet-stream':'application/vnd.github+json'}})
    if (asset && [301,302,303,307,308].includes(r.status)) {
      await r.body?.cancel()
      const target=new URL(r.headers.get('location'),url)
      requireUpdate(target.origin==='https://release-assets.githubusercontent.com' &&
        !target.username && !target.password, '下载地址异常，已停止升级。')
      url=target.href
      continue
    }
    if (r.status !== 200 || Number(r.headers.get('content-length')) > limit) {
      await r.body?.cancel()
      throw new UpdateError([403,429].includes(r.status) ? 'GitHub 暂时限制了请求，请稍后重试。' : '无法从 GitHub 获取发布文件，请稍后重试。')
    }
    const chunks=[]
    let count=0
    for await (const chunk of r.body) {
      count+=chunk.length
      requireUpdate(count<=limit,invalid)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  throw new UpdateError('GitHub 下载重定向异常。')
}

export async function latestRelease(request = fetch) {
  const bytes=await get(api,1024*1024,false,request)
  return releaseInfo(JSON.parse(bytes.toString('utf8')))
}

export async function downloadRelease(release, request = fetch) {
  const {zip,sums}=release
  const download=async asset=>{
    const body=await get(asset.url,asset.size,true,request)
    requireUpdate(body.length === asset.size &&
      createHash('sha256').update(body).digest('hex')===asset.digest,integrity)
    return body
  }
  const list=await download(sums)
  requireUpdate(list.toString('utf8').trim()===zip.digest+'  '+zip.name,integrity)
  return download(zip)
}
