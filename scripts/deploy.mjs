// Deploy Safeguard: TestUSD and CourtGuard on GenLayer Chain, the court on GenLayer Bradbury, then wire CourtGuard to
// the court's own address, once. Resumable: each step is recorded in deployment.json.
//   node scripts/deploy.mjs
import { Wallet, JsonRpcProvider, ContractFactory, Contract } from 'ethers';
import fs from 'fs'; import os from 'os'; import path from 'path'; import url from 'url';
import { compile } from './compile.mjs';
import { client, fees, EXPLORER } from './net.mjs';

const ROOT = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'deployment.json');
const dep = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { network: 'genlayer testnet bradbury phase 3', chain_id: 4221 };
const save = () => fs.writeFileSync(OUT, JSON.stringify(dep, null, 2));
const w = await Wallet.fromEncryptedJson(fs.readFileSync(path.join(os.homedir(), '.genlayer', 'keystores', 'pchg.json'), 'utf8'), process.env.PCHG || 'roster-test-chg-2026');
const evm = w.connect(new JsonRpcProvider('https://rpc.testnet-chain.genlayer.com', 4221));
dep.deployer = w.address;

async function evmDeploy(name) {
  if (dep[name.toLowerCase()]?.address) return dep[name.toLowerCase()].address;
  const c = await compile(name);
  const d = await new ContractFactory(c.abi, c.bytecode, evm).deploy();
  await d.waitForDeployment();
  dep[name.toLowerCase()] = { address: await d.getAddress(), tx: d.deploymentTransaction().hash };
  save();
  console.log(name, dep[name.toLowerCase()].address);
  return dep[name.toLowerCase()].address;
}

const usd = await evmDeploy('TestUSD');
const guard = await evmDeploy('CourtGuard');

if (!dep.court?.address) {
  const gl = client(w.privateKey);
  const code = fs.readFileSync(path.join(ROOT, 'contracts', 'safeguard.py'), 'utf8');
  const hash = await gl.deployContract({ code, args: [guard], fees: await fees(gl) });
  console.log('court deploy tx', hash);
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 10000));
    const tx = await gl.getTransaction({ hash });
    if (['ACCEPTED', 'FINALIZED'].includes(tx.statusName)) {
      if (tx.txExecutionResultName !== 'FINISHED_WITH_RETURN') { console.error('court deploy failed', tx.txExecutionResultName); process.exit(1); }
      dep.court = { address: tx.txDataDecoded?.contractAddress || tx.recipient, tx: hash, deployed_at: new Date().toISOString() };
      save();
      console.log('court', dep.court.address);
      break;
    }
  }
  if (!dep.court?.address) { console.error('court deploy did not finish'); process.exit(1); }
}

if (!dep.wired) {
  const g = new Contract(guard, (await compile('CourtGuard')).abi, evm);
  if ((await g.court()) === '0x0000000000000000000000000000000000000000') await (await g.setCourt(dep.court.address)).wait();
  dep.wired = (await g.court()).toLowerCase() === dep.court.address.toLowerCase();
  save();
  console.log('CourtGuard.court =', await g.court(), dep.wired ? '(wired)' : '(NOT the court!)');
}
dep.explorer = { court: EXPLORER + '/address/' + dep.court.address, chain: 'https://scan.testnet-chain.genlayer.com/address/' + guard };
dep.safe = { version: '1.5.0', singletonL2: '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e', factory: '0x14F2982D601c9458F93bd70B218933A6f8165e7b', fallbackHandler: '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4', multiSendCallOnly: '0xA83c336B20401Af773B6219BA5027174338D1836' };
save();
console.log(JSON.stringify({ testusd: usd, courtguard: guard, court: dep.court.address }, null, 1));
