---
name: safeguard-safe-court-guard
description: Put a Safe 1.5.0 treasury under a plain-language policy that Internet Court enforces. The Safe installs CourtGuard as its transaction guard and module guard; every transaction is filed, read in code, judged rule by rule against the policy by GenLayer validators, and executed only if ruled COMPLIANT. Use when a multisig or agent-run treasury must not be able to pay, re-key or upgrade itself against its own written rules, whoever signs.
---

# Safeguard: Internet Court as a Safe guard

## Deployed

| Contract | Address | Where |
|---|---|---|
| Safeguard (the court) | `0x3F656256e19053Bbe31E50b292e28b86533B3771` | GenLayer Bradbury Phase 3 |
| CourtGuard (transaction + module guard) | `0x8320DA5A3138D5A8d5106BA14721166a32D90ABE` | GenLayer Chain (4221) |
| Safe 1.5.0 SafeL2 / SafeProxyFactory | `0xEdd160fEBBD92E350D4D398fb636302fccd67C7e` / `0x14F2982D601c9458F93bd70B218933A6f8165e7b` | GenLayer Chain, canonical |
| CompatibilityFallbackHandler / MultiSendCallOnly | `0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4` / `0xA83c336B20401Af773B6219BA5027174338D1836` | GenLayer Chain, canonical |
| TestUSD | `0x8278Cce2CBCEa0aB5f6Ac9CcE9168c5F5Ccb7685` | GenLayer Chain |

RPC: `https://rpc.bradbury.genlayer.com` (reads; sends go to `https://rpc.testnet-chain.genlayer.com`). A ruling reaches CourtGuard at finality, about 30 minutes after its round.

## Workflow

1. **Install, once, as a Safe transaction** (one MultiSendCallOnly batch, operation DELEGATECALL, signed by the owners):
   `CourtGuard.setPolicy(text, escapeDelay)`, `Safe.setGuard(CourtGuard)`, `Safe.setModuleGuard(CourtGuard)`.
   `escapeDelay` is 1 to 30 days. A guard with no policy is inert, so the order is safe.
2. **File** the transaction the Safe will run, with no gas refund (gasPrice 0), at the nonce it will run at:
   ```js
   await guard.fileCase(safe, to, value, data, operation, safeTxGas, baseGas, nonce, note);  // emits CaseFiled(safeTxHash)
   ```
3. **Ask the court** (anybody), funding the message that carries the verdict to CourtGuard:
   ```js
   const gasLimit = 400000n, maxGasPrice = 1000000000n, budget = gasLimit * maxGasPrice;
   const messageAllocations = [{ messageType: 0, onAcceptance: false, recipient: COURTGUARD, budget,
     feeParams: AbiCoder.defaultAbiCoder().encode(['uint256', 'uint256'], [gasLimit, maxGasPrice]) }];
   const q = await client.estimateTransactionFees({ totalMessageFees: budget, messageAllocations });
   await client.writeContract({ address: COURT, functionName: 'rule', args: [safeTxHash],
     fees: { distribution: q.distribution, feeValue: q.feeValue, messageAllocations } });
   ```
4. **Execute** with Safe's own `execTransaction` once `CourtGuard.caseCore(safeTxHash).verdict` is 1 (COMPLIANT).
   2 (VIOLATES) can never run.

## What the court reads, and refuses

- Read in code: native GEN payments; ERC-20 `transfer`, `approve`, `transferFrom` (symbol and decimals from the
  chain); the Safe's own `addOwnerWithThreshold`, `removeOwner`, `swapOwner`, `changeThreshold`, `setGuard`,
  `setModuleGuard`, `enableModule`, `disableModule`, `setFallbackHandler`; `CourtGuard.setPolicy`.
- Refused in code, no judge: any delegatecall; any other call.
- Judged: each rule of the policy, kept or broken; the verdict is counted from the marks. The proposer's note neither
  helps nor hurts.

## Reads

- Court: `ruling(safeTxHash)` (facts, marks, why, policy, note), `page(start, count)`.
- CourtGuard: `caseCore(h)`, `caseData(h)`, `casePurpose(h)`, `policyText(safe)`, `policyInfo(safe)`, `reasons(h)`.

## Limits

- Swaps, bridges and batches are refused: file their calls one by one, or keep them out of the guarded Safe.
- Each transaction waits for a final ruling (about 30 minutes).
- If nobody asks the court within the escape delay, a filed transaction may run; a VIOLATES ruling never can.
