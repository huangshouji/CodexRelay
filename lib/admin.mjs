import { request } from 'node:http'
import { socketPath } from './state.mjs'

export function admin(path) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: path === '/status' ? 'GET' : 'POST',
      timeout: 3000, agent: false }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('end', () => {
        try { resolve(JSON.parse(data)) } catch (error) { reject(error) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('Relay 请求超时')))
    req.on('error', reject)
    req.end()
  })
}
