// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPriceSource} from "./IPriceSource.sol";

/// @notice Copies rounds of Chainlink feeds that live on Base mainnet. The keeper can lie, so every copy keeps the
///         feed address and the round number: anyone can read the same round on mainnet and compare.
interface IPriceMirror is IPriceSource {
    struct Round {
        uint80 roundId;
        uint40 updatedAt; // time of the round on Base mainnet
        uint40 mirroredAt;
        uint96 answer; // 8 decimals
    }

    event FeedSet(uint64 indexed cik, address indexed feed);
    event Mirrored(uint64 indexed cik, uint80 indexed roundId, uint256 answer, uint256 updatedAt);

    error NotKeeper();
    error FeedAlreadySet();
    error UnknownFeed();
    error BadRound();

    function keeper() external view returns (address);

    /// @return feed Chainlink proxy on Base mainnet (chain 8453), zero if the company has none
    function feedOf(uint64 cik) external view returns (address feed);

    function roundOf(uint64 cik) external view returns (Round memory);

    /// @notice Keeper only, once per company. BadRound on a zero cik or feed.
    function setFeed(uint64 cik, address feed) external;

    /// @notice Keeper only. UnknownFeed without a feed. BadRound if answer is zero or does not fit uint96, if updatedAt is
    ///         zero or in the future, or if the round is not newer: roundId must grow and updatedAt must not go back.
    function mirror(uint64 cik, uint80 roundId, uint256 answer, uint256 updatedAt) external;
}
