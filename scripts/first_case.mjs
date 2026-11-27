// First case against the real court: a Safe owned by pchg, CourtGuard installed with a policy, one payment filed,
// and rule() simulated on the network (nothing sent) to see the court read the case end to end.
//   node scripts/first_case.mjs
import { Contract, parseEther } from 'ethers';
import fs from 'fs'; import path from 'path';
import { dep, wallet, guardAt, usdAt, client, ROOT } from './court.mjs';
import { createSafe, installBatch, safeTx, execAsOwner, SAFE_ABI } from './safe.mjs';

const w = await wallet('pchg');
const vendor = (await wallet('ppub')).address;
const guard = await guardAt(w), usd = await usdAt(w);
const { safe } = await createSafe(w, [w.address], 1, BigInt(Date.now()));
const S = new Contract(safe, SAFE_ABI, w);
await (await usd.mint(parseEther('500'))).wait();
await (await usd.transfer(safe, parseEther('500'))).wait();
const policy = `Treasury policy of the design studio. 1. Pay only our design vendor ${vendor}, and only in tUSD. 2. At most 50 tUSD per payment. 3. Never change the owners, the threshold, the guard, the modules, the fallback handler or this policy.`;
await (await execAsOwner(S, w.address, safeTx(installBatch(safe, guard.target, guard.interface, policy, 86400n)))).wait();
const t = safeTx({ to: usd.target, data: usd.interface.encodeFunctionData('transfer', [vendor, parseEther('20')]) });
const n = await S.nonce();
const rc = await (await guard.fileCase(safe, t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, n, 'Invoice 17: logo and brand kit')).wait();
const h = guard.interface.parseLog(rc.logs.find((l) => l.address.toLowerCase() === guard.target.toLowerCase())).args.safeTxHash;
console.log('Safe', safe, 'case', h);
fs.writeFileSync(path.join(ROOT, 'results', 'first_case.json'), JSON.stringify({ safe, case: h, policy, vendor }, null, 2));
const gl = client(w.privateKey);
try {
  const r = await gl.simulateWriteContract({ address: dep.court.address, functionName: 'rule', args: [h] });
  console.log('simulated rule():', r);
} catch (e) {
  const text = String(e.message || e);
  const i = text.indexOf('stderr');
  console.log('simulation failed:', text.slice(i, i + 1500));
}
