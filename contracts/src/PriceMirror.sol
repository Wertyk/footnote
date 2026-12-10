// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPriceMirror} from "./interfaces/IPriceMirror.sol";

contract PriceMirror is IPriceMirror {
    address public immutable override keeper;
    mapping(uint64 cik => address) public override feedOf;
    mapping(uint64 cik => Round) private _rounds;

    constructor(address keeper_) {
        keeper = keeper_;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert NotKeeper();
        _;
    }

    function setFeed(uint64 cik, address feed) external override onlyKeeper {
        if (cik == 0 || feed == address(0)) revert BadRound();
        if (feedOf[cik] != address(0)) revert FeedAlreadySet();
        feedOf[cik] = feed;
        emit FeedSet(cik, feed);
    }

    function mirror(uint64 cik, uint80 roundId, uint256 answer, uint256 updatedAt) external override onlyKeeper {
        if (feedOf[cik] == address(0)) revert UnknownFeed();
        Round storage previous = _rounds[cik];
        uint256 nowAt = block.timestamp;
        if (
            answer == 0 || answer > type(uint96).max || updatedAt == 0 || updatedAt > nowAt || nowAt > type(uint40).max
                || roundId <= previous.roundId || updatedAt < previous.updatedAt
        ) revert BadRound();

        _rounds[cik] = Round(roundId, uint40(updatedAt), uint40(nowAt), uint96(answer));
        emit Mirrored(cik, roundId, answer, updatedAt);
    }

    function roundOf(uint64 cik) external view override returns (Round memory) {
        return _rounds[cik];
    }

    function priceOf(uint64 cik) external view override returns (uint256 answer, uint256 updatedAt) {
        Round storage r = _rounds[cik];
        return (r.answer, r.updatedAt);
    }
}
