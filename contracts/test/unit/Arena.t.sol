// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Arena} from "../../src/Arena.sol";
import {FactRegistry} from "../../src/FactRegistry.sol";
import {ThesisGate} from "../../src/ThesisGate.sol";
import {IArena} from "../../src/interfaces/IArena.sol";
import {IFactRegistry} from "../../src/interfaces/IFactRegistry.sol";
import {IThesisGate} from "../../src/interfaces/IThesisGate.sol";

contract ArenaTestWallet {
    function commit(IArena arena, uint64 cik, bytes32 commitment) external returns (uint256) {
        return arena.commit(cik, commitment);
    }
}

contract ArenaUnitTest is Test {
    uint64 internal constant CIK = 1;
    uint32 internal constant FILED_DAY = 20_000;
    bytes32 internal constant ACCESSION = bytes32("0000000001-26-000001");
    bytes32 internal constant COMMITMENT = keccak256("first note");

    Arena internal arena;
    FactRegistry internal registry;
    address internal attestor = makeAddr("attestor");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    uint256 internal analystKey;
    IThesisGate.Evidence internal evidence;

    function setUp() public {
        vm.warp(uint256(FILED_DAY) * 1 days);
        registry = new FactRegistry(address(this), attestor);
        _publish(ACCESSION, FILED_DAY - 1);
        ThesisGate gate = new ThesisGate(address(registry));
        address analyst;
        (analyst, analystKey) = makeAddrAndKey("analyst");
        arena = new Arena(address(gate), address(registry), analyst);
    }

    function test_resolveAndExpireAtWindowBoundaries() public {
        uint256 resolvedId = _commit(alice, COMMITMENT);
        uint256 voidedId = _commit(alice, keccak256("second note"));
        uint256 windowEnd = uint256(arena.attempt(resolvedId).committedAt) + 1 hours;
        IArena.Resolution memory r = _resolution(resolvedId, IArena.Decision.PASS);
        r.deadline = uint40(windowEnd);

        vm.warp(windowEnd - 1);
        vm.expectRevert(IArena.TooEarly.selector);
        arena.expire(voidedId);
        vm.warp(windowEnd);
        vm.expectRevert(IArena.TooEarly.selector);
        arena.expire(voidedId);
        _resolve(r);
        assertEq(arena.pendingOf(alice), 1);

        vm.warp(windowEnd + 1);
        IArena.Resolution memory late = _resolution(voidedId, IArena.Decision.PASS);
        vm.expectRevert(IArena.TooLate.selector);
        arena.resolve(late, evidence, "");
        arena.expire(voidedId);
        assertEq(arena.pendingOf(alice), 0);
    }

    function test_pendingOfThroughEveryTransition() public {
        assertEq(arena.pendingOf(alice), 0);
        uint256 passId = _commit(alice, COMMITMENT);
        assertEq(arena.pendingOf(alice), 1);
        uint256 buyId = _commit(alice, keccak256("second note"));
        assertEq(arena.pendingOf(alice), 2);
        uint256 voidId = _commit(alice, keccak256("third note"));
        assertEq(arena.pendingOf(alice), 3);
        _commit(bob, COMMITMENT);

        vm.prank(alice);
        uint256 directId = arena.submitDirect(CIK, evidence);
        assertEq(uint8(arena.attempt(directId).status), uint8(IArena.Status.RESOLVED));
        assertEq(arena.pendingOf(alice), 3);
        _resolve(_resolution(passId, IArena.Decision.PASS));
        assertEq(arena.pendingOf(alice), 2);
        _resolve(_resolution(buyId, IArena.Decision.BUY));
        assertEq(arena.pendingOf(alice), 1);

        vm.warp(uint256(arena.attempt(voidId).committedAt) + 1 hours + 1);
        arena.expire(voidId);
        assertEq(arena.pendingOf(alice), 0);
        assertEq(arena.pendingOf(bob), 1);
        vm.expectRevert(IArena.NotPending.selector);
        arena.expire(voidId);
        assertEq(arena.pendingOf(alice), 0);
    }

    function test_smartWalletOwnsCommitAndResolution() public {
        ArenaTestWallet wallet = new ArenaTestWallet();
        vm.expectEmit(true, true, true, true, address(arena));
        emit IArena.Committed(1, address(wallet), CIK, COMMITMENT);
        vm.prank(alice, bob);
        uint256 id = wallet.commit(arena, CIK, COMMITMENT);

        assertEq(arena.attempt(id).player, address(wallet));
        assertEq(arena.pendingOf(address(wallet)), 1);
        assertEq(arena.pendingOf(alice), 0);
        assertEq(arena.pendingOf(bob), 0);
        _resolve(_resolution(id, IArena.Decision.PASS));
        assertEq(arena.pendingOf(address(wallet)), 0);
    }

    function test_commitErrorOrder() public {
        _commit(alice, COMMITMENT);
        _commit(alice, keccak256("second note"));
        _commit(alice, keccak256("third note"));

        vm.startPrank(alice);
        vm.expectRevert(IArena.ZeroCommitment.selector);
        arena.commit(0, bytes32(0));
        vm.expectRevert(IArena.CommitmentUsed.selector);
        arena.commit(0, COMMITMENT);
        vm.expectRevert(IArena.NoFiling.selector);
        arena.commit(0, keccak256("fourth note"));
        vm.expectRevert(IArena.TooManyPending.selector);
        arena.commit(CIK, keccak256("fourth note"));
        vm.stopPrank();
        assertEq(arena.pendingOf(alice), 3);
    }

    function test_resolveErrorOrder() public {
        uint256 id = _commit(alice, COMMITMENT);
        IArena.Resolution memory r = _resolution(id, IArena.Decision.PASS);
        uint40 deadline = r.deadline;
        r.deadline = 0;
        r.player = bob;

        vm.expectRevert(IArena.Expired.selector);
        arena.resolve(r, evidence, "");
        r.deadline = deadline;
        vm.expectRevert(IArena.Mismatch.selector);
        arena.resolve(r, evidence, "");
        r.player = alice;
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, evidence, "");

        vm.warp(uint256(arena.attempt(id).committedAt) + 1 hours + 1);
        r.player = bob;
        vm.expectRevert(IArena.TooLate.selector);
        arena.resolve(r, evidence, "");
        arena.expire(id);
        vm.expectRevert(IArena.NotPending.selector);
        arena.resolve(r, evidence, "");
    }

    function test_malformedSignaturesReturnBadSignature() public {
        IArena.Resolution memory r = _resolution(_commit(alice, COMMITMENT), IArena.Decision.PASS);
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(analystKey, arena.resolutionDigest(r));
        bytes32 highS = bytes32(SECP256K1_ORDER - uint256(s));
        uint8 flippedV = v == 27 ? 28 : 27;

        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, evidence, abi.encodePacked(rr, s));
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, evidence, abi.encodePacked(bytes32(0), bytes32(0), uint8(27)));
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, evidence, abi.encodePacked(rr, highS, flippedV));
        assertEq(arena.pendingOf(alice), 1);
    }

    function test_passRevertsIfLatestAccessionChanges() public {
        IArena.Resolution memory r = _resolution(_commit(alice, COMMITMENT), IArena.Decision.PASS);
        bytes memory signature = _sign(r);
        IArena.Attempt memory pending = arena.attempt(r.id);
        bytes32 updatedAccession = bytes32("0000000001-26-000002");
        _publish(updatedAccession, FILED_DAY);

        vm.expectRevert(IArena.StaleFiling.selector);
        arena.resolve(r, evidence, signature);
        assertEq(abi.encode(arena.attempt(r.id)), abi.encode(pending));
        assertEq(arena.pendingOf(alice), 1);

        r = _resolution(r.id, IArena.Decision.PASS);
        _resolve(r);
        assertEq(arena.attempt(r.id).accession, updatedAccession);
        assertEq(arena.attempt(r.id).version, 1);
        assertEq(arena.pendingOf(alice), 0);
    }

    function testFuzz_attemptsRangeClipsToExistingIds(uint256 from, uint256 count) public {
        _commit(alice, COMMITMENT);
        _commit(bob, COMMITMENT);
        arena.submitDirect(CIK, evidence);

        _assertRange(from, count);
        _assertRange(bound(from, 0, 4), count);
        _assertRange(bound(from, 0, 4), bound(count, 0, 5));
    }

    function _assertRange(uint256 from, uint256 count) internal view {
        IArena.Attempt[] memory page = arena.attemptsRange(from, count);
        uint256 matches;
        for (uint256 id = 1; id <= 3; ++id) {
            if (id >= from && id - from < count) {
                assertLt(matches, page.length);
                assertEq(abi.encode(page[matches]), abi.encode(arena.attempt(id)));
                ++matches;
            }
        }
        assertEq(page.length, matches);
    }

    function _publish(bytes32 accession, uint32 periodEnd) internal {
        IFactRegistry.Filing memory filing =
            IFactRegistry.Filing(CIK, accession, 1, periodEnd, FILED_DAY, 0, keccak256("root"), keccak256("source"));
        registry.propose(filing);
        vm.prank(attestor);
        registry.confirm(filing);
    }

    function _commit(address player, bytes32 commitment) internal returns (uint256) {
        vm.prank(player);
        return arena.commit(CIK, commitment);
    }

    function _resolution(uint256 id, IArena.Decision decision) internal view returns (IArena.Resolution memory r) {
        IArena.Attempt memory a = arena.attempt(id);
        IFactRegistry.Filing memory filing = registry.latest(a.cik);
        r.id = id;
        r.player = a.player;
        r.cik = a.cik;
        r.commitment = a.commitment;
        r.decision = decision;
        r.evidenceHash = keccak256(abi.encode(evidence));
        r.accession = filing.accession;
        r.version = filing.version;
        r.deadline = uint40(block.timestamp + 10 minutes);
    }

    function _sign(IArena.Resolution memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(analystKey, arena.resolutionDigest(r));
        return abi.encodePacked(rr, s, v);
    }

    function _resolve(IArena.Resolution memory r) internal {
        arena.resolve(r, evidence, _sign(r));
    }
}
