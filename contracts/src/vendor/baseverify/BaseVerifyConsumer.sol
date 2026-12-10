// SPDX-License-Identifier: MIT
// Derived from Coinbase BaseVerifyConsumer (MIT), verified source of
// 0x691fedA6dfCd10082b195b2453EBC7c87ff31678 on Base Sepolia.
// Changes: the registry is referenced through an interface, the pragma is relaxed, comments are trimmed.
pragma solidity ^0.8.28;

interface ISignerRegistry {
    error VerificationExpired(uint40 expiration);
    error InvalidSignature();
    error NotSigner(address signer);

    function verifyVerification(address user, bytes32 identityHash, uint40 expiration, bytes calldata signature)
        external
        view;
}

abstract contract BaseVerifyConsumer {
    struct Condition {
        string name;
        string op;
        string value;
    }

    ISignerRegistry public immutable REGISTRY;

    constructor(address registry_) {
        REGISTRY = ISignerRegistry(registry_);
    }

    /// @dev Must return a constant: it is part of policyHash.
    function provider() external view virtual returns (string memory);

    /// @dev Must return constants: they are part of policyHash.
    function conditions() external view virtual returns (Condition[] memory);

    function cutoffBlock() external view virtual returns (uint256) {
        return 0;
    }

    function _verify(bytes32 identityHash, uint40 expiration, bytes calldata signature) internal view {
        REGISTRY.verifyVerification(msg.sender, identityHash, expiration, signature);
    }
}
