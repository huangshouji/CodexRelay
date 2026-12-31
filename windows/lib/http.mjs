import { createWebServer } from './http-core.mjs'
export { json, parseBody } from './http-core.mjs'

export function webServer(config, state, threads, options) {
  return createWebServer(config, state, threads, { allowPin: false, hostLabel: '电脑', ...options })
}
