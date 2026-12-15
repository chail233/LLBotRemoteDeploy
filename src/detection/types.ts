export interface Installation {
  path: string
  complete: boolean
  managed: boolean
  state: 'running' | 'stopped' | 'idle' | 'unknown'
  version: string | null
  pid: number | null
  service: { name: string, scope: string, active: string, enabled: string } | null
  port: number | null
  web: 'unset' | 'online' | 'unknown' | 'unreachable' | 'unchecked'
}

export interface Inventory {
  items: Installation[]
  warnings: string[]
}

export type Detection = { state: 'ok', inventory: Inventory } | { state: 'error', message: string }

export type Unit = NonNullable<Installation['service']>
export interface Running { pid: number, port?: number }
