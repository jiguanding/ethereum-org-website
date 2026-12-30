// Node 22.13+ with node:sqlite. Read only two local files. No dependencies.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
const {DatabaseSync} = require('node:sqlite')
function read(file, sha) {
  const data = fs.readFileSync(path.join(__dirname, file))
  assert.equal(createHash('sha256').update(data).digest('hex'), sha, file)
  return data.toString()
}
const md = read('indexing-and-querying.md','29a80dcbece5540aa8b19c598b03f4d6f4b72db5b9bb39f9fb11e254b96719fb')
const rec = JSON.parse(read('recording.json','02b887b8a3024e475cb483f4ae5dcb43eada5ed80bc1d0d0d55bde9714ecf34c'))
const snippet = tag => md.split('```'+tag+'\n')[1].split('\n```')[0]
const depositsFor = new Function(snippet('js')+'\nreturn depositsFor')()
const [parent, a, b, next] = rec.headers
assert.equal(a.number, b.number)
assert.equal(a.number, '0x2')
assert.notEqual(a.hash,b.hash)
assert.equal(a.parentHash,parent.hash)
assert.equal(b.parentHash,parent.hash)
assert.equal(next.parentHash,b.hash)
const lower = x=>x.toLowerCase()
const bind={chain_id:rec.chain,vault:lower(rec.vault),owner:lower(rec.owner),first_block:1,last_block:2}
const topic='0x'+bind.owner.slice(2).padStart(64,'0')
// Minimal local filter over the recorded Deposit log projections only.
function filter(logs,{address,topics,fromBlock,toBlock}) {
  return logs.filter(log=>lower(log.address)===lower(address) &&
    Number(log.blockNumber)>=Number(fromBlock) && Number(log.blockNumber)<=Number(toBlock) &&
    topics.every((t,i)=>t===null||lower(t)===lower(log.topics[i])))
}
function capture(logs) {
  const provider={request({method,params}){
    assert.equal(method,'eth_getLogs')
    assert.equal(params.length,1)
    const f=params[0]
    assert.deepEqual(f.topics.map(x=>x===null?null:lower(x)),[logs[0].topics[0],null,topic])
    assert.equal(filter(logs,{...f,topics:[f.topics[0],topic]}).length,0)
    return filter(logs,f)
  }}
  return depositsFor(provider,rec.vault,rec.owner,'0x1','0x2')
}
const matched=capture(rec.original)
assert.deepEqual(matched.map(x=>Number(x.logIndex)),[2,5])
assert.deepEqual(capture(rec.replacement),[])
for (const key of ['transactionHash','topics','data']) assert.deepEqual(matched[0][key],matched[1][key])
const db=new DatabaseSync(':memory:')
db.exec('CREATE TABLE deposits(chain_id,block_hash,block_number,transaction_hash,log_index,vault,owner,assets,shares,PRIMARY KEY(chain_id,block_hash,log_index))')
const query=db.prepare(snippet('sql'))
const rows=()=>query.all(bind).map(r=>[r.log_index,r.assets,r.shares])
function add(header,logs) {
  for(const x of logs) {
    assert.equal(x.blockHash,header.hash)
    assert.equal(x.blockNumber,header.number)
    assert.equal(x.data.length,130)
    db.prepare('INSERT OR IGNORE INTO deposits VALUES(?,?,?,?,?,?,?,?,?)').run(
      rec.chain,x.blockHash,Number(x.blockNumber),x.transactionHash,Number(x.logIndex),
      lower(x.address),'0x'+lower(x.topics[2].slice(-40)),
      BigInt(x.data.slice(0,66)).toString(),BigInt('0x'+x.data.slice(66)).toString())
  }
}
add(a,rec.original)
const expected=[[2,'5','5'],[5,'5','5']]
assert.deepEqual(rows(),expected)
add(a,rec.original)
assert.deepEqual(rows(),expected)
// A numeric high-water mark cannot see the branch change at the same height.
function refreshAtSameHeight(saved, current, logs) {
  assert.equal(saved.number,current.number)
  if (saved.hash === current.hash) return false
  // The two alternatives in this fixture share the same known parent.
  assert.equal(current.parentHash,parent.hash)
  assert.equal(saved.parentHash,parent.hash)
  db.exec('BEGIN')
  db.prepare('DELETE FROM deposits WHERE chain_id=? AND block_number>?').run(rec.chain,Number(parent.number))
  add(current,logs)
  db.exec('COMMIT')
  return true
}
assert.equal(refreshAtSameHeight(a,a,rec.original),false)
assert.equal(rows().length,2)
assert.equal(refreshAtSameHeight(a,b,rec.replacement),true)
assert.deepEqual(rows(),[])
assert.equal(db.prepare('SELECT count(*) n FROM deposits').get().n,1)
db.close()
console.log('PASS   owner logs 2 and 5 | replay 2 rows | stale 2 | repaired 0 | other owner 1')
