// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ISignerRegistry, BaseVerifyConsumer} from "../../src/vendor/baseverify/BaseVerifyConsumer.sol";
import {PlayerRegistry} from "../../src/PlayerRegistry.sol";

/// @dev Accepts abi.encode(user, identityHash, expiration) from the real caller only.
contract FakeSignerRegistry is ISignerRegistry {
    function verifyVerification(address user, bytes32 id, uint40 expiration, bytes calldata signature) external view {
        if (block.timestamp > expiration) revert VerificationExpired(expiration);
        if (keccak256(signature) != keccak256(abi.encode(user, id, expiration, msg.sender))) revert InvalidSignature();
    }
}

contract PlayersTest is Test {
    PlayerRegistry internal players;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    uint40 internal exp;

    function setUp() public {
        players = new PlayerRegistry(address(new FakeSignerRegistry()));
        exp = uint40(block.timestamp + 300);
    }

    function _sig(address user, bytes32 id) internal view returns (bytes memory) {
        return abi.encode(user, id, exp, address(players));
    }

    function test_enrollOnce() public {
        bytes32 id = keccak256("alice");
        vm.prank(alice);
        players.enroll(id, exp, _sig(alice, id));
        assertTrue(players.isVerified(alice));
        assertEq(players.identityOf(alice), id);
        assertEq(players.verifiedCount(), 1);
    }

    function test_secondWalletSameIdentityRejected() public {
        bytes32 id = keccak256("alice");
        vm.prank(alice);
        players.enroll(id, exp, _sig(alice, id));
        bytes memory sig = _sig(bob, id);
        vm.prank(bob);
        vm.expectRevert(PlayerRegistry.AlreadyEnrolled.selector);
        players.enroll(id, exp, sig);
        assertEq(players.verifiedCount(), 1);
    }

    function test_walletCannotTakeSecondIdentity() public {
        bytes32 id = keccak256("alice");
        bytes32 id2 = keccak256("other");
        vm.startPrank(alice);
        players.enroll(id, exp, _sig(alice, id));
        bytes memory sig = _sig(alice, id2);
        vm.expectRevert(PlayerRegistry.WalletAlreadyEnrolled.selector);
        players.enroll(id2, exp, sig);
    }

    function test_foreignSignatureRejected() public {
        bytes32 id = keccak256("alice");
        bytes memory sig = _sig(alice, id);
        vm.prank(bob);
        vm.expectRevert(ISignerRegistry.InvalidSignature.selector);
        players.enroll(id, exp, sig);
    }

    function test_expiredRejected() public {
        bytes32 id = keccak256("alice");
        bytes memory sig = _sig(alice, id);
        vm.warp(uint256(exp) + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ISignerRegistry.VerificationExpired.selector, exp));
        players.enroll(id, exp, sig);
    }

    function test_zeroIdentityRejected() public {
        bytes memory sig = _sig(alice, bytes32(0));
        vm.prank(alice);
        vm.expectRevert(PlayerRegistry.ZeroIdentity.selector);
        players.enroll(bytes32(0), exp, sig);
    }

    /// M1-02: the registry address is immutable, so an address without code must be refused at deployment.
    function test_signerRegistryMustHaveCode() public {
        vm.expectRevert(PlayerRegistry.BadSignerRegistry.selector);
        new PlayerRegistry(address(0));
        vm.expectRevert(PlayerRegistry.BadSignerRegistry.selector);
        new PlayerRegistry(makeAddr("eoa"));
    }

    function test_policyIsConstant() public view {
        assertEq(players.provider(), "x");
        BaseVerifyConsumer.Condition[] memory c = players.conditions();
        assertEq(c.length, 1);
        assertEq(c[0].name, "followers");
        assertEq(c[0].op, "gte");
        assertEq(c[0].value, "1");
    }
}
