// Safe 1.5.0 on GenLayer Chain, as our scripts and page use it: the canonical contracts, creating a Safe, building the
// guard installation batch, and executing a transaction as a single owner with a pre-validated signature.
import { Contract, Interface, AbiCoder, getAddress, solidityPacked, ZeroAddress, zeroPadValue } from 'ethers';

export const SAFE = {
  singletonL2: '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e',
  factory: '0x14F2982D601c9458F93bd70B218933A6f8165e7b',
  fallbackHandler: '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4',
  multiSendCallOnly: '0xA83c336B20401Af773B6219BA5027174338D1836',
};
export const SAFE_ABI = [
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 nonce) view returns (bytes32)',
  'function nonce() view returns (uint256)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function setGuard(address guard)',
  'function setModuleGuard(address moduleGuard)',
  'function enableModule(address module)',
  'function addOwnerWithThreshold(address owner, uint256 threshold)',
  'function changeThreshold(uint256 threshold)',
  'function getStorageAt(uint256 offset, uint256 length) view returns (bytes)',
  'event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)',
  'event ExecutionFailure(bytes32 indexed txHash, uint256 payment)',
];
export const FACTORY_ABI = [
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)',
  'event ProxyCreation(address indexed proxy, address singleton)',
];
export const safeIface = new Interface(SAFE_ABI);
const MULTISEND = new Interface(['function multiSend(bytes transactions) payable']);
// keccak256("guard_manager.guard.address") and keccak256("module_manager.module_guard.address")
export const GUARD_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8n;
export const MODULE_GUARD_SLOT = 0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947n;

/** Create a Safe 1.5.0 (SafeL2) with the given owners and threshold. Returns its address. */
export async function createSafe(signer, owners, threshold, saltNonce) {
  const factory = new Contract(SAFE.factory, FACTORY_ABI, signer);
  const init = safeIface.encodeFunctionData('setup', [owners, threshold, ZeroAddress, '0x', SAFE.fallbackHandler, ZeroAddress, 0, ZeroAddress]);
  const tx = await factory.createProxyWithNonce(SAFE.singletonL2, init, saltNonce);
  const rc = await tx.wait();
  for (const log of rc.logs) {
    try { const p = factory.interface.parseLog(log); if (p?.name === 'ProxyCreation') return { safe: getAddress(p.args.proxy), tx: tx.hash }; } catch {}
  }
  throw new Error('no ProxyCreation event');
}

/** A MultiSendCallOnly batch: [{to, value, data}] packed, run by the Safe as one delegatecall. */
export function multiSend(calls) {
  const packed = calls.map((c) => solidityPacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [0, c.to, c.value ?? 0n, (c.data.length - 2) / 2, c.data]));
  return { to: SAFE.multiSendCallOnly, value: 0n, data: MULTISEND.encodeFunctionData('multiSend', ['0x' + packed.map((p) => p.slice(2)).join('')]), operation: 1 };
}

/** The guard installation, as one batch the Safe executes itself: its policy, then the guard on both paths. */
export function installBatch(safe, guard, guardIface, policy, escapeDelay) {
  return multiSend([
    { to: guard, data: guardIface.encodeFunctionData('setPolicy', [policy, escapeDelay]) },
    { to: safe, data: safeIface.encodeFunctionData('setGuard', [guard]) },
    { to: safe, data: safeIface.encodeFunctionData('setModuleGuard', [guard]) },
  ]);
}

/** A pre-validated signature: accepted by Safe when the owner itself sends execTransaction (v = 1, r = owner). */
export function ownerSignature(owner) {
  return zeroPadValue(owner, 32) + '0'.repeat(64) + '01';
}

/** The fields of a Safe transaction with no gas refund, as the court hears it. */
export function safeTx({ to, value = 0n, data = '0x', operation = 0, safeTxGas = 0n, baseGas = 0n }) {
  return { to, value, data, operation, safeTxGas, baseGas, gasPrice: 0n, gasToken: ZeroAddress, refundReceiver: ZeroAddress };
}

export async function execAsOwner(safeContract, owner, t) {
  return safeContract.execTransaction(t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, ownerSignature(owner));
}

export async function slotAddress(safeContract, slot) {
  const raw = await safeContract.getStorageAt(slot, 1);
  return getAddress('0x' + raw.slice(-40));
}

export const abi = AbiCoder.defaultAbiCoder();
