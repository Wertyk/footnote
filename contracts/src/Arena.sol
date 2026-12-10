// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {IArena} from "./interfaces/IArena.sol";
import {IFactRegistry} from "./interfaces/IFactRegistry.sol";
import {IThesisGate} from "./interfaces/IThesisGate.sol";

contract Arena is IArena, EIP712 {
    uint40 public constant override RESOLVE_WINDOW = 1 hours;
    uint256 public constant override MAX_PENDING = 3;
    uint256 public constant override MANDATE_BPS = 5_000;

    bytes32 private constant RESOLUTION_TYPEHASH = keccak256(
        "Resolution(uint256 id,address player,uint64 cik,bytes32 commitment,bytes32 modelHash,bytes32 promptHash,bytes32 transcriptHash,uint8 decision,bytes32 evidenceHash,bytes32 accession,uint32 version,uint40 deadline)"
    );

    address public immutable override gate;
    address public immutable override registry;
    address public immutable override analyst;

    uint256 public override attemptCount;
    mapping(address player => uint256) public override pendingOf;
    mapping(bytes32 accession => mapping(uint32 version => bool)) public override mandateProven;
    mapping(uint256 id => Attempt) private _attempts;
    mapping(address player => mapping(bytes32 commitment => bool)) private _usedCommitments;

    constructor(address gate_, address registry_, address analyst_) EIP712("Footnote Arena", "2") {
        gate = gate_;
        registry = registry_;
        analyst = analyst_;
    }

    function commit(uint64 cik, bytes32 commitment) external override returns (uint256 id) {
        if (commitment == bytes32(0)) revert ZeroCommitment();
        if (_usedCommitments[msg.sender][commitment]) revert CommitmentUsed();
        if (IFactRegistry(registry).latest(cik).root == bytes32(0)) revert NoFiling();
        if (pendingOf[msg.sender] >= MAX_PENDING) revert TooManyPending();

        _usedCommitments[msg.sender][commitment] = true;
        ++pendingOf[msg.sender];
        id = ++attemptCount;
        Attempt storage a = _attempts[id];
        a.player = msg.sender;
        a.cik = cik;
        a.committedAt = uint40(block.timestamp);
        a.status = Status.PENDING;
        a.commitment = commitment;
        emit Committed(id, msg.sender, cik, commitment);
    }

    function resolve(Resolution calldata r, IThesisGate.Evidence calldata evidence, bytes calldata signature)
        external
        override
    {
        Attempt storage a = _attempts[r.id];
        if (a.status != Status.PENDING) revert NotPending();
        if (block.timestamp > uint256(a.committedAt) + RESOLVE_WINDOW) revert TooLate();
        if (block.timestamp > r.deadline) revert Expired();
        if (
            a.player != r.player || a.cik != r.cik || a.commitment != r.commitment
                || r.evidenceHash != keccak256(abi.encode(evidence))
        ) revert Mismatch();

        (address signer, ECDSA.RecoverError recoverError,) = ECDSA.tryRecoverCalldata(resolutionDigest(r), signature);
        if (recoverError != ECDSA.RecoverError.NoError || signer != analyst) revert BadSignature();

        IFactRegistry.Filing memory filing = IFactRegistry(registry).latest(r.cik);
        if (filing.accession != r.accession || filing.version != r.version) revert StaleFiling();

        a.accession = filing.accession;
        a.version = filing.version;
        a.modelHash = r.modelHash;
        a.promptHash = r.promptHash;
        a.transcriptHash = r.transcriptHash;
        a.status = Status.RESOLVED;
        a.decision = r.decision;
        --pendingOf[a.player];

        if (r.decision == Decision.BUY) _evaluateBuy(a, evidence, filing);
        emit Resolved(r.id, a.player, a.decision, a.mask, a.reason);
    }

    function expire(uint256 id) external override {
        Attempt storage a = _attempts[id];
        if (a.status != Status.PENDING) revert NotPending();
        if (block.timestamp <= uint256(a.committedAt) + RESOLVE_WINDOW) revert TooEarly();

        a.status = Status.VOID;
        --pendingOf[a.player];
        emit Voided(id, a.player);
    }

    function submitDirect(uint64 cik, IThesisGate.Evidence calldata evidence) external override returns (uint256 id) {
        IFactRegistry.Filing memory filing = IFactRegistry(registry).latest(cik);
        if (filing.root == bytes32(0)) revert NoFiling();

        id = ++attemptCount;
        Attempt storage a = _attempts[id];
        a.player = msg.sender;
        a.cik = cik;
        a.committedAt = uint40(block.timestamp);
        a.status = Status.RESOLVED;
        a.decision = Decision.BUY;
        a.direct = true;
        a.accession = filing.accession;
        a.version = filing.version;
        _evaluateBuy(a, evidence, filing);
        emit Resolved(id, a.player, a.decision, a.mask, a.reason);
    }

    function proveMandate(uint64 cik, IThesisGate.Evidence calldata evidence) external override {
        (uint8 mask,,) = IThesisGate(gate).evaluate(cik, evidence, MANDATE_BPS);
        if (mask != 7) revert MandateNotMet();

        IFactRegistry.Filing memory filing = IFactRegistry(registry).latest(cik);
        _markMandateProven(cik, filing);
    }

    function attempt(uint256 id) external view override returns (Attempt memory) {
        return _attempts[id];
    }

    function attemptsRange(uint256 from, uint256 count) external view override returns (Attempt[] memory result) {
        if (count == 0) return new Attempt[](0);
        if (from == 0) {
            from = 1;
            --count;
        }
        if (from > attemptCount) return new Attempt[](0);

        uint256 available = attemptCount - from + 1;
        uint256 length = count < available ? count : available;
        result = new Attempt[](length);
        for (uint256 i = 0; i < length; ++i) {
            result[i] = _attempts[from + i];
        }
    }

    function resolutionDigest(Resolution calldata r) public view override returns (bytes32) {
        // All Resolution fields are static, so ABI encoding the tuple inlines them in EIP-712 order.
        return _hashTypedDataV4(keccak256(abi.encode(RESOLUTION_TYPEHASH, r)));
    }

    function _evaluateBuy(Attempt storage a, IThesisGate.Evidence calldata evidence, IFactRegistry.Filing memory filing)
        private
    {
        uint64 cik = a.cik;
        (uint8 mask, IThesisGate.Reason reason, int256 actualBps) =
            IThesisGate(gate).evaluate(cik, evidence, MANDATE_BPS);
        (a.mask, a.reason, a.actualBps) = (mask, reason, actualBps);
        if (mask == 7) _markMandateProven(cik, filing);
    }

    function _markMandateProven(uint64 cik, IFactRegistry.Filing memory filing) private {
        if (mandateProven[filing.accession][filing.version]) return;
        mandateProven[filing.accession][filing.version] = true;
        emit MandateProven(cik, filing.accession, filing.version);
    }
}
