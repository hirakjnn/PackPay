import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { withDatabase } from '../cloud/store.mjs'

class BlobPreconditionFailedError extends Error {}

// Emulate a private store. Both writers can read the same ETag before either put.
function mock() {
  let stored, version = 0
  const puts = []
  return {
    BlobPreconditionFailedError, puts,
    async get(key, options) {
      assert.equal(key,'packpay/tracker.sqlite')
      assert.deepEqual(options,{access:'private',useCache:false})
      if (!stored) return null
      const {data,blob}=stored
      return {statusCode:200, stream:new Blob([data]).stream(), blob:{...blob}}
    },
    async put(key,data,options) {
      assert.equal(key,'packpay/tracker.sqlite')
      assert.equal(options.access,'private')
      assert.equal(options.addRandomSuffix,false)
      puts.push(options)
      if (!options.allowOverwrite) {
        if (stored) throw Error('Vercel Blob: This blob already exists.')
        assert.ok(!('ifMatch' in options))
      } else if (!stored || options.ifMatch !== stored.blob.etag) {
        throw new BlobPreconditionFailedError()
      }
      const blob={pathname:key,etag:'"v'+(++version)+'"',size:data.length}
      stored={data:Buffer.from(data),blob}
      return blob
    }
  }
}
const create = db => db.exec('CREATE TABLE orders (item TEXT); INSERT INTO orders VALUES (\'first\')')
const items = db => db.prepare('SELECT item FROM orders ORDER BY rowid').all().map(row=>row.item)

test('private snapshot round-trip, WAL consolidation, fresh files and no upload on reads',async () => {
  const store=mock(), paths=[]
  const result = await withDatabase(true,async db=>{
    paths.push(db.location())
    db.exec('PRAGMA journal_mode=WAL')
    await Promise.resolve()
    create(db)
    return {ok:true}
  },store)
  assert.deepEqual(result,{ok:true})
  assert.equal(store.puts[0].allowOverwrite,false)
  const values=await withDatabase(false,db=>{
    paths.push(db.location())
    db.exec("INSERT INTO orders VALUES ('ephemeral')")
    return items(db)
  },store)
  assert.deepEqual(values,['first','ephemeral'])
  assert.equal(store.puts.length,1)
  await withDatabase(true,db=>{
    paths.push(db.location())
    db.exec("INSERT INTO orders VALUES ('second')")
  },store)
  assert.equal(store.puts[1].allowOverwrite,true)
  assert.equal(store.puts[1].ifMatch,'"v1"')
  assert.deepEqual(await withDatabase(false,items,store),['first','second'])
  assert.equal(new Set(paths).size,3)
  for (const path of paths) assert.equal(existsSync(dirname(path)),false)
})

for (const existing of [false,true]) {
  test('concurrent '+(existing?'updates':'first writes')+' preserve the winner without retrying',async ()=>{
    const store=mock()
    if (existing) await withDatabase(true,create,store)
    let calls=0, loser
    const stale=withDatabase(true,async db=>{
      calls++
      loser=db.location()
      if (!existing) create(db)
      db.exec("INSERT INTO orders VALUES ('stale')")
      await withDatabase(true,other=>{
        if (!existing) create(other)
        other.exec("INSERT INTO orders VALUES ('winner')")
      },store)
      return 'must never be returned'
    },store)
    await assert.rejects(stale,{httpStatus:409})
    assert.equal(calls,1)
    assert.equal(store.puts.length,existing?3:2)
    assert.deepEqual(await withDatabase(false,items,store),['first','winner'])
    assert.equal(existsSync(dirname(loser)),false)
  })
}

test('failed callback, uncommitted transaction and storage failures leave the prior data intact',async ()=>{
  const store=mock(), paths=[]
  await withDatabase(true,create,store)
  await assert.rejects(withDatabase(true,async db=>{
    paths.push(db.location())
    db.exec('DELETE FROM orders')
    throw Error('cancel')
  },store), /cancel/)
  await assert.rejects(withDatabase(true,db=>{
    paths.push(db.location())
    db.exec('BEGIN; DELETE FROM orders')
  },store), /transaction left open/)
  await assert.rejects(withDatabase(true,db=>{
    paths.push(db.location())
    db.exec('DELETE FROM orders')
  },{...store,put:async()=>{throw Error('unavailable')}}), /unavailable/)
  assert.equal(store.puts.length,1)
  assert.deepEqual(await withDatabase(false,items,store),['first'])
  for (const path of paths) assert.equal(existsSync(dirname(path)),false)
})

test('failed reads, malformed metadata and damaged snapshots cannot silently reset a database',async ()=>{
  const store=mock()
  await withDatabase(true,create,store)
  let called=false
  const bad = [
    ()=>undefined,
    ()=>{throw Error('read failed')},
    item=>({...item,statusCode:304,stream:null}),
    item=>({...item,blob:{...item.blob,etag:''}}),
    item=>({...item,blob:{...item.blob,etag:'*'}}),
    item=>({...item,blob:{...item.blob,pathname:'other.sqlite'}}),
    item=>({...item,blob:{...item.blob,size:item.blob.size+1}}),
    item=>({...item,stream:new Blob([]).stream(),blob:{...item.blob,size:0}}),
    item=>({...item,stream:new Blob(['corrupt']).stream(),blob:{...item.blob,size:7}}),
    item=>({...item,stream:new ReadableStream({start(ctrl){ctrl.error(Error('interrupted'))}})})
  ]
  for (const change of bad) {
    const source={...store,get:async(...args)=>change(await store.get(...args))}
    await assert.rejects(withDatabase(true,()=>{called=true},source))
  }
  assert.equal(called,false)
  assert.equal(store.puts.length,1)
  assert.deepEqual(await withDatabase(false,items,store),['first'])
})

test('a write cannot report success before the private upload is acknowledged',async ()=>{
  const store=mock()
  await assert.rejects(withDatabase(true,create,{...store,put:async()=>undefined}),/could not be confirmed/)
  await assert.rejects(withDatabase(true,create,{...store,put:async()=>{throw Object.assign(Error(),{status:412})}}),{httpStatus:409})
})

test('a complete stream remains readable when the origin omits Content-Length',async ()=>{
  const store=mock()
  await withDatabase(true,create,store)
  const source={...store,get:async(...args)=>{
    const snapshot=await store.get(...args)
    return {...snapshot,headers:new Headers(),blob:{...snapshot.blob,size:0}}
  }}
  assert.deepEqual(await withDatabase(false,items,source),['first'])
})
