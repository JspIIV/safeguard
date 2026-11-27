// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// The parts of Safe 1.5.0 the guard reads. Safe's own contracts are untouched: CourtGuard is a guard a Safe installs.
interface ISafe {
    function nonce() external view returns (uint256);

    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 _nonce
    ) external view returns (bytes32);
}

/**
 * @title CourtGuard: Internet Court as a Safe guard.
 * @notice A Safe states its treasury policy in plain words. Every transaction it executes must first be filed here and
 * ruled COMPLIANT with that policy by Internet Court, a GenLayer Intelligent Contract that writes its verdict to this
 * contract on finalization. A transaction ruled VIOLATES can never run. Modules cannot go around the court.
 *
 * The ruling binds one exact transaction: the case is keyed by the Safe's own transaction hash, which covers the
 * target, value, data, operation, gas fields and nonce. If the court cannot rule at all, a filed transaction may run
 * once the Safe's escape delay has passed, so the Safe is never locked by an outage; a VIOLATES ruling has no escape.
 *
 * Install on a Safe 1.5.0 (one MultiSendCallOnly batch, executed by the Safe itself):
 *   CourtGuard.setPolicy(text, escapeDelay); Safe.setGuard(CourtGuard); Safe.setModuleGuard(CourtGuard)
 */
contract CourtGuard {
    uint8 public constant NONE = 0;
    uint8 public constant COMPLIANT = 1;
    uint8 public constant VIOLATES = 2;

    uint64 public constant MIN_ESCAPE = 1 days;
    uint64 public constant MAX_ESCAPE = 30 days;
    uint256 public constant MAX_POLICY = 4000;
    uint256 public constant MAX_PURPOSE = 1000;
    uint256 public constant MAX_DATA = 4096;

    struct Policy {
        string text;
        uint64 escapeDelay;
        uint64 setAt;
    }

    struct Case {
        address safe;
        address to;
        uint256 value;
        uint8 operation;
        uint256 nonce;
        bytes32 policyHash;
        uint64 filedAt;
        uint8 verdict;
        bool executed;
    }

    address public immutable deployer;
    address public court;

    mapping(address => Policy) private policies;
    mapping(bytes32 => Case) private cases;
    mapping(bytes32 => bytes) private datas;
    mapping(bytes32 => string) private purposes;
    mapping(bytes32 => bytes32) public reasons;
    bytes32[] private caseIds;

    event CourtSet(address court);
    event PolicySet(address indexed safe, bytes32 policyHash, uint64 escapeDelay);
    event CaseFiled(bytes32 indexed safeTxHash, address indexed safe, address to, uint256 value, uint256 nonce);
    event Ruled(bytes32 indexed safeTxHash, uint8 verdict, bytes32 reason);
    event Executed(bytes32 indexed safeTxHash, bool success, bool escaped);

    error NotDeployer();
    error CourtAlreadySet();
    error NotCourt();
    error NoPolicy();
    error BadEscapeDelay();
    error TooLong();
    error RefundNotHeard();
    error StaleNonce();
    error AlreadyFiled();
    error UnknownCase();
    error BadVerdict();
    error AlreadyRuled();
    error NotFiled(bytes32 safeTxHash);
    error Refused(bytes32 safeTxHash);
    error NotRuledYet(bytes32 safeTxHash, uint64 runnableAt);
    error PolicyChanged(bytes32 safeTxHash);
    error ModulesRefused();

    constructor() {
        deployer = msg.sender;
    }

    /// The court's own address (its GenLayer Ghost), set once.
    function setCourt(address court_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (court != address(0)) revert CourtAlreadySet();
        court = court_;
        emit CourtSet(court_);
    }

    // ------------------------------------------------------------------ the Safe's policy

    /// Called by the Safe itself. Once a policy is set, changing it is a Safe transaction like any other: the court
    /// judges it against the policy in force.
    function setPolicy(string calldata text, uint64 escapeDelay) external {
        if (bytes(text).length == 0 || bytes(text).length > MAX_POLICY) revert TooLong();
        if (escapeDelay < MIN_ESCAPE || escapeDelay > MAX_ESCAPE) revert BadEscapeDelay();
        policies[msg.sender] = Policy(text, escapeDelay, uint64(block.timestamp));
        emit PolicySet(msg.sender, keccak256(bytes(text)), escapeDelay);
    }

    // ------------------------------------------------------------------ cases

    /**
     * @notice File a transaction a Safe means to execute. Open to anybody: an owner, a proposer, a watcher.
     * The court hears only transactions that pay no gas refund (gasPrice 0), so a refund can never be a hidden payment.
     * @return safeTxHash the Safe's own hash of the transaction, which keys the case
     */
    function fileCase(
        address safe,
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 nonce_,
        string calldata purpose
    ) external returns (bytes32 safeTxHash) {
        Policy storage p = policies[safe];
        if (p.setAt == 0) revert NoPolicy();
        if (data.length > MAX_DATA || bytes(purpose).length > MAX_PURPOSE) revert TooLong();
        if (nonce_ < ISafe(safe).nonce()) revert StaleNonce();
        safeTxHash = ISafe(safe).getTransactionHash(to, value, data, operation, safeTxGas, baseGas, 0, address(0), address(0), nonce_);
        if (cases[safeTxHash].safe != address(0)) revert AlreadyFiled();
        cases[safeTxHash] = Case(safe, to, value, operation, nonce_, keccak256(bytes(p.text)), uint64(block.timestamp), NONE, false);
        datas[safeTxHash] = data;
        purposes[safeTxHash] = purpose;
        caseIds.push(safeTxHash);
        emit CaseFiled(safeTxHash, safe, to, value, nonce_);
    }

    /// The court's verdict, from its own address only, once per case.
    function rule(bytes32 safeTxHash, uint8 verdict, bytes32 reason) external {
        if (msg.sender != court) revert NotCourt();
        Case storage c = cases[safeTxHash];
        if (c.safe == address(0)) revert UnknownCase();
        if (verdict != COMPLIANT && verdict != VIOLATES) revert BadVerdict();
        if (c.verdict != NONE) revert AlreadyRuled();
        c.verdict = verdict;
        reasons[safeTxHash] = reason;
        emit Ruled(safeTxHash, verdict, reason);
    }

    // ------------------------------------------------------------------ Safe 1.5.0 transaction guard

    function checkTransaction(
        address to,
        uint256 value,
        bytes memory data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes memory, /* signatures */
        address /* msgSender */
    ) external view {
        Policy storage p = policies[msg.sender];
        if (p.setAt == 0) return; // a guard with no policy yet is inert, so installing it in any order is safe
        if (gasPrice != 0) revert RefundNotHeard();
        // Safe increments its nonce before it calls the guard: this transaction was signed with nonce - 1.
        bytes32 h = ISafe(msg.sender).getTransactionHash(
            to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, ISafe(msg.sender).nonce() - 1
        );
        Case storage c = cases[h];
        if (c.safe != msg.sender) revert NotFiled(h);
        if (c.verdict == VIOLATES) revert Refused(h);
        if (c.policyHash != keccak256(bytes(p.text))) revert PolicyChanged(h);
        if (c.verdict == COMPLIANT) return;
        uint64 runnableAt = c.filedAt + p.escapeDelay;
        if (block.timestamp < runnableAt) revert NotRuledYet(h, runnableAt);
    }

    function checkAfterExecution(bytes32 hash, bool success) external {
        Case storage c = cases[hash];
        if (c.safe != msg.sender) return;
        if (success) c.executed = true;
        emit Executed(hash, success, c.verdict == NONE);
    }

    // ------------------------------------------------------------------ Safe 1.5.0 module guard

    /// A module would let a transaction run without the Safe's signatures, and so without the court: refused while a
    /// policy is in force.
    function checkModuleTransaction(address, uint256, bytes memory, uint8, address) external view returns (bytes32) {
        if (policies[msg.sender].setAt != 0) revert ModulesRefused();
        return bytes32(0);
    }

    function checkAfterModuleExecution(bytes32, bool) external pure {}

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0xe6d7a83a // ITransactionGuard
            || interfaceId == 0x58401ed8 // IModuleGuard
            || interfaceId == 0x01ffc9a7; // IERC165
    }

    // ------------------------------------------------------------------ reads (flat, so the court can decode them)

    function policyText(address safe) external view returns (string memory) {
        return policies[safe].text;
    }

    function policyInfo(address safe) external view returns (bytes32 policyHash, uint64 escapeDelay, uint64 setAt) {
        Policy storage p = policies[safe];
        return (p.setAt == 0 ? bytes32(0) : keccak256(bytes(p.text)), p.escapeDelay, p.setAt);
    }

    function caseCore(bytes32 h)
        external
        view
        returns (address safe, address to, uint256 value, uint8 operation, uint256 nonce_, bytes32 policyHash, uint64 filedAt, uint8 verdict, bool executed)
    {
        Case storage c = cases[h];
        return (c.safe, c.to, c.value, c.operation, c.nonce, c.policyHash, c.filedAt, c.verdict, c.executed);
    }

    function caseData(bytes32 h) external view returns (bytes memory) {
        return datas[h];
    }

    function casePurpose(bytes32 h) external view returns (string memory) {
        return purposes[h];
    }

    function caseCount() external view returns (uint256) {
        return caseIds.length;
    }

    function caseAt(uint256 i) external view returns (bytes32) {
        return caseIds[i];
    }
}
