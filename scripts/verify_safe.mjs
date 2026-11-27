// Rebuild Safe's own contracts from vendor/safe-smart-account (tag v1.5.0, unmodified) with the settings its
// CHANGELOG states for the release (solc 0.7.6, optimizer disabled) and the metadata setting of its published build
// (useLiteralContent), so even the metadata hash is reproduced. Then compare each with the code GenLayer Chain
// holds at Safe's canonical address. No keys.
//   node scripts/verify_safe.mjs
import { createRequire } from 'module';
import fs from 'fs'; import path from 'path'; import url from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const SAFE = path.join(ROOT, 'vendor', 'safe-smart-account');
const solc = require('solc076');
const RPC = 'https://rpc.testnet-chain.genlayer.com';

export const CANONICAL = {
  Safe: ['contracts/Safe.sol', '0xFf51A5898e281Db6DfC7855790607438dF2ca44b'],
  SafeL2: ['contracts/SafeL2.sol', '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e'],
  SafeProxyFactory: ['contracts/proxies/SafeProxyFactory.sol', '0x14F2982D601c9458F93bd70B218933A6f8165e7b'],
  CompatibilityFallbackHandler: ['contracts/handler/CompatibilityFallbackHandler.sol', '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4'],
  MultiSendCallOnly: ['contracts/libraries/MultiSendCallOnly.sol', '0xA83c336B20401Af773B6219BA5027174338D1836'],
};

function findImport(p) {
  const f = path.join(SAFE, p);
  // the checkout may carry CRLF line endings; the sources Safe compiled have LF, and the metadata hash covers them
  return fs.existsSync(f) ? { contents: fs.readFileSync(f, 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10)) } : { error: 'not found: ' + p };
}
export function compileSafe(name) {
  const [file] = CANONICAL[name];
  const input = {
    language: 'Solidity', sources: { [file]: { content: findImport(file).contents } },
    settings: { optimizer: { enabled: false, runs: 200 }, metadata: { useLiteralContent: true }, outputSelection: { [file]: { [name]: ['abi', 'evm.deployedBytecode.object'] } } },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImport }));
  const errs = (out.errors || []).filter((e) => e.severity === 'error');
  if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join('\n'));
  const c = out.contracts[file][name];
  return { abi: c.abi, runtime: '0x' + c.evm.deployedBytecode.object };
}
async function code(addr) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [addr, 'latest'] }) });
  return (await r.json()).result;
}

if (process.argv[1] && url.pathToFileURL(process.argv[1]).href === import.meta.url) {
  const rows = [];
  for (const [name, [, addr]] of Object.entries(CANONICAL)) {
    const local = compileSafe(name).runtime.toLowerCase(), chain = (await code(addr)).toLowerCase();
    const same = local === chain;
    rows.push({ name, addr, same, bytes: (chain.length - 2) / 2 });
    console.log(`${same ? 'MATCH    ' : 'DIFFERENT'} ${name.padEnd(30)} ${addr} ${(chain.length - 2) / 2} bytes${same ? '' : ` (local ${(local.length - 2) / 2})`}`);
  }
  fs.mkdirSync(path.join(ROOT, 'results'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'results', 'verify_safe.json'), JSON.stringify({ checked_at: new Date().toISOString(), rpc: RPC, compiler: 'solc 0.7.6, optimizer disabled', source: 'safe-global/safe-smart-account v1.5.0', rows }, null, 2));
  process.exit(rows.every((r) => r.same) ? 0 : 1);
}
