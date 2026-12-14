export interface Profile {
  host: string
  port: string
  user: string
  password: string
  remember: boolean
}

export const empty: Profile = { host: '', port: '22', user: '', password: '', remember: false }

export function command({ host, port, user }: Profile) {
  if (!/^[a-z0-9_][a-z0-9_.-]*$/i.test(user) || !/^\d{1,5}$/.test(port)
    || Number(port) < 1 || Number(port) > 65535) return ''
  if (host.includes(':')) {
    if (!/^[a-f0-9:.]+$/i.test(host) || !URL.canParse('http://[' + host + ']')) return ''
  } else if (!host || host.length > 253 || !host.split('.').every(
    part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part),
  )) return ''
  return 'ssh -p ' + Number(port) + ' ' + user + '@' + host
}

type RecordData = Omit<Profile, 'password'> & {
  secret?: { key: CryptoKey, iv: Uint8Array<ArrayBuffer>, ciphertext: ArrayBuffer }
}

// Scope each record to the WebUI instance, including when different instances share an origin.
async function access(scope: string, record?: RecordData): Promise<RecordData | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('llbot-remote-deploy', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('profiles')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<RecordData | undefined>((resolve, reject) => {
      const tx = db.transaction('profiles', record ? 'readwrite' : 'readonly')
      const store = tx.objectStore('profiles')
      const read = record ? undefined : store.get(scope)
      if (record) store.put(record, scope)
      tx.oncomplete = () => resolve(read?.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

function binding(scope: string, { host, port, user }: RecordData) {
  return new TextEncoder().encode(JSON.stringify([scope, host, port, user]))
}

// Serialize writes so a slower encryption cannot undo a later "forget password".
let pending = Promise.resolve()

export function save(scope: string, profile: Profile) {
  const { password, ...fields } = profile
  const write = pending.then(async () => {
    const record: RecordData = fields
    if (fields.remember && password) {
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: binding(scope, fields) },
        key, new TextEncoder().encode(password),
      )
      record.secret = { key, iv, ciphertext }
    }
    await access(scope, record)
  })
  pending = write.catch(() => {})
  return write
}

export async function load(scope: string): Promise<Profile> {
  await pending
  const record = await access(scope)
  if (!record) return empty
  const { secret, ...fields } = record
  if (!secret) return { ...fields, password: '' }
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: secret.iv, additionalData: binding(scope, fields) },
    secret.key, secret.ciphertext,
  )
  return { ...fields, password: new TextDecoder().decode(bytes) }
}
