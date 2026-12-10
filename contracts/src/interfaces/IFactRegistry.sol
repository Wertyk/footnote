// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Versioned, append-only Merkle roots of SEC filings. A root is usable only after two keys agree on it.
interface IFactRegistry {
    /// @dev form: 1 = 10-Q, 2 = 10-K, 3 = 10-Q/A, 4 = 10-K/A. Days are days since 1970-01-01.
    struct Filing {
        uint64 cik;
        bytes32 accession; // 20 ASCII bytes, left aligned
        uint8 form;
        uint32 periodEndDay;
        uint32 filedDay;
        uint32 version; // 1-based per accession
        bytes32 root;
        bytes32 sourceHash;
    }

    event FilingProposed(uint64 indexed cik, bytes32 indexed accession, uint32 version, Filing filing);
    event FilingConfirmed(uint64 indexed cik, bytes32 indexed accession, uint32 version, bytes32 root);
    event LatestMoved(uint64 indexed cik, bytes32 indexed accession, uint32 version);
    event TagsProposed(uint64 indexed cik, bytes32 revenueTag, bytes32 operatingIncomeTag);
    event TagsPinned(uint64 indexed cik, bytes32 revenueTag, bytes32 operatingIncomeTag);

    error NotPublisher();
    error NotAttestor();
    error SameKey();
    error BadFiling();
    error NothingProposed();
    error Mismatch();
    error TagsAlreadyPinned();

    function publisher() external view returns (address);
    function attestor() external view returns (address);

    /// @notice Publisher proposes the next version of a filing. Does not change `latest`.
    /// @dev `filing.version` is ignored on input. A second proposal before confirmation replaces the pending one.
    ///      Reverts BadFiling on zero cik, accession, root, sourceHash or days, on an unknown form, on
    ///      filedDay < periodEndDay, on filedDay later than the current day, and if the accession was already confirmed for another cik.
    function propose(Filing calldata filing) external;

    /// @notice Attestor confirms the pending version with every value it computed itself.
    /// @dev All fields except version must equal the pending ones, otherwise Mismatch: the publisher alone must not be
    ///      able to choose the form or the dates. Moves `latest[cik]` only to a later periodEndDay, to a newer version of
    ///      the same accession, or to an amendment of the same periodEndDay filed no earlier. Otherwise the filing is
    ///      stored and latest stays. A newer version of the latest accession may correct its dates or form: both keys
    ///      must agree, and a later filing becomes latest again once its next version is confirmed. NothingProposed if there is no pending version for the accession.
    function confirm(Filing calldata filing) external;

    /// @notice Publisher proposes which tags count as revenue and operating income. Replaceable until confirmed.
    /// @dev Reverts BadFiling on a zero cik or a zero tag, TagsAlreadyPinned after confirmation.
    function proposeTags(uint64 cik, bytes32 revenueTag, bytes32 operatingIncomeTag) external;

    /// @notice Attestor pins exactly the proposed tags. Once per company.
    /// @dev NothingProposed if nothing is pending, Mismatch if the values differ, TagsAlreadyPinned after confirmation.
    function confirmTags(uint64 cik, bytes32 revenueTag, bytes32 operatingIncomeTag) external;

    /// @return filing the proposed and not yet confirmed version; root is zero if there is none
    function pendingOf(bytes32 accession) external view returns (Filing memory filing);

    /// @return filing the confirmed latest filing; root is zero if there is none
    function latest(uint64 cik) external view returns (Filing memory filing);

    /// @return filing a confirmed version; root is zero if it does not exist
    function filingAt(bytes32 accession, uint32 version) external view returns (Filing memory filing);

    /// @return revenueTag zero until both keys agreed
    /// @return operatingIncomeTag zero until both keys agreed
    function tagsOf(uint64 cik) external view returns (bytes32 revenueTag, bytes32 operatingIncomeTag);
}
