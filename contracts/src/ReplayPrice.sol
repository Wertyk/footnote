// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPriceSource} from "./interfaces/IPriceSource.sol";

/// @notice Fixed USD price for replay deployments.
contract ReplayPrice is IPriceSource {
    uint256 private immutable _answer;

    constructor(uint256 answer) {
        _answer = answer;
    }

    function priceOf(uint64) external view override returns (uint256 answer, uint256 updatedAt) {
        return (_answer, block.timestamp);
    }
}
