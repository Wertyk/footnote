// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice USD price with 8 decimals and the time it was observed. Zero answer means there is no price.
interface IPriceSource {
    function priceOf(uint64 cik) external view returns (uint256 answer, uint256 updatedAt);
}
