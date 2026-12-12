import { DatabaseSync } from 'node:sqlite'
import { createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const key = 'packpay/tracker.sqlite'
const validTag = tag => typeof tag === 'string' && !!tag.trim() && tag.trim() !== '*'

function conflict(error, storage) {
  const Precondition = storage.BlobPreconditionFailedError
  return (typeof Precondition === 'function' && error instanceof Precondition) ||
    error?.name === 'BlobPreconditionFailedError' || error?.code === 'precondition_failed' ||
    [409,412].includes(error?.statusCode ?? error?.status) ||
    /already exists|precondition failed|etag mismatch/i.test(error?.message || '')
}

function checkDatabase(db) {
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
    throw Error('Tracker database failed its integrity check.')
}

// One isolated SQLite copy per invocation. Only null means a new store.
// The callback runs once and must defer external effects until this promise resolves.
export async function withDatabase(write, fn, storage) {
  if (typeof write !== 'boolean' || typeof fn !== 'function') throw TypeError('Invalid database operation.')
  storage ??= await import('@vercel/blob')
  const snapshot = await storage.get(key, {access:'private', useCache:false})
  const existing = snapshot !== null
  const etag = snapshot?.blob?.etag
  if (existing && (snapshot?.statusCode !== 200 || !snapshot.stream || !validTag(etag) ||
      snapshot.blob.pathname !== key)) {
    await snapshot?.stream?.cancel?.()
    throw Error('Invalid tracker snapshot metadata.')
  }

  const directory = await mkdtemp(join(tmpdir(),'packpay-cloud-'))
  const file = join(directory,'tracker.sqlite')
  try {
    if (existing) {
      await pipeline(snapshot.stream, createWriteStream(file, {flags:'wx', mode:0o600}))
      const {size} = await stat(file)
      // The SDK reports zero if the origin omitted Content-Length.
      const unknownSize = snapshot.blob.size === 0 && snapshot.headers?.has('content-length') === false
      if (!size || (!unknownSize && size !== snapshot.blob.size)) throw Error('Incomplete tracker snapshot.')
    }
    const db = new DatabaseSync(file)
    let result
    try {
      if (existing) checkDatabase(db)
      result = await fn(db)
      if (db.isTransaction) throw Error('Tracker transaction left open.')
      if (write) {
        // A WAL belongs to the temporary directory. Publish only a complete main file.
        if (db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode !== 'delete')
          throw Error('Could not consolidate the tracker database.')
        checkDatabase(db)
      }
    } finally {
      db.close()
    }
    if (write) {
      const data = await readFile(file)
      if (!data.length) throw Error('Refusing to publish an empty tracker file.')
      const options = {access:'private', addRandomSuffix:false, allowOverwrite:existing,
        contentType:'application/vnd.sqlite3', ...(existing ? {ifMatch:etag} : {})}
      let saved
      try {
        saved = await storage.put(key, data, options)
      } catch (error) {
        if (!conflict(error,storage)) throw error
        throw Object.assign(Error('The tracker changed. Refresh and try again.'), {httpStatus:409})
      }
      if (saved?.pathname !== key || !validTag(saved.etag)) throw Error('Tracker update could not be confirmed.')
    }
    return result
  } finally {
    await rm(directory,{recursive:true,force:true,maxRetries:3})
  }
}
