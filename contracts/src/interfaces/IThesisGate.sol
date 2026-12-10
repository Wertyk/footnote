// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Checks provenance (L1), comparability (L2) and mandate compliance (L3) of claimed growth.
/// @dev It does not say that a claim is true or that an investment is good.
interface IThesisGate {
    struct Fact {
        bytes32 tag; // keccak256("us-gaap:<Tag>")
        bytes32 unit; // keccak256("USD")
        uint32 startDay;
        uint32 endDay;
        int128 value;
    }

    struct Evidence {
        Fact current;
        Fact prior;
        Fact opCurrent;
        Fact opPrior;
        bytes32[] currentProof;
        bytes32[] priorProof;
        bytes32[] opCurrentProof;
        bytes32[] opPriorProof;
        bool hasClaim;
        int256 claimedBps;
    }

    /// @dev Order matters: it is shared with TypeScript and used in vectors by name.
    enum Reason {
        OK,
        NO_FILING,
        STALE_FILING,
        FACT_NOT_IN_ROOT,
        CLAIM_MISMATCH,
        TAG_MISMATCH,
        UNIT_NOT_USD,
        BASE_NOT_POSITIVE,
        NOT_CURRENT_PERIOD,
        BAD_DURATION,
        BAD_COMPARATIVE,
        WRONG_METRIC,
        BELOW_THRESHOLD,
        OPERATING_INCOME_NOT_HIGHER
    }

    /// @notice Never reverts on bad evidence. mask: 1 = L1, 3 = L1+L2, 7 = L1+L2+L3. The first failed check is returned.
    /// L1: latest filing exists; today <= periodEndDay + 160; current and prior are in its root; if hasClaim and
    ///     prior > 0, |claimedBps - actualBps| <= 100.
    /// L2, in this order: same tag; unit is USD for both; prior > 0; current.endDay == periodEndDay; both inclusive
    ///     durations (end - start + 1) are 80..100 for forms 1 and 3 or 350..380 for forms 2 and 4; prior.endDay is
    ///     357..372 days earlier and the durations differ by at most 8 (BAD_COMPARATIVE).
    /// L3, in this order: current.tag is the pinned revenue tag; current * 10000 >= prior * (10000 + threshold), where
    ///     threshold = max(minGrowthBps, 5000): a caller may ask for more than +50%, never for less;
    ///     operating income facts are in root, carry the pinned tag and USD, cover exactly the same days as current and
    ///     prior, and opCurrent > opPrior.
    /// actualBps = (current - prior) * 10000 / prior, truncated toward zero; 0 if current or prior is not in root, the
    ///     filing is missing or stale, or prior <= 0. A bad operating income proof does not reset it.
    function evaluate(uint64 cik, Evidence calldata evidence, uint256 minGrowthBps)
        external
        view
        returns (uint8 mask, Reason reason, int256 actualBps);

    /// @notice OpenZeppelin StandardMerkleTree leaf of
    ///         (uint8 schema = 1, uint64 cik, bytes32 accession, bytes32 tag, bytes32 unit, uint32 startDay, uint32 endDay, int128 value)
    function leafOf(uint64 cik, bytes32 accession, Fact calldata fact) external pure returns (bytes32);
}
