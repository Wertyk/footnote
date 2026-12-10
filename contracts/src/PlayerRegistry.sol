// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {BaseVerifyConsumer} from "./vendor/baseverify/BaseVerifyConsumer.sol";

contract PlayerRegistry is BaseVerifyConsumer {
    string private constant PROVIDER = "x";
    string private constant FOLLOWERS = "followers";
    string private constant GREATER_THAN_OR_EQUAL = "gte";
    string private constant MIN_FOLLOWERS = "1";

    mapping(address wallet => bytes32) public identityOf;
    mapping(bytes32 identityHash => bool) private _enrolledIdentity;
    uint256 public verifiedCount;

    event Enrolled(address indexed player, bytes32 indexed identityHash);

    error AlreadyEnrolled();
    error WalletAlreadyEnrolled();
    error ZeroIdentity();
    error BadSignerRegistry();

    constructor(address signerRegistry) BaseVerifyConsumer(signerRegistry) {
        if (signerRegistry.code.length == 0) revert BadSignerRegistry();
    }

    function provider() external pure override returns (string memory) {
        return PROVIDER;
    }

    function conditions() external pure override returns (Condition[] memory policy) {
        policy = new Condition[](1);
        policy[0] = Condition(FOLLOWERS, GREATER_THAN_OR_EQUAL, MIN_FOLLOWERS);
    }

    function enroll(bytes32 identityHash, uint40 expiration, bytes calldata signature) external {
        if (identityHash == bytes32(0)) revert ZeroIdentity();
        if (_enrolledIdentity[identityHash]) revert AlreadyEnrolled();
        if (isVerified(msg.sender)) revert WalletAlreadyEnrolled();
        _verify(identityHash, expiration, signature);

        _enrolledIdentity[identityHash] = true;
        identityOf[msg.sender] = identityHash;
        ++verifiedCount;
        emit Enrolled(msg.sender, identityHash);
    }

    function isVerified(address wallet) public view returns (bool) {
        return identityOf[wallet] != bytes32(0);
    }
}
