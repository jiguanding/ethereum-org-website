// Run only on the throwaway loopback Anvil instance created here.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const net = require('node:net')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { setTimeout: delay } = require('node:timers/promises')
const deps = __dirname
const fromTools = createRequire(path.join(deps, 'package.json'))
const { ethers } = fromTools('ethers')
const solc = fromTools('solc')
const md = readFileSync(path.join(__dirname, 'indexing-and-querying.md'), 'utf8')
const revision = require('node:crypto').createHash('sha256').update(md).digest('hex')
assert.equal(revision, '29a80dcbece5540aa8b19c598b03f4d6f4b72db5b9bb39f9fb11e254b96719fb', 'Review the page and refresh the local fixture before using changed code.')
function extract(tag) {
  const code = md.split('```' + tag + '\n')[1]?.split('\n```')[0]
  assert(code, 'Missing example ' + tag)
  return code
}
const depositsFor = new Function(extract('js') + '\nreturn depositsFor')()
const lookup = extract('sql')
const testSource = readFileSync(path.join(__dirname, 'VaultExample.sol'), 'utf8')
const source = {
  language: 'Solidity',
  sources: { 'VaultExample.sol': { content: testSource } },
  settings: { evmVersion: 'cancun', optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi','evm.bytecode.object'] } } }
}
const compilation = JSON.parse(solc.compile(JSON.stringify(source), {import: name => {
  assert(name.startsWith('@openzeppelin/contracts/') && !name.includes('..'))
  return { contents: readFileSync(fromTools.resolve(name), 'utf8') }
}}))
assert.equal((compilation.errors || []).filter(x => x.severity === 'error').length, 0, JSON.stringify(compilation.errors))
const {ExampleBatch, TestVault} = compilation.contracts['VaultExample.sol']
const event = new ethers.Interface(TestVault.abi)
const depositTopic = event.getEvent('Deposit').topicHash
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const port = server.address().port
    server.close(() => resolve(port))
  })
  server.on('error', reject)
})
async function run() {
  const port = await freePort()
  const anvil = spawn(path.join(deps, 'node_modules/.bin/anvil'), [
    '--host','127.0.0.1','--port',String(port),'--chain-id','31337',
    '--silent','--accounts','3','--mnemonic-random','12','--hardfork','cancun'
  ], { stdio: ['ignore','ignore','pipe'] })
  const db = new DatabaseSync(':memory:')
  let provider
  try {
    const url = 'http://127.0.0.1:' + port
    let alive = false
    for (let i=0;i<80;i++) {
      if (anvil.exitCode !== null) throw Error('Local Anvil failed to start')
      try {
        const res = await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'web3_clientVersion',params:[],id:1})})
        assert.match((await res.json()).result,/anvil/i)
        alive = true
        break
      } catch { await delay(80) }
    }
    assert(alive)
    provider = new ethers.JsonRpcProvider(url, undefined, {cacheTimeout: -1, batchMaxCount: 1})
    const request = ({method, params}) => provider.send(method, params)
    const rpc = {request}
    const chain = Number(await provider.send('eth_chainId',[]))
    assert.equal(chain,31337)
    const accounts = await provider.send('eth_accounts',[])
    const owner = ethers.getAddress(accounts[1])
    const actor = await provider.getSigner(0)
    const batch = await new ethers.ContractFactory(ExampleBatch.abi,ExampleBatch.evm.bytecode.object,actor).deploy()
    await batch.waitForDeployment()
    const vault = await batch.vault()
    const shares = new ethers.Contract(vault,TestVault.abi,provider)
    assert.equal(await shares.decimals(),0n)
    const snap = await provider.send('evm_snapshot',[])
    const receipt = await (await batch.batch(owner)).wait()
    assert.equal(receipt.blockNumber,2)
    assert.equal(await shares.balanceOf(owner),10n)
    const head = height => provider.send('eth_getBlockByNumber',[ethers.toQuantity(height),false])
    const a = await head(2)
    const prev = await head(1)
    assert.equal(a.parentHash,prev.hash)
    const logs = await depositsFor(rpc,vault,owner,'0x1','0x2')
    const all = await provider.send('eth_getLogs',[{address:vault,fromBlock:'0x1',toBlock:'0x2',topics:[depositTopic]}])
    assert.equal(all.length,3)
    const whoPaid = await provider.send('eth_getLogs',[{address:vault,fromBlock:'0x1',toBlock:'0x2',topics:[depositTopic,ethers.zeroPadValue(owner,32)]}])
    assert.equal(whoPaid.length,0)
    assert.deepEqual(logs.map(row=>Number(row.logIndex)),[2,5])
    assert.deepEqual(await depositsFor(rpc,vault,owner,'0x2','0x2'),logs)
    assert.deepEqual(await depositsFor(rpc,vault,owner,'0x1','0x1'),[])
    assert.equal(logs[0].transactionHash,logs[1].transactionHash)
    assert.equal(logs[0].data,logs[1].data)
    assert.deepEqual(logs[0].topics,logs[1].topics)
    assert.equal(logs[0].topics[0],depositTopic)
    db.exec(`CREATE TABLE deposits(
      chain_id INTEGER, block_hash TEXT, block_number INTEGER, transaction_hash TEXT,
      log_index INTEGER, vault TEXT, owner TEXT, assets TEXT, shares TEXT,
      PRIMARY KEY(chain_id,block_hash,log_index)
    );
    CREATE TABLE checkpoint(height INTEGER PRIMARY KEY, hash TEXT);
    `)
    const bind = {chain_id:chain, vault:vault.toLowerCase(), owner:owner.toLowerCase(),first_block:1,last_block:2}
    const rows = () => db.prepare(lookup).all(bind).map(row=>({...row}))
    const checkpoint = () => db.prepare('SELECT * FROM checkpoint ORDER BY height DESC LIMIT 1').get()
    const addBlock = (header, entries) => {
      db.exec('BEGIN')
      try {
        const n = Number(header.number)
        for (const log of entries) {
          assert.equal(log.blockHash,header.hash)
          const {args} = event.parseLog(log)
          const rawAssets = BigInt(log.data.slice(0,66))
          const rawShares = BigInt('0x'+log.data.slice(66))
          assert.equal(args.assets,rawAssets)
          assert.equal(args.shares,rawShares)
          db.prepare('INSERT OR IGNORE INTO deposits VALUES(?,?,?,?,?,?,?,?,?)').run(
            chain,header.hash,n,log.transactionHash,Number(log.logIndex),log.address.toLowerCase(),
            args.owner.toLowerCase(),String(rawAssets),String(rawShares))
        }
        db.prepare('INSERT OR REPLACE INTO checkpoint VALUES(?,?)').run(n,header.hash)
        db.exec('COMMIT')
      } catch (e) { db.exec('ROLLBACK'); throw e }
    }
    addBlock(prev,[])
    addBlock(a,all)
    const expected=logs.map(row=>({block_number:2,transaction_hash:row.transactionHash,log_index:Number(row.logIndex),assets:'5',shares:'5'}))
    assert.deepEqual(rows(),expected)
    addBlock(a,all)
    assert.deepEqual(rows(),expected)
    assert.equal(db.prepare(lookup).all({...bind, last_block:1}).length,0)
    assert.equal(db.prepare(lookup).all({...bind, chain_id:1}).length,0)
    assert.equal(db.prepare(lookup).all({...bind, vault:accounts[0]}).length,0)
    assert(await provider.send('evm_revert',[snap]))
    await (await batch.otherOwner()).wait()
    const b = await head(2)
    assert.notEqual(b.hash,checkpoint().hash)
    assert.equal(prev.hash,b.parentHash)
    const replacement = await depositsFor(rpc,vault,owner,'0x1','0x2')
    assert.deepEqual(replacement,[])
    assert.equal(await shares.balanceOf(owner),0n)
    // Re-read the saved height while both branches still end at 2.
    assert.equal(await provider.send('eth_blockNumber',[]),'0x2')
    const saved=checkpoint()
    assert.equal(saved.height,2)
    assert.equal(saved.hash,a.hash)
    assert.notEqual(saved.hash,(await head(saved.height)).hash)
    assert.equal(rows().length,2)
    const pinned = await provider.send('eth_getLogs',[{
      address:vault,blockHash:b.hash,topics:[depositTopic,null,ethers.zeroPadValue(owner,32)]
    }])
    assert.deepEqual(pinned,[])
    await provider.send('evm_mine',[])
    const next=await head(3)
    assert.notEqual(next.parentHash,checkpoint().hash)
    assert.equal(next.parentHash,b.hash)
    assert.equal(rows().length,2)
    let common=checkpoint().height
    while (db.prepare('SELECT hash FROM checkpoint WHERE height = ?').get(common).hash !== (await head(common)).hash) common--
    assert.equal(common,1)
    db.exec('BEGIN')
    db.prepare('DELETE FROM deposits WHERE block_number > ?').run(common)
    db.prepare('DELETE FROM checkpoint WHERE height > ?').run(common)
    db.exec('COMMIT')
    const replacementAll = await provider.send('eth_getLogs',[{address:vault,blockHash:b.hash,topics:[depositTopic]}])
    assert.equal(replacementAll.length,1)
    const compact = h=>({hash:h.hash,number:h.number,parentHash:h.parentHash})
    const project = ({blockHash,blockNumber,transactionHash,logIndex,address,topics,data}) =>
      ({blockHash,blockNumber,transactionHash,logIndex,address,topics,data})
    const capture = {chain,owner,vault,headers:[prev,a,b,next].map(compact),
      original:all.map(project),replacement:replacementAll.map(project)}
    if (process.argv.includes('--capture')) require('node:fs').writeFileSync('recording.json',JSON.stringify(capture,null,2)+'\n')
    addBlock(b,replacementAll)
    addBlock(next,[])
    assert.deepEqual(rows(),[])
    assert.equal(checkpoint().height,3)
    assert.equal(checkpoint().hash,next.hash)
    console.log(JSON.stringify({
      chain:'throwaway Anvil, isolated on loopback',compiler:solc.version(), ethers:ethers.version,
      deposit_topic:depositTopic, all_deposits:all.length, filtered_by_sender:whoPaid.length,
      filtered_by_owner:logs.length, sql_rows:expected.map(({transaction_hash,...r})=>({...r,transaction:'A'})),
      row_count_after_replay:expected.length, replacement_owner_events:replacement.length,
      last_common_height:common, final_owner_rows:rows().length, final_checkpoint:checkpoint().height,
      height_before_next_block:saved.height, old_sql_rows_at_same_height:2, pinned_replacement_owner_events:pinned.length,
      verified:'exact JavaScript and SQL snippets extracted from the article'
    },null,2))
  } finally {
    provider?.destroy()
    db.close()
    anvil.kill('SIGTERM')
  }
}
run().catch(error => { console.error(error); process.exitCode=1 })
