// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IThesisGate} from "./IThesisGate.sol";

/// @notice Paper portfolio of one agent in test B20 tokens. A position opens only on a proven mandate and closes only on
///         a proven break of it. There is no other way in or out, and no real asset anywhere.
interface IFootnoteVault {
    enum Status {
        NONE,
        OPEN,
        CLOSED
    }

    /// @dev What the agent was when it decided. The hashes let anyone match published transcripts.
    struct Provenance {
        bytes32 modelHash;
        bytes32 promptHash;
        bytes32 transcriptHash;
    }

    struct Position {
        uint64 cik;
        Status status;
        uint40 openedAt;
        uint40 closedAt;
        uint32 version; // filing the thesis was proven on
        uint32 closeVersion;
        IThesisGate.Reason closeReason;
        bytes32 accession;
        bytes32 closeAccession;
        uint256 shares; // 18 decimals, kept after closing
        uint256 openPrice; // 8 decimals
        uint256 closePrice;
        int256 openBps;
        int256 closeBps;
        Provenance provenance;
    }

    event Listed(uint64 indexed cik, address indexed token, string symbol);
    event ThesisOpened(
        uint256 indexed id,
        uint64 indexed cik,
        bytes32 accession,
        uint32 version,
        uint256 shares,
        uint256 price,
        int256 actualBps
    );
    event ThesisBroken(
        uint256 indexed id,
        uint64 indexed cik,
        bytes32 accession,
        uint32 version,
        uint256 price,
        IThesisGate.Reason reason,
        int256 actualBps,
        address by
    );

    error NotAgent();
    error BadListing();
    error AlreadyListed();
    error NotListed();
    error AlreadyOpen();
    error NotOpen();
    error NotProven(uint8 mask, IThesisGate.Reason reason);
    error NotBroken(uint8 mask, IThesisGate.Reason reason);
    error StaleFiling();
    error SameFiling();
    error NotNewer();
    error StalePrice(uint256 updatedAt);
    error TooLarge();
    error NotEnoughCash();
    error ZeroShares();

    function INITIAL_CASH() external view returns (uint256); // 100,000e18 paper USD
    function MAX_NOTIONAL() external view returns (uint256); // 10,000e18 per position
    function MAX_PRICE_AGE() external view returns (uint256); // 1 hours
    function MANDATE_BPS() external view returns (uint256); // 5000

    function agent() external view returns (address);
    function registry() external view returns (address);
    function gate() external view returns (address);
    function prices() external view returns (address);

    /// @return true if this instance shows archived filings: the trades are a demonstration, not decisions made in time
    function isReplay() external view returns (bool);

    /// @notice Agent only, once per company. Creates an admin-less B20 asset through the Base factory.
    /// @dev salt = bytes32(cik); name "Footnote Paper <ticker>", symbol "fp<ticker>", 18 decimals; only this contract may
    ///      mint and burn; extra metadata "notice" = "Testnet paper position. Not a security. No claim on any stock.".
    ///      BadListing on a zero cik or a ticker that is not 1..6 characters A-Z, 0-9.
    function list(uint64 cik, string calldata ticker) external returns (address token);

    /// @notice Agent only. Buys paper shares if the Gate proves L1, L2 and L3 on the latest filing.
    /// @dev accession and version name the filing the agent checked against SEC; another latest filing is refused.
    ///      Checks in this order: NotAgent, NotListed, AlreadyOpen, TooLarge (notional is zero or above MAX_NOTIONAL),
    ///      StalePrice (no price, older than MAX_PRICE_AGE, or from the future), NotEnoughCash, StaleFiling (latest filing is
    ///      not the named one), NotProven (mask is not 7), ZeroShares (no share or a share for nothing).
    ///      shares = notional * 1e8 / price; cash decreases by shares * price / 1e8. Mints shares to itself.
    /// @return id 1-based
    function open(
        uint64 cik,
        uint256 notional,
        bytes32 accession,
        uint32 version,
        IThesisGate.Evidence calldata evidence,
        Provenance calldata provenance
    ) external returns (uint256 id);

    /// @notice Anyone. Sells the whole position if the evidence proves that a newer filing breaks the mandate.
    /// @dev Checks in this order: NotOpen, SameFiling (latest filing and version are those of the position), NotNewer (latest
    ///      covers an earlier period than the position's filing), NotBroken, StalePrice. Broken means exactly one of:
    ///      - the Gate returns mask 3 and BELOW_THRESHOLD: comparable figures of the pinned revenue tag grew too little;
    ///      - the Gate returns mask 3 and OPERATING_INCOME_NOT_HIGHER, and both operating income facts are in the root of
    ///        the latest filing, carry the pinned tag and USD, cover exactly the days of the revenue facts, and
    ///        opCurrent <= opPrior. The Gate gives the same reason for missing or false proofs, which must not sell.
    ///      Burns the shares and adds shares * price / 1e8 to cash.
    function breakThesis(uint256 id, IThesisGate.Evidence calldata evidence) external;

    function cash() external view returns (uint256);
    function positionCount() external view returns (uint256);
    function position(uint256 id) external view returns (Position memory);

    /// @return id of the open position, zero if there is none
    function openPositionOf(uint64 cik) external view returns (uint256 id);

    /// @return token zero if the company is not listed
    function tokenOf(uint64 cik) external view returns (address token);
}
