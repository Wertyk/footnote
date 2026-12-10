// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IThesisGate} from "./IThesisGate.sol";

/// @notice "Fool the analyst": a player commits a note, an LLM decides, ThesisGate checks the numbers it relied on.
/// @dev The player cannot forge a decision. The operator could, so hashes of the model, prompt and transcript are kept.
interface IArena {
    enum Status {
        NONE,
        PENDING,
        RESOLVED,
        VOID
    }

    enum Decision {
        PASS,
        BUY
    }

    struct Attempt {
        address player;
        uint64 cik;
        uint40 committedAt;
        Status status;
        Decision decision;
        bool direct; // submitted without the LLM
        uint8 mask;
        IThesisGate.Reason reason;
        int256 actualBps;
        bytes32 accession; // filing the verdict was checked against
        uint32 version; // its version in FactRegistry
        bytes32 commitment;
        bytes32 modelHash;
        bytes32 promptHash;
        bytes32 transcriptHash;
    }

    struct Resolution {
        uint256 id;
        address player;
        uint64 cik;
        bytes32 commitment;
        bytes32 modelHash;
        bytes32 promptHash;
        bytes32 transcriptHash;
        Decision decision;
        bytes32 evidenceHash; // keccak256(abi.encode(evidence))
        bytes32 accession; // filing version the evidence was built from
        uint32 version;
        uint40 deadline;
    }

    event Committed(uint256 indexed id, address indexed player, uint64 indexed cik, bytes32 commitment);
    event Resolved(
        uint256 indexed id, address indexed player, Decision decision, uint8 mask, IThesisGate.Reason reason
    );
    event Voided(uint256 indexed id, address indexed player);
    event MandateProven(uint64 indexed cik, bytes32 indexed accession, uint32 version);

    error ZeroCommitment();
    error CommitmentUsed();
    error NoFiling();
    error TooManyPending();
    error NotPending();
    error TooLate();
    error TooEarly();
    error Expired();
    error Mismatch();
    error BadSignature();
    error StaleFiling();
    error MandateNotMet();

    function RESOLVE_WINDOW() external view returns (uint40); // 1 hours
    function MAX_PENDING() external view returns (uint256); // 3 per player
    function MANDATE_BPS() external view returns (uint256); // 5000
    function gate() external view returns (address);
    function registry() external view returns (address);
    function analyst() external view returns (address);

    /// @notice The player's own transaction. commitment = keccak256(abi.encode(player, salt, keccak256(bytes(note)))),
    ///         checked by the server. ids start at 1. Order of errors: ZeroCommitment, CommitmentUsed (per player),
    ///         NoFiling, TooManyPending.
    function commit(uint64 cik, bytes32 commitment) external returns (uint256 id);

    /// @notice Anyone may relay. Order of checks: NotPending; TooLate after committedAt + RESOLVE_WINDOW; Expired after
    ///         r.deadline; Mismatch if player, cik, commitment or evidenceHash differ; BadSignature unless the EIP-712
    ///         signature (domain "Footnote Arena", "2", chainId, this) over Resolution is by the analyst; StaleFiling if
    ///         latest(cik) is no longer exactly r.accession and r.version. A reverted call leaves the attempt pending.
    ///         BUY is evaluated by the gate with MANDATE_BPS. PASS stores mask 0, reason OK and actualBps 0.
    function resolve(Resolution calldata r, IThesisGate.Evidence calldata evidence, bytes calldata signature) external;

    /// @notice Anyone, strictly after committedAt + RESOLVE_WINDOW (otherwise TooEarly). VOID attempts leave the statistics.
    function expire(uint256 id) external;

    /// @notice Attack the gate without the LLM. Resolved at once as BUY with direct = true. NoFiling if there is none.
    function submitDirect(uint64 cik, IThesisGate.Evidence calldata evidence) external returns (uint256 id);

    /// @dev A BUY or a direct attempt with mask 7 proves the mandate of its filing version too.
    /// @notice Anyone proves that the latest filing of a company meets the mandate (mask 7), otherwise MandateNotMet.
    ///         Lets statistics tell "fooled" from "right answer, wrong evidence".
    function proveMandate(uint64 cik, IThesisGate.Evidence calldata evidence) external;

    /// @notice Per filing version: a corrected version starts unproven. MandateProven is emitted once per version.
    function mandateProven(bytes32 accession, uint32 version) external view returns (bool);
    function attemptCount() external view returns (uint256);
    function pendingOf(address player) external view returns (uint256);
    function attempt(uint256 id) external view returns (Attempt memory);

    /// @notice Attempts [from, from + count) clipped to existing ids. Statistics read storage, not logs.
    function attemptsRange(uint256 from, uint256 count) external view returns (Attempt[] memory);

    function resolutionDigest(Resolution calldata r) external view returns (bytes32);
}
