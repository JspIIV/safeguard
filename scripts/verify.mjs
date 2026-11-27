// Independent check of everything this repository claims is on chain. No keys. Anyone can run it from a fresh clone:
//   node scripts/verify.mjs
// 1. Safe 1.5.0: rebuilt from vendor/safe-smart-account (v1.5.0) and compared with GenLayer Chain (verify_safe.mjs).
// 2. CourtGuard and TestUSD: rebuilt from evm/ and compared with GenLayer Chain, immutables (CourtGuard's deployer)
//    filled in from the chain and checked against deployment.json.
// 3. The court: the source GenLayer Bradbury holds, compared with contracts/safeguard.py byte for byte.
// 4. Every transaction in results/proof.json, with its status on each chain.
import crypto from 'crypto'; import fs from 'fs'; import path from 'path'; import url from 'url';
import { execFileSync } from 'child_process';
import { JsonRpcProvider } from 'ethers';
import { compile } from './compile.mjs';
import { reader, EXPLORER } from './net.mjs';

const ROOT = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const dep = JSON.parse(fs.readFileSync(path.join(ROOT, 'deployment.json'), 'utf8'));
const chain = new JsonRpcProvider('https://rpc.testnet-chain.genlayer.com', 4221);
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const report = { checked_at: new Date().toISOString() };
let ok = true;

console.log('1. Safe 1.5.0 at its canonical addresses');
try { console.log(execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'verify_safe.mjs')], { encoding: 'utf8' }).trim()); report.safe = 'MATCH'; }
catch (e) { console.log(String(e.stdout || e)); report.safe = 'DIFFERENT'; ok = false; }

console.log('\n2. our EVM contracts');
report.evm = {};
for (const [name, key] of [['CourtGuard', 'courtguard'], ['TestUSD', 'testusd']]) {
  const c = await compile(name);
  const onChain = (await chain.getCode(dep[key].address)).toLowerCase();
  let local = c.runtime.toLowerCase().slice(2);
  const filled = [];
  for (const refs of Object.values(c.immutables)) {
    for (const { start, length } of refs) {
      const value = onChain.slice(2 + start * 2, 2 + (start + length) * 2);
      local = local.slice(0, start * 2) + value + local.slice((start + length) * 2);
      filled.push('0x' + value.slice(-40));
    }
  }
  const same = '0x' + local === onChain;
  const immutablesRight = filled.every((v) => v === dep.deployer.toLowerCase());
  report.evm[name] = { address: dep[key].address, match: same, immutables: filled };
  if (!same || !immutablesRight) ok = false;
  console.log(`${same && immutablesRight ? 'MATCH    ' : 'DIFFERENT'} ${name.padEnd(12)} ${dep[key].address} ${(onChain.length - 2) / 2} bytes${filled.length ? `, immutable deployer ${filled[0]} ${immutablesRight ? '(deployment.json)' : '(NOT deployment.json)'}` : ''}`);
}

console.log('\n3. the court on GenLayer Bradbury');
const gl = reader();
const local = fs.readFileSync(path.join(ROOT, 'contracts', 'safeguard.py'), 'utf8').replace(/\r\n/g, '\n');
const raw = await gl.getContractCode(dep.court.address);
const onBradbury = (typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')).replace(/\r\n/g, '\n');
report.court = { address: dep.court.address, sha256: sha(local), match: onBradbury === local };
if (!report.court.match) ok = false;
console.log(`${report.court.match ? 'MATCH    ' : 'DIFFERENT'} safeguard.py ${dep.court.address} sha256 ${sha(local)}`);

const proofPath = path.join(ROOT, 'results', 'proof.json');
if (fs.existsSync(proofPath)) {
  const proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  console.log('\n4. the proof\'s transactions');
  let gfin = 0, gacc = 0, gother = 0, eok = 0, ebad = 0;
  for (const row of proof.genlayer || []) {
    const t = await gl.getTransaction({ hash: row.hash });
    if (t.statusName === 'FINALIZED') gfin++; else if (t.statusName === 'ACCEPTED') gacc++; else gother++;
    console.log(`  ${`${t.statusName} ${t.txExecutionResultName || ''}`.padEnd(38)} ${row.hash}  ${row.label}`);
  }
  for (const row of proof.evm || []) {
    const rc = await chain.getTransactionReceipt(row.hash);
    if (rc?.status === 1) eok++; else ebad++;
    console.log(`  ${(rc?.status === 1 ? 'GenLayer Chain: success' : 'GenLayer Chain: ' + (rc ? 'reverted' : 'not found')).padEnd(38)} ${row.hash}  ${row.label}`);
  }
  report.transactions = { bradbury: { finalized: gfin, accepted: gacc, other: gother }, chain: { success: eok, other: ebad } };
  console.log(`Bradbury: ${gfin} finalized, ${gacc} accepted and not yet final, ${gother} other. GenLayer Chain: ${eok} succeeded, ${ebad} not.`);
}
fs.writeFileSync(path.join(ROOT, 'results', 'verify.json'), JSON.stringify(report, null, 2));
console.log(`\n${ok ? 'everything matches' : 'SOMETHING DIFFERS'}; written to results/verify.json. Court: ${EXPLORER}/address/${dep.court.address}`);
process.exit(ok ? 0 : 1);
