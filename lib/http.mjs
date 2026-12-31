import { createWebServer } from './http-core.mjs'
export { json, parseBody, adminServer } from './http-core.mjs'

export function webServer(config, state, threads, options) {
  return createWebServer(config, state, threads, { allowPin: true, hostLabel: 'Mac', ...options })
}
