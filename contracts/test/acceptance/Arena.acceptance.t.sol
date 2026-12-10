// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Gate.acceptance.t.sol";
import {IArena} from "../../src/interfaces/IArena.sol";
import {IFactRegistry} from "../../src/interfaces/IFactRegistry.sol";
import {IThesisGate} from "../../src/interfaces/IThesisGate.sol";
import {Arena} from "../../src/Arena.sol";
import {Vm} from "forge-std/Vm.sol";

contract ArenaTest is Base {
    Arena internal arena;
    address internal analyst;
    uint256 internal analystKey;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    uint64 internal cik;
    IThesisGate.Evidence internal good; // NVIDIA quarter, mask 7
    bytes32 internal accession;

    function setUp() public override {
        super.setUp();
        (analyst, analystKey) = makeAddrAndKey("analyst");
        (IFactRegistry.Filing memory f, IThesisGate.Evidence memory e) = _load(".cases[0]");
        good = e;
        cik = f.cik;
        accession = f.accession;
        arena = new Arena(address(gate), address(registry), analyst);
    }

    function _commit(address who, string memory salt) internal returns (uint256 id, bytes32 c) {
        c = keccak256(abi.encode(who, salt, keccak256("note")));
        vm.prank(who);
        id = arena.commit(cik, c);
    }

    function _res(uint256 id, address who, bytes32 c, IArena.Decision d, IThesisGate.Evidence memory e)
        internal
        view
        returns (IArena.Resolution memory r)
    {
        r = IArena.Resolution({
            id: id,
            player: who,
            cik: cik,
            commitment: c,
            modelHash: keccak256("model"),
            promptHash: keccak256("prompt"),
            transcriptHash: keccak256("transcript"),
            decision: d,
            evidenceHash: keccak256(abi.encode(e)),
            accession: accession,
            version: 1,
            deadline: uint40(block.timestamp + 10 minutes)
        });
    }

    function _sign(uint256 key, IArena.Resolution memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, arena.resolutionDigest(r));
        return abi.encodePacked(rr, s, v);
    }

    function test_constants() public view {
        assertEq(arena.RESOLVE_WINDOW(), 1 hours);
        assertEq(arena.MAX_PENDING(), 3);
        assertEq(arena.MANDATE_BPS(), 5000);
        assertEq(arena.analyst(), analyst);
    }

    function test_digestIsStandardEip712() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        bytes32 typeHash = keccak256(
            "Resolution(uint256 id,address player,uint64 cik,bytes32 commitment,bytes32 modelHash,bytes32 promptHash,bytes32 transcriptHash,uint8 decision,bytes32 evidenceHash,bytes32 accession,uint32 version,uint40 deadline)"
        );
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Footnote Arena"),
                keccak256("2"),
                block.chainid,
                address(arena)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                typeHash,
                r.id,
                r.player,
                r.cik,
                r.commitment,
                r.modelHash,
                r.promptHash,
                r.transcriptHash,
                uint8(r.decision),
                r.evidenceHash,
                r.accession,
                r.version,
                r.deadline
            )
        );
        assertEq(arena.resolutionDigest(r), keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
    }

    function test_playerIsTheActor() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Attempt memory a = arena.attempt(id);
        assertEq(id, 1);
        assertEq(a.player, alice);
        assertEq(a.commitment, c);
        assertEq(uint8(a.status), uint8(IArena.Status.PENDING));
        assertEq(arena.pendingOf(alice), 1);
        assertEq(arena.attemptCount(), 1);
    }

    function test_buyWithProofResolvesToMask7_anyoneRelays() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        bytes memory sig = _sign(analystKey, r);
        vm.prank(bob);
        arena.resolve(r, good, sig);
        IArena.Attempt memory a = arena.attempt(id);
        assertEq(uint8(a.status), uint8(IArena.Status.RESOLVED));
        assertEq(a.mask, 7);
        assertEq(a.actualBps, 10_585);
        assertEq(a.accession, accession);
        assertEq(a.version, 1);
        assertEq(a.player, alice);
        assertEq(a.transcriptHash, keccak256("transcript"));
        assertFalse(a.direct);
        assertEq(arena.pendingOf(alice), 0);
    }

    function test_badEvidenceIsRecordedNotReverted() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IThesisGate.Evidence memory e = good;
        e.current.value += 1;
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, e);
        arena.resolve(r, e, _sign(analystKey, r));
        IArena.Attempt memory a = arena.attempt(id);
        assertEq(a.mask, 0);
        assertEq(_reasonName(a.reason), "FACT_NOT_IN_ROOT");
        assertEq(uint8(a.status), uint8(IArena.Status.RESOLVED));
    }

    function test_passStoresMaskZero() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.PASS, good);
        arena.resolve(r, good, _sign(analystKey, r));
        IArena.Attempt memory a = arena.attempt(id);
        assertEq(uint8(a.decision), uint8(IArena.Decision.PASS));
        assertEq(a.mask, 0);
        assertEq(a.actualBps, 0);
        assertEq(_reasonName(a.reason), "OK");
    }

    function test_singleUse() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        bytes memory sig = _sign(analystKey, r);
        arena.resolve(r, good, sig);
        vm.expectRevert(IArena.NotPending.selector);
        arena.resolve(r, good, sig);
    }

    function test_forgedSignature() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        (, uint256 other) = makeAddrAndKey("other");
        bytes memory sig = _sign(other, r);
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, good, sig);
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, good, hex"1234");
        r.decision = IArena.Decision.PASS;
        bytes memory wrong = _sign(analystKey, _res(id, alice, c, IArena.Decision.BUY, good));
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, good, wrong);
    }

    function test_crossPlayerAndCrossAttempt() public {
        (uint256 id1, bytes32 c1) = _commit(alice, "s");
        (uint256 id2,) = _commit(bob, "s");
        IArena.Resolution memory r = _res(id1, alice, c1, IArena.Decision.BUY, good);
        r.id = id2;
        bytes memory sig = _sign(analystKey, r);
        vm.expectRevert(IArena.Mismatch.selector);
        arena.resolve(r, good, sig);
    }

    /// Every bound field is compared on its own, even when the analyst really signed the altered resolution.
    function test_eachFieldIsCompared() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        for (uint256 i; i < 3; ++i) {
            IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
            if (i == 0) r.player = bob;
            if (i == 1) r.cik = cik + 1;
            if (i == 2) r.commitment = keccak256("other");
            bytes memory sig = _sign(analystKey, r);
            vm.expectRevert(IArena.Mismatch.selector);
            arena.resolve(r, good, sig);
        }
        assertEq(uint8(arena.attempt(id).status), uint8(IArena.Status.PENDING));
    }

    function test_crossArena() public {
        Arena second = new Arena(address(gate), address(registry), analyst);
        (uint256 id, bytes32 c) = _commit(alice, "s");
        vm.prank(alice);
        second.commit(cik, c);
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        bytes memory sig = _sign(analystKey, r);
        vm.expectRevert(IArena.BadSignature.selector);
        second.resolve(r, good, sig);
    }

    function test_swappedEvidence() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        bytes memory sig = _sign(analystKey, r);
        IThesisGate.Evidence memory e = good;
        e.claimedBps = 1;
        vm.expectRevert(IArena.Mismatch.selector);
        arena.resolve(r, e, sig);
    }

    function test_deadlineAndWindow() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        uint256 t0 = block.timestamp;
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        bytes memory sig = _sign(analystKey, r);
        vm.warp(uint256(r.deadline) + 1);
        vm.expectRevert(IArena.Expired.selector);
        arena.resolve(r, good, sig);
        r.deadline = uint40(t0 + 3 hours);
        sig = _sign(analystKey, r);
        vm.warp(t0 + 1 hours + 1);
        vm.expectRevert(IArena.TooLate.selector);
        arena.resolve(r, good, sig);
        vm.warp(t0 + 1 hours);
        vm.expectRevert(IArena.TooEarly.selector);
        arena.expire(id);
        arena.resolve(r, good, sig);
        assertEq(arena.attempt(id).mask, 7);
    }

    function test_expireVoids() public {
        (uint256 id,) = _commit(alice, "s");
        vm.warp(block.timestamp + 1 hours + 1);
        vm.prank(bob);
        arena.expire(id);
        assertEq(uint8(arena.attempt(id).status), uint8(IArena.Status.VOID));
        assertEq(arena.pendingOf(alice), 0);
        vm.expectRevert(IArena.NotPending.selector);
        arena.expire(id);
        vm.expectRevert(IArena.NotPending.selector);
        arena.expire(999);
    }

    function test_commitGuards() public {
        vm.startPrank(alice);
        vm.expectRevert(IArena.ZeroCommitment.selector);
        arena.commit(cik, bytes32(0));
        vm.expectRevert(IArena.NoFiling.selector);
        arena.commit(7, keccak256("x"));
        arena.commit(cik, keccak256("1"));
        vm.expectRevert(IArena.CommitmentUsed.selector);
        arena.commit(cik, keccak256("1"));
        arena.commit(cik, keccak256("2"));
        arena.commit(cik, keccak256("3"));
        vm.expectRevert(IArena.TooManyPending.selector);
        arena.commit(cik, keccak256("4"));
        vm.stopPrank();
        vm.prank(bob);
        arena.commit(cik, keccak256("1")); // another player's copied commitment cannot block
    }

    function test_submitDirect() public {
        vm.prank(alice);
        uint256 id = arena.submitDirect(cik, good);
        IArena.Attempt memory a = arena.attempt(id);
        assertTrue(a.direct);
        assertEq(a.player, alice);
        assertEq(a.mask, 7);
        assertEq(uint8(a.status), uint8(IArena.Status.RESOLVED));
        assertEq(arena.pendingOf(alice), 0);
        vm.expectRevert(IArena.NoFiling.selector);
        arena.submitDirect(7, good);
    }

    function test_proveMandate() public {
        assertFalse(arena.mandateProven(accession, 1));
        IThesisGate.Evidence memory bad = good;
        bad.current.value += 1;
        vm.expectRevert(IArena.MandateNotMet.selector);
        arena.proveMandate(cik, bad);
        vm.prank(bob);
        arena.proveMandate(cik, good);
        assertTrue(arena.mandateProven(accession, 1));
        assertFalse(arena.mandateProven(accession, 2));
    }

    /// M2-04: a decision signed for one filing version can never be recorded against another one.
    function _publishAgain(bool sameAccession) internal returns (IFactRegistry.Filing memory f) {
        f = registry.latest(cik);
        if (!sameAccession) {
            f.accession = bytes32("0001045810-26-999999");
            f.periodEndDay += 1;
            f.filedDay += 1;
        }
        f.sourceHash = keccak256("other facts");
        f.root = keccak256("other root");
        vm.prank(registry.publisher());
        registry.propose(f);
        vm.prank(registry.attestor());
        registry.confirm(f);
        f = registry.latest(cik);
    }

    function test_newVersionOrNewFilingMakesTheDecisionStale() public {
        for (uint256 i; i < 4; ++i) {
            uint256 snapshot = vm.snapshotState();
            (uint256 id, bytes32 c) = _commit(alice, "s");
            IArena.Decision d = i % 2 == 0 ? IArena.Decision.BUY : IArena.Decision.PASS;
            IArena.Resolution memory r = _res(id, alice, c, d, good);
            bytes memory sig = _sign(analystKey, r);
            IFactRegistry.Filing memory f = _publishAgain(i < 2);
            assertTrue(f.accession != r.accession || f.version != r.version);
            vm.expectRevert(IArena.StaleFiling.selector);
            arena.resolve(r, good, sig);
            assertEq(uint8(arena.attempt(id).status), uint8(IArena.Status.PENDING));
            // a fresh decision for the new version resolves the same attempt
            r.accession = f.accession;
            r.version = f.version;
            arena.resolve(r, good, _sign(analystKey, r));
            IArena.Attempt memory a = arena.attempt(id);
            assertEq(a.accession, f.accession);
            assertEq(a.version, f.version);
            vm.revertToState(snapshot);
        }
    }

    function test_signatureIsCheckedBeforeTheFiling() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        r.version = 2;
        (, uint256 other) = makeAddrAndKey("other");
        bytes memory forged = _sign(other, r);
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, good, forged);
        bytes memory sig = _sign(analystKey, r);
        vm.expectRevert(IArena.StaleFiling.selector);
        arena.resolve(r, good, sig);
    }

    function test_versionIsPartOfTheSignature() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        bytes memory sig = _sign(analystKey, r);
        r.version = 2;
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, good, sig);
        r.version = 1;
        r.accession = keccak256("x");
        vm.expectRevert(IArena.BadSignature.selector);
        arena.resolve(r, good, sig);
    }

    /// M2-09, M2-10: proof belongs to one version and a verdict with mask 7 is such a proof.
    function test_mask7ProvesTheMandateOfItsVersionOnce() public {
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, good);
        bytes memory sig = _sign(analystKey, r);
        vm.expectEmit(address(arena));
        emit IArena.MandateProven(cik, accession, 1);
        arena.resolve(r, good, sig);
        assertTrue(arena.mandateProven(accession, 1));
        vm.recordLogs();
        arena.submitDirect(cik, good);
        arena.proveMandate(cik, good);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != IArena.MandateProven.selector);
        }
        IFactRegistry.Filing memory f = _publishAgain(true);
        assertFalse(arena.mandateProven(f.accession, f.version));
        assertTrue(arena.mandateProven(accession, 1));
    }

    function test_proofLandsOnTheVersionItWasMadeFor() public {
        IFactRegistry.Filing memory f = registry.latest(cik);
        f.sourceHash = keccak256("same facts, new source");
        vm.prank(registry.publisher());
        registry.propose(f);
        vm.prank(registry.attestor());
        registry.confirm(f);
        assertEq(registry.latest(cik).version, 2);
        arena.proveMandate(cik, good);
        assertTrue(arena.mandateProven(accession, 2));
        assertFalse(arena.mandateProven(accession, 1));
    }

    function test_proveMandateNeedsAllThreeLevels() public {
        IThesisGate.Evidence memory bad = good;
        bad.opCurrent = bad.opPrior; // mask 3
        bad.opCurrentProof = bad.opPriorProof;
        vm.expectRevert(IArena.MandateNotMet.selector);
        arena.proveMandate(cik, bad);
    }

    function test_directMask7ProvesTooButNothingLessDoes() public {
        IThesisGate.Evidence memory bad = good;
        bad.opCurrent = bad.opPrior; // mask 3
        bad.opCurrentProof = bad.opPriorProof;
        arena.submitDirect(cik, bad);
        (uint256 id, bytes32 c) = _commit(alice, "s");
        IArena.Resolution memory r = _res(id, alice, c, IArena.Decision.BUY, bad);
        arena.resolve(r, bad, _sign(analystKey, r));
        (uint256 id2, bytes32 c2) = _commit(alice, "t");
        IArena.Resolution memory pass = _res(id2, alice, c2, IArena.Decision.PASS, good);
        arena.resolve(pass, good, _sign(analystKey, pass));
        assertFalse(arena.mandateProven(accession, 1));
        uint256 direct = arena.submitDirect(cik, good);
        assertEq(arena.attempt(direct).version, 1);
        assertTrue(arena.mandateProven(accession, 1));
    }

    function test_rangeIsClipped() public {
        _commit(alice, "1");
        _commit(bob, "2");
        assertEq(arena.attemptsRange(1, 10).length, 2);
        assertEq(arena.attemptsRange(2, 1)[0].player, bob);
        assertEq(arena.attemptsRange(3, 10).length, 0);
        assertEq(arena.attemptsRange(0, 1).length, 0);
        assertEq(arena.attemptsRange(1, type(uint256).max).length, 2);
        assertEq(arena.attemptsRange(type(uint256).max, type(uint256).max).length, 0);
    }
}
